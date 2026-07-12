//! OAuth2 flows (see docs/design/auth.md): authorization code + PKCE via the
//! system browser and a single-use loopback listener, client credentials for
//! machine APIs, and transparent refresh at send time.
//!
//! Tokens are keychain blobs under the vault's `tokenKey` secret slot —
//! `{ access, refresh?, expiresAt? }` — written here, translated to the bare
//! access token inside `resolve_env`. They never reach files, the frontend,
//! or exports (invariant #8).

use std::path::Path;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;
use std::time::Duration;

use base64::Engine as _;
use serde::{Deserialize, Serialize};
use sha2::Digest as _;
use specta::Type;
use tauri_plugin_opener::OpenerExt as _;

use crate::error::{AppError, AppResult};
use crate::vault::schema::OauthConfig;
use crate::vault::{secret, store as vault_store};

/// Refresh when less than this remains on the token.
const EXPIRY_MARGIN_MS: f64 = 60_000.0;
/// How long the loopback listener waits for the browser round-trip.
const CALLBACK_TIMEOUT: Duration = Duration::from_secs(120);

/// The keychain payload under the token key.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct TokenBlob {
    pub access: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub refresh: Option<String>,
    /// ms since epoch; `None` means the provider reported no expiry.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub expires_at: Option<f64>,
}

/// The bare access token when `value` is a token blob, else `value` as-is
/// (a manually pasted token keeps working).
pub fn access_from_secret(value: String) -> String {
    serde_json::from_str::<TokenBlob>(&value)
        .map(|blob| blob.access)
        .unwrap_or(value)
}

// ── Freshness planning (pure, tested) ───────────────────────────────────────

#[derive(Debug, PartialEq)]
enum Plan {
    Keep,
    /// POST these form pairs to the token endpoint.
    Request(Vec<(String, String)>),
    /// Only the browser flow can produce a token; nothing to do silently.
    NeedInteractive,
}

fn plan(config: &OauthConfig, current: Option<&TokenBlob>, now_ms: f64) -> Plan {
    if let Some(blob) = current {
        let fresh = blob
            .expires_at
            .is_none_or(|at| at - now_ms > EXPIRY_MARGIN_MS);
        if fresh {
            return Plan::Keep;
        }
        if let Some(refresh) = &blob.refresh {
            return Plan::Request(vec![
                ("grant_type".into(), "refresh_token".into()),
                ("refresh_token".into(), refresh.clone()),
            ]);
        }
    }
    if config.flow == "clientCredentials" {
        let mut form = vec![("grant_type".into(), "client_credentials".into())];
        if !config.scopes.is_empty() {
            form.push(("scope".into(), config.scopes.join(" ")));
        }
        return Plan::Request(form);
    }
    Plan::NeedInteractive
}

// ── Token endpoint ──────────────────────────────────────────────────────────

async fn fetch_token(
    config: &OauthConfig,
    mut form: Vec<(String, String)>,
    client_secret: Option<String>,
) -> AppResult<TokenBlob> {
    form.push(("client_id".into(), config.client_id.clone()));
    if let Some(secret) = client_secret {
        form.push(("client_secret".into(), secret));
    }
    if let Some(params) = &config.params {
        for (name, value) in params {
            form.push((name.clone(), value.clone()));
        }
    }

    let client = reqwest::Client::builder()
        .timeout(Duration::from_secs(30))
        .user_agent(concat!("Relay/", env!("CARGO_PKG_VERSION")))
        .build()
        .map_err(|e| AppError::Network(e.to_string()))?;
    let response = client
        .post(&config.token_url)
        .header("Accept", "application/json")
        .form(&form)
        .send()
        .await?;
    let status = response.status();
    let body = response.text().await?;
    let json: serde_json::Value = serde_json::from_str(&body)
        .map_err(|_| AppError::Network(format!("token endpoint: {status}")))?;

    if let Some(error) = json.get("error").and_then(|e| e.as_str()) {
        let description = json
            .get("error_description")
            .and_then(|d| d.as_str())
            .unwrap_or("");
        return Err(AppError::Network(format!("token endpoint: {error} {description}").trim().into()));
    }
    let access = json
        .get("access_token")
        .and_then(|t| t.as_str())
        .ok_or_else(|| AppError::Network(format!("token endpoint: no access_token ({status})")))?;

    Ok(TokenBlob {
        access: access.to_string(),
        refresh: json
            .get("refresh_token")
            .and_then(|t| t.as_str())
            .map(String::from),
        expires_at: json
            .get("expires_in")
            .and_then(serde_json::Value::as_f64)
            .map(|secs| now_ms() + secs * 1000.0),
    })
}

