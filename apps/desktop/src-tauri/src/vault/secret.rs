//! Secret storage backed by the OS keychain (macOS Keychain via `keyring`).
//! Secret values are keyed by (vault id, key, variant) and never touch disk.

use crate::error::{AppError, AppResult};

const SERVICE: &str = "digital.maison.relay";

fn account(vault_id: &str, key: &str, variant: &str) -> String {
    // Unit separator avoids collisions if names contain slashes.
    format!("{vault_id}\u{001f}{key}\u{001f}{variant}")
}

fn entry(vault_id: &str, key: &str, variant: &str) -> AppResult<keyring::Entry> {
    keyring::Entry::new(SERVICE, &account(vault_id, key, variant))
        .map_err(|e| AppError::Io(format!("keychain: {e}")))
}

pub fn get(vault_id: &str, key: &str, variant: &str) -> Option<String> {
    entry(vault_id, key, variant).ok()?.get_password().ok()
}

pub fn set(vault_id: &str, key: &str, variant: &str, value: &str) -> AppResult<()> {
    entry(vault_id, key, variant)?
        .set_password(value)
        .map_err(|e| AppError::Io(format!("keychain set: {e}")))
}

pub fn delete(vault_id: &str, key: &str, variant: &str) -> AppResult<()> {
    match entry(vault_id, key, variant)?.delete_credential() {
        Ok(()) | Err(keyring::Error::NoEntry) => Ok(()),
        Err(e) => Err(AppError::Io(format!("keychain delete: {e}"))),
    }
}
