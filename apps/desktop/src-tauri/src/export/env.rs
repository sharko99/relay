//! Vault → .env export: one variant's literal cells as `KEY=value` lines.
//! The Rust twin of the vault editor's developer mode (`envText.ts`) — the
//! two must agree on what a .env holds: literals of the chosen variant only,
//! secrets never (their values don't exist outside the keychain).

use std::path::Path;

use crate::error::AppResult;
use crate::vault::schema::{CellKind, Vault};
use crate::vault::store as vault_store;

pub fn env_text(vault: &Vault, variant_id: &str) -> String {
    vault
        .keys
        .iter()
        .filter(|k| !k.secret)
        .filter_map(|k| {
            k.cells
                .iter()
                .find(|c| c.variant == variant_id)
                .and_then(|c| match &c.kind {
                    CellKind::Value { value } => Some(format!("{}={}", k.key, value)),
                    _ => None,
                })
        })
        .collect::<Vec<_>>()
        .join("\n")
}

pub fn export(vault_path: &Path, variant_id: &str, dest: &Path) -> AppResult<()> {
    let vault = vault_store::read(vault_path)?;
    let mut text = env_text(&vault, variant_id);
    if !text.is_empty() {
        text.push('\n');
    }
    std::fs::write(dest, text)?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::vault::schema::{Cell, VaultKey};

    #[test]
    fn emits_literals_of_the_variant_and_never_secrets() {
        let mut vault = Vault::new("Main");
        let dev = vault.variants[0].id.clone();
        let prod = vault.variants[1].id.clone();
        vault.keys = vec![
            VaultKey {
                key: "API_URL".into(),
                secret: false,
                cells: vec![
                    Cell { variant: dev.clone(), kind: CellKind::Value { value: "http://localhost".into() } },
                    Cell { variant: prod.clone(), kind: CellKind::Value { value: "https://api".into() } },
                ],
            },
            VaultKey { key: "TOKEN".into(), secret: true, cells: vec![] },
            VaultKey {
                key: "REGION".into(),
                secret: false,
                cells: vec![Cell { variant: prod, kind: CellKind::Inherit { from: dev.clone() } }],
            },
        ];
        assert_eq!(env_text(&vault, &dev), "API_URL=http://localhost");
        assert_eq!(env_text(&vault, &vault.variants[1].id), "API_URL=https://api");
    }
}
