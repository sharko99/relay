//! The HTTP engine. Builds a `reqwest` client per request so per-request
//! options (redirects, TLS verification, timeout) are honored exactly, sends
//! it, and captures a wall-clock timing breakdown.

use std::str::FromStr;
use std::time::{Duration, Instant};

use base64::Engine as _;
use reqwest::header::{HeaderMap, HeaderName, HeaderValue};
use reqwest::redirect::Policy;
use reqwest::Method;

use super::types::{
    HttpRequest, HttpResponse, KeyValue, RequestBody, ResponseBody, Timing,
};
use crate::error::{AppError, AppResult};

/// Maximum decoded body we hold in memory and hand to the UI (10 MiB).
const MAX_BODY_BYTES: usize = 10 * 1024 * 1024;

/// Like [`send`], but resolves to `AppError::Cancelled` the moment `cancel`
/// fires — dropping the in-flight future aborts the connection.
pub async fn send_with_cancel(
    req: HttpRequest,
    mut cancel: tokio::sync::watch::Receiver<bool>,
) -> AppResult<HttpResponse> {
    tokio::select! {
        result = send(req) => result,
        _ = cancel.changed() => Err(AppError::Cancelled("request stopped".into())),
    }
}

pub async fn send(req: HttpRequest) -> AppResult<HttpResponse> {
    let client = build_client(&req)?;
    let request = build_request(&client, &req)?;

    let started = Instant::now();
    let response = client.execute(request).await?;
    let ttfb = started.elapsed();

    let status = response.status();
    let http_version = format!("{:?}", response.version());
    let final_url = response.url().to_string();
    let redirected = final_url != req.url;
    let headers = collect_headers(response.headers());

    let bytes = response.bytes().await?;
    let total = started.elapsed();

    let size_bytes = bytes.len() as u64;
    let truncated = bytes.len() > MAX_BODY_BYTES;
    let body = decode_body(&bytes[..bytes.len().min(MAX_BODY_BYTES)], truncated);

    Ok(HttpResponse {
        status: status.as_u16(),
        status_text: status.canonical_reason().unwrap_or("").to_string(),
        http_version,
        headers,
        body,
        size_bytes,
        truncated,
        final_url,
        redirected,
        timing: Timing {
            ttfb_ms: ttfb.as_secs_f64() * 1000.0,
            download_ms: total.saturating_sub(ttfb).as_secs_f64() * 1000.0,
            total_ms: total.as_secs_f64() * 1000.0,
            ..Default::default()
        },
    })
}

fn build_client(req: &HttpRequest) -> AppResult<reqwest::Client> {
    let redirect = if req.options.follow_redirects {
        Policy::limited(req.options.max_redirects.unwrap_or(10) as usize)
    } else {
        Policy::none()
    };

    let mut builder = reqwest::Client::builder()
        .redirect(redirect)
        .danger_accept_invalid_certs(!req.options.verify_tls)
        .user_agent(concat!("Relay/", env!("CARGO_PKG_VERSION")));

    // The session jar is shared across sends (and routine steps), so a login
    // response's cookies ride along on the calls that follow.
    if req.options.use_cookies {
        builder = builder.cookie_provider(super::cookies::jar());
    }

    if let Some(ms) = req.options.timeout_ms {
        builder = builder.timeout(Duration::from_millis(ms));
    }

    builder
        .build()
        .map_err(|e| AppError::InvalidRequest(e.to_string()))
}

fn build_request(
    client: &reqwest::Client,
    req: &HttpRequest,
) -> AppResult<reqwest::Request> {
    let method = Method::from_str(req.method.trim())
        .map_err(|_| AppError::InvalidRequest(format!("invalid method `{}`", req.method)))?;

    let mut builder = client.request(method, req.url.trim());

    // Query params (skip disabled rows). The frontend mirrors params into the
    // URL's query string, so pairs already present there are not re-appended.
    let in_url: Vec<(String, String)> = req
        .url
        .split_once('?')
        .map(|(_, q)| {
            q.split('&')
                .filter(|s| !s.is_empty())
                .map(|s| {
                    let (n, v) = s.split_once('=').unwrap_or((s, ""));
                    (n.to_string(), v.to_string())
                })
                .collect()
        })
        .unwrap_or_default();
    let effective_query = super::auth::effective_query(req);
    let query: Vec<(&str, &str)> = effective_query
        .iter()
        .filter(|kv| kv.enabled && !kv.name.is_empty())
        .filter(|kv| !in_url.iter().any(|(n, v)| *n == kv.name && *v == kv.value))
        .map(|kv| (kv.name.as_str(), kv.value.as_str()))
        .collect();
    if !query.is_empty() {
        builder = builder.query(&query);
    }

    // Body — may set its own content-type, which user headers can override below.
    builder = apply_body(builder, &req.body)?;

    // User headers (plus the materialized auth header) last so they win
    // over body-inferred defaults.
    let header_map = build_header_map(&super::auth::effective_headers(req))?;
    builder = builder.headers(header_map);

    builder
        .build()
        .map_err(|e| AppError::InvalidRequest(e.to_string()))
}

