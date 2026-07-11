//! Webhook listener: receive webhooks from cloud providers through a
//! smee.io-protocol channel and stream them to the frontend as captures.
//!
//! The workspace gets one persistent channel URL (kept in
//! `<workspace>/.relay/webhook.yaml`, regenerable from the UI). While armed,
//! a background task holds a Server-Sent-Events connection to the channel and
//! emits a [`WebhookCapture`] event per delivered request. The transport is a
//! plain SSE client — no open ports, works behind NAT — and the host is
//! honored on regenerate, so a hand-edited self-hosted smee server sticks.
//!
//! Captures persist in the workspace's history DB (`.relay/history.db`,
//! capped to the newest 500) — recorded here, in the listener task, so a
//! delivery survives even when the frontend is busy. "Save as request"
//! writes an ordinary request file through the existing workspace commands.

use std::path::{Path, PathBuf};
use std::sync::Mutex;
use std::time::Duration;

use serde::{Deserialize, Serialize};
use specta::Type;
use tauri::AppHandle;
use tauri_specta::Event;

use crate::error::{AppError, AppResult};
use crate::http::types::KeyValue;

/// Default channel host. Public service: anyone holding a channel URL can read
/// its events, so the UI labels the URL accordingly and offers regeneration.
const DEFAULT_HOST: &str = "https://smee.io";

/// Delay between reconnect attempts while armed (SSE connections drop
/// routinely; a listener is expected to ride through that).
const RETRY_DELAY: Duration = Duration::from_secs(3);

// ── Channel persistence ─────────────────────────────────────────────────────

/// On-disk shape of `<workspace>/.relay/webhook.yaml`. Hand-editing `channel`
/// to a self-hosted smee-compatible server is supported.
#[derive(Debug, Default, Serialize, Deserialize)]
struct WebhookConfig {
    #[serde(default)]
    channel: String,
}

fn config_path(root: &Path) -> PathBuf {
    root.join(".relay").join("webhook.yaml")
}

fn load_config(root: &Path) -> Option<WebhookConfig> {
    let text = std::fs::read_to_string(config_path(root)).ok()?;
    serde_yaml::from_str(&text).ok()
}

fn save_config(root: &Path, config: &WebhookConfig) -> AppResult<()> {
    let path = config_path(root);
    if let Some(parent) = path.parent() {
        std::fs::create_dir_all(parent)?;
    }
    let text = serde_yaml::to_string(config).map_err(|e| AppError::Io(e.to_string()))?;
    std::fs::write(path, text)?;
    Ok(())
}

/// The workspace's channel URL, minting (and persisting) one on first use.
pub fn channel_url(root: &Path) -> AppResult<String> {
    if let Some(config) = load_config(root) {
        let channel = config.channel.trim();
        if !channel.is_empty() {
            return Ok(channel.to_string());
        }
    }
    regenerate_channel(root)
}

/// Mint a fresh channel URL (e.g. the old one leaked or collects spam),
/// keeping the host of the current channel so self-hosted servers stick.
pub fn regenerate_channel(root: &Path) -> AppResult<String> {
    let host = load_config(root)
        .map(|c| c.channel)
        .as_deref()
        .and_then(channel_host)
        .unwrap_or_else(|| DEFAULT_HOST.to_string());
    let channel = format!("{host}/{}", uuid::Uuid::new_v4().simple());
    save_config(root, &WebhookConfig { channel: channel.clone() })?;
    Ok(channel)
}

/// Everything before the channel id — `https://smee.io/AbC123` → `https://smee.io`.
fn channel_host(url: &str) -> Option<String> {
    let url = url.trim().trim_end_matches('/');
    let (host, id) = url.rsplit_once('/')?;
    // Reject degenerate splits like `https:/` (empty id or a scheme-only host).
    if id.is_empty() || !host.contains("://") || host.ends_with("://") {
        return None;
    }
    Some(host.to_string())
}

