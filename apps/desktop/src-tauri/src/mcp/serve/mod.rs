//! Relay's own MCP server: agents (Claude Code, Claude Desktop, …) connect to
//! `http://127.0.0.1:<port>/mcp` and drive the open workspace through tools —
//! browsing, sending and creating requests, running routines. `{{reference}}`
//! resolution happens in the core at send time, so vault values (especially
//! secrets) never appear in tool results.
//!
//! Transport is MCP streamable HTTP, hand-rolled over a tokio `TcpListener`
//! like the rest of Relay's protocol code (stdio MCP client, smee webhooks):
//! each client message is one `POST /mcp`, answered with `application/json`
//! (or `202` for notifications). The listener binds loopback only, and when a
//! browser sends an `Origin` header it must be a local one (DNS-rebinding
//! hardening, per the MCP spec). Sessions are not used — every tool call is
//! self-contained.

pub mod tools;

use std::path::PathBuf;
use std::sync::{Arc, Mutex};

use serde_json::{json, Value};
use tokio::io::{AsyncBufReadExt, AsyncReadExt, AsyncWriteExt, BufReader};
use tokio::net::tcp::OwnedReadHalf;
use tokio::net::{TcpListener, TcpStream};
use tokio::sync::{watch, RwLock};

use super::protocol::PROTOCOL_VERSION;
use crate::error::{AppError, AppResult};
use crate::undo::UndoState;

/// Revisions this server can answer `initialize` with. They only differ in
/// features Relay doesn't use, so the client's requested revision is echoed
/// when known and ours is offered otherwise.
const KNOWN_VERSIONS: &[&str] = &["2025-06-18", "2025-03-26", "2024-11-05"];

/// Tool arguments are small; anything bigger than this is not a client.
const MAX_BODY: usize = 1_000_000;

/// The (vault, variant) tool calls resolve against unless a call overrides it
/// — kept in sync with the environment selected in the app's title bar.
#[derive(Debug, Clone)]
pub struct ActiveEnv {
    pub vault_path: PathBuf,
    pub variant: String,
}

/// Everything a connection needs to answer tool calls.
pub struct Shared {
    pub root: PathBuf,
    pub env: RwLock<Option<ActiveEnv>>,
}

/// Access to the app's undo journal, so agent-driven mutations land on the
/// same ⌘Z stack as the user's own. Production hands connections the Tauri
/// `AppHandle` (the journal is managed state); tests hold a journal directly.
pub enum UndoHook {
    App(tauri::AppHandle),
    /// Tests drive a journal directly, without a Tauri app.
    #[cfg(test)]
    Direct(Arc<UndoState>),
}

impl UndoHook {
    pub(crate) fn with<T>(&self, f: impl FnOnce(&UndoState) -> T) -> T {
        match self {
            UndoHook::App(app) => f(&tauri::Manager::state::<UndoState>(app)),
            #[cfg(test)]
            UndoHook::Direct(state) => f(state),
        }
    }
}

struct Running {
    port: u16,
    shared: Arc<Shared>,
    stop: watch::Sender<bool>,
}

/// The MCP server in flight, if any. Managed by Tauri (`.manage`).
#[derive(Default)]
pub struct ServeState {
    running: Mutex<Option<Running>>,
    /// Serializes `start` calls — the dev frontend double-bootstraps (React
    /// StrictMode), and two concurrent starts must not race for the port.
    starting: tokio::sync::Mutex<()>,
}

impl ServeState {
    /// Bind `127.0.0.1:<port>` and start serving `root`. A server already
    /// serving the same root and port is kept (its environment re-pointed);
    /// any other is stopped first (workspace switches re-point the server).
    /// Returns the bound port.
    pub async fn start(
        &self,
        root: PathBuf,
        port: u16,
        env: Option<ActiveEnv>,
        undo: UndoHook,
    ) -> AppResult<u16> {
        let _guard = self.starting.lock().await;
        let same_target = self.running.lock().unwrap().as_ref().and_then(|r| {
            (r.shared.root == root && r.port == port).then(|| r.shared.clone())
        });
        if let Some(shared) = same_target {
            *shared.env.write().await = env;
            return Ok(port);
        }
        self.stop();
        // The stopped loop's listener closes asynchronously; give the port a
        // moment to free up before giving up on it.
        let listener = bind_with_grace(port).await?;
        let port = listener.local_addr().map(|a| a.port()).unwrap_or(port);
        let shared = Arc::new(Shared {
            root,
            env: RwLock::new(env),
        });
        let (stop_tx, stop_rx) = watch::channel(false);
        tauri::async_runtime::spawn(accept_loop(listener, shared.clone(), Arc::new(undo), stop_rx));
        *self.running.lock().unwrap() = Some(Running {
            port,
            shared,
            stop: stop_tx,
        });
        Ok(port)
    }

