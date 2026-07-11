//! A minimal MCP client over the stdio transport: newline-delimited JSON-RPC
//! 2.0 to a spawned server process. Implements just the slice Relay needs —
//! initialize, tools/list, tools/call, resources/list.

use std::process::Stdio;

use serde_json::{json, Value};
use tokio::io::{AsyncBufReadExt, AsyncWriteExt, BufReader};
use tokio::process::{Child, ChildStdin, ChildStdout, Command};

use super::protocol::{
    McpContent, McpResource, McpServerConfig, McpServerInfo, McpTool, McpToolResult,
    PROTOCOL_VERSION,
};
use crate::error::{AppError, AppResult};

pub struct McpConnection {
    _child: Child,
    stdin: ChildStdin,
    reader: BufReader<ChildStdout>,
    next_id: u64,
}

impl McpConnection {
    pub async fn connect(config: &McpServerConfig) -> AppResult<(Self, McpServerInfo)> {
        let mut cmd = Command::new(&config.command);
        cmd.args(&config.args)
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::null())
            .kill_on_drop(true);
        for kv in config.env.iter().filter(|e| e.enabled) {
            cmd.env(&kv.name, &kv.value);
        }

        let mut child = cmd
            .spawn()
            .map_err(|e| AppError::Mcp(format!("spawn `{}`: {e}", config.command)))?;
        let stdin = child.stdin.take().ok_or_else(|| AppError::Mcp("no stdin".into()))?;
        let stdout = child.stdout.take().ok_or_else(|| AppError::Mcp("no stdout".into()))?;

        let mut conn = McpConnection {
            _child: child,
            stdin,
            reader: BufReader::new(stdout),
            next_id: 1,
        };

        let init = conn
            .request(
                "initialize",
                json!({
                    "protocolVersion": PROTOCOL_VERSION,
                    "capabilities": {},
                    "clientInfo": { "name": "Relay", "version": env!("CARGO_PKG_VERSION") }
                }),
            )
            .await?;

        let info = McpServerInfo {
            name: str_at(&init, &["serverInfo", "name"]).unwrap_or("MCP Server").to_string(),
            version: str_at(&init, &["serverInfo", "version"]).unwrap_or("").to_string(),
            protocol_version: str_at(&init, &["protocolVersion"])
                .unwrap_or(PROTOCOL_VERSION)
                .to_string(),
            has_tools: init.pointer("/capabilities/tools").is_some(),
            has_resources: init.pointer("/capabilities/resources").is_some(),
        };