// ── Events to the frontend ──────────────────────────────────────────────────

/// One delivered webhook, as forwarded by the smee channel. smee only relays
/// POSTs to the channel root, so there's no method/path to carry.
#[derive(Debug, Clone, Serialize, Deserialize, Type, Event)]
#[serde(rename_all = "camelCase")]
pub struct WebhookCapture {
    pub id: String,
    /// Milliseconds since epoch — the channel's receive time when it reports
    /// one, else ours.
    pub timestamp: f64,
    pub headers: Vec<KeyValue>,
    pub query: Vec<KeyValue>,
    /// Raw body text; JSON bodies arrive pre-parsed from smee and are
    /// re-serialized pretty-printed.
    pub body: Option<String>,
    pub content_type: Option<String>,
}

#[derive(Debug, Clone, Copy, PartialEq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub enum WebhookConnState {
    Idle,
    Connecting,
    Listening,
    Error,
}

/// Connection lifecycle for the listener UI (armed pulse, retry notices).
#[derive(Debug, Clone, Serialize, Deserialize, Type, Event)]
#[serde(rename_all = "camelCase")]
pub struct WebhookStatus {
    pub state: WebhookConnState,
    pub message: Option<String>,
}

fn emit_status(app: &AppHandle, state: WebhookConnState, message: Option<String>) {
    let _ = WebhookStatus { state, message }.emit(app);
}

// ── Listener lifecycle ──────────────────────────────────────────────────────

/// Cancel handle for the armed listener (one per app, like [`crate::ipc::RunControl`]).
#[derive(Default)]
pub struct WebhookState(pub Mutex<Option<tokio::sync::watch::Sender<bool>>>);

/// Arm the listener on `url`, replacing any previous session. `root` is the
/// workspace whose history DB receives the captures.
pub fn arm(app: &AppHandle, state: &WebhookState, root: PathBuf, url: String) {
    let (tx, rx) = tokio::sync::watch::channel(false);
    if let Some(prev) = state.0.lock().unwrap().replace(tx) {
        let _ = prev.send(true);
    }
    let handle = app.clone();
    tauri::async_runtime::spawn(async move {
        listen_loop(handle, root, url, rx).await;
    });
}

/// Stop the armed listener, if any. The task notices the cancel signal at its
/// next await point and emits the final `idle` status itself.
pub fn disarm(state: &WebhookState) {
    if let Some(tx) = state.0.lock().unwrap().take() {
        let _ = tx.send(true);
    }
}

enum StreamEnd {
    Cancelled,
    Ended,
}

/// Hold the SSE connection while armed, reconnecting on drops with a small
/// delay. Exits (emitting `idle`) only on cancel or an unbuildable client.
async fn listen_loop(
    app: AppHandle,
    root: PathBuf,
    url: String,
    mut cancel: tokio::sync::watch::Receiver<bool>,
) {
    // No total timeout: the SSE response body streams forever by design.
    let client = reqwest::Client::builder()
        .connect_timeout(Duration::from_secs(10))
        .user_agent(concat!("Relay/", env!("CARGO_PKG_VERSION")))
        .build();
    let client = match client {
        Ok(client) => client,
        Err(e) => {
            emit_status(&app, WebhookConnState::Error, Some(e.to_string()));
            emit_status(&app, WebhookConnState::Idle, None);
            return;
        }
    };

    loop {
        emit_status(&app, WebhookConnState::Connecting, None);
        match connect_and_stream(&app, &client, &root, &url, &mut cancel).await {
            Ok(StreamEnd::Cancelled) => break,
            Ok(StreamEnd::Ended) => {}
            Err(e) => emit_status(&app, WebhookConnState::Error, Some(e.to_string())),
        }
        tokio::select! {
            _ = cancel.changed() => break,
            _ = tokio::time::sleep(RETRY_DELAY) => {}
        }
    }
    emit_status(&app, WebhookConnState::Idle, None);
}