    pub fn stop(&self) {
        if let Some(running) = self.running.lock().unwrap().take() {
            let _ = running.stop.send(true);
        }
    }

    /// The bound port when running.
    pub fn port(&self) -> Option<u16> {
        self.running.lock().unwrap().as_ref().map(|r| r.port)
    }

    /// Re-point running tool calls at the app's newly selected environment.
    pub async fn set_env(&self, env: Option<ActiveEnv>) {
        let shared = self.running.lock().unwrap().as_ref().map(|r| r.shared.clone());
        if let Some(shared) = shared {
            *shared.env.write().await = env;
        }
    }
}

async fn bind_with_grace(port: u16) -> AppResult<TcpListener> {
    for _ in 0..20 {
        match TcpListener::bind(("127.0.0.1", port)).await {
            Ok(listener) => return Ok(listener),
            Err(e) if e.kind() == std::io::ErrorKind::AddrInUse => {
                tokio::time::sleep(std::time::Duration::from_millis(25)).await;
            }
            Err(e) => return Err(AppError::Mcp(format!("could not bind 127.0.0.1:{port}: {e}"))),
        }
    }
    Err(AppError::Mcp(format!(
        "could not bind 127.0.0.1:{port}: address already in use"
    )))
}

pub(crate) async fn accept_loop(
    listener: TcpListener,
    shared: Arc<Shared>,
    undo: Arc<UndoHook>,
    stop: watch::Receiver<bool>,
) {
    let mut stop_accept = stop.clone();
    loop {
        tokio::select! {
            _ = stop_accept.changed() => break,
            accepted = listener.accept() => {
                let Ok((stream, _)) = accepted else { continue };
                tokio::spawn(handle_conn(stream, shared.clone(), undo.clone(), stop.clone()));
            }
        }
    }
}

async fn handle_conn(
    stream: TcpStream,
    shared: Arc<Shared>,
    undo: Arc<UndoHook>,
    mut stop: watch::Receiver<bool>,
) {
    let (read, mut write) = stream.into_split();
    let mut reader = BufReader::new(read);
    loop {
        let request = tokio::select! {
            _ = stop.changed() => break,
            request = read_http_request(&mut reader) => request,
        };
        let Some(request) = request else { break };
        let (response, keep_alive) = respond(&shared, &undo, &request).await;
        if write.write_all(&response).await.is_err() || !keep_alive {
            break;
        }
    }
}

struct HttpReq {
    method: String,
    target: String,
    /// Names lowercased on read.
    headers: Vec<(String, String)>,
    body: Vec<u8>,
}

impl HttpReq {
    fn header(&self, name: &str) -> Option<&str> {
        self.headers
            .iter()
            .find(|(n, _)| n == name)
            .map(|(_, v)| v.as_str())
    }
}

/// Read one HTTP/1.1 request. `None` on EOF, malformed input, or an oversized
/// body — the connection is simply dropped.
async fn read_http_request(reader: &mut BufReader<OwnedReadHalf>) -> Option<HttpReq> {
    let mut line = String::new();
    if reader.read_line(&mut line).await.ok()? == 0 {
        return None;
    }
    let mut parts = line.split_whitespace();
    let method = parts.next()?.to_string();
    let target = parts.next()?.to_string();

    let mut headers = Vec::new();
    loop {
        let mut header = String::new();
        if reader.read_line(&mut header).await.ok()? == 0 {
            return None;
        }
        let header = header.trim_end();
        if header.is_empty() {
            break;
        }
        if let Some((name, value)) = header.split_once(':') {
            headers.push((name.trim().to_ascii_lowercase(), value.trim().to_string()));
        }
    }

    let length: usize = headers
        .iter()
        .find(|(n, _)| n == "content-length")
        .and_then(|(_, v)| v.parse().ok())
        .unwrap_or(0);
    if length > MAX_BODY {
        return None;
    }
    let mut body = vec![0u8; length];
    reader.read_exact(&mut body).await.ok()?;
    Some(HttpReq {
        method,
        target,
        headers,
        body,
    })
}