        conn.notify("notifications/initialized", json!({})).await?;
        Ok((conn, info))
    }

    pub async fn list_tools(&mut self) -> AppResult<Vec<McpTool>> {
        let result = self.request("tools/list", json!({})).await?;
        Ok(array(&result, "tools")
            .iter()
            .map(|t| McpTool {
                name: str_at(t, &["name"]).unwrap_or("").to_string(),
                description: str_at(t, &["description"]).map(String::from),
                input_schema_json: t
                    .get("inputSchema")
                    .map(|s| s.to_string())
                    .unwrap_or_else(|| "{}".to_string()),
            })
            .collect())
    }

    pub async fn call_tool(&mut self, name: &str, arguments: Value) -> AppResult<McpToolResult> {
        let result = self
            .request("tools/call", json!({ "name": name, "arguments": arguments }))
            .await?;
        Ok(McpToolResult {
            content: array(&result, "content")
                .iter()
                .map(|c| McpContent {
                    content_type: str_at(c, &["type"]).unwrap_or("text").to_string(),
                    text: str_at(c, &["text"]).map(String::from),
                })
                .collect(),
            is_error: result.get("isError").and_then(|v| v.as_bool()).unwrap_or(false),
        })
    }

    pub async fn list_resources(&mut self) -> AppResult<Vec<McpResource>> {
        let result = self.request("resources/list", json!({})).await?;
        Ok(array(&result, "resources")
            .iter()
            .map(|r| McpResource {
                uri: str_at(r, &["uri"]).unwrap_or("").to_string(),
                name: str_at(r, &["name"]).unwrap_or("").to_string(),
                description: str_at(r, &["description"]).map(String::from),
                mime_type: str_at(r, &["mimeType"]).map(String::from),
            })
            .collect())
    }

    async fn request(&mut self, method: &str, params: Value) -> AppResult<Value> {
        let id = self.next_id;
        self.next_id += 1;
        self.write(&json!({ "jsonrpc": "2.0", "id": id, "method": method, "params": params }))
            .await?;

        loop {
            let mut line = String::new();
            let n = self
                .reader
                .read_line(&mut line)
                .await
                .map_err(|e| AppError::Mcp(e.to_string()))?;
            if n == 0 {
                return Err(AppError::Mcp("server closed the connection".into()));
            }
            let Ok(msg) = serde_json::from_str::<Value>(line.trim()) else {
                continue; // ignore non-JSON noise
            };
            if msg.get("id").and_then(|v| v.as_u64()) != Some(id) {
                continue; // a notification or another response
            }
            if let Some(err) = msg.get("error") {
                let m = str_at(err, &["message"]).unwrap_or("request failed");
                return Err(AppError::Mcp(format!("{method}: {m}")));
            }
            return Ok(msg.get("result").cloned().unwrap_or(Value::Null));
        }
    }

    async fn notify(&mut self, method: &str, params: Value) -> AppResult<()> {
        self.write(&json!({ "jsonrpc": "2.0", "method": method, "params": params })).await
    }

    async fn write(&mut self, msg: &Value) -> AppResult<()> {
        let mut line = serde_json::to_string(msg).map_err(|e| AppError::Mcp(e.to_string()))?;
        line.push('\n');
        self.stdin
            .write_all(line.as_bytes())
            .await
            .map_err(|e| AppError::Mcp(e.to_string()))?;
        self.stdin.flush().await.map_err(|e| AppError::Mcp(e.to_string()))?;
        Ok(())
    }
}

fn str_at<'a>(value: &'a Value, path: &[&str]) -> Option<&'a str> {
    let mut cur = value;
    for key in path {
        cur = cur.get(key)?;
    }
    cur.as_str()
}

fn array<'a>(value: &'a Value, key: &str) -> Vec<&'a Value> {
    value
        .get(key)
        .and_then(|v| v.as_array())
        .map(|a| a.iter().collect())
        .unwrap_or_default()
}

#[cfg(test)]
mod tests {
    use super::*;

    /// Live end-to-end check against the official reference server. Ignored by
    /// default because it spawns `npx @modelcontextprotocol/server-everything`
    /// (needs node + network). Run with: `cargo test -- --ignored mcp`.
    #[test]
    #[ignore = "spawns a real MCP server via npx"]
    fn connect_list_call_everything() {
        let rt = tokio::runtime::Builder::new_current_thread()
            .enable_all()
            .build()
            .unwrap();
        rt.block_on(async {
            let config = McpServerConfig {
                id: "test".into(),
                name: "Everything".into(),
                command: "npx".into(),
                args: vec!["-y".into(), "@modelcontextprotocol/server-everything".into()],
                env: vec![],
            };
            let (mut conn, info) = McpConnection::connect(&config).await.expect("connect");
            assert!(info.has_tools, "server should advertise tools");

            let tools = conn.list_tools().await.expect("list tools");
            assert!(tools.iter().any(|t| t.name == "echo"), "expected an echo tool");

            let result = conn
                .call_tool("echo", serde_json::json!({ "message": "relay-mcp" }))
                .await
                .expect("call echo");
            assert!(!result.is_error);
            assert!(
                result
                    .content
                    .iter()
                    .any(|c| c.text.as_deref().is_some_and(|t| t.contains("relay-mcp"))),
                "echo should return our message"
            );
        });
    }
}

