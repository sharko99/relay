//! Vault persistence: one YAML file per vault under `<workspace>/vaults/`.

use std::collections::HashMap;
use std::fs;
use std::path::{Path, PathBuf};

use super::schema::{Cell, CellKind, Vault, VaultKey};
use super::{resolve, secret};
use crate::error::AppResult;
use crate::storage::named::NamedDoc;
use crate::storage::workspace::unique_slot;
use crate::storage::yaml::{note_self_write, read_yaml, write_yaml};

const VAULTS_DIR: &str = "vaults";
const VAULT_EXT: &str = ".vault.yaml";

impl NamedDoc for Vault {
    const EXT: &'static str = VAULT_EXT;
    const KIND: &'static str = "Vault";
    fn doc_name(&self) -> &str {
        &self.name
    }
    fn set_doc_name(&mut self, name: String) {
        self.name = name;
    }
    fn new_named(name: &str) -> Self {
        Vault::new(name)
    }
}

fn vaults_dir(root: &Path) -> PathBuf {
    root.join(VAULTS_DIR)
}

/// Create the vaults dir and seed a starter vault on first run.
pub fn ensure(root: &Path) -> AppResult<()> {
    let dir = vaults_dir(root);
    fs::create_dir_all(&dir)?;
    if fs::read_dir(&dir)?.next().is_none() {
        let mut vault = Vault::new("Main");
        let dev = vault.variants[0].id.clone();
        let prod = vault.variants[1].id.clone();
        vault.keys.push(VaultKey {
            key: "baseUrl".to_string(),
            secret: false,
            cells: vec![
                Cell { variant: dev, kind: CellKind::Value { value: "http://localhost:3000".into() } },
                Cell { variant: prod, kind: CellKind::Value { value: "https://api.example.com".into() } },
            ],
        });
        let (path, _) = unique_slot(&dir, &vault.name, VAULT_EXT, "Vault", None);
        write_yaml(&path, &vault)?;
    }
    Ok(())
}

pub fn list(root: &Path) -> AppResult<Vec<(PathBuf, Vault)>> {
    let dir = vaults_dir(root);
    let mut out = Vec::new();
    let entries = match fs::read_dir(&dir) {
        Ok(e) => e,
        Err(_) => return Ok(out),
    };
    for entry in entries.flatten() {
        let path = entry.path();
        if path.to_string_lossy().ends_with(VAULT_EXT) {
            if let Ok(vault) = read_yaml::<Vault>(&path) {
                out.push((path, vault));
            }
        }
    }
    out.sort_by(|a, b| a.1.name.to_lowercase().cmp(&b.1.name.to_lowercase()));
    Ok(out)
}

pub fn read(path: &Path) -> AppResult<Vault> {
    read_yaml(path)
}

/// Save a vault. The file follows the vault's visible name (same contract as
/// routines — see routine::store::save); the settled vault and its possibly
/// new path come back to the caller.
pub fn save(path: &Path, vault: &Vault) -> AppResult<(Vault, PathBuf)> {
    crate::storage::named::save_named(path, vault)
}

pub fn create(root: &Path, name: &str) -> AppResult<(Vault, PathBuf)> {
    crate::storage::named::create_named(&vaults_dir(root), name)
}

/// Delete a vault file and purge any of its secrets from the keychain.
pub fn delete(path: &Path) -> AppResult<()> {
    if let Ok(vault) = read_yaml::<Vault>(path) {
        for key in vault.keys.iter().filter(|k| k.secret) {
            for variant in &vault.variants {
                let _ = secret::delete(&vault.id, &key.key, &variant.id);
            }
        }
    }
    note_self_write(path);
    fs::remove_file(path)?;
    Ok(())
}

/// Resolve a (vault file, variant) into a flat var map using the real keychain.
pub fn resolve_env(path: &Path, variant_id: &str) -> AppResult<HashMap<String, String>> {
    let vault = read(path)?;
    let mut vars = resolve::resolve(&vault, variant_id, &|v, k, var| secret::get(v, k, var));
    // The OAuth token key is virtual — it has no `keys` row, so `resolve` never
    // fetched it. Read the stored token blob from the keychain directly (a
    // manual plaintext row, if any, is the fallback) and expose its access
    // token. Per-variant: a variant with no token stays unresolved by design.
    if let Some(config) = &vault.oauth {
        let stored =
            secret::get(&vault.id, &config.token_key, variant_id).or_else(|| vars.remove(&config.token_key));
        if let Some(stored) = stored {
            vars.insert(config.token_key.clone(), crate::oauth::access_from_secret(stored));
        }
    }
    Ok(vars)
}

