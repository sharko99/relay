//! MCP (Model Context Protocol) client. Connects to servers over stdio, keeps
//! the connections alive in Tauri-managed state, and exposes tools/resources to
//! the rest of the app. Config persistence lives in [`store`].

pub mod client;
pub mod protocol;
pub mod serve;
pub mod store;

use std::collections::HashMap;
use std::sync::Arc;

use serde_json::Value;
use tokio::sync::Mutex;

use client::McpConnection;
use protocol::{McpResource, McpServerConfig, McpServerInfo, McpTool, McpToolResult};

use crate::error::{AppError, AppResult};

/// Live MCP connections, keyed by server id. Managed by Tauri (`.manage`).
#[derive(Default)]
pub struct McpState {
    conns: Mutex<HashMap<String, Arc<Mutex<McpConnection>>>>,
}

impl McpState {
    pub async fn connect(&self, config: &McpServerConfig) -> AppResult<McpServerInfo> {
        let (conn, info) = McpConnection::connect(config).await?;
        self.conns
            .lock()
            .await
            .insert(config.id.clone(), Arc::new(Mutex::new(conn)));
        Ok(info)
    }

    /// Dropping the connection triggers `kill_on_drop`, terminating the server.
    pub async fn disconnect(&self, id: &str) {
        self.conns.lock().await.remove(id);
    }

    pub async fn is_connected(&self, id: &str) -> bool {
        self.conns.lock().await.contains_key(id)
    }

    async fn conn(&self, id: &str) -> AppResult<Arc<Mutex<McpConnection>>> {
        self.conns
            .lock()
            .await
            .get(id)
            .cloned()
            .ok_or_else(|| AppError::Mcp(format!("server `{id}` is not connected")))
    }

    pub async fn list_tools(&self, id: &str) -> AppResult<Vec<McpTool>> {
        self.conn(id).await?.lock().await.list_tools().await
    }

    pub async fn call_tool(&self, id: &str, name: &str, args: Value) -> AppResult<McpToolResult> {
        self.conn(id).await?.lock().await.call_tool(name, args).await
    }

    pub async fn list_resources(&self, id: &str) -> AppResult<Vec<McpResource>> {
        self.conn(id).await?.lock().await.list_resources().await
    }
}