/// Refresh or silently acquire the vault's token when stale — the send-time
/// hook. A vault without OAuth config is a no-op; a token only the browser
/// flow can mint is left alone (the send proceeds with whatever is stored).
pub async fn ensure_fresh(vault_path: &Path, variant_id: &str) -> AppResult<()> {
    let vault = vault_store::read(vault_path)?;
    let Some(config) = &vault.oauth else {
        return Ok(());
    };
    let current = secret::get(&vault.id, &config.token_key, variant_id)
        .and_then(|s| serde_json::from_str::<TokenBlob>(&s).ok());

    match plan(config, current.as_ref(), now_ms()) {
        Plan::Keep | Plan::NeedInteractive => Ok(()),
        Plan::Request(form) => {
            let secret = client_secret(&vault, variant_id);
            let blob = fetch_token(config, form, secret).await?;
            store_blob(&vault.id, &config.token_key, variant_id, &blob)
        }
    }
}

/// The client secret, resolved by the key's storage mode — a plaintext value
/// cell or a keychain secret, the user's choice.
fn client_secret(vault: &crate::vault::schema::Vault, variant_id: &str) -> Option<String> {
    let key_name = vault.oauth.as_ref()?.client_secret_key.as_ref()?;
    let key = vault.keys.iter().find(|k| &k.key == key_name)?;
    crate::vault::resolve::resolve_one(vault, key, variant_id, &|v, k, var| secret::get(v, k, var))
}

fn store_blob(vault_id: &str, key: &str, variant: &str, blob: &TokenBlob) -> AppResult<()> {
    secret::set(vault_id, key, variant, &serde_json::to_string(blob)?)
}

// ── Authorization code + PKCE ───────────────────────────────────────────────

/// Cancel flag for the loopback wait (one interactive flow at a time).
#[derive(Default)]
pub struct OauthCancel(pub Arc<AtomicBool>);

pub async fn begin(
    app: tauri::AppHandle,
    cancel: &OauthCancel,
    vault_path: &Path,
    variant_id: &str,
) -> AppResult<()> {
    let vault = vault_store::read(vault_path)?;
    let Some(config) = vault.oauth.clone() else {
        return Err(AppError::InvalidRequest("vault has no OAuth config".into()));
    };
    if config.flow == "clientCredentials" {
        // "Get token" on a machine flow acquires immediately.
        let secret = client_secret(&vault, variant_id);
        let mut form = vec![("grant_type".into(), "client_credentials".into())];
        if !config.scopes.is_empty() {
            form.push(("scope".into(), config.scopes.join(" ")));
        }
        let blob = fetch_token(&config, form, secret).await?;
        return store_blob(&vault.id, &config.token_key, variant_id, &blob);
    }

    cancel.0.store(false, Ordering::Relaxed);
    let cancel_flag = cancel.0.clone();
    let (verifier, challenge) = pkce_pair();
    let state = uuid::Uuid::new_v4().simple().to_string();

    let listener = std::net::TcpListener::bind((
        "127.0.0.1",
        config.redirect_port.unwrap_or(0),
    ))?;
    listener.set_nonblocking(true)?;
    let port = listener.local_addr()?.port();
    let redirect_uri = format!("http://127.0.0.1:{port}/callback");

    let mut url = reqwest::Url::parse(&config.auth_url)
        .map_err(|e| AppError::InvalidRequest(format!("authUrl: {e}")))?;
    {
        let mut q = url.query_pairs_mut();
        q.append_pair("response_type", "code")
            .append_pair("client_id", &config.client_id)
            .append_pair("redirect_uri", &redirect_uri)
            .append_pair("state", &state)
            .append_pair("code_challenge", &challenge)
            .append_pair("code_challenge_method", "S256");
        if !config.scopes.is_empty() {
            q.append_pair("scope", &config.scopes.join(" "));
        }
        if let Some(params) = &config.params {
            for (name, value) in params {
                q.append_pair(name, value);
            }
        }
    }

    app.opener()
        .open_url(url.as_str(), None::<&str>)
        .map_err(|e| AppError::Io(format!("open browser: {e}")))?;

    let expected_state = state.clone();
    let code = tauri::async_runtime::spawn_blocking(move || {
        wait_for_code(&listener, &expected_state, &cancel_flag, CALLBACK_TIMEOUT)
    })
    .await
    .map_err(|e| AppError::Io(e.to_string()))??;

    let secret = client_secret(&vault, variant_id);
    let blob = fetch_token(
        &config,
        vec![
            ("grant_type".into(), "authorization_code".into()),
            ("code".into(), code),
            ("redirect_uri".into(), redirect_uri),
            ("code_verifier".into(), verifier),
        ],
        secret,
    )
    .await?;
    store_blob(&vault.id, &config.token_key, variant_id, &blob)
}

