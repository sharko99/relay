//! A shell-aware `curl` command parser. Tokenizes like a POSIX shell (single
//! quotes, double quotes, backslash escapes, line continuations) and maps the
//! common flag set onto an [`HttpRequest`].

use crate::error::{AppError, AppResult};
use crate::http::{HttpRequest, RequestBody, RequestOptions};
use crate::http::types::KeyValue;

/// Split a command line into tokens, honoring quoting and `\`-continuations.
fn tokenize(input: &str) -> Vec<String> {
    let mut tokens = Vec::new();
    let mut cur = String::new();
    let mut has_token = false;
    let mut chars = input.chars().peekable();

    #[derive(PartialEq)]
    enum Quote {
        None,
        Single,
        Double,
    }
    let mut quote = Quote::None;

    while let Some(c) = chars.next() {
        match quote {
            Quote::Single => {
                if c == '\'' {
                    quote = Quote::None;
                } else {
                    cur.push(c);
                }
            }
            Quote::Double => match c {
                '"' => quote = Quote::None,
                '\\' => {
                    if let Some(&next) = chars.peek() {
                        if matches!(next, '"' | '\\' | '$' | '`') {
                            cur.push(next);
                            chars.next();
                        } else {
                            cur.push('\\');
                        }
                    }
                }
                _ => cur.push(c),
            },
            Quote::None => match c {
                '\'' => {
                    quote = Quote::Single;
                    has_token = true;
                }
                '"' => {
                    quote = Quote::Double;
                    has_token = true;
                }
                '\\' => {
                    // Line continuation or escaped char.
                    match chars.peek() {
                        Some('\n') => {
                            chars.next();
                        }
                        Some(&next) => {
                            cur.push(next);
                            chars.next();
                            has_token = true;
                        }
                        None => {}
                    }
                }
                c if c.is_whitespace() => {
                    if has_token {
                        tokens.push(std::mem::take(&mut cur));
                        has_token = false;
                    }
                }
                _ => {
                    cur.push(c);
                    has_token = true;
                }
            },
        }
    }
    if has_token {
        tokens.push(cur);
    }
    tokens
}