fn apply_body(
    builder: reqwest::RequestBuilder,
    body: &RequestBody,
) -> AppResult<reqwest::RequestBuilder> {
    Ok(match body {
        RequestBody::None => builder,
        RequestBody::Text { text, content_type } => {
            let mut b = builder.body(text.clone());
            if let Some(ct) = content_type {
                b = b.header(reqwest::header::CONTENT_TYPE, ct);
            }
            b
        }
        RequestBody::Json { text } => builder
            .header(reqwest::header::CONTENT_TYPE, "application/json")
            .body(text.clone()),
        RequestBody::Graphql { query, variables } => builder
            .header(reqwest::header::CONTENT_TYPE, "application/json")
            .body(RequestBody::graphql_payload(query, variables)),
        RequestBody::Form { fields } => {
            let pairs: Vec<(&str, &str)> = fields
                .iter()
                .filter(|f| f.enabled)
                .map(|f| (f.name.as_str(), f.value.as_str()))
                .collect();
            builder.form(&pairs)
        }
        RequestBody::Multipart { fields } => {
            let mut form = reqwest::multipart::Form::new();
            for field in fields.iter().filter(|f| f.enabled) {
                if let Some(path) = &field.file_path {
                    let path = crate::util::expand_user(path);
                    let bytes = std::fs::read(&path)?;
                    let file_name = path
                        .file_name()
                        .and_then(|n| n.to_str())
                        .unwrap_or("file")
                        .to_string();
                    let mut part = reqwest::multipart::Part::bytes(bytes).file_name(file_name);
                    if let Some(ct) = &field.content_type {
                        part = part
                            .mime_str(ct)
                            .map_err(|e| AppError::InvalidRequest(e.to_string()))?;
                    }
                    form = form.part(field.name.clone(), part);
                } else {
                    form = form.text(field.name.clone(), field.value.clone());
                }
            }
            builder.multipart(form)
        }
        RequestBody::File { path, content_type } => {
            let bytes = std::fs::read(crate::util::expand_user(path))?;
            let mut b = builder.body(bytes);
            if let Some(ct) = content_type {
                b = b.header(reqwest::header::CONTENT_TYPE, ct);
            }
            b
        }
    })
}

fn build_header_map(headers: &[KeyValue]) -> AppResult<HeaderMap> {
    let mut map = HeaderMap::new();
    for kv in headers.iter().filter(|kv| kv.enabled && !kv.name.is_empty()) {
        let name = HeaderName::from_str(&kv.name)
            .map_err(|_| AppError::InvalidRequest(format!("invalid header name `{}`", kv.name)))?;
        let value = HeaderValue::from_str(&kv.value)
            .map_err(|_| AppError::InvalidRequest(format!("invalid header value for `{}`", kv.name)))?;
        map.append(name, value);
    }
    Ok(map)
}

fn collect_headers(headers: &HeaderMap) -> Vec<KeyValue> {
    headers
        .iter()
        .map(|(name, value)| KeyValue {
            name: name.as_str().to_string(),
            value: value.to_str().unwrap_or("<binary>").to_string(),
            enabled: true,
        })
        .collect()
}

