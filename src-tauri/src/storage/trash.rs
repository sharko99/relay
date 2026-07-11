//! Recoverable deletion: move a workspace path to the OS trash rather than
//! removing it outright, so an accidental delete can be undone from the file
//! manager. Vaults are the deliberate exception — they purge keychain secrets
//! and stay permanent (with a confirmation in the UI).
//!
//! Under `cfg(test)` this deletes permanently instead, so the suite stays
//! hermetic and never litters the developer's real Trash with temp fixtures.

use std::path::Path;

use crate::error::AppResult;

/// Move a file or directory to the OS trash (recoverable via the file manager).
#[cfg(not(test))]
pub fn delete(path: &Path) -> AppResult<()> {
    trash::delete(path).map_err(|e| crate::error::AppError::Io(e.to_string()))
}

/// Test build: delete permanently so fixtures never reach the real Trash.
#[cfg(test)]
pub fn delete(path: &Path) -> AppResult<()> {
    if path.is_dir() {
        std::fs::remove_dir_all(path)?;
    } else {
        std::fs::remove_file(path)?;
    }
    Ok(())
}