/// One SSE connection: emit `listening` once the stream is open, then a
/// capture per delivered event until the stream ends or the cancel fires.
async fn connect_and_stream(
    app: &AppHandle,
    client: &reqwest::Client,
    root: &Path,
    url: &str,
    cancel: &mut tokio::sync::watch::Receiver<bool>,
) -> AppResult<StreamEnd> {
    let request = client.get(url).header("Accept", "text/event-stream").send();
    let response = tokio::select! {
        _ = cancel.changed() => return Ok(StreamEnd::Cancelled),
        r = request => r?.error_for_status().map_err(AppError::from)?,
    };
    emit_status(app, WebhookConnState::Listening, None);

    let mut response = response;
    let mut parser = SseParser::default();
    loop {
        let chunk = tokio::select! {
            _ = cancel.changed() => return Ok(StreamEnd::Cancelled),
            c = response.chunk() => c?,
        };
        let Some(bytes) = chunk else {
            return Ok(StreamEnd::Ended);
        };
        for event in parser.push(&bytes) {
            // Default "message" events carry deliveries; `ready`/`ping` are
            // channel chatter.
            if event.name == "message" {
                if let Some(capture) = capture_from_smee(&event.data) {
                    // Best-effort persistence before the emit, so a delivery
                    // survives a busy or closed frontend.
                    let _ = crate::history::record_webhook_capture(root, &capture);
                    let _ = capture.emit(app);
                }
            }
        }
    }
}

// ── SSE parsing ─────────────────────────────────────────────────────────────

#[derive(Debug, PartialEq)]
struct SseEvent {
    name: String,
    data: String,
}

/// Incremental Server-Sent-Events parser. Byte-buffered so multi-byte UTF-8
/// never splits across chunk boundaries (a continuation byte can't be
/// mistaken for `\n`).
#[derive(Default)]
struct SseParser {
    buf: Vec<u8>,
    name: String,
    data: String,
}

impl SseParser {
    /// Feed a chunk; returns every event completed by it.
    fn push(&mut self, bytes: &[u8]) -> Vec<SseEvent> {
        self.buf.extend_from_slice(bytes);
        let mut out = Vec::new();
        while let Some(pos) = self.buf.iter().position(|&b| b == b'\n') {
            let raw: Vec<u8> = self.buf.drain(..=pos).collect();
            let line = String::from_utf8_lossy(&raw);
            let line = line.trim_end_matches(['\n', '\r']);
            if line.is_empty() {
                if let Some(event) = self.dispatch() {
                    out.push(event);
                }
            } else if let Some(value) = field(line, "data") {
                self.data.push_str(value);
                self.data.push('\n');
            } else if let Some(value) = field(line, "event") {
                self.name = value.to_string();
            }
            // Comments (`:` lines) and `id:`/`retry:` fields are ignored.
        }
        out
    }

    fn dispatch(&mut self) -> Option<SseEvent> {
        let name = std::mem::take(&mut self.name);
        let data = std::mem::take(&mut self.data);
        if data.is_empty() {
            return None;
        }
        Some(SseEvent {
            name: if name.is_empty() { "message".to_string() } else { name },
            data: data.trim_end_matches('\n').to_string(),
        })
    }
}

/// `field("data: x", "data")` → `Some("x")`, per the SSE spec (one optional
/// space after the colon is eaten, further spaces are payload).
fn field<'a>(line: &'a str, name: &str) -> Option<&'a str> {
    let rest = line.strip_prefix(name)?.strip_prefix(':')?;
    Some(rest.strip_prefix(' ').unwrap_or(rest))
}

// ── smee payload → capture ──────────────────────────────────────────────────

