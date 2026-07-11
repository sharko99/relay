//! Shared "the file follows the name" persistence for the workspace's named
//! YAML documents (routines, vaults). The files-first contract — a document's
//! file tracks its visible name, a diverging name renames the file (case-only
//! included), and a sibling collision suffixes the file and the name together —
//! lives here once so routines and vaults can never drift apart.

use std::fs;
use std::path::{Path, PathBuf};

use crate::error::AppResult;
use crate::storage::workspace::unique_slot;
use crate::storage::yaml::{note_self_write, write_yaml};

/// A YAML document whose on-disk file name tracks its visible name.
pub trait NamedDoc: Clone + serde::Serialize {
    /// File extension, e.g. `.routine.yaml`.
    const EXT: &'static str;
    /// Fallback label when the name is blank, e.g. `Routine`.
    const KIND: &'static str;
    /// The document's visible name.
    fn doc_name(&self) -> &str;
    /// Adopt a settled name (used to take on a collision-suffixed name).
    fn set_doc_name(&mut self, name: String);
    /// Construct a fresh document with the given (already settled) name.
    fn new_named(name: &str) -> Self;
}

/// Save a named document. The file follows its visible name; returns the
/// settled document (its name possibly suffixed) and its (possibly new) path.
pub fn save_named<T: NamedDoc>(path: &Path, doc: &T) -> AppResult<(T, PathBuf)> {
    let parent = path.parent().unwrap_or(path);
    let (dest, display) = unique_slot(parent, doc.doc_name(), T::EXT, T::KIND, Some(path));
    if dest != path && path.exists() {
        fs::rename(path, &dest)?;
        note_self_write(path); // dest is covered by the write_yaml below
    }
    let mut doc = doc.clone();
    doc.set_doc_name(display);
    write_yaml(&dest, &doc)?;
    Ok((doc, dest))
}

/// Create a fresh named document in `dir`, its file following the settled name.
pub fn create_named<T: NamedDoc>(dir: &Path, name: &str) -> AppResult<(T, PathBuf)> {
    let (path, display) = unique_slot(dir, name, T::EXT, T::KIND, None);
    let doc = T::new_named(&display);
    write_yaml(&path, &doc)?;
    Ok((doc, path))
}
