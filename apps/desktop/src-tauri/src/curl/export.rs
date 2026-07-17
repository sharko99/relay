//! Render an [`HttpRequest`] back into a copy-pasteable `curl` command.

use crate::http::{HttpRequest, RequestBody};

/// Single-quote a value for POSIX shells, escaping embedded quotes.
fn shell_quote(s: &str) -> String {
    if !s.is_empty()
        && s.chars()
            .all(|c| c.is_ascii_alphanumeric() || matches!(c, '-' | '_' | '.' | '/' | ':' | '@'))
    {
        return s.to_string();
    }
    format!("'{}'", s.replace('\'', r#"'\''"#))
}

/// Percent-encode a form component the way a browser would (space → `%20`).
fn form_encode(s: &str) -> String {
    let mut out = String::with_capacity(s.len());
    for b in s.bytes() {
        match b {
            b'A'..=b'Z' | b'a'..=b'z' | b'0'..=b'9' | b'-' | b'_' | b'.' | b'~' => {
                out.push(b as char);
            }
            _ => out.push_str(&format!("%{b:02X}")),
        }
    }
    out
}

/// The URL with any api-key-in-query row appended (other query params are
/// already mirrored into `url` by the frontend).
fn export_url(req: &HttpRequest) -> String {
    let (_, auth_query) = crate::http::auth::materialize(&req.auth);
    if auth_query.is_empty() {
        return req.url.clone();
    }
    let sep = if req.url.contains('?') { '&' } else { '?' };
    let extra = auth_query
        .iter()
        .map(|q| format!("{}={}", q.name, q.value))
        .collect::<Vec<_>>()
        .join("&");
    format!("{}{}{}", req.url, sep, extra)
}

pub fn export(req: &HttpRequest) -> String {
    let mut parts: Vec<String> = vec!["curl".to_string()];

    if !req.method.eq_ignore_ascii_case("GET") {
        parts.push(format!("-X {}", req.method.to_uppercase()));
    }

    parts.push(shell_quote(&export_url(req)));

    for h in crate::http::auth::effective_headers(req)
        .iter()
        .filter(|h| h.enabled && !h.name.is_empty())
    {
        parts.push(format!("-H {}", shell_quote(&format!("{}: {}", h.name, h.value))));
    }

    match &req.body {
        RequestBody::None => {}
        RequestBody::Json { text } | RequestBody::Text { text, .. } => {
            parts.push(format!("-d {}", shell_quote(text)));
        }
        RequestBody::Form { fields } => {
            // Make the encoding explicit so the command round-trips; curl
            // would default to it for `-d` anyway.
            let has_content_type = req
                .headers
                .iter()
                .any(|h| h.enabled && h.name.eq_ignore_ascii_case("content-type"));
            if !has_content_type {
                parts.push(format!(
                    "-H {}",
                    shell_quote("Content-Type: application/x-www-form-urlencoded")
                ));
            }
            for f in fields.iter().filter(|f| f.enabled) {
                parts.push(format!(
                    "-d {}",
                    shell_quote(&format!("{}={}", form_encode(&f.name), form_encode(&f.value)))
                ));
            }
        }
        RequestBody::Multipart { fields } => {
            for f in fields.iter().filter(|f| f.enabled) {
                let pair = match &f.file_path {
                    Some(path) => format!("{}=@{}", f.name, path),
                    None => format!("{}={}", f.name, f.value),
                };
                parts.push(format!("-F {}", shell_quote(&pair)));
            }
        }
        RequestBody::File { path, .. } => {
            parts.push(format!("--data-binary {}", shell_quote(&format!("@{path}"))));
        }
        RequestBody::Graphql { query, variables } => {
            let has_content_type = req
                .headers
                .iter()
                .any(|h| h.enabled && h.name.eq_ignore_ascii_case("content-type"));
            if !has_content_type {
                parts.push(format!("-H {}", shell_quote("Content-Type: application/json")));
            }
            parts.push(format!(
                "-d {}",
                shell_quote(&RequestBody::graphql_payload(query, variables))
            ));
        }
    }

    if !req.options.verify_tls {
        parts.push("-k".to_string());
    }
    if req.options.follow_redirects {
        parts.push("-L".to_string());
    }

    parts.join(" \\\n  ")
}

#[cfg(test)]
mod tests {
    use super::super::parse::parse;
    use super::*;
    use crate::http::types::KeyValue;

    fn kv(name: &str, value: &str) -> KeyValue {
        KeyValue {
            name: name.to_string(),
            value: value.to_string(),
            enabled: true,
        }
    }

    #[test]
    fn roundtrip_post_json() {
        let original = HttpRequest {
            method: "POST".into(),
            url: "https://api.example.com/users".into(),
            headers: vec![kv("Content-Type", "application/json")],
            query: vec![],
            body: RequestBody::Json {
                text: r#"{"name":"Ada"}"#.into(),
            },
            options: Default::default(),
            auth: crate::http::RequestAuth::None,
        };

        let curl = export(&original);
        let parsed = parse(&curl).unwrap();

        assert_eq!(parsed.method, "POST");
        assert_eq!(parsed.url, original.url);
        assert!(parsed.headers.iter().any(|h| h.name == "Content-Type"));
        match parsed.body {
            RequestBody::Json { text } => assert_eq!(text, r#"{"name":"Ada"}"#),
            other => panic!("expected json, got {other:?}"),
        }
    }

    #[test]
    fn roundtrip_form_urlencoded() {
        let original = HttpRequest {
            method: "POST".into(),
            url: "https://x.test/search".into(),
            headers: vec![],
            query: vec![],
            body: RequestBody::Form {
                fields: vec![kv("q", "hello world"), kv("lang", "en")],
            },
            options: Default::default(),
            auth: crate::http::RequestAuth::None,
        };

        let curl = export(&original);
        assert!(curl.contains("application/x-www-form-urlencoded"));
        assert!(curl.contains("q=hello%20world"));

        let parsed = parse(&curl).unwrap();
        assert_eq!(parsed.method, "POST");
        match parsed.body {
            RequestBody::Form { fields } => {
                assert_eq!(fields.len(), 2);
                assert_eq!(fields[0].value, "hello world");
                assert_eq!(fields[1].value, "en");
            }
            other => panic!("expected form body, got {other:?}"),
        }
    }

    #[test]
    fn get_omits_method() {
        let req = HttpRequest {
            method: "GET".into(),
            url: "https://x.test".into(),
            headers: vec![],
            query: vec![],
            body: RequestBody::None,
            options: Default::default(),
            auth: crate::http::RequestAuth::None,
        };
        assert!(!export(&req).contains("-X"));
    }

    #[test]
    fn graphql_payload_is_valid_json_with_null_fallback() {
        // Query is JSON-encoded; parseable variables embed raw; blank/garbage → null.
        let p = RequestBody::graphql_payload("{ me { id } }", "{\"id\": 1}");
        let v: serde_json::Value = serde_json::from_str(&p).unwrap();
        assert_eq!(v["query"], "{ me { id } }");
        assert_eq!(v["variables"]["id"], 1);
        assert_eq!(
            serde_json::from_str::<serde_json::Value>(&RequestBody::graphql_payload("q", ""))
                .unwrap()["variables"],
            serde_json::Value::Null
        );
        assert_eq!(
            serde_json::from_str::<serde_json::Value>(&RequestBody::graphql_payload("q", "not json"))
                .unwrap()["variables"],
            serde_json::Value::Null
        );
    }

    #[test]
    fn graphql_exports_json_post() {
        let req = HttpRequest {
            method: "POST".into(),
            url: "https://x.test/graphql".into(),
            headers: vec![],
            query: vec![],
            body: RequestBody::Graphql {
                query: "{ me { id } }".into(),
                variables: "{\"id\":1}".into(),
            },
            options: Default::default(),
            auth: crate::http::RequestAuth::None,
        };
        let curl = export(&req);
        assert!(curl.contains("Content-Type: application/json"));
        assert!(curl.contains(r#"\"query\":\"{ me { id } }\""#) || curl.contains("{ me { id } }"));
        assert!(curl.contains("\"id\":1"));
    }
}
