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
use crate::error::{reqwest_message, AppError, AppResult};
use crate::storage::network::{CertFormat, NetworkContext};

/// Maximum decoded body we hold in memory and hand to the UI (10 MiB).
const MAX_BODY_BYTES: usize = 10 * 1024 * 1024;

/// Like [`send`], but resolves to `AppError::Cancelled` the moment `cancel`
/// fires — dropping the in-flight future aborts the connection.
pub async fn send_with_cancel(
    req: HttpRequest,
    net: &NetworkContext,
    mut cancel: tokio::sync::watch::Receiver<bool>,
) -> AppResult<HttpResponse> {
    tokio::select! {
        result = send(req, net) => result,
        _ = cancel.changed() => Err(AppError::Cancelled("request stopped".into())),
    }
}

pub async fn send(req: HttpRequest, net: &NetworkContext) -> AppResult<HttpResponse> {
    let client = build_client(&req, net)?;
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

fn build_client(req: &HttpRequest, net: &NetworkContext) -> AppResult<reqwest::Client> {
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

    builder = apply_network(builder, req, net)?;

    builder.build().map_err(AppError::from)
}

/// Layer the workspace's machine-local network settings onto the client:
/// an HTTP(S)/SOCKS proxy, an mTLS client identity for matching hosts, and any
/// extra trusted CA roots (e.g. a corporate TLS-intercepting proxy). A no-op
/// when the context is empty.
fn apply_network(
    mut builder: reqwest::ClientBuilder,
    req: &HttpRequest,
    net: &NetworkContext,
) -> AppResult<reqwest::ClientBuilder> {
    if let Some(proxy) = &net.proxy {
        let mut p = reqwest::Proxy::all(&proxy.url)
            .map_err(|e| AppError::InvalidRequest(format!("invalid proxy url: {}", reqwest_message(&e))))?;
        // reqwest owns the bypass matching; join the patterns into its grammar.
        if !proxy.no_proxy.is_empty() {
            p = p.no_proxy(reqwest::NoProxy::from_string(&proxy.no_proxy.join(",")));
        }
        if let Some(user) = &proxy.username {
            p = p.basic_auth(user, proxy.password.as_deref().unwrap_or(""));
        }
        builder = builder.proxy(p);
    }

    // Present a client certificate when the target host matches one. Parse the
    // URL host directly so we don't depend on the full request being built yet.
    if !net.certs.is_empty() {
        if let Some(host) = reqwest::Url::parse(&req.url)
            .ok()
            .and_then(|u| u.host_str().map(str::to_owned))
        {
            if let Some(cert) =
                net.certs.iter().find(|c| crate::storage::network::host_matches(&c.host, &host))
            {
                let bytes = std::fs::read(&cert.path).map_err(|e| {
                    AppError::InvalidRequest(format!(
                        "client certificate '{}': {e}",
                        cert.path
                    ))
                })?;
                let identity = match cert.format {
                    CertFormat::Pem => reqwest::Identity::from_pem(&bytes).map_err(|e| {
                        AppError::InvalidRequest(format!(
                            "invalid client certificate (expected PEM with an unencrypted private key): {}",
                            reqwest_message(&e)
                        ))
                    })?,
                };
                builder = builder.identity(identity);
            }
        }
    }

    // Resolve names through a pinned DNS server instead of the OS resolver.
    // Note: only affects direct requests — an HTTP proxy resolves names itself.
    if let Some(server) = net.dns {
        builder = builder.dns_resolver(super::dns::resolver_for(server));
    }

    for path in &net.extra_ca_certs {
        let bytes = std::fs::read(path)
            .map_err(|e| AppError::InvalidRequest(format!("CA certificate '{path}': {e}")))?;
        let certs = reqwest::Certificate::from_pem_bundle(&bytes).map_err(|e| {
            AppError::InvalidRequest(format!(
                "invalid CA certificate '{path}' (expected PEM): {}",
                reqwest_message(&e)
            ))
        })?;
        for cert in certs {
            builder = builder.add_root_certificate(cert);
        }
    }

    Ok(builder)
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

    builder.build().map_err(AppError::from)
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
            send_with_cancel(
                get(format!("http://127.0.0.1:{port}/"), false),
                &NetworkContext::default(),
                rx,
            )
            .await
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
            let net = NetworkContext::default();
            send(get(url.clone(), true), &net).await.unwrap(); // receives the cookie
            send(get(url.clone(), true), &net).await.unwrap(); // must send it back
            send(get(url.clone(), false), &net).await.unwrap(); // opted out: must not
        });

        let seen = seen.lock().unwrap();
        assert!(!seen[0].contains(&name), "no cookie before it was set");
        assert!(seen[1].contains(&format!("{name}=xyz")), "jar replays the cookie");
        assert!(!seen[2].contains(&name), "use_cookies: false bypasses the jar");
    }

    // ── Network settings (proxy / mTLS / CA) ─────────────────────────────────

    use crate::storage::network::{ResolvedCert, ResolvedProxy};
    use std::path::PathBuf;

    /// A throwaway self-signed identity (cert + unencrypted key) — fixture only.
    const TEST_IDENTITY_PEM: &str = "-----BEGIN PRIVATE KEY-----\nMIIEvAIBADANBgkqhkiG9w0BAQEFAASCBKYwggSiAgEAAoIBAQCUKFOQ9DnDauQg\nz20mySpXoGr1BD7tLLmEBzL9frXrnB6JNnJbsiKkxoTSep3k/6yIb/PnrhEyUySw\nq6nGTs7QCscJo5A0tiKcddwUtnb0VYIPiGs0S8sMjf+iqmV9TUPGtUISlOz5ibM7\n7CR+5gs4DRLaus8x4T9NJzVmrclGCLntRQpkMFsEsAuc5rjE6cRvgKs2W9ztTiLW\ni83RXqecBdInPEKjsK/lgo3PcHQPeVDMtQkWPj8z8cVU+6EIrUvblMyP8g/Bg+sz\nb0BTrJhs13CVIZhIoOcRolgCdV+jxI516ZMlD7v7OXX1A1P+i4uGga+0ZifbMV2B\nJyq0NG7RAgMBAAECggEAAiTec+r03KN/wnHKzi4VeZTBHeNkpCE3j6kpaPDo4dkt\nuYw0j3S+eszDDOcbwQqdWcQbYkjq+spCB6rhF0hgrP+nuoRhbw6lS/pXDjDg+89l\nxTyS88jJzj60nYs1uMbh3WhJTBeK1MZtwscIdPjc3kzIiKqXZ2aV3rn1VEap8pd8\nGR6olle9nbOor5fTxo4LUI3kRWZ1+jJGnPPl3TYhJ3Ha0i3HBr0APtXyQ5YjRs4z\ndrjFnwN+LBMh8Pb8dZitPJM6OlR1aimz560a4Y5vWPbGYYhGHKRFnLuev8Rbv3XH\nYz73vW2E1imMt7MPScDfCiIdeOUUN5YPvIN6u5jX+QKBgQDHbUdlCgG21ryS/Cjb\neWsA7nsWZXR+YZsEU+/fGteij2cg5fGlqao5LQv8of+G003BnKHzPsu1wpi5bSXa\nVyMsbMYEQtU67OzNlVfDkhaDLm9aVmTcfpoJPstdLLvANrAeT5l2oAxkT+51Dko+\n3ifjAdoD6AjxRBnwN5pBDR9ezwKBgQC+L8ehoH2v/arq9JrWEM6ym112jyrpU89n\ntQBzAJjzx+TNUYqjiBuvO8/+khHlGThxdmiBi/+ow2C1SUx77Za/G8KwV9UZcL02\nFCfbRL1253Tld5G/wL7jmUhGClUENluvrx/n8FIXFJGYXyvOL5H62FhPiLu2P6rh\n9QEvb3vAXwKBgBCXGrVhG7tmKdHggFWhyDEPpdW7IvHQlODLSs04om+3llC6UFwD\nvVF8Wd7uax+APJu6uA5QTwoT4jiqx9deIGL1uZNpK+v3AcwofGCcqprHJiRRw5pE\nPfQ+8RQTQJtA8W3UGWQw9Fbz/1Zlle+c85yC7uwcRYIstCuztHVs7gspAoGAbQS4\ne2ajBYH0OpCSPQkPYwR6M97nay52omz33/REuOEpv6PxQ8JelDlGBhg3F8s4Npn4\nV+InX9b3FZP5usQ7eDryg+ElL1sXquss2Zzyujj9IhhDPNbA1XhlHHkJuMtsDS3m\nrS5t7/sDZoOPebZ9CHyBSr4HU/X0/2dREZ7nIiMCgYB8VAgeAjEia/06kNayotEs\nC/lKDKJWJ9KtAe8kHgXtC7PQu+wCwZpmrwDxMIn3XZ/H0vBo4V2p4kH9j8KhtV0W\nMCMwRCLN46dg0z2WcjcUW4Mr9nQld3CvSrjZyw7wZhNlEmkI+OMXw+s4AF/oes8r\nxz3YyL6Dd9cXUixiljUjSA==\n-----END PRIVATE KEY-----\n-----BEGIN CERTIFICATE-----\nMIIDCzCCAfOgAwIBAgIUd2WJWrsVfRvW1F0PGIM6AneXAhowDQYJKoZIhvcNAQEL\nBQAwFTETMBEGA1UEAwwKcmVsYXktdGVzdDAeFw0yNjA3MTcxNDEwMTdaFw0zNjA3\nMTQxNDEwMTdaMBUxEzARBgNVBAMMCnJlbGF5LXRlc3QwggEiMA0GCSqGSIb3DQEB\nAQUAA4IBDwAwggEKAoIBAQCUKFOQ9DnDauQgz20mySpXoGr1BD7tLLmEBzL9frXr\nnB6JNnJbsiKkxoTSep3k/6yIb/PnrhEyUySwq6nGTs7QCscJo5A0tiKcddwUtnb0\nVYIPiGs0S8sMjf+iqmV9TUPGtUISlOz5ibM77CR+5gs4DRLaus8x4T9NJzVmrclG\nCLntRQpkMFsEsAuc5rjE6cRvgKs2W9ztTiLWi83RXqecBdInPEKjsK/lgo3PcHQP\neVDMtQkWPj8z8cVU+6EIrUvblMyP8g/Bg+szb0BTrJhs13CVIZhIoOcRolgCdV+j\nxI516ZMlD7v7OXX1A1P+i4uGga+0ZifbMV2BJyq0NG7RAgMBAAGjUzBRMB0GA1Ud\nDgQWBBQMYzmzh8omDZ3u5SQK0pS8N9m/mTAfBgNVHSMEGDAWgBQMYzmzh8omDZ3u\n5SQK0pS8N9m/mTAPBgNVHRMBAf8EBTADAQH/MA0GCSqGSIb3DQEBCwUAA4IBAQAE\neG59voabARcvFla9ar8DzmsRLMVsCdGv2EVWMLgSNfLitGtj8naE20H4AejVC53h\nXV5VWXvA/83fqi2LjHc08mJFglbXkAfiOjm0VunnnnRNURqeK6ayVkPi0uMtBz7A\nPknER/avqbvkFT1yl6/SAxObdn6wEbnuTDbAGKJEV461oAM8wBLriS2omN/9FeAj\nj1FnkwUC6uVqlLKLQfwsZ4p7rNLsdTOXWzolUI5BG31TWhAOB1QS6o/6s/n3tA8j\n7BIuFxgH6czR+nSB5eokf/jzddachTyq/k/ZhMrtkzhlgJ2jb7HmvdWqq+IfZFh3\n1BQYRtJjeVfUFnHQCdTr\n-----END CERTIFICATE-----\n";

    fn write_temp(contents: &str) -> PathBuf {
        let path = std::env::temp_dir()
            .join(format!("relay-net-{}.pem", uuid::Uuid::new_v4().simple()));
        std::fs::write(&path, contents).unwrap();
        path
    }

    #[test]
    fn client_cert_identity_builds_only_for_a_matching_host() {
        let pem = write_temp(TEST_IDENTITY_PEM);
        let net = NetworkContext {
            certs: vec![ResolvedCert {
                host: "api.example.com".into(),
                path: pem.to_string_lossy().into(),
                format: CertFormat::Pem,
            }],
            ..Default::default()
        };
        // Matching host: the PEM is read and turned into an identity.
        assert!(build_client(&get("https://api.example.com/x".into(), false), &net).is_ok());
        // Non-matching host: cert untouched, client still builds.
        assert!(build_client(&get("https://other.org/x".into(), false), &net).is_ok());
        std::fs::remove_file(&pem).ok();
    }

    #[test]
    fn missing_client_cert_file_is_a_clear_error() {
        let net = NetworkContext {
            certs: vec![ResolvedCert {
                host: "api.example.com".into(),
                path: "/no/such/relay-cert.pem".into(),
                format: CertFormat::Pem,
            }],
            ..Default::default()
        };
        assert!(matches!(
            build_client(&get("https://api.example.com/".into(), false), &net),
            Err(AppError::InvalidRequest(_))
        ));
    }

    #[test]
    fn invalid_proxy_url_is_rejected() {
        let net = NetworkContext {
            proxy: Some(ResolvedProxy {
                url: "not a url".into(),
                no_proxy: vec![],
                username: None,
                password: None,
            }),
            ..Default::default()
        };
        assert!(matches!(
            build_client(&get("https://example.com/".into(), false), &net),
            Err(AppError::InvalidRequest(_))
        ));
    }

    #[test]
    fn proxy_with_bypass_and_auth_builds() {
        let net = NetworkContext {
            proxy: Some(ResolvedProxy {
                url: "http://proxy.local:8080".into(),
                no_proxy: vec!["localhost".into(), ".internal".into()],
                username: Some("me".into()),
                password: Some("pw".into()),
            }),
            ..Default::default()
        };
        assert!(build_client(&get("https://example.com/".into(), false), &net).is_ok());
    }

    #[test]
    fn a_malformed_url_reports_its_real_cause_not_just_builder_error() {
        let rt = tokio::runtime::Builder::new_current_thread()
            .enable_all()
            .build()
            .unwrap();
        // "GET https://x" (a method pasted into the URL) and a bare host both
        // fail URL parsing; reqwest buries the reason under "builder error".
        let err = rt
            .block_on(send(get("GET https://example.com/".into(), false), &NetworkContext::default()))
            .unwrap_err();
        let AppError::InvalidRequest(message) = err else {
            panic!("expected InvalidRequest, got {err:?}");
        };
        eprintln!("malformed-url message: {message}");
        assert!(
            message.len() > "builder error".len() && message != "builder error",
            "message must name the real cause, got {message:?}"
        );
    }

    /// Live: a pinned DNS server (Cloudflare) actually resolves the request.
    /// Ignored by default — it hits the network.
    #[test]
    #[ignore = "hits the network"]
    fn a_pinned_dns_server_resolves_a_live_request() {
        let net = NetworkContext {
            dns: Some("1.1.1.1".parse().unwrap()),
            ..Default::default()
        };
        let rt = tokio::runtime::Builder::new_current_thread()
            .enable_all()
            .build()
            .unwrap();
        let resp = rt
            .block_on(send(get("https://example.com/".into(), false), &net))
            .unwrap();
        assert_eq!(resp.status, 200);
    }

    /// End-to-end: a configured proxy is actually traversed, not merely built.
    /// A minimal in-process forward proxy relays to the origin and flips a flag.
    #[test]
    fn a_configured_proxy_actually_carries_the_request() {
        use std::sync::atomic::{AtomicBool, Ordering};

        // Origin server: one plain-HTTP 200.
        let origin = TcpListener::bind("127.0.0.1:0").unwrap();
        let origin_port = origin.local_addr().unwrap().port();
        std::thread::spawn(move || {
            if let Ok((mut s, _)) = origin.accept() {
                let mut tmp = [0u8; 1024];
                let _ = s.read(&mut tmp);
                let _ =
                    s.write_all(b"HTTP/1.1 200 OK\r\nContent-Length: 2\r\nConnection: close\r\n\r\nok");
            }
        });

        // Forward proxy: sees the absolute-form request line, relays to origin.
        let proxy = TcpListener::bind("127.0.0.1:0").unwrap();
        let proxy_port = proxy.local_addr().unwrap().port();
        let hit = Arc::new(AtomicBool::new(false));
        let hit_in = hit.clone();
        std::thread::spawn(move || {
            if let Ok((mut client, _)) = proxy.accept() {
                hit_in.store(true, Ordering::SeqCst);
                let mut buf = Vec::new();
                let mut tmp = [0u8; 1024];
                while !buf.windows(4).any(|w| w == b"\r\n\r\n") {
                    let n = client.read(&mut tmp).unwrap();
                    if n == 0 {
                        break;
                    }
                    buf.extend_from_slice(&tmp[..n]);
                }
                let mut upstream =
                    std::net::TcpStream::connect(("127.0.0.1", origin_port)).unwrap();
                upstream
                    .write_all(b"GET / HTTP/1.1\r\nHost: localhost\r\nConnection: close\r\n\r\n")
                    .unwrap();
                let mut resp = Vec::new();
                upstream.read_to_end(&mut resp).unwrap();
                client.write_all(&resp).unwrap();
            }
        });

        let net = NetworkContext {
            proxy: Some(ResolvedProxy {
                url: format!("http://127.0.0.1:{proxy_port}"),
                no_proxy: vec![],
                username: None,
                password: None,
            }),
            ..Default::default()
        };
        let rt = tokio::runtime::Builder::new_current_thread()
            .enable_all()
            .build()
            .unwrap();
        let resp = rt
            .block_on(send(get(format!("http://127.0.0.1:{origin_port}/"), false), &net))
            .unwrap();
        assert_eq!(resp.status, 200);
        assert!(hit.load(Ordering::SeqCst), "the request must route through the proxy");
    }
}