/// Parse a curl command into a request. Best-effort: unknown flags are skipped.
pub fn parse(input: &str) -> AppResult<HttpRequest> {
    let tokens = tokenize(input);
    let mut iter = tokens.iter().peekable();

    // Drop a leading `curl`.
    if iter.peek().map(|s| s.as_str()) == Some("curl") {
        iter.next();
    }

    let mut method: Option<String> = None;
    let mut url: Option<String> = None;
    let mut headers: Vec<KeyValue> = Vec::new();
    let mut data: Vec<String> = Vec::new();
    let mut form: Vec<KeyValue> = Vec::new();
    let mut options = RequestOptions::default();
    let mut had_body = false;

    while let Some(tok) = iter.next() {
        // Split `--flag=value` and short `-Xvalue` attached forms.
        let (flag, inline): (String, Option<String>) = if tok.starts_with("--") {
            match tok.split_once('=') {
                Some((f, v)) => (f.to_string(), Some(v.to_string())),
                None => (tok.clone(), None),
            }
        } else if tok.starts_with('-') && tok.len() > 2 {
            (tok[..2].to_string(), Some(tok[2..].to_string()))
        } else {
            (tok.clone(), None)
        };

        let mut value = |inline: Option<String>| -> AppResult<String> {
            if let Some(v) = inline {
                Ok(v)
            } else {
                iter.next()
                    .cloned()
                    .ok_or_else(|| AppError::InvalidRequest(format!("{flag} expects a value")))
            }
        };

        match flag.as_str() {
            "-X" | "--request" => method = Some(value(inline)?),
            "-H" | "--header" => {
                let raw = value(inline)?;
                if let Some((name, val)) = raw.split_once(':') {
                    headers.push(KeyValue {
                        name: name.trim().to_string(),
                        value: val.trim().to_string(),
                        enabled: true,
                    });
                }
            }
            "-d" | "--data" | "--data-raw" | "--data-binary" | "--data-ascii" => {
                data.push(value(inline)?);
                had_body = true;
            }
            "--data-urlencode" => {
                data.push(value(inline)?);
                had_body = true;
            }
            "-F" | "--form" => {
                let raw = value(inline)?;
                if let Some((name, val)) = raw.split_once('=') {
                    form.push(KeyValue {
                        name: name.to_string(),
                        value: val.to_string(),
                        enabled: true,
                    });
                }
                had_body = true;
            }
            "-u" | "--user" => {
                use base64::Engine as _;
                let creds = value(inline)?;
                let encoded = base64::engine::general_purpose::STANDARD.encode(creds);
                headers.push(KeyValue {
                    name: "Authorization".to_string(),
                    value: format!("Basic {encoded}"),
                    enabled: true,
                });
            }
            "-A" | "--user-agent" => headers.push(header("User-Agent", value(inline)?)),
            "-e" | "--referer" => headers.push(header("Referer", value(inline)?)),
            "-b" | "--cookie" => headers.push(header("Cookie", value(inline)?)),
            "--url" => url = Some(value(inline)?),
            "-L" | "--location" => options.follow_redirects = true,
            "-k" | "--insecure" => options.verify_tls = false,
            "--compressed" => {}
            // Bare token that isn't a flag → the URL.
            other if !other.starts_with('-') => url = Some(tok.clone()),
            // Unknown flag: skip (best-effort; may drop its argument).
            _ => {}
        }
    }

    let url = url.ok_or_else(|| AppError::InvalidRequest("no URL found in curl command".into()))?;

    let body = if !form.is_empty() {
        RequestBody::Multipart {
            fields: form
                .into_iter()
                .map(|f| {
                    // `-F name=@path` is curl's file-upload part.
                    let (value, file_path) = match f.value.strip_prefix('@') {
                        Some(path) => (String::new(), Some(path.to_string())),
                        None => (f.value, None),
                    };
                    crate::http::types::MultipartField {
                        name: f.name,
                        value,
                        file_path,
                        content_type: None,
                        enabled: f.enabled,
                    }
                })
                .collect(),
        }
    } else if !data.is_empty() {
        let text = data.join("&");
        // Explicit content-type headers win; otherwise infer from the data.
        if is_json_request(&headers) {
            RequestBody::Json { text }
        } else if is_urlencoded_request(&headers) {
            RequestBody::Form {
                fields: parse_form_fields(&text),
            }
        } else if looks_like_json(&text) {
            RequestBody::Json { text }
        } else {
            // curl sends `-d` data as x-www-form-urlencoded unless a header
            // says otherwise; explicit `-H` headers still win at send time.
            RequestBody::Text {
                text,
                content_type: Some("application/x-www-form-urlencoded".into()),
            }
        }
    } else {
        RequestBody::None
    };

    // Uppercase so the method matches the editor's fixed method list.
    let method = method
        .map(|m| m.to_ascii_uppercase())
        .unwrap_or_else(|| if had_body { "POST".into() } else { "GET".into() });

    Ok(HttpRequest {
        method,
        url,
        headers,
        query: Vec::new(),
        body,
        options,
        // curl's -u/-H auth stays as headers; the Auth tab is for UI config.
        auth: crate::http::RequestAuth::None,
    })
}

fn header(name: &str, value: String) -> KeyValue {
    KeyValue {
        name: name.to_string(),
        value,
        enabled: true,
    }
}

fn is_json_request(headers: &[KeyValue]) -> bool {
    headers.iter().any(|h| {
        h.name.eq_ignore_ascii_case("content-type")
            && h.value.to_lowercase().contains("application/json")
    })
}

fn is_urlencoded_request(headers: &[KeyValue]) -> bool {
    headers.iter().any(|h| {
        h.name.eq_ignore_ascii_case("content-type")
            && h.value
                .to_lowercase()
                .contains("application/x-www-form-urlencoded")
    })
}

/// Split `a=1&b=hello%20world` into decoded form fields. Best-effort: a
/// segment without `=` becomes a field with an empty value.
fn parse_form_fields(text: &str) -> Vec<KeyValue> {
    text.split('&')
        .filter(|seg| !seg.is_empty())
        .map(|seg| {
            let (name, value) = seg.split_once('=').unwrap_or((seg, ""));
            KeyValue {
                name: form_decode(name),
                value: form_decode(value),
                enabled: true,
            }
        })
        .collect()
}