fn wait_for_code(
    listener: &std::net::TcpListener,
    expected_state: &str,
    cancel: &AtomicBool,
    timeout: Duration,
) -> AppResult<String> {
    use std::io::{Read, Write};
    let deadline = std::time::Instant::now() + timeout;
    loop {
        if cancel.load(Ordering::Relaxed) {
            return Err(AppError::Cancelled("sign-in cancelled".into()));
        }
        if std::time::Instant::now() > deadline {
            return Err(AppError::Timeout("sign-in timed out".into()));
        }
        match listener.accept() {
            Err(ref e) if e.kind() == std::io::ErrorKind::WouldBlock => {
                std::thread::sleep(Duration::from_millis(150));
            }
            Err(e) => return Err(AppError::Io(e.to_string())),
            Ok((mut stream, _)) => {
                let mut buf = [0u8; 4096];
                let n = stream.read(&mut buf).unwrap_or(0);
                let head = String::from_utf8_lossy(&buf[..n]);
                let target = head.lines().next().and_then(|l| l.split(' ').nth(1));
                let result = target.map(parse_callback);
                let (body, outcome) = match result {
                    Some(Ok((code, state))) if state == expected_state => {
                        ("Signed in. You can close this tab.", Ok(code))
                    }
                    Some(Ok(_)) => (
                        "Sign-in rejected: state mismatch.",
                        Err(AppError::Network("oauth: state mismatch".into())),
                    ),
                    Some(Err(error)) => (
                        "Sign-in failed. You can close this tab.",
                        Err(AppError::Network(format!("oauth: {error}"))),
                    ),
                    None => continue,
                };
                let _ = stream.write_all(
                    format!(
                        "HTTP/1.1 200 OK\r\nContent-Type: text/html\r\nConnection: close\r\n\r\n<html><body style=\"font-family: sans-serif\">{body}</body></html>"
                    )
                    .as_bytes(),
                );
                return outcome;
            }
        }
    }
}

/// `/callback?code=..&state=..` → `(code, state)`; a provider `error` param
/// (or a missing code) is the error text.
fn parse_callback(target: &str) -> Result<(String, String), String> {
    let query = target.split_once('?').map(|(_, q)| q).unwrap_or("");
    let mut code = None;
    let mut state = None;
    let mut error = None;
    for pair in query.split('&') {
        let (name, value) = pair.split_once('=').unwrap_or((pair, ""));
        let value = urldecode(value);
        match name {
            "code" => code = Some(value),
            "state" => state = Some(value),
            "error" => error = Some(value),
            _ => {}
        }
    }
    if let Some(error) = error {
        return Err(error);
    }
    match (code, state) {
        (Some(code), Some(state)) => Ok((code, state)),
        _ => Err("missing code".into()),
    }
}

fn urldecode(value: &str) -> String {
    let mut out = Vec::new();
    let bytes = value.as_bytes();
    let mut i = 0;
    while i < bytes.len() {
        match bytes[i] {
            b'%' if i + 2 < bytes.len() => {
                let hex = std::str::from_utf8(&bytes[i + 1..i + 3]).unwrap_or("");
                match u8::from_str_radix(hex, 16) {
                    Ok(byte) => {
                        out.push(byte);
                        i += 3;
                    }
                    Err(_) => {
                        out.push(bytes[i]);
                        i += 1;
                    }
                }
            }
            b'+' => {
                out.push(b' ');
                i += 1;
            }
            byte => {
                out.push(byte);
                i += 1;
            }
        }
    }
    String::from_utf8_lossy(&out).into_owned()
}

