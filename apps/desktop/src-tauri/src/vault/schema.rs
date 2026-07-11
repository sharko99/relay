//! Vault schema: a named container of keys, where each key holds one cell per
//! variant. Variants are the columns (Development, Production, …); exactly one
//! is marked default and acts as the fallback for unset cells.

use serde::{Deserialize, Serialize};
use specta::Type;

pub const SCHEMA_VERSION: u32 = 1;

#[derive(Debug, Clone, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct Variant {
    pub id: String,
    pub name: String,
    /// The fallback column. Exactly one variant should carry this.
    pub is_default: bool,
}

/// One cell of the matrix: how a key resolves under a single variant.
#[derive(Debug, Clone, Serialize, Deserialize, Type)]
#[serde(tag = "type", rename_all = "camelCase")]
pub enum CellKind {
    /// A literal, plaintext value (non-secret keys).
    Value { value: String },
    /// The value lives in the OS keychain, not on disk (secret keys).
    Secret,
    /// Take this variant's value from another variant.
    Inherit { from: String },
}

#[derive(Debug, Clone, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct Cell {
    /// The variant id this cell belongs to.
    pub variant: String,
    pub kind: CellKind,
}

#[derive(Debug, Clone, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct VaultKey {
    pub key: String,
    /// When true, values live in the keychain and the UI masks them.
    pub secret: bool,
    pub cells: Vec<Cell>,
}

impl VaultKey {
    pub fn cell(&self, variant: &str) -> Option<&Cell> {
        self.cells.iter().find(|c| c.variant == variant)
    }
}

#[derive(Debug, Clone, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct Vault {
    pub schema_version: u32,
    pub id: String,
    pub name: String,
    pub variants: Vec<Variant>,
    pub keys: Vec<VaultKey>,
}

impl Vault {
    pub fn new(name: impl Into<String>) -> Self {
        Vault {
            schema_version: SCHEMA_VERSION,
            id: uuid::Uuid::new_v4().to_string(),
            name: name.into(),
            variants: vec![
                Variant {
                    id: uuid::Uuid::new_v4().to_string(),
                    name: "Development".to_string(),
                    is_default: true,
                },
                Variant {
                    id: uuid::Uuid::new_v4().to_string(),
                    name: "Production".to_string(),
                    is_default: false,
                },
            ],
            keys: Vec::new(),
        }
    }

    pub fn default_variant(&self) -> Option<&Variant> {
        self.variants
            .iter()
            .find(|v| v.is_default)
            .or_else(|| self.variants.first())
    }
}