async fn respond(shared: &Shared, undo: &UndoHook, request: &HttpReq) -> (Vec<u8>, bool) {
    let keep_alive = !request
        .header("connection")
        .is_some_and(|c| c.eq_ignore_ascii_case("close"));

    // Non-browser clients send no Origin; a browser's must be local.
    if let Some(origin) = request.header("origin") {
        if !origin_is_local(origin) {
            return (
                http_response(403, "Forbidden", "text/plain", b"forbidden origin", &[]),
                false,
            );
        }
    }

    let path = request.target.split('?').next().unwrap_or("");
    match (request.method.as_str(), path) {
        ("POST", "/mcp") => {
            let Ok(message) = serde_json::from_slice::<Value>(&request.body) else {
                let error = json!({
                    "jsonrpc": "2.0", "id": null,
                    "error": { "code": -32700, "message": "parse error" }
                });
                return (json_response(400, "Bad Request", &error), keep_alive);
            };
            match handle_message(shared, undo, message).await {
                Some(reply) => (json_response(200, "OK", &reply), keep_alive),
                None => (http_response(202, "Accepted", "text/plain", b"", &[]), keep_alive),
            }
        }
        (_, "/mcp") => (
            http_response(405, "Method Not Allowed", "text/plain", b"POST only", &[("allow", "POST")]),
            keep_alive,
        ),
        _ => (
            http_response(404, "Not Found", "text/plain", b"not found", &[]),
            keep_alive,
        ),
    }
}

fn origin_is_local(origin: &str) -> bool {
    let host = origin
        .strip_prefix("http://")
        .or_else(|| origin.strip_prefix("https://"))
        .unwrap_or("");
    let host = host.split('/').next().unwrap_or("");
    let host = host.strip_prefix('[').map_or_else(
        || host.split(':').next().unwrap_or(""),
        |v6| v6.split(']').next().unwrap_or(""),
    );
    matches!(host, "localhost" | "127.0.0.1" | "::1")
}

fn http_response(
    status: u16,
    reason: &str,
    content_type: &str,
    body: &[u8],
    extra: &[(&str, &str)],
) -> Vec<u8> {
    let mut head = format!(
        "HTTP/1.1 {status} {reason}\r\ncontent-type: {content_type}\r\ncontent-length: {}\r\n",
        body.len()
    );
    for (name, value) in extra {
        head.push_str(&format!("{name}: {value}\r\n"));
    }
    head.push_str("\r\n");
    let mut out = head.into_bytes();
    out.extend_from_slice(body);
    out
}

fn json_response(status: u16, reason: &str, value: &Value) -> Vec<u8> {
    http_response(
        status,
        reason,
        "application/json",
        &serde_json::to_vec(value).unwrap_or_default(),
        &[],
    )
}

#[derive(Debug)]
pub(crate) struct RpcError {
    code: i64,
    message: String,
}

impl RpcError {
    pub(crate) fn invalid_params(message: impl Into<String>) -> Self {
        RpcError {
            code: -32602,
            message: message.into(),
        }
    }
}

/// Answer one JSON-RPC message. `None` for notifications and stray responses
/// (nothing to send back).
pub(crate) async fn handle_message(shared: &Shared, undo: &UndoHook, message: Value) -> Option<Value> {
    let method = message.get("method").and_then(Value::as_str)?.to_string();
    let id = match message.get("id") {
        Some(id) if !id.is_null() => id.clone(),
        _ => return None, // a notification
    };
    let params = message.get("params").cloned().unwrap_or_else(|| json!({}));
    Some(match dispatch(shared, undo, &method, params).await {
        Ok(result) => json!({ "jsonrpc": "2.0", "id": id, "result": result }),
        Err(e) => json!({
            "jsonrpc": "2.0", "id": id,
            "error": { "code": e.code, "message": e.message }
        }),
    })
}

async fn dispatch(
    shared: &Shared,
    undo: &UndoHook,
    method: &str,
    params: Value,
) -> Result<Value, RpcError> {
    match method {
        "initialize" => Ok(initialize_result(shared, &params)),
        "ping" => Ok(json!({})),
        "tools/list" => Ok(json!({ "tools": tools::definitions() })),
        "tools/call" => {
            let name = params
                .get("name")
                .and_then(Value::as_str)
                .ok_or_else(|| RpcError::invalid_params("missing tool name"))?;
            let args = params.get("arguments").cloned().unwrap_or_else(|| json!({}));
            tools::call(shared, undo, name, args).await
        }
        "resources/list" => Ok(json!({
            "resources": [{
                "uri": "relay://guide",
                "name": "Relay workspace guide",
                "description": "The on-disk formats of this workspace: requests, routines and every step kind, the {{reference}} grammar, vaults.",
                "mimeType": "text/markdown"
            }]
        })),
        "resources/read" => {
            let uri = params.get("uri").and_then(Value::as_str).unwrap_or("");
            if uri != "relay://guide" {
                return Err(RpcError::invalid_params(format!("unknown resource `{uri}`")));
            }
            Ok(json!({
                "contents": [{
                    "uri": "relay://guide",
                    "mimeType": "text/markdown",
                    "text": crate::storage::workspace::agent_guide()
                }]
            }))
        }
        _ => Err(RpcError {
            code: -32601,
            message: format!("method `{method}` not found"),
        }),
    }
}

