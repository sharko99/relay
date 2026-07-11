//! Filesystem watcher: notifies the frontend when a workspace file is changed
//! from outside the app (e.g. edited in VS Code), so the open editor and the
//! sidebar can refresh. The app's own writes are ignored via the self-write
//! registry in [`crate::storage::yaml`], so autosaves don't bounce back as
//! "external" edits.

use std::path::{Path, PathBuf};
use std::sync::Mutex;

use notify::{EventKind, RecommendedWatcher, RecursiveMode, Watcher};
use serde::{Deserialize, Serialize};
use specta::Type;
use tauri::AppHandle;
use tauri_specta::Event;

use crate::error::{AppError, AppResult};
use crate::storage::yaml;

/// Emitted when a workspace document changes on disk from outside the app. The
/// frontend reloads the open request/routine when `path` matches, and refreshes
/// the sidebar for any structural change.
#[derive(Debug, Clone, Serialize, Deserialize, Type, Event)]
#[serde(rename_all = "camelCase")]
pub struct WorkspaceFileChanged {
    /// Absolute path of the file that changed.
    pub path: String,
}

/// Holds the live OS watcher (dropping it stops watching) alongside the root it
/// covers. Managed by Tauri; `load_workspace` runs on every reload, so we keep
/// the root to avoid tearing the watcher down and back up needlessly.
#[derive(Default)]
pub struct WatcherState(pub Mutex<Option<(PathBuf, RecommendedWatcher)>>);

/// Start watching `root` recursively, emitting [`WorkspaceFileChanged`] for
/// external edits to workspace documents. A no-op when already watching `root`.
pub fn start(app: &AppHandle, state: &WatcherState, root: &Path) -> AppResult<()> {
    let mut guard = state.0.lock().unwrap();
    if guard.as_ref().is_some_and(|(watched, _)| watched == root) {
        return Ok(());
    }

    let handle = app.clone();
    let mut watcher = notify::recommended_watcher(move |res: notify::Result<notify::Event>| {
        let Ok(event) = res else { return };
        // Only content mutations matter — access/metadata events are noise.
        if !matches!(
            event.kind,
            EventKind::Create(_) | EventKind::Modify(_) | EventKind::Remove(_)
        ) {
            return;
        }
        for path in event.paths {
            if !is_workspace_doc(&path) || yaml::was_self_written(&path) {
                continue;
            }
            let _ = WorkspaceFileChanged {
                path: path.to_string_lossy().into_owned(),
            }
            .emit(&handle);
        }
    })
    .map_err(|e| AppError::Io(format!("file watcher: {e}")))?;

    watcher
        .watch(root, RecursiveMode::Recursive)
        .map_err(|e| AppError::Io(format!("file watcher: {e}")))?;

    // Dropping the previous watcher here stops the old workspace's watch.
    *guard = Some((root.to_path_buf(), watcher));
    Ok(())
}

/// A path the frontend cares about: a request/routine/vault/order file, but not
/// the internal `.relay/` state directory (the history DB churns on every send).
fn is_workspace_doc(path: &Path) -> bool {
    if path.components().any(|c| c.as_os_str() == ".relay") {
        return false;
    }
    let Some(name) = path.file_name().and_then(|n| n.to_str()) else {
        return false;
    };
    name.ends_with(".relay.yaml")
        || name.ends_with(".routine.yaml")
        || name.ends_with(".vault.yaml")
        || name == ".order.yaml"
        || name == "relay.workspace.yaml"
}