/// Decode one smee delivery. The payload is the forwarded request's headers as
/// top-level keys plus `body`, `query` and `timestamp`.
fn capture_from_smee(data: &str) -> Option<WebhookCapture> {
    let value: serde_json::Value = serde_json::from_str(data).ok()?;
    let obj = value.as_object()?;

    let mut headers = Vec::new();
    for (name, value) in obj {
        if matches!(name.as_str(), "body" | "query" | "timestamp") {
            continue;
        }
        let value = match value {
            serde_json::Value::String(s) => s.clone(),
            serde_json::Value::Number(n) => n.to_string(),
            serde_json::Value::Bool(b) => b.to_string(),
            // Arrays/objects at the top level aren't headers.
            _ => continue,
        };
        headers.push(KeyValue { name: name.clone(), value, enabled: true });
    }

    let content_type = headers
        .iter()
        .find(|h| h.name.eq_ignore_ascii_case("content-type"))
        .map(|h| h.value.clone());

    let query = obj
        .get("query")
        .and_then(|q| q.as_object())
        .map(|q| {
            q.iter()
                .map(|(name, value)| KeyValue {
                    name: name.clone(),
                    value: match value {
                        serde_json::Value::String(s) => s.clone(),
                        other => other.to_string(),
                    },
                    enabled: true,
                })
                .collect()
        })
        .unwrap_or_default();

    let body = match obj.get("body") {
        None | Some(serde_json::Value::Null) => None,
        Some(serde_json::Value::String(s)) if s.is_empty() => None,
        Some(serde_json::Value::String(s)) => Some(s.clone()),
        Some(other) => serde_json::to_string_pretty(other).ok(),
    };

    let timestamp = obj
        .get("timestamp")
        .and_then(serde_json::Value::as_f64)
        .unwrap_or_else(now_ms);

    Some(WebhookCapture {
        id: uuid::Uuid::new_v4().to_string(),
        timestamp,
        headers,
        query,
        body,
        content_type,
    })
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

    // ── SSE parser ──────────────────────────────────────────────────────────

    #[test]
    fn parses_a_simple_event() {
        let mut p = SseParser::default();
        let events = p.push(b"data: hello\n\n");
        assert_eq!(events, vec![SseEvent { name: "message".into(), data: "hello".into() }]);
    }

    #[test]
    fn joins_multi_line_data_and_reads_event_names() {
        let mut p = SseParser::default();
        let events = p.push(b"event: ready\ndata: {\"a\":1,\ndata: \"b\":2}\n\n");
        assert_eq!(
            events,
            vec![SseEvent { name: "ready".into(), data: "{\"a\":1,\n\"b\":2}".into() }]
        );
    }

    #[test]
    fn buffers_across_chunk_boundaries() {
        let mut p = SseParser::default();
        assert!(p.push(b"data: par").is_empty());
        assert!(p.push(b"tial\n").is_empty());
        let events = p.push(b"\n");
        assert_eq!(events[0].data, "partial");
    }

    #[test]
    fn survives_multibyte_utf8_split_across_chunks() {
        let mut p = SseParser::default();
        let payload = "data: caf\u{e9} \u{1f680}\n\n".as_bytes();
        // Split inside the rocket emoji's 4-byte sequence.
        let cut = payload.len() - 4;
        assert!(p.push(&payload[..cut]).is_empty());
        let events = p.push(&payload[cut..]);
        assert_eq!(events[0].data, "caf\u{e9} \u{1f680}");
    }

    #[test]
    fn ignores_comments_and_unknown_fields_and_crlf() {
        let mut p = SseParser::default();
        let events = p.push(b": keepalive\r\nid: 7\r\nretry: 100\r\ndata: x\r\n\r\n");
        assert_eq!(events, vec![SseEvent { name: "message".into(), data: "x".into() }]);
    }

    #[test]
    fn blank_line_without_data_dispatches_nothing() {
        let mut p = SseParser::default();
        assert!(p.push(b"event: ping\n\n\n\n").is_empty());
    }

    // ── smee payload decoding ───────────────────────────────────────────────

    #[test]
    fn decodes_a_smee_delivery() {
        let capture = capture_from_smee(
            r#"{
                "host": "smee.io",
                "user-agent": "GitHub-Hookshot/abc",
                "content-type": "application/json",
                "x-github-event": "push",
                "body": { "action": "opened", "number": 7 },
                "query": { "token": "t1" },
                "timestamp": 1720000000000
            }"#,
        )
        .expect("capture");
        assert_eq!(capture.timestamp, 1_720_000_000_000.0);
        assert_eq!(capture.content_type.as_deref(), Some("application/json"));
        let header = |name: &str| {
            capture
                .headers
                .iter()
                .find(|h| h.name == name)
                .map(|h| h.value.clone())
        };
        assert_eq!(header("x-github-event").as_deref(), Some("push"));
        assert!(header("body").is_none(), "body must not leak into headers");
        assert!(header("query").is_none());
        assert!(header("timestamp").is_none());
        assert_eq!(capture.query.len(), 1);
        assert_eq!(capture.query[0].name, "token");
        let body = capture.body.expect("body");
        assert!(body.contains("\"action\": \"opened\""), "pretty-printed JSON: {body}");
    }

    #[test]
    fn string_and_missing_bodies() {
        let text = capture_from_smee(r#"{"content-type":"text/plain","body":"hi","timestamp":1}"#)
            .expect("capture");
        assert_eq!(text.body.as_deref(), Some("hi"));

        let none = capture_from_smee(r#"{"host":"smee.io","timestamp":1}"#).expect("capture");
        assert!(none.body.is_none());

        let empty = capture_from_smee(r#"{"body":"","timestamp":1}"#).expect("capture");
        assert!(empty.body.is_none());
    }

    #[test]
    fn non_json_payload_is_dropped() {
        assert!(capture_from_smee("not json").is_none());
        assert!(capture_from_smee("[1,2,3]").is_none());
    }

    // ── channel persistence ─────────────────────────────────────────────────

    fn temp_root(tag: &str) -> PathBuf {
        let root = std::env::temp_dir().join(format!("relay-webhook-{tag}-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&root).unwrap();
        root
    }

    #[test]
    fn channel_is_minted_once_and_persists() {
        let root = temp_root("mint");
        let first = channel_url(&root).unwrap();
        assert!(first.starts_with("https://smee.io/"), "{first}");
        assert_eq!(channel_url(&root).unwrap(), first, "stable across reads");
        let _ = std::fs::remove_dir_all(&root);
    }

    #[test]
    fn regenerate_replaces_id_and_keeps_a_custom_host() {
        let root = temp_root("regen");
        save_config(
            &root,
            &WebhookConfig { channel: "https://hooks.example.dev/team/old-id".into() },
        )
        .unwrap();
        let fresh = regenerate_channel(&root).unwrap();
        assert!(fresh.starts_with("https://hooks.example.dev/team/"), "{fresh}");
        assert!(!fresh.ends_with("/old-id"));
        assert_eq!(channel_url(&root).unwrap(), fresh);
        let _ = std::fs::remove_dir_all(&root);
    }

    #[test]
    fn corrupt_or_empty_config_falls_back_to_default_host() {
        let root = temp_root("corrupt");
        std::fs::create_dir_all(root.join(".relay")).unwrap();
        std::fs::write(config_path(&root), ":::not yaml:::").unwrap();
        let url = channel_url(&root).unwrap();
        assert!(url.starts_with("https://smee.io/"), "{url}");
        let _ = std::fs::remove_dir_all(&root);
    }

    #[test]
    fn channel_host_extraction() {
        assert_eq!(channel_host("https://smee.io/AbC123"), Some("https://smee.io".into()));
        assert_eq!(
            channel_host("https://hooks.example.dev/team/id/"),
            Some("https://hooks.example.dev/team".into())
        );
        assert_eq!(channel_host("https://smee.io/"), None);
        assert_eq!(channel_host("nonsense"), None);
        assert_eq!(channel_host(""), None);
    }
}
