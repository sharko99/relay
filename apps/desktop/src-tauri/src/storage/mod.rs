//! Local-first workspace storage: a directory of human-readable, git-diffable
//! YAML files. No database for the workspace itself — just files on disk.

pub mod config;
pub mod named;
pub mod network;
pub mod order;
pub mod schema;
pub mod trash;
pub mod workspace;
pub mod yaml;

pub use schema::{RequestNode, Workspace};
