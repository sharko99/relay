//! Persistence for MCP server configs: one `mcp.relay.yaml` at the workspace root.

use std::path::Path;

use serde::{Deserialize, Serialize};

use super::protocol::McpServerConfig;
use crate::error::AppResult;
use crate::storage::yaml::{read_yaml, write_yaml};

const FILE: &str = "mcp.relay.yaml";
const SCHEMA_VERSION: u32 = 1;

#[derive(Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct McpFile {
    schema_version: u32,
    servers: Vec<McpServerConfig>,
}

pub fn list(root: &Path) -> AppResult<Vec<McpServerConfig>> {
    let path = root.join(FILE);
    if !path.exists() {
        return Ok(Vec::new());
    }
    Ok(read_yaml::<McpFile>(&path)?.servers)
}

pub fn save(root: &Path, servers: &[McpServerConfig]) -> AppResult<()> {
    write_yaml(
        &root.join(FILE),
        &McpFile {
            schema_version: SCHEMA_VERSION,
            servers: servers.to_vec(),
        },
    )
}
