//! App-level configuration — the first persisted state that lives *outside* any
//! workspace. Remembers which workspace roots the user has opened
//! (most-recently-first) and which to reopen on launch. Stored as JSON at
//! `<config-dir>/Relay/config.json` (mirroring how the workspace root is derived
//! from the home dir). Best-effort throughout: a missing or corrupt file reads
//! as default, and a failed write never blocks the app.

use std::fs;
use std::path::{Path, PathBuf};

use serde::{Deserialize, Serialize};

use crate::error::{AppError, AppResult};

/// How many recent workspaces to remember.
const MAX_RECENT: usize = 10;

/// Persisted app configuration (workspace history + last opened).
#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(default)]
pub struct AppConfig {
    /// Absolute workspace roots, most-recently-opened first.
    pub recent: Vec<String>,
    /// The workspace to reopen on launch, if any.
    pub last: Option<String>,
    /// UI language tag ("en", "fr"). None until the user picks one (or the
    /// frontend persists its system-locale detection on first run).
    pub language: Option<String>,
}

/// `<config-dir>/Relay/config.json`.
fn config_path() -> AppResult<PathBuf> {
    let dir = dirs::config_dir()
        .ok_or_else(|| AppError::Io("could not resolve config directory".into()))?;
    Ok(dir.join("Relay").join("config.json"))
}

/// Read the app config, treating a missing or unreadable file as empty.
pub fn load() -> AppConfig {
    config_path()
        .ok()
        .and_then(|p| fs::read_to_string(p).ok())
        .and_then(|s| serde_json::from_str(&s).ok())
        .unwrap_or_default()
}

/// Persist the app config (best-effort; creates the parent dir).
pub fn save(config: &AppConfig) -> AppResult<()> {
    let path = config_path()?;
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent)?;
    }
    fs::write(&path, serde_json::to_string_pretty(config)?)?;
    Ok(())
}

/// Record that `root` was just opened: promote it to `last` and the front of
/// `recent` (deduped, capped). Persists and returns the updated config.
pub fn record_open(root: &Path) -> AppConfig {
    let mut config = load();
    promote(&mut config, path_key(root));
    let _ = save(&config);
    config
}

/// Drop `root` from the recent list; clears `last` when it pointed there.
/// Persists and returns the updated config.
pub fn forget(root: &Path) -> AppConfig {
    let mut config = load();
    remove(&mut config, &path_key(root));
    let _ = save(&config);
    config
}

fn path_key(root: &Path) -> String {
    root.to_string_lossy().to_string()
}

/// Move `key` to the front of `recent` (deduped, capped) and make it `last`.
fn promote(config: &mut AppConfig, key: String) {
    config.recent.retain(|p| p != &key);
    config.recent.insert(0, key.clone());
    config.recent.truncate(MAX_RECENT);
    config.last = Some(key);
}

/// Remove `key` from `recent`, clearing `last` if it referenced it.
fn remove(config: &mut AppConfig, key: &str) {
    config.recent.retain(|p| p != key);
    if config.last.as_deref() == Some(key) {
        config.last = None;
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn promote_dedupes_and_orders_most_recent_first() {
        let mut c = AppConfig::default();
        promote(&mut c, "/a".into());
        promote(&mut c, "/b".into());
        promote(&mut c, "/a".into()); // re-opening /a moves it back to the front
        assert_eq!(c.recent, vec!["/a", "/b"]);
        assert_eq!(c.last.as_deref(), Some("/a"));
    }

    #[test]
    fn promote_caps_the_recent_list() {
        let mut c = AppConfig::default();
        for i in 0..(MAX_RECENT + 5) {
            promote(&mut c, format!("/ws/{i}"));
        }
        assert_eq!(c.recent.len(), MAX_RECENT);
        // The most recent push sits at the front; the oldest fell off the end.
        assert_eq!(c.recent[0], format!("/ws/{}", MAX_RECENT + 4));
        assert!(!c.recent.contains(&"/ws/0".to_string()));
    }

    #[test]
    fn forget_removes_entry_and_clears_last_when_current() {
        let mut c = AppConfig::default();
        promote(&mut c, "/a".into());
        promote(&mut c, "/b".into()); // last = /b
        remove(&mut c, "/b");
        assert_eq!(c.recent, vec!["/a"]);
        assert_eq!(c.last, None);

        // Forgetting a non-current entry leaves `last` untouched.
        promote(&mut c, "/c".into()); // last = /c
        remove(&mut c, "/a");
        assert_eq!(c.recent, vec!["/c"]);
        assert_eq!(c.last.as_deref(), Some("/c"));
    }
}