fn initialize_result(shared: &Shared, params: &Value) -> Value {
    let requested = params
        .get("protocolVersion")
        .and_then(Value::as_str)
        .unwrap_or(PROTOCOL_VERSION);
    let version = if KNOWN_VERSIONS.contains(&requested) {
        requested
    } else {
        PROTOCOL_VERSION
    };
    json!({
        "protocolVersion": version,
        "capabilities": { "tools": {}, "resources": {} },
        "serverInfo": { "name": "Relay", "version": env!("CARGO_PKG_VERSION") },
        "instructions": format!(
            "Relay is the user's API client; this server exposes their workspace at {}. \
             Requests, routines and vaults reference variables as {{{{key}}}}; references \
             resolve inside Relay at send time, so vault values (secrets included) never \
             appear in tool results. To call an authenticated API, send through these \
             tools instead of asking the user for credentials. The relay://guide resource \
             documents the on-disk file formats.",
            shared.root.display()
        ),
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::storage::workspace;
    use crate::vault::schema::{Cell, CellKind, VaultKey};
    use crate::vault::store as vault_store;

    fn temp_root() -> PathBuf {
        let root = std::env::temp_dir().join(format!("relay-mcp-serve-{}", uuid::Uuid::new_v4()));
        workspace::ensure(&root).unwrap();
        root
    }

    /// One-shot upstream HTTP server; records the request heads it saw.
    fn upstream(hits: usize) -> (u16, Arc<Mutex<Vec<String>>>) {
        use std::io::{Read, Write};
        let listener = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
        let port = listener.local_addr().unwrap().port();
        let seen = Arc::new(Mutex::new(Vec::new()));
        let record = seen.clone();
        std::thread::spawn(move || {
            for _ in 0..hits {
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
                record.lock().unwrap().push(String::from_utf8_lossy(&buf).to_string());
                let body = r#"{"pong":true}"#;
                let resp = format!(
                    "HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{}",
                    body.len(),
                    body
                );
                stream.write_all(resp.as_bytes()).unwrap();
            }
        });
        (port, seen)
    }

    fn rpc(method: &str, params: Value, id: u64) -> Value {
        json!({ "jsonrpc": "2.0", "id": id, "method": method, "params": params })
    }

    /// Full transport-level pass: initialize, list tools, create a request
    /// (journaled), list it back, send through the engine with a vault
    /// reference resolved, and both transport refusals (GET, foreign origin).
    #[test]
    fn serves_tools_over_streamable_http() {
        let root = temp_root();
        let rt = tokio::runtime::Builder::new_current_thread()
            .enable_all()
            .build()
            .unwrap();
        rt.block_on(async {
            let undo = Arc::new(UndoState::default());
            undo.rebind(&root);
            let listener = TcpListener::bind(("127.0.0.1", 0)).await.unwrap();
            let port = listener.local_addr().unwrap().port();
            let shared = Arc::new(Shared {
                root: root.clone(),
                env: RwLock::new(None),
            });
            let (_stop, stop_rx) = watch::channel(false);
            tokio::spawn(accept_loop(
                listener,
                shared,
                Arc::new(UndoHook::Direct(undo.clone())),
                stop_rx,
            ));

            let client = reqwest::Client::new();
            let url = format!("http://127.0.0.1:{port}/mcp");
            let post = |body: Value| client.post(&url).json(&body).send();

            let init: Value = post(rpc(
                "initialize",
                json!({ "protocolVersion": "2025-06-18", "capabilities": {},
                        "clientInfo": { "name": "test", "version": "0" } }),
                1,
            ))
            .await
            .unwrap()
            .json()
            .await
            .unwrap();
            assert_eq!(
                init.pointer("/result/serverInfo/name").and_then(Value::as_str),
                Some("Relay")
            );
            assert_eq!(
                init.pointer("/result/protocolVersion").and_then(Value::as_str),
                Some("2025-06-18")
            );

            let notified = post(json!({ "jsonrpc": "2.0", "method": "notifications/initialized" }))
                .await
                .unwrap();
            assert_eq!(notified.status().as_u16(), 202);

            let tools: Value = post(rpc("tools/list", json!({}), 2)).await.unwrap().json().await.unwrap();
            let names: Vec<&str> = tools
                .pointer("/result/tools")
                .and_then(Value::as_array)
                .unwrap()
                .iter()
                .filter_map(|t| t["name"].as_str())
                .collect();
            for expected in ["list_requests", "send_http", "run_routine", "list_vaults"] {
                assert!(names.contains(&expected), "missing tool {expected}");
            }

            let created: Value = post(rpc(
                "tools/call",
                json!({ "name": "create_request", "arguments": {
                    "name": "Made By Agent", "url": "https://api.example.com/things",
                    "folder": "agent" } }),
                3,
            ))
            .await
            .unwrap()
            .json()
            .await
            .unwrap();
            let text = created
                .pointer("/result/content/0/text")
                .and_then(Value::as_str)
                .unwrap();
            let payload: Value = serde_json::from_str(text).unwrap();
            assert_eq!(payload["name"], "Made By Agent");
            assert!(root.join(payload["path"].as_str().unwrap()).exists());
            assert_eq!(undo.status().undo.as_deref(), Some("new request"));

            let listed: Value = post(rpc(
                "tools/call",
                json!({ "name": "list_requests", "arguments": {} }),
                4,
            ))
            .await
            .unwrap()
            .json()
            .await
            .unwrap();
            let text = listed
                .pointer("/result/content/0/text")
                .and_then(Value::as_str)
                .unwrap();
            assert!(text.contains("Made By Agent"));

            // A vault key referenced as {{who}} resolves inside the engine.
            let (vault, vault_path) = vault_store::create(&root, "Agents").unwrap();
            let mut vault = vault;
            let dev = vault.default_variant().unwrap().id.clone();
            vault.keys.push(VaultKey {
                key: "who".into(),
                secret: false,
                cells: vec![Cell {
                    variant: dev,
                    kind: CellKind::Value { value: "agent-7".into() },
                }],
            });
            vault_store::save(&vault_path, &vault).unwrap();

            let (up_port, seen) = upstream(1);
            let sent: Value = post(rpc(
                "tools/call",
                json!({ "name": "send_http", "arguments": {
                    "url": format!("http://127.0.0.1:{up_port}/ping"),
                    "headers": { "X-Who": "{{who}}" },
                    "vault": "Agents" } }),
                5,
            ))
            .await
            .unwrap()
            .json()
            .await
            .unwrap();
            let text = sent
                .pointer("/result/content/0/text")
                .and_then(Value::as_str)
                .unwrap();
            let payload: Value = serde_json::from_str(text).unwrap();
            assert_eq!(payload["status"], 200, "send failed: {payload}");
            assert!(payload["body"].as_str().unwrap().contains("pong"));
            let heads = seen.lock().unwrap().join("\n").to_lowercase();
            assert!(heads.contains("x-who: agent-7"), "vault key did not resolve:\n{heads}");

            let got = client.get(&url).send().await.unwrap();
            assert_eq!(got.status().as_u16(), 405);

            let forbidden = client
                .post(&url)
                .header("origin", "https://evil.example")
                .json(&rpc("ping", json!({}), 6))
                .send()
                .await
                .unwrap();
            assert_eq!(forbidden.status().as_u16(), 403);
        });
        let _ = std::fs::remove_dir_all(&root);
    }

    #[test]
    fn refuses_paths_outside_the_workspace() {
        let root = temp_root();
        let shared = Shared {
            root: root.clone(),
            env: RwLock::new(None),
        };
        let undo = UndoHook::Direct(Arc::new(UndoState::default()));
        let rt = tokio::runtime::Builder::new_current_thread()
            .enable_all()
            .build()
            .unwrap();
        let result = rt
            .block_on(tools::call(
                &shared,
                &undo,
                "get_request",
                json!({ "path": "../../outside.yaml" }),
            ))
            .unwrap();
        assert_eq!(result["isError"], true);
        let text = result.pointer("/content/0/text").and_then(Value::as_str).unwrap();
        assert!(text.contains("workspace-relative"));
        let _ = std::fs::remove_dir_all(&root);
    }

    #[test]
    fn local_origins_only() {
        assert!(origin_is_local("http://localhost:5173"));
        assert!(origin_is_local("http://127.0.0.1"));
        assert!(origin_is_local("https://localhost"));
        assert!(!origin_is_local("https://evil.example"));
        assert!(!origin_is_local("null"));
        assert!(!origin_is_local("http://localhost.evil.example"));
    }
}
