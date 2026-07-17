//! Persistence for MCP configuration: one `mcp.relay.yaml` at the workspace
//! root, holding both the client-side server list and the `serve` section for
//! Relay's own MCP server.

use std::path::Path;

use serde::{Deserialize, Serialize};

use super::protocol::{McpServeConfig, McpServerConfig};
use crate::error::AppResult;
use crate::storage::yaml::{read_yaml, write_yaml};

const FILE: &str = "mcp.relay.yaml";
const SCHEMA_VERSION: u32 = 1;

#[derive(Debug, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct McpFile {
    schema_version: u32,
    #[serde(default)]
    servers: Vec<McpServerConfig>,
    #[serde(default)]
    serve: McpServeConfig,
}

fn read_file(root: &Path) -> AppResult<McpFile> {
    let path = root.join(FILE);
    if !path.exists() {
        return Ok(McpFile {
            schema_version: SCHEMA_VERSION,
            ..McpFile::default()
        });
    }
    read_yaml::<McpFile>(&path)
}

fn write_file(root: &Path, mut file: McpFile) -> AppResult<()> {
    file.schema_version = SCHEMA_VERSION;
    write_yaml(&root.join(FILE), &file)
}

pub fn list(root: &Path) -> AppResult<Vec<McpServerConfig>> {
    Ok(read_file(root)?.servers)
}

pub fn save(root: &Path, servers: &[McpServerConfig]) -> AppResult<()> {
    let mut file = read_file(root)?;
    file.servers = servers.to_vec();
    write_file(root, file)
}

pub fn serve_config(root: &Path) -> AppResult<McpServeConfig> {
    Ok(read_file(root)?.serve)
}

pub fn set_serve_config(root: &Path, config: &McpServeConfig) -> AppResult<()> {
    let mut file = read_file(root)?;
    file.serve = config.clone();
    write_file(root, file)
}