/// Percent-decode a form component (`+` means space). Invalid escapes are
/// kept literally rather than rejected.
fn form_decode(s: &str) -> String {
    fn hex(b: u8) -> Option<u8> {
        (b as char).to_digit(16).map(|d| d as u8)
    }

    let bytes = s.as_bytes();
    let mut out = Vec::with_capacity(bytes.len());
    let mut i = 0;
    while i < bytes.len() {
        match bytes[i] {
            b'+' => {
                out.push(b' ');
                i += 1;
            }
            b'%' if i + 2 < bytes.len() => match (hex(bytes[i + 1]), hex(bytes[i + 2])) {
                (Some(hi), Some(lo)) => {
                    out.push(hi * 16 + lo);
                    i += 3;
                }
                _ => {
                    out.push(b'%');
                    i += 1;
                }
            },
            b => {
                out.push(b);
                i += 1;
            }
        }
    }
    String::from_utf8_lossy(&out).into_owned()
}

fn looks_like_json(text: &str) -> bool {
    let t = text.trim_start();
    t.starts_with('{') || t.starts_with('[')
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn simple_get() {
        let req = parse("curl https://api.example.com/users").unwrap();
        assert_eq!(req.method, "GET");
        assert_eq!(req.url, "https://api.example.com/users");
    }

    #[test]
    fn post_json_with_headers() {
        let cmd = r#"curl -X POST https://api.example.com/users \
          -H "Content-Type: application/json" \
          -H 'Authorization: Bearer abc123' \
          -d '{"name":"Ada"}'"#;
        let req = parse(cmd).unwrap();
        assert_eq!(req.method, "POST");
        assert_eq!(req.headers.len(), 2);
        match req.body {
            RequestBody::Json { text } => assert_eq!(text, r#"{"name":"Ada"}"#),
            other => panic!("expected json body, got {other:?}"),
        }
    }

    #[test]
    fn attached_short_flag_and_data_implies_post() {
        let req = parse("curl -XPOST https://x.test -d a=1 -d b=2").unwrap();
        assert_eq!(req.method, "POST");
        match req.body {
            RequestBody::Text { text, content_type } => {
                assert_eq!(text, "a=1&b=2");
                assert_eq!(content_type.as_deref(), Some("application/x-www-form-urlencoded"));
            }
            other => panic!("expected text body, got {other:?}"),
        }
    }

    #[test]
    fn insecure_and_location_flags() {
        let req = parse("curl -k -L https://x.test").unwrap();
        assert!(!req.options.verify_tls);
        assert!(req.options.follow_redirects);
    }

    #[test]
    fn basic_auth() {
        let req = parse("curl -u user:pass https://x.test").unwrap();
        let auth = req.headers.iter().find(|h| h.name == "Authorization").unwrap();
        assert!(auth.value.starts_with("Basic "));
    }

    #[test]
    fn missing_url_errors() {
        assert!(parse("curl -X GET").is_err());
    }

    #[test]
    fn lowercase_method_is_normalized() {
        let req = parse("curl -X post https://x.test").unwrap();
        assert_eq!(req.method, "POST");
    }

    #[test]
    fn urlencoded_header_yields_form_fields() {
        let cmd = "curl https://x.test --header 'Content-Type: application/x-www-form-urlencoded' --data 'a=1&b=hello%20world&c=x+y'";
        let req = parse(cmd).unwrap();
        assert_eq!(req.method, "POST");
        match req.body {
            RequestBody::Form { fields } => {
                assert_eq!(fields.len(), 3);
                assert_eq!((fields[0].name.as_str(), fields[0].value.as_str()), ("a", "1"));
                assert_eq!(fields[1].value, "hello world");
                assert_eq!(fields[2].value, "x y");
            }
            other => panic!("expected form body, got {other:?}"),
        }
    }

    #[test]
    fn form_flag_yields_multipart() {
        let req = parse("curl https://x.test -F name=Ada -F avatar=@/tmp/a.png").unwrap();
        match req.body {
            RequestBody::Multipart { fields } => {
                assert_eq!(fields.len(), 2);
                assert_eq!(fields[0].value, "Ada");
                assert!(fields[0].file_path.is_none());
                assert_eq!(fields[1].file_path.as_deref(), Some("/tmp/a.png"));
            }
            other => panic!("expected multipart body, got {other:?}"),
        }
    }
}
