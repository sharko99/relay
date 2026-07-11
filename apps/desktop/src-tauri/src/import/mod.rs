//! Importers for foreign workspace formats. Each importer writes ordinary
//! workspace files through `storage::workspace`, so imported content behaves
//! exactly like hand-made content (naming, ordering, watching, history).

use serde::Serialize;
use specta::Type;

pub mod bruno;
pub mod openapi;
pub mod postman;

/// What an import did — the toast copy is built from this.
#[derive(Debug, Clone, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct ImportReport {
    pub requests: u32,
    pub folders: u32,
    /// Settled name of the vault created alongside the import, if any.
    pub vault: Option<String>,
    pub warnings: Vec<String>,
}