fn decode_body(bytes: &[u8], truncated: bool) -> ResponseBody {
    if bytes.is_empty() && !truncated {
        return ResponseBody::Empty;
    }
    match std::str::from_utf8(bytes) {
        Ok(text) => ResponseBody::Text {
            text: text.to_string(),
        },
        Err(_) => ResponseBody::Binary {
            base64: base64::engine::general_purpose::STANDARD.encode(bytes),
        },
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::{Read, Write};
    use std::net::TcpListener;
    use std::sync::{Arc, Mutex};

    /// Mini HTTP server: sets a cookie on the first request, records the
    /// `Cookie` header of every request it sees.
    fn spawn_server(requests: usize, cookie: &str) -> (u16, Arc<Mutex<Vec<String>>>) {
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let port = listener.local_addr().unwrap().port();
        let seen = Arc::new(Mutex::new(Vec::new()));
        let seen_in = seen.clone();
        let set_cookie = cookie.to_string();

        std::thread::spawn(move || {
            for i in 0..requests {
                let (mut stream, _) = listener.accept().unwrap();
                let mut buf = Vec::new();
                let mut tmp = [0u8; 1024];
                while !buf.windows(4).any(|w| w == b"\r\n\r\n") {
                    let n = stream.read(&mut tmp).unwrap();
                    if n == 0 {
                        break;
                    }
                    buf.extend_from_slice(&tmp[..n]);
                }
                let head = String::from_utf8_lossy(&buf).to_string();
                let sent = head
                    .lines()
                    .find(|l| l.to_lowercase().starts_with("cookie:"))
                    .map(|l| l.split_once(':').unwrap().1.trim().to_string())
                    .unwrap_or_default();
                seen_in.lock().unwrap().push(sent);

                let set = if i == 0 {
                    format!("Set-Cookie: {set_cookie}; Path=/\r\n")
                } else {
                    String::new()
                };
                let resp = format!(
                    "HTTP/1.1 200 OK\r\n{set}Content-Length: 2\r\nConnection: close\r\n\r\nok"
                );
                stream.write_all(resp.as_bytes()).unwrap();
            }
        });
        (port, seen)
    }

    fn get(url: String, use_cookies: bool) -> HttpRequest {
        HttpRequest {
            method: "GET".into(),
            url,
            headers: vec![],
            query: vec![],
            body: RequestBody::None,
            options: super::super::types::RequestOptions { use_cookies, ..Default::default() },
            auth: super::super::types::RequestAuth::None,
        }
    }

    #[test]
    fn cancel_aborts_an_in_flight_send() {
        // A server that accepts and stalls — the send can only end via cancel.
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let port = listener.local_addr().unwrap().port();
        std::thread::spawn(move || {
            let (stream, _) = listener.accept().unwrap();
            std::thread::sleep(std::time::Duration::from_secs(10));
            drop(stream);
        });

        let rt = tokio::runtime::Builder::new_current_thread()
            .enable_all()
            .build()
            .unwrap();
        let started = std::time::Instant::now();
        let result = rt.block_on(async {
            let (tx, rx) = tokio::sync::watch::channel(false);
            tokio::spawn(async move {
                tokio::time::sleep(std::time::Duration::from_millis(100)).await;
                let _ = tx.send(true);
            });
            send_with_cancel(get(format!("http://127.0.0.1:{port}/"), false), rx).await
        });

        assert!(
            matches!(result, Err(AppError::Cancelled(_))),
            "expected Cancelled, got {result:?}"
        );
        assert!(started.elapsed().as_secs() < 5, "cancel must not wait the server out");
    }

    #[test]
    fn session_cookies_persist_across_sends_and_honor_the_opt_out() {
        // Unique cookie name: the jar is process-global and tests run in parallel.
        let name = format!("sid_{}", uuid::Uuid::new_v4().simple());
        let (port, seen) = spawn_server(3, &format!("{name}=xyz"));
        let url = format!("http://127.0.0.1:{port}/");

        let rt = tokio::runtime::Builder::new_current_thread()
            .enable_all()
            .build()
            .unwrap();
        rt.block_on(async {
            send(get(url.clone(), true)).await.unwrap(); // receives the cookie
            send(get(url.clone(), true)).await.unwrap(); // must send it back
            send(get(url.clone(), false)).await.unwrap(); // opted out: must not
        });

        let seen = seen.lock().unwrap();
        assert!(!seen[0].contains(&name), "no cookie before it was set");
        assert!(seen[1].contains(&format!("{name}=xyz")), "jar replays the cookie");
        assert!(!seen[2].contains(&name), "use_cookies: false bypasses the jar");
    }
}
