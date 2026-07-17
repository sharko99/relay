//! Machine-local, per-workspace network settings: an HTTP(S) proxy, mTLS client
//! certificates, and extra trusted CA roots. These are deliberately *not* part of
//! the shareable `~/Relay` workspace YAML — client-cert entries are absolute
//! machine paths and the proxy password is a secret (it lives in the OS keychain,
//! never on disk). Stored as JSON at `<config-dir>/Relay/network.json`, keyed by
//! workspace root, mirroring how `config.rs` persists app-level state. Best-effort
//! throughout: a missing or corrupt file reads as default and a failed write is
//! surfaced but never corrupts existing entries.

use std::collections::HashMap;
use std::fs;
use std::path::{Path, PathBuf};

use serde::{Deserialize, Serialize};
use specta::Type;

use crate::error::{AppError, AppResult};

/// The keychain service shared with the vault (one Relay entry in Keychain
/// Access). Network secrets use a distinct `network␟…` account namespace.
const SERVICE: &str = "digital.maison.relay";

// ── Persisted settings ────────────────────────────────────────────────────────

#[derive(Debug, Clone, Default, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct ProxyConfig {
    /// Scheme-typed proxy URL: `http://`, `https://`, or `socks5://host:port`.
    pub url: String,
    /// Host patterns that bypass the proxy (reqwest `NoProxy` semantics).
    #[serde(default)]
    pub no_proxy: Vec<String>,
    /// Optional proxy username. The matching password (if any) lives in the
    /// keychain and never rides in this struct.
    #[serde(default)]
    pub username: Option<String>,
}

#[derive(Debug, Clone, Copy, Default, PartialEq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub enum CertFormat {
    /// A single PEM file holding the certificate chain and an *unencrypted*
    /// private key (rustls has no passphrase path). The one format v1 accepts.
    #[default]
    Pem,
}

#[derive(Debug, Clone, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct ClientCert {
    /// Stable id, assigned on first save.
    pub id: String,
    /// Host this identity is presented to (exact, or a leading-dot/`*.` suffix).
    pub host: String,
    /// Absolute path to the certificate file on this machine.
    pub path: String,
    #[serde(default)]
    pub format: CertFormat,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase", default)]
pub struct NetworkSettings {
    pub proxy: Option<ProxyConfig>,
    pub client_certs: Vec<ClientCert>,
    /// Extra trusted root CAs (PEM paths), e.g. a corporate TLS-intercepting
    /// proxy's private root. Without trusting it, every HTTPS call fails.
    pub extra_ca_certs: Vec<String>,
    /// Custom DNS server IP to resolve through (e.g. "1.1.1.1"). `None`/empty
    /// uses the OS resolver. Only affects direct (non-proxied) requests.
    #[serde(default)]
    pub dns: Option<String>,
}

// ── On-disk store (keyed by workspace root) ───────────────────────────────────

#[derive(Debug, Default, Serialize, Deserialize)]
struct NetworkStore {
    #[serde(default)]
    workspaces: HashMap<String, NetworkSettings>,
}

fn store_path() -> AppResult<PathBuf> {
    let dir = dirs::config_dir()
        .ok_or_else(|| AppError::Io("could not resolve config directory".into()))?;
    Ok(dir.join("Relay").join("network.json"))
}

fn load_store() -> NetworkStore {
    store_path()
        .ok()
        .and_then(|p| fs::read_to_string(p).ok())
        .and_then(|s| serde_json::from_str(&s).ok())
        .unwrap_or_default()
}

fn save_store(store: &NetworkStore) -> AppResult<()> {
    let path = store_path()?;
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent)?;
    }
    fs::write(&path, serde_json::to_string_pretty(store)?)?;
    Ok(())
}

/// Stable per-workspace key (the absolute root path).
pub fn root_key(root: &Path) -> String {
    root.to_string_lossy().to_string()
}

/// This workspace's settings (default when unset).
pub fn load(root: &Path) -> NetworkSettings {
    load_store().workspaces.remove(&root_key(root)).unwrap_or_default()
}

/// Persist this workspace's settings, leaving other workspaces untouched.
pub fn save(root: &Path, settings: &NetworkSettings) -> AppResult<()> {
    let mut store = load_store();
    store.workspaces.insert(root_key(root), settings.clone());
    save_store(&store)
}

// ── Proxy password (keychain) ─────────────────────────────────────────────────

fn proxy_pw_entry(root: &Path) -> AppResult<keyring::Entry> {
    let account = format!("network\u{001f}{}\u{001f}proxy-password", root_key(root));
    keyring::Entry::new(SERVICE, &account).map_err(|e| AppError::Io(format!("keychain: {e}")))
}

pub fn proxy_password(root: &Path) -> Option<String> {
    proxy_pw_entry(root).ok()?.get_password().ok()
}

pub fn set_proxy_password(root: &Path, value: &str) -> AppResult<()> {
    proxy_pw_entry(root)?
        .set_password(value)
        .map_err(|e| AppError::Io(format!("keychain set: {e}")))
}

pub fn delete_proxy_password(root: &Path) -> AppResult<()> {
    match proxy_pw_entry(root)?.delete_credential() {
        Ok(()) | Err(keyring::Error::NoEntry) => Ok(()),
        Err(e) => Err(AppError::Io(format!("keychain delete: {e}"))),
    }
}