fn pkce_pair() -> (String, String) {
    let verifier = format!(
        "{}{}",
        uuid::Uuid::new_v4().simple(),
        uuid::Uuid::new_v4().simple()
    );
    (verifier.clone(), pkce_challenge(&verifier))
}

fn pkce_challenge(verifier: &str) -> String {
    let digest = sha2::Sha256::digest(verifier.as_bytes());
    base64::engine::general_purpose::URL_SAFE_NO_PAD.encode(digest)
}

// ── Status ──────────────────────────────────────────────────────────────────

#[derive(Debug, Clone, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct OauthStatus {
    /// none | valid | expired
    pub state: String,
    pub expires_at: Option<f64>,
}

pub fn status(vault_path: &Path, variant_id: &str) -> AppResult<OauthStatus> {
    let vault = vault_store::read(vault_path)?;
    let Some(config) = &vault.oauth else {
        return Ok(OauthStatus { state: "none".into(), expires_at: None });
    };
    let Some(raw) = secret::get(&vault.id, &config.token_key, variant_id) else {
        return Ok(OauthStatus { state: "none".into(), expires_at: None });
    };
    let blob: Option<TokenBlob> = serde_json::from_str(&raw).ok();
    let expires_at = blob.as_ref().and_then(|b| b.expires_at);
    let expired = expires_at.is_some_and(|at| at <= now_ms());
    Ok(OauthStatus {
        state: if expired { "expired".into() } else { "valid".into() },
        expires_at,
    })
}

pub fn clear(vault_path: &Path, variant_id: &str) -> AppResult<()> {
    let vault = vault_store::read(vault_path)?;
    let Some(config) = &vault.oauth else {
        return Ok(());
    };
    secret::delete(&vault.id, &config.token_key, variant_id)
}

fn now_ms() -> f64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_millis() as f64)
        .unwrap_or(0.0)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn config(flow: &str) -> OauthConfig {
        OauthConfig {
            flow: flow.into(),
            auth_url: "https://auth.test/authorize".into(),
            token_url: "https://auth.test/token".into(),
            client_id: "relay".into(),
            scopes: vec!["read".into()],
            token_key: "token".into(),
            client_secret_key: None,
            redirect_port: None,
            params: None,
        }
    }

    #[test]
    fn pkce_matches_the_rfc_7636_vector() {
        assert_eq!(
            pkce_challenge("dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk"),
            "E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM"
        );
    }

    #[test]
    fn planning_keeps_fresh_refreshes_stale_and_acquires_machine_tokens() {
        let now = 1_000_000.0;
        let fresh = TokenBlob { access: "a".into(), refresh: None, expires_at: Some(now + 600_000.0) };
        let stale = TokenBlob {
            access: "a".into(),
            refresh: Some("r".into()),
            expires_at: Some(now + 10_000.0),
        };
        let dead_no_refresh =
            TokenBlob { access: "a".into(), refresh: None, expires_at: Some(now - 1.0) };

        assert_eq!(plan(&config("authorizationCode"), Some(&fresh), now), Plan::Keep);
        let Plan::Request(form) = plan(&config("authorizationCode"), Some(&stale), now) else {
            panic!("stale with refresh must refresh");
        };
        assert!(form.contains(&("grant_type".into(), "refresh_token".into())));
        assert_eq!(
            plan(&config("authorizationCode"), Some(&dead_no_refresh), now),
            Plan::NeedInteractive
        );
        assert!(matches!(plan(&config("clientCredentials"), None, now), Plan::Request(_)));
        assert_eq!(plan(&config("authorizationCode"), None, now), Plan::NeedInteractive);
    }

    #[test]
    fn callback_parsing_and_manual_tokens() {
        assert_eq!(
            parse_callback("/callback?code=abc&state=xyz"),
            Ok(("abc".into(), "xyz".into()))
        );
        assert_eq!(
            parse_callback("/callback?error=access_denied&state=xyz"),
            Err("access_denied".into())
        );
        assert_eq!(parse_callback("/callback?state=xyz"), Err("missing code".into()));
        assert_eq!(urldecode("a%2Fb+c"), "a/b c");

        // A hand-pasted plain token passes through untouched.
        assert_eq!(access_from_secret("plain-token".into()), "plain-token");
        assert_eq!(
            access_from_secret(r#"{"access":"tok-1"}"#.into()),
            "tok-1"
        );
    }
}
