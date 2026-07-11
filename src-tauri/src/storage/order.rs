//! Per-directory `.order.yaml` sidecar — the shared manual-ordering primitive
//! for the workspace's file trees (requests and routines). It lists entry file
//! names; listed entries sort first in list order, unlisted ones fall back to
//! the tree's default (folders-first, alphabetical). Best-effort and lazy: an
//! order file is created only once a directory is manually reordered, so
//! untouched directories stay implicitly alphabetical.

use std::path::Path;

use crate::error::AppResult;
use crate::storage::yaml::{read_yaml, write_yaml};

pub const ORDER_FILE: &str = ".order.yaml";

/// Read a directory's manual order (entry file names), or empty when absent.
pub fn read_order(dir: &Path) -> Vec<String> {
    read_yaml(&dir.join(ORDER_FILE)).unwrap_or_default()
}

/// Overwrite a directory's `.order.yaml` with the given file-name list.
pub fn set_order(dir: &Path, names: &[String]) -> AppResult<()> {
    write_yaml(&dir.join(ORDER_FILE), &names.to_vec())
}

/// Mutate `dir`'s order list in place, writing back only when a list exists
/// and actually changed. Best-effort: ordering must never fail an operation.
pub fn update_order(dir: &Path, mutate: impl FnOnce(&mut Vec<String>)) {
    let mut names = read_order(dir);
    if names.is_empty() {
        return;
    }
    let before = names.clone();
    mutate(&mut names);
    if names != before {
        let _ = set_order(dir, &names);
    }
}

/// The final path component (file name) as an owned string.
pub fn file_name_of(path: &Path) -> Option<String> {
    path.file_name().and_then(|n| n.to_str()).map(String::from)
}

/// Sort `entries` by a directory's `.order.yaml`: listed entries first in list
/// order, the rest keeping their existing (caller-supplied) relative order.
/// `file_name` extracts an entry's on-disk file name. No-op when unordered.
pub fn apply_order<T>(dir: &Path, entries: &mut [T], file_name: impl Fn(&T) -> String) {
    let order = read_order(dir);
    if order.is_empty() {
        return;
    }
    entries.sort_by_key(|e| {
        let file = file_name(e);
        order.iter().position(|o| *o == file).unwrap_or(usize::MAX)
    });
}