// ── Resolved context handed to the HTTP engine ────────────────────────────────

/// A proxy with its secret already resolved (keychain reads happen once, off the
/// per-request hot path).
#[derive(Debug, Clone)]
pub struct ResolvedProxy {
    pub url: String,
    pub no_proxy: Vec<String>,
    pub username: Option<String>,
    pub password: Option<String>,
}

#[derive(Debug, Clone)]
pub struct ResolvedCert {
    pub host: String,
    pub path: String,
    pub format: CertFormat,
}

/// Everything `http::engine::build_client` needs to apply proxy + mTLS + CA
/// trust for one workspace. Empty (the default) means "no network settings",
/// which is the behavior for callers without a workspace context.
#[derive(Debug, Clone, Default)]
pub struct NetworkContext {
    pub proxy: Option<ResolvedProxy>,
    pub certs: Vec<ResolvedCert>,
    pub extra_ca_certs: Vec<String>,
    /// A custom DNS server to resolve through, if the pin parsed to a valid IP.
    pub dns: Option<std::net::IpAddr>,
}

/// Load this workspace's settings and resolve its secrets into a send-ready
/// context. Cheap enough to build once per send/run.
pub fn context_for(root: &Path) -> NetworkContext {
    let settings = load(root);
    let proxy = settings.proxy.map(|p| ResolvedProxy {
        // Only fetch the password when a username is set (basic proxy auth).
        password: p.username.as_ref().and_then(|_| proxy_password(root)),
        url: p.url,
        no_proxy: p.no_proxy,
        username: p.username,
    });
    NetworkContext {
        proxy,
        certs: settings
            .client_certs
            .into_iter()
            .map(|c| ResolvedCert { host: c.host, path: c.path, format: c.format })
            .collect(),
        extra_ca_certs: settings.extra_ca_certs,
        // A malformed pin is ignored (falls back to the system resolver).
        dns: settings.dns.and_then(|s| s.trim().parse().ok()),
    }
}

/// Does a request `host` match a client-cert `pattern`? Exact match, or a
/// leading-dot / `*.` pattern matches the host and any subdomain
/// (`.example.com` and `*.example.com` both match `api.example.com` and
/// `example.com`).
pub fn host_matches(pattern: &str, host: &str) -> bool {
    let pattern = pattern.trim().to_ascii_lowercase();
    let host = host.trim().to_ascii_lowercase();
    if pattern.is_empty() {
        return false;
    }
    if let Some(suffix) = pattern.strip_prefix("*.").or_else(|| pattern.strip_prefix('.')) {
        return host == suffix || host.ends_with(&format!(".{suffix}"));
    }
    pattern == host
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn host_matching_exact_and_wildcard() {
        assert!(host_matches("api.example.com", "api.example.com"));
        assert!(!host_matches("api.example.com", "www.example.com"));

        // Leading-dot and *. both cover the apex and any subdomain.
        for pat in ["*.example.com", ".example.com"] {
            assert!(host_matches(pat, "example.com"), "{pat} apex");
            assert!(host_matches(pat, "api.example.com"), "{pat} sub");
            assert!(host_matches(pat, "a.b.example.com"), "{pat} deep");
            assert!(!host_matches(pat, "example.com.evil.com"), "{pat} suffix trap");
            assert!(!host_matches(pat, "notexample.com"), "{pat} non-boundary");
        }
    }

    #[test]
    fn host_matching_is_case_insensitive_and_ignores_blank() {
        assert!(host_matches("API.Example.com", "api.example.COM"));
        assert!(!host_matches("", "api.example.com"));
        assert!(!host_matches("   ", "api.example.com"));
    }

    #[test]
    fn settings_round_trip_through_json() {
        let settings = NetworkSettings {
            proxy: Some(ProxyConfig {
                url: "http://proxy.corp:8080".into(),
                no_proxy: vec!["localhost".into(), ".internal".into()],
                username: Some("me".into()),
            }),
            client_certs: vec![ClientCert {
                id: "c1".into(),
                host: "*.bank.example".into(),
                path: "/certs/bank.pem".into(),
                format: CertFormat::Pem,
            }],
            extra_ca_certs: vec!["/certs/corp-root.pem".into()],
            dns: Some("1.1.1.1".into()),
        };
        let mut store = NetworkStore::default();
        store.workspaces.insert("/ws".into(), settings.clone());
        let json = serde_json::to_string(&store).unwrap();
        let back: NetworkStore = serde_json::from_str(&json).unwrap();
        let got = &back.workspaces["/ws"];
        assert_eq!(got.proxy.as_ref().unwrap().url, settings.proxy.unwrap().url);
        assert_eq!(got.client_certs[0].host, "*.bank.example");
        assert_eq!(got.extra_ca_certs, vec!["/certs/corp-root.pem".to_string()]);
        assert_eq!(got.dns.as_deref(), Some("1.1.1.1"));
    }

    #[test]
    fn context_parses_dns_pin_and_ignores_garbage() {
        let good = NetworkSettings { dns: Some("9.9.9.9".into()), ..Default::default() };
        // context_for reads from disk; test the parse rule directly instead.
        assert_eq!(good.dns.as_deref().and_then(|s| s.trim().parse::<std::net::IpAddr>().ok()),
            Some("9.9.9.9".parse().unwrap()));
        assert!("not-an-ip".parse::<std::net::IpAddr>().is_err());
    }
}