/// Resolved values for display: secret values are masked, never exposed.
/// Returns `(key, value, is_secret)`; `value` is `None` when nothing resolves.
pub fn preview(path: &Path, variant_id: &str) -> AppResult<Vec<(String, Option<String>, bool)>> {
    let vault = read(path)?;
    let mut out = Vec::with_capacity(vault.keys.len());
    for key in &vault.keys {
        if key.secret {
            let present =
                resolve::resolve_one(&vault, key, variant_id, &|v, k, var| {
                    secret::get(v, k, var).map(|_| String::new())
                });
            out.push((key.key.clone(), present.map(|_| "••••••".to_string()), true));
        } else {
            let value = resolve::resolve_one(&vault, key, variant_id, &|_, _, _| None);
            out.push((key.key.clone(), value, false));
        }
    }
    Ok(out)
}

/// Convert a secret key to a plaintext key: every `Secret` cell is rewritten
/// with its stored value inlined (fetched via `get`), and the key is marked
/// non-secret. `Inherit`/unset cells are left untouched — inheritance works the
/// same for plaintext. The value moves keychain → disk here, Rust-side; the
/// returned vault is already plaintext, so the frontend only ever sees the
/// post-conversion plain value (never a live secret), keeping invariant #8
/// intact. The caller persists the vault and purges the keychain copies. A
/// deliberate, user-confirmed action — the counterpart to making a key secret.
pub fn demote_secret(
    mut vault: Vault,
    key_name: &str,
    get: &dyn Fn(&str, &str, &str) -> Option<String>,
) -> Vault {
    let vault_id = vault.id.clone();
    if let Some(key) = vault.keys.iter_mut().find(|k| k.key == key_name && k.secret) {
        for cell in &mut key.cells {
            if matches!(cell.kind, CellKind::Secret) {
                let value = get(&vault_id, key_name, &cell.variant).unwrap_or_default();
                cell.kind = CellKind::Value { value };
            }
        }
        key.secret = false;
    }
    vault
}

#[cfg(test)]
mod tests {
    use super::*;

    fn temp() -> PathBuf {
        let p = std::env::temp_dir().join(format!("relay-vault-{}", uuid::Uuid::new_v4()));
        fs::create_dir_all(&p).unwrap();
        p
    }

    #[test]
    fn ensure_seeds_one_vault() {
        let root = temp();
        ensure(&root).unwrap();
        let vaults = list(&root).unwrap();
        assert_eq!(vaults.len(), 1);
        assert_eq!(vaults[0].1.name, "Main");
        assert_eq!(vaults[0].1.keys.len(), 1);
        fs::remove_dir_all(&root).unwrap();
    }

    #[test]
    fn create_and_delete() {
        let root = temp();
        let (vault, path) = create(&root, "Secrets").unwrap();
        assert!(path.exists());
        assert_eq!(vault.variants.len(), 2);
        delete(&path).unwrap();
        assert!(!path.exists());
        fs::remove_dir_all(&root).unwrap();
    }

    #[test]
    fn demote_secret_inlines_stored_values() {
        let mut vault = Vault::new("Env");
        let dev = vault.variants[0].id.clone();
        let prod = vault.variants[1].id.clone();
        vault.keys.push(VaultKey {
            key: "apiKey".into(),
            secret: true,
            cells: vec![
                Cell { variant: dev.clone(), kind: CellKind::Secret },
                Cell { variant: prod.clone(), kind: CellKind::Inherit { from: dev.clone() } },
            ],
        });

        let stored: HashMap<String, String> = [(dev.clone(), "dev-token".to_string())].into();
        let demoted = demote_secret(vault, "apiKey", &|_, _, var| stored.get(var).cloned());

        let key = &demoted.keys[0];
        assert!(!key.secret);
        // The secret cell is now a plaintext value pulled from the keychain.
        assert!(matches!(&key.cell(&dev).unwrap().kind, CellKind::Value { value } if value == "dev-token"));
        // Inherit cells survive the conversion untouched.
        assert!(matches!(key.cell(&prod).unwrap().kind, CellKind::Inherit { .. }));
    }

    #[test]
    fn demote_secret_ignores_non_secret_keys() {
        let mut vault = Vault::new("Env");
        let dev = vault.variants[0].id.clone();
        vault.keys.push(VaultKey {
            key: "baseUrl".into(),
            secret: false,
            cells: vec![Cell { variant: dev.clone(), kind: CellKind::Value { value: "x".into() } }],
        });
        let demoted = demote_secret(vault, "baseUrl", &|_, _, _| Some("leaked".into()));
        // A plaintext key is left exactly as-is (the getter is never consulted).
        assert!(matches!(&demoted.keys[0].cell(&dev).unwrap().kind, CellKind::Value { value } if value == "x"));
    }
}
