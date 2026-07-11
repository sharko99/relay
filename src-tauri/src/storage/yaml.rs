//! Shared YAML read/write helpers used across the storage layer.

use std::collections::HashMap;
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::{Mutex, OnceLock};
use std::time::{Duration, Instant};

use crate::error::{AppError, AppResult};

pub fn read_yaml<T: serde::de::DeserializeOwned>(path: &Path) -> AppResult<T> {
    let text = fs::read_to_string(path)?;
    serde_yaml::from_str(&text).map_err(|e| AppError::Io(format!("parse {}: {e}", path.display())))
}

pub fn write_yaml<T: serde::Serialize>(path: &Path, value: &T) -> AppResult<()> {
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent)?;
    }
    let text = serde_yaml::to_string(value)
        .map_err(|e| AppError::Io(format!("serialize {}: {e}", path.display())))?;
    fs::write(path, text)?;
    // Mark this path as self-written so the file watcher ignores the change
    // event our own write is about to produce (otherwise every autosave would
    // bounce back as an "external edit" and reload the editor).
    note_self_write(path);
    Ok(())
}

/// How long after a write the watcher should treat a change to that path as our
/// own. Comfortably covers the lag between `fs::write` and the OS change event.
const SELF_WRITE_WINDOW: Duration = Duration::from_millis(1500);

fn self_writes() -> &'static Mutex<HashMap<PathBuf, Instant>> {
    static REG: OnceLock<Mutex<HashMap<PathBuf, Instant>>> = OnceLock::new();
    REG.get_or_init(|| Mutex::new(HashMap::new()))
}

/// Best-effort canonicalization: OS change events report resolved paths, so we
/// compare on resolved paths too. Falls back to the input when it can't resolve
/// (e.g. the file was removed).
fn canon(path: &Path) -> PathBuf {
    fs::canonicalize(path).unwrap_or_else(|_| path.to_path_buf())
}

/// Record that the app just wrote `path`. Called from every YAML write; also
/// call it directly around non-YAML file operations (renames, deletes) whose
/// change events should not be mistaken for external edits.
pub fn note_self_write(path: &Path) {
    if let Ok(mut map) = self_writes().lock() {
        map.insert(canon(path), Instant::now());
    }
}

/// True if the app wrote `path` within [`SELF_WRITE_WINDOW`]. Prunes stale
/// entries opportunistically so the map can't grow without bound.
pub fn was_self_written(path: &Path) -> bool {
    let Ok(mut map) = self_writes().lock() else {
        return false;
    };
    map.retain(|_, t| t.elapsed() < SELF_WRITE_WINDOW);
    map.contains_key(&canon(path))
}
