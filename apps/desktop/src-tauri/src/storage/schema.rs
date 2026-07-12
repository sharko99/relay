//! On-disk schema for a Relay workspace.
//!
//! A workspace is a directory. Every request is one human-readable YAML file
//! (`*.relay.yaml`); folders are real directories. Each file carries a
//! `schemaVersion` so we can migrate formats forward without guessing.

use serde::{Deserialize, Serialize};
use specta::Type;

use crate::http::{HttpRequest, RequestBody, RequestOptions};

/// Bump when the on-disk shape changes in a non-backward-compatible way.
pub const SCHEMA_VERSION: u32 = 1;

/// `relay.workspace.yaml` at the workspace root.
#[derive(Debug, Clone, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct WorkspaceManifest {
    pub schema_version: u32,
    pub name: String,
}

impl WorkspaceManifest {
    pub fn new(name: impl Into<String>) -> Self {
        WorkspaceManifest {
            schema_version: SCHEMA_VERSION,
            name: name.into(),
        }
    }
}

/// A single persisted request (`<name>.relay.yaml`).
#[derive(Debug, Clone, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct RequestNode {
    pub schema_version: u32,
    pub id: String,
    pub name: String,
    pub request: HttpRequest,
}

impl RequestNode {
    /// A fresh GET request — what "new request" creates before the user types.
    pub fn new(name: impl Into<String>) -> Self {
        RequestNode {
            schema_version: SCHEMA_VERSION,
            id: uuid::Uuid::new_v4().to_string(),
            name: name.into(),
            request: HttpRequest {
                method: "GET".to_string(),
                url: String::new(),
                headers: Vec::new(),
                query: Vec::new(),
                body: RequestBody::None,
                options: RequestOptions::default(),
                auth: crate::http::RequestAuth::None,
            },
        }
    }
}

/// A node in the sidebar tree. Carries just enough to render — the full request
/// body is loaded lazily when a request is opened.
#[derive(Debug, Clone, Serialize, Deserialize, Type)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum TreeNode {
    Folder {
        id: String,
        name: String,
        /// Absolute path to the directory.
        path: String,
        children: Vec<TreeNode>,
    },
    Request {
        id: String,
        name: String,
        /// Absolute path to the `.relay.yaml` file.
        path: String,
        method: String,
    },
}

/// The loaded workspace handed to the frontend.
#[derive(Debug, Clone, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct Workspace {
    pub name: String,
    /// Absolute path to the workspace root directory.
    pub root: String,
    pub tree: Vec<TreeNode>,
}
