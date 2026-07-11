//! MCP wire types and persisted server configuration.
//!
//! Schemas (tool input schemas, tool-call arguments, results) are carried as
//! JSON strings rather than typed structs — they are server-defined and
//! arbitrary, so the frontend parses them on demand. This keeps the typed IPC
//! contract clean and free of an `any` escape hatch.

use serde::{Deserialize, Serialize};
use specta::Type;

use crate::http::types::KeyValue;

/// The MCP protocol revision Relay advertises during initialize.
pub const PROTOCOL_VERSION: &str = "2025-06-18";

/// A persisted MCP server definition (stdio transport for v0.2).
#[derive(Debug, Clone, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct McpServerConfig {
    pub id: String,
    pub name: String,
    pub command: String,
    #[serde(default)]
    pub args: Vec<String>,
    /// Extra environment variables for the spawned server.
    #[serde(default)]
    pub env: Vec<KeyValue>,
}

/// Returned after a successful connect/initialize handshake.
#[derive(Debug, Clone, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct McpServerInfo {
    pub name: String,
    pub version: String,
    pub protocol_version: String,
    pub has_tools: bool,
    pub has_resources: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct McpTool {
    pub name: String,
    pub description: Option<String>,
    /// The tool's JSON Schema for arguments, as a raw JSON string.
    pub input_schema_json: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct McpResource {
    pub uri: String,
    pub name: String,
    pub description: Option<String>,
    pub mime_type: Option<String>,
}

/// A single content block from a tool result. Non-text blocks (images, etc.)
/// carry their kind but no text; the UI can note them.
#[derive(Debug, Clone, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct McpContent {
    pub content_type: String,
    pub text: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct McpToolResult {
    pub content: Vec<McpContent>,
    pub is_error: bool,
}
