//! App-wide undo/redo journal (docs/design/undo.md, CLAUDE.md system #7).
//!
//! Each mutating IPC command wraps its storage call in [`UndoState::record`],
//! which snapshots the watched paths before and after and diffs them into a
//! [`Transaction`] of byte-exact file states. Undo verifies the disk still
//! matches the recorded after-state (files can be edited externally — "Open
//! in VS Code" exists) and then restores the before-state; redo is the same
//! path mirrored. Anything a restore removes goes through the OS trash.

use std::collections::BTreeMap;
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::{Mutex, OnceLock};
use std::time::{Duration, Instant};

use serde::{Deserialize, Serialize};
use specta::Type;

use crate::error::{AppError, AppResult};
use crate::storage::trash;
use crate::storage::yaml::note_self_write;

/// Consecutive same-key transactions inside this window merge into one undo
/// step — a debounced typing burst undoes as a whole, not save by save.
const COALESCE_WINDOW: Duration = Duration::from_secs(5);
const MAX_TRANSACTIONS: usize = 200;
const MAX_JOURNAL_BYTES: usize = 32 * 1024 * 1024;

/// What a path is on disk, captured byte-exactly. Directories are markers —
/// their contents are sibling entries of their own.
#[derive(Debug, Clone, PartialEq)]
enum Entry {
    Absent,
    File(Vec<u8>),
    Dir,
}

impl Entry {
    fn bytes(&self) -> usize {
        match self {
            Entry::File(b) => b.len(),
            _ => 0,
        }
    }
}

/// One path's transition inside a transaction.
#[derive(Debug)]
struct FileOp {
    path: PathBuf,
    before: Entry,
    after: Entry,
}

struct Transaction {
    /// Human copy for toasts and the palette ("rename request").
    label: String,
    /// Same key + inside [`COALESCE_WINDOW`] merges into the stack top.
    coalesce: Option<String>,
    at: Instant,
    /// Path-unique; kept sorted by path for deterministic application.
    ops: Vec<FileOp>,
}

impl Transaction {
    fn bytes(&self) -> usize {
        self.ops
            .iter()
            .map(|op| op.before.bytes() + op.after.bytes())
            .sum()
    }

    /// Merge a newer same-key transaction in: earliest before, latest after,
    /// per path. Ops that ended where they started fall out.
    fn absorb(&mut self, newer: Transaction) {
        for op in newer.ops {
            match self.ops.iter_mut().find(|o| o.path == op.path) {
                Some(existing) => existing.after = op.after,
                None => self.ops.push(op),
            }
        }
        self.ops.retain(|op| op.before != op.after);
        self.ops.sort_by(|a, b| a.path.cmp(&b.path));
        self.at = newer.at;
    }
}

#[derive(Default)]
struct Journal {
    root: Option<PathBuf>,
    undo: Vec<Transaction>,
    redo: Vec<Transaction>,
}

impl Journal {
    fn status(&self) -> UndoStatus {
        UndoStatus {
            undo: self.undo.last().map(|t| t.label.clone()),
            redo: self.redo.last().map(|t| t.label.clone()),
        }
    }
}

/// Paths a recorded operation touched beyond the watched set — destinations
/// only known once the operation ran (settled renames, created files).
pub struct TxPaths {
    extra: Vec<PathBuf>,
}

impl TxPaths {
    /// Include `path` in the after-snapshot of the running transaction.
    pub fn adopt(&mut self, path: &Path) {
        self.extra.push(path.to_path_buf());
    }
}

/// What's available to undo/redo — the stack-top labels, or `None` when a
/// stack is empty. Emitted as an event on every journal change and returned
/// by the `undo_status` command for initial hydration.
#[derive(Debug, Clone, Serialize, Deserialize, Type, tauri_specta::Event)]
#[serde(rename_all = "camelCase")]
pub struct UndoStatus {
    pub undo: Option<String>,
    pub redo: Option<String>,
}

/// A successfully applied undo/redo — the label for the confirmation toast.
#[derive(Debug, Clone, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct UndoApplied {
    pub label: String,
}

/// Which side of a transaction to restore.
#[derive(Clone, Copy, PartialEq)]
enum Direction {
    Undo,
    Redo,
}

impl Direction {
    /// The state the disk must currently match for the apply to be safe.
    fn expected(self, op: &FileOp) -> &Entry {
        match self {
            Direction::Undo => &op.after,
            Direction::Redo => &op.before,
        }
    }

    /// The state the apply restores.
    fn target(self, op: &FileOp) -> &Entry {
        match self {
            Direction::Undo => &op.before,
            Direction::Redo => &op.after,
        }
    }

    fn flip(self) -> Direction {
        match self {
            Direction::Undo => Direction::Redo,
            Direction::Redo => Direction::Undo,
        }
    }
}

/// The workspace's undo journal, managed by Tauri. `notify` (set once at
/// startup) pushes the fresh [`UndoStatus`] to the frontend after every
/// journal change; the core stays Tauri-free so tests can drive it directly.
#[derive(Default)]
pub struct UndoState {
    journal: Mutex<Journal>,
    notify: OnceLock<Box<dyn Fn(UndoStatus) + Send + Sync>>,
}

impl UndoState {
    pub fn set_notifier(&self, notify: impl Fn(UndoStatus) + Send + Sync + 'static) {
        let _ = self.notify.set(Box::new(notify));
    }

    fn notify_status(&self) {
        if let Some(notify) = self.notify.get() {
            notify(self.journal.lock().unwrap().status());
        }
    }

    /// Point the journal at a workspace root, clearing it when the root
    /// actually changed (switching workspaces invalidates every transaction).
    pub fn rebind(&self, root: &Path) {
        {
            let mut j = self.journal.lock().unwrap();
            if j.root.as_deref() == Some(root) {
                return;
            }
            *j = Journal {
                root: Some(root.to_path_buf()),
                ..Journal::default()
            };
        }
        self.notify_status();
    }

    pub fn status(&self) -> UndoStatus {
        self.journal.lock().unwrap().status()
    }

    /// Run `op` and journal every resulting file change under `watch` (plus
    /// paths the closure adopts) as one undoable transaction. An erroring
    /// `op` journals nothing; a no-op diff pushes nothing.
    pub fn record<T>(
        &self,
        label: &str,
        coalesce: Option<String>,
        watch: &[PathBuf],
        op: impl FnOnce(&mut TxPaths) -> AppResult<T>,
    ) -> AppResult<T> {
        let mut before = BTreeMap::new();
        for path in watch {
            capture(path, &mut before);
        }
        let mut paths = TxPaths { extra: Vec::new() };
        let result = op(&mut paths)?;
        let mut after = BTreeMap::new();
        for path in watch.iter().chain(paths.extra.iter()) {
            capture(path, &mut after);
        }
        self.push(Transaction {
            label: label.to_string(),
            coalesce,
            at: Instant::now(),
            ops: diff(before, after),
        });
        Ok(result)
    }

    fn push(&self, tx: Transaction) {
        if tx.ops.is_empty() {
            return; // nothing changed on disk — the redo stack stays valid
        }
        {
            let mut j = self.journal.lock().unwrap();
            j.redo.clear();
            // An oversized transaction (a huge import) is simply not undoable;
            // journaling it would evict the entire rest of the stack.
            if tx.bytes() <= MAX_JOURNAL_BYTES {
                let coalesces = matches!(
                    (&tx.coalesce, j.undo.last()),
                    (Some(key), Some(top))
                        if top.coalesce.as_ref() == Some(key)
                            && top.at.elapsed() < COALESCE_WINDOW
                );
                if coalesces {
                    let top = j.undo.last_mut().expect("checked above");
                    top.absorb(tx);
                    // A burst that ended exactly where it started (typed,
                    // then typed it back) is no longer an undo step.
                    if top.ops.is_empty() {
                        j.undo.pop();
                    }
                } else {
                    j.undo.push(tx);
                }
                while j.undo.len() > MAX_TRANSACTIONS
                    || (j.undo.len() > 1
                        && j.undo.iter().map(Transaction::bytes).sum::<usize>() > MAX_JOURNAL_BYTES)
                {
                    j.undo.remove(0);
                }
            }
        }
        self.notify_status();
    }

    pub fn undo(&self) -> AppResult<UndoApplied> {
        self.apply_top(Direction::Undo)
    }

    pub fn redo(&self) -> AppResult<UndoApplied> {
        self.apply_top(Direction::Redo)
    }

    fn apply_top(&self, direction: Direction) -> AppResult<UndoApplied> {
        let result = {
            let mut j = self.journal.lock().unwrap();
            let (from, verb) = match direction {
                Direction::Undo => (&mut j.undo, "undo"),
                Direction::Redo => (&mut j.redo, "redo"),
            };
            let Some(tx) = from.pop() else {
                return Err(AppError::InvalidRequest(format!("nothing to {verb}")));
            };
            match apply(&tx, direction) {
                Ok(()) => {
                    let label = tx.label.clone();
                    match direction {
                        Direction::Undo => j.redo.push(tx),
                        Direction::Redo => j.undo.push(tx),
                    }
                    Ok(UndoApplied { label })
                }
                // Rolled back cleanly: the disk still matches the transaction,
                // so it stays on its stack for a retry after the user looks.
                Err(ApplyFailure::Broken {
                    error,
                    rolled_back: true,
                }) => {
                    match direction {
                        Direction::Undo => j.undo.push(tx),
                        Direction::Redo => j.redo.push(tx),
                    }
                    Err(error)
                }
                // Conflicts (and torn applies) drop the transaction — it can
                // never apply cleanly again. Older entries verify their own
                // paths, so the rest of the stack stays usable.
                Err(ApplyFailure::Conflict(path)) => Err(AppError::Conflict(format!(
                    "{} changed on disk",
                    path.file_name()
                        .and_then(|n| n.to_str())
                        .unwrap_or("a file")
                ))),
                Err(ApplyFailure::Broken {
                    error,
                    rolled_back: false,
                }) => Err(error),
            }
        };
        self.notify_status();
        result
    }
}

// ── snapshots ───────────────────────────────────────────────────────────────

/// Names never snapshotted: internal state and VCS metadata must not ride
/// along into (or be destroyed by) a restore.
fn skip_name(name: &std::ffi::OsStr) -> bool {
    name == ".relay" || name == ".git"
}

/// Capture `path` (recursively for directories) into `out`.
fn capture(path: &Path, out: &mut BTreeMap<PathBuf, Entry>) {
    match probe(path) {
        Entry::Dir => capture_dir(path, out),
        entry => {
            out.insert(path.to_path_buf(), entry);
        }
    }
}

fn capture_dir(path: &Path, out: &mut BTreeMap<PathBuf, Entry>) {
    out.insert(path.to_path_buf(), Entry::Dir);
    let Ok(entries) = fs::read_dir(path) else {
        return;
    };
    for entry in entries.flatten() {
        if skip_name(&entry.file_name()) {
            continue;
        }
        let child = entry.path();
        if entry.file_type().is_ok_and(|t| t.is_dir()) {
            capture_dir(&child, out);
        } else {
            out.insert(
                child.clone(),
                fs::read(&child).map(Entry::File).unwrap_or(Entry::Absent),
            );
        }
    }
}

/// What `path` is right now, using an exact-case directory-listing probe —
/// on the case-insensitive macOS default filesystem, `Path::exists` says a
/// case-only rename's destination "exists" because it *is* the source.
fn probe(path: &Path) -> Entry {
    let (Some(parent), Some(name)) = (path.parent(), path.file_name()) else {
        return Entry::Absent;
    };
    let Ok(entries) = fs::read_dir(parent) else {
        return Entry::Absent;
    };
    for entry in entries.flatten() {
        if entry.file_name() == name {
            return if entry.file_type().is_ok_and(|t| t.is_dir()) {
                Entry::Dir
            } else {
                fs::read(entry.path())
                    .map(Entry::File)
                    .unwrap_or(Entry::Absent)
            };
        }
    }
    Entry::Absent
}

/// The changed paths between two snapshots. A path seen on only one side is
/// `Absent` on the other (its parent directory vanished or appeared).
fn diff(before: BTreeMap<PathBuf, Entry>, after: BTreeMap<PathBuf, Entry>) -> Vec<FileOp> {
    let mut ops = Vec::new();
    let mut after = after;
    for (path, b) in before {
        let a = after.remove(&path).unwrap_or(Entry::Absent);
        if b != a {
            ops.push(FileOp {
                path,
                before: b,
                after: a,
            });
        }
    }
    for (path, a) in after {
        if a != Entry::Absent {
            ops.push(FileOp {
                path,
                before: Entry::Absent,
                after: a,
            });
        }
    }
    ops.sort_by(|x, y| x.path.cmp(&y.path));
    ops
}

// ── apply ───────────────────────────────────────────────────────────────────

enum ApplyFailure {
    /// The disk no longer matches the recorded state at `path`.
    Conflict(PathBuf),
    /// The restore itself failed mid-way. `rolled_back` says whether the
    /// already-applied ops were successfully reverted.
    Broken { error: AppError, rolled_back: bool },
}

/// Verify, then restore `direction`'s target side of every op. Removals run
/// first (a case-only rename's two paths are one file — writing the old case
/// before removing the new one would destroy both), then writes parents-first.
fn apply(tx: &Transaction, direction: Direction) -> Result<(), ApplyFailure> {
    verify(tx, direction)?;
    match restore(tx, direction) {
        Ok(()) => Ok(()),
        Err(error) => {
            let rolled_back = restore(tx, direction.flip()).is_ok();
            Err(ApplyFailure::Broken { error, rolled_back })
        }
    }
}

fn verify(tx: &Transaction, direction: Direction) -> Result<(), ApplyFailure> {
    for op in &tx.ops {
        if probe(&op.path) != *direction.expected(op) {
            return Err(ApplyFailure::Conflict(op.path.clone()));
        }
    }
    // A directory about to be removed must hold nothing the journal doesn't
    // know — a file added since (externally, or by an unjournaled path) would
    // ride into the trash unseen.
    for op in &tx.ops {
        if *direction.expected(op) == Entry::Dir && *direction.target(op) == Entry::Absent {
            if let Some(foreign) = foreign_child(&op.path, tx) {
                return Err(ApplyFailure::Conflict(foreign));
            }
        }
    }
    Ok(())
}

/// The first path under `dir` that isn't covered by the transaction, if any.
fn foreign_child(dir: &Path, tx: &Transaction) -> Option<PathBuf> {
    let entries = fs::read_dir(dir).ok()?;
    for entry in entries.flatten() {
        let child = entry.path();
        if !tx.ops.iter().any(|op| op.path == child) {
            return Some(child);
        }
        if entry.file_type().is_ok_and(|t| t.is_dir()) {
            if let Some(found) = foreign_child(&child, tx) {
                return Some(found);
            }
        }
    }
    None
}

fn restore(tx: &Transaction, direction: Direction) -> AppResult<()> {
    // Removals, reduced to subtree roots so a folder trashes as one entry.
    let removals: Vec<&Path> = tx
        .ops
        .iter()
        .filter(|op| *direction.target(op) == Entry::Absent)
        .map(|op| op.path.as_path())
        .collect();
    for root in subtree_roots(&removals) {
        if probe(root) != Entry::Absent {
            note_self_write(root);
            trash::delete(root)?;
        }
    }
    // Writes and directories, parents before children.
    let mut writes: Vec<&FileOp> = tx
        .ops
        .iter()
        .filter(|op| *direction.target(op) != Entry::Absent)
        .collect();
    writes.sort_by_key(|op| op.path.components().count());
    for op in writes {
        match direction.target(op) {
            Entry::Dir => fs::create_dir_all(&op.path)?,
            Entry::File(bytes) => {
                if let Some(parent) = op.path.parent() {
                    fs::create_dir_all(parent)?;
                }
                fs::write(&op.path, bytes)?;
            }
            Entry::Absent => unreachable!("filtered above"),
        }
        note_self_write(&op.path);
    }
    Ok(())
}

/// Drop every path that lives under another one in the set.
fn subtree_roots<'a>(paths: &[&'a Path]) -> Vec<&'a Path> {
    paths
        .iter()
        .filter(|p| !paths.iter().any(|q| q != *p && p.starts_with(q)))
        .copied()
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    fn temp() -> PathBuf {
        let p = std::env::temp_dir().join(format!("relay-undo-{}", uuid::Uuid::new_v4()));
        fs::create_dir_all(&p).unwrap();
        p
    }

    fn read(path: &Path) -> String {
        fs::read_to_string(path).unwrap()
    }

    #[test]
    fn edit_round_trips_bytes_exactly() {
        let root = temp();
        let file = root.join("req.relay.yaml");
        fs::write(&file, "v1").unwrap();

        let state = UndoState::default();
        state
            .record("edit request", None, std::slice::from_ref(&file), |_| {
                fs::write(&file, "v2").map_err(Into::into)
            })
            .unwrap();

        assert_eq!(state.undo().unwrap().label, "edit request");
        assert_eq!(read(&file), "v1");
        assert_eq!(state.redo().unwrap().label, "edit request");
        assert_eq!(read(&file), "v2");
        // Round again — the stacks keep mirroring.
        state.undo().unwrap();
        assert_eq!(read(&file), "v1");

        fs::remove_dir_all(&root).unwrap();
    }

    #[test]
    fn create_undo_removes_and_redo_restores() {
        let root = temp();
        let file = root.join("new.relay.yaml");

        let state = UndoState::default();
        state
            .record("new request", None, &[], |tx| {
                fs::write(&file, "fresh")?;
                tx.adopt(&file);
                Ok(())
            })
            .unwrap();

        state.undo().unwrap();
        assert!(!file.exists());
        state.redo().unwrap();
        assert_eq!(read(&file), "fresh");

        fs::remove_dir_all(&root).unwrap();
    }

    #[test]
    fn rename_with_order_slot_round_trips() {
        let root = temp();
        let order = root.join(".order.yaml");
        let (_, old) = crate::storage::workspace::create_request(&root, "Alpha").unwrap();
        crate::storage::order::set_order(&root, &["Alpha.relay.yaml".into()]).unwrap();
        let order_before = read(&order);

        // Mirrors the rename_node command enrollment.
        let state = UndoState::default();
        let dest = state
            .record(
                "rename request",
                None,
                &[old.clone(), order.clone()],
                |tx| {
                    let dest = crate::storage::workspace::rename(&old, "Beta")?;
                    tx.adopt(&dest);
                    Ok(dest)
                },
            )
            .unwrap();
        assert!(dest.exists());
        assert!(read(&order).contains("Beta"));

        state.undo().unwrap();
        assert!(old.exists());
        assert_eq!(probe(&dest), Entry::Absent);
        assert_eq!(read(&order), order_before);
        assert_eq!(
            crate::storage::workspace::read_request(&old).unwrap().name,
            "Alpha"
        );

        state.redo().unwrap();
        assert!(dest.exists());
        assert!(read(&order).contains("Beta"));

        fs::remove_dir_all(&root).unwrap();
    }

    #[test]
    fn case_only_rename_round_trips() {
        let root = temp();
        let (_, lower) = crate::storage::workspace::create_request(&root, "foo").unwrap();

        let state = UndoState::default();
        let upper = state
            .record("rename request", None, std::slice::from_ref(&lower), |tx| {
                let dest = crate::storage::workspace::rename(&lower, "Foo")?;
                tx.adopt(&dest);
                Ok(dest)
            })
            .unwrap();
        assert_ne!(lower, upper);

        state.undo().unwrap();
        assert_eq!(probe(&lower), probe(&lower).clone()); // probe itself must not panic
        assert!(matches!(probe(&lower), Entry::File(_)));
        assert_eq!(probe(&upper), Entry::Absent);
        assert_eq!(
            crate::storage::workspace::read_request(&lower)
                .unwrap()
                .name,
            "foo"
        );

        state.redo().unwrap();
        assert!(matches!(probe(&upper), Entry::File(_)));
        assert_eq!(probe(&lower), Entry::Absent);

        fs::remove_dir_all(&root).unwrap();
    }

    #[test]
    fn folder_delete_restores_tree_and_detached_references() {
        let root = temp();
        let reqs = root.join("requests");
        let folder = crate::storage::workspace::create_folder(&reqs, "Group").unwrap();
        let (source, req) = crate::storage::workspace::create_request(&folder, "Ping").unwrap();
        crate::storage::order::set_order(&folder, &["Ping.relay.yaml".into()]).unwrap();

        // A routine referencing the request — deletion detaches it.
        let rdir = root.join("routines");
        let (mut routine, rpath) = crate::routine::store::create(&rdir, "Flow").unwrap();
        routine.steps = vec![crate::routine::schema::Step::Request {
            id: "s1".into(),
            name: source.name.clone(),
            request: source.request.clone(),
            source_id: Some(source.id.clone()),
            frozen: false,
        }];
        let (_, rpath) = crate::routine::store::save(&rpath, &routine).unwrap();
        let routine_before = read(&rpath);

        // Mirrors the delete_nodes command enrollment.
        let state = UndoState::default();
        let watch = vec![folder.clone(), reqs.join(".order.yaml"), rdir.clone()];
        state
            .record("delete folder", None, &watch, |_| {
                let snapshots = crate::storage::workspace::collect_requests(&folder);
                crate::storage::workspace::delete_node(&folder)?;
                crate::routine::store::detach_references(&root, &snapshots)
            })
            .unwrap();
        assert!(!folder.exists());
        assert_ne!(read(&rpath), routine_before, "reference was detached");

        state.undo().unwrap();
        assert!(req.exists());
        assert!(read(&folder.join(".order.yaml")).contains("Ping"));
        assert_eq!(read(&rpath), routine_before, "reference restored");

        state.redo().unwrap();
        assert!(!folder.exists());
        assert_ne!(read(&rpath), routine_before);

        fs::remove_dir_all(&root).unwrap();
    }

    #[test]
    fn coalescing_merges_bursts_and_breaks_on_other_transactions() {
        let root = temp();
        let file = root.join("req.relay.yaml");
        fs::write(&file, "v1").unwrap();
        let key = || Some("save-request:x".to_string());

        let state = UndoState::default();
        let save = |content: &str| {
            state
                .record("edit request", key(), std::slice::from_ref(&file), |_| {
                    fs::write(&file, content).map_err(Into::into)
                })
                .unwrap()
        };
        save("v2");
        save("v3");
        // One undo step returns to the original.
        state.undo().unwrap();
        assert_eq!(read(&file), "v1");
        state.redo().unwrap();
        assert_eq!(read(&file), "v3");

        // A different transaction in between breaks the chain.
        save("v4");
        let other = root.join("other.txt");
        state
            .record("new request", None, &[], |tx| {
                fs::write(&other, "x")?;
                tx.adopt(&other);
                Ok(())
            })
            .unwrap();
        save("v5");
        state.undo().unwrap();
        assert_eq!(read(&file), "v4", "post-break burst undoes alone");

        // A burst that returns to its own start dissolves entirely.
        let fresh = UndoState::default();
        let save2 = |content: &str| {
            fresh
                .record("edit request", key(), std::slice::from_ref(&file), |_| {
                    fs::write(&file, content).map_err(Into::into)
                })
                .unwrap()
        };
        save2("temp");
        save2("v4");
        assert!(
            fresh.status().undo.is_none(),
            "net no-op burst leaves no step"
        );

        fs::remove_dir_all(&root).unwrap();
    }

    #[test]
    fn external_edit_conflicts_and_drops_only_the_top() {
        let root = temp();
        let a = root.join("a.txt");
        let b = root.join("b.txt");
        fs::write(&a, "a1").unwrap();
        fs::write(&b, "b1").unwrap();

        let state = UndoState::default();
        let edit = |path: &PathBuf, content: &str, label: &str| {
            state
                .record(label, None, std::slice::from_ref(path), |_| {
                    fs::write(path, content).map_err(Into::into)
                })
                .unwrap()
        };
        edit(&a, "a2", "edit a");
        edit(&b, "b2", "edit b");

        // b changes externally — its undo refuses and drops; a's still works.
        fs::write(&b, "external").unwrap();
        assert!(matches!(state.undo(), Err(AppError::Conflict(_))));
        assert_eq!(read(&b), "external", "conflicted file untouched");
        assert_eq!(state.undo().unwrap().label, "edit a");
        assert_eq!(read(&a), "a1");

        fs::remove_dir_all(&root).unwrap();
    }

    #[test]
    fn foreign_file_in_a_dir_to_remove_conflicts() {
        let root = temp();
        let folder = root.join("Group");

        let state = UndoState::default();
        state
            .record("paste folder", None, &[], |tx| {
                fs::create_dir_all(&folder)?;
                fs::write(folder.join("in.txt"), "x")?;
                tx.adopt(&folder);
                Ok(())
            })
            .unwrap();

        // A file lands inside after the paste — undo must not trash it.
        fs::write(folder.join("added-later.txt"), "precious").unwrap();
        assert!(matches!(state.undo(), Err(AppError::Conflict(_))));
        assert!(folder.join("added-later.txt").exists());

        fs::remove_dir_all(&root).unwrap();
    }

    #[test]
    fn noop_saves_push_nothing_and_keep_redo() {
        let root = temp();
        let file = root.join("req.relay.yaml");
        fs::write(&file, "v1").unwrap();

        let state = UndoState::default();
        state
            .record("edit request", None, std::slice::from_ref(&file), |_| {
                fs::write(&file, "v2").map_err(Into::into)
            })
            .unwrap();
        state.undo().unwrap();
        assert!(state.status().redo.is_some());

        // Rewriting identical bytes changes nothing — redo must survive.
        state
            .record("edit request", None, std::slice::from_ref(&file), |_| {
                fs::write(&file, "v1").map_err(Into::into)
            })
            .unwrap();
        assert!(state.status().redo.is_some());

        fs::remove_dir_all(&root).unwrap();
    }

    #[test]
    fn caps_evict_oldest() {
        let root = temp();
        let file = root.join("f.txt");
        fs::write(&file, "0").unwrap();

        let state = UndoState::default();
        for i in 1..=(MAX_TRANSACTIONS + 10) {
            state
                .record("edit request", None, std::slice::from_ref(&file), |_| {
                    fs::write(&file, i.to_string()).map_err(Into::into)
                })
                .unwrap();
        }
        let mut undone = 0;
        while state.undo().is_ok() {
            undone += 1;
        }
        assert_eq!(undone, MAX_TRANSACTIONS);

        fs::remove_dir_all(&root).unwrap();
    }

    #[test]
    fn rebind_clears_on_root_change_only() {
        let root_a = temp();
        let root_b = temp();
        let file = root_a.join("f.txt");

        let state = UndoState::default();
        state.rebind(&root_a);
        state
            .record("edit request", None, &[], |tx| {
                fs::write(&file, "x")?;
                tx.adopt(&file);
                Ok(())
            })
            .unwrap();
        assert!(state.status().undo.is_some());

        state.rebind(&root_a); // same root — journal survives a reload
        assert!(state.status().undo.is_some());
        state.rebind(&root_b);
        assert!(state.status().undo.is_none());

        fs::remove_dir_all(&root_a).unwrap();
        fs::remove_dir_all(&root_b).unwrap();
    }

    #[test]
    fn batch_delete_round_trips_as_one_transaction() {
        let root = temp();
        let folder = crate::storage::workspace::create_folder(&root, "Group").unwrap();
        let (_, a) = crate::storage::workspace::create_request(&root, "A").unwrap();
        let (_, b) = crate::storage::workspace::create_request(&folder, "B").unwrap();

        // Mirrors the delete_nodes command enrollment for a multi-selection.
        let state = UndoState::default();
        let targets = [a.clone(), folder.clone()];
        let watch = nodes_watch_like(&targets);
        state
            .record("delete 2 items", None, &watch, |_| {
                for p in &targets {
                    crate::storage::workspace::delete_node(p)?;
                }
                Ok(())
            })
            .unwrap();
        assert!(!a.exists() && !folder.exists());

        // One ⌘Z brings the whole gesture back.
        state.undo().unwrap();
        assert!(a.exists() && b.exists());
        assert!(state.status().undo.is_none(), "single transaction consumed");

        fs::remove_dir_all(&root).unwrap();
    }

    /// Test twin of ipc::nodes_watch — keeps the scenario honest without
    /// making the command layer testable state-free.
    fn nodes_watch_like(paths: &[PathBuf]) -> Vec<PathBuf> {
        let mut watch = Vec::new();
        for p in paths {
            watch.push(p.clone());
            if let Some(parent) = p.parent() {
                let order = parent.join(crate::storage::order::ORDER_FILE);
                if !watch.contains(&order) {
                    watch.push(order);
                }
            }
        }
        watch
    }

    #[test]
    fn new_transaction_clears_redo() {
        let root = temp();
        let file = root.join("f.txt");
        fs::write(&file, "v1").unwrap();

        let state = UndoState::default();
        let edit = |content: &str| {
            state
                .record("edit request", None, std::slice::from_ref(&file), |_| {
                    fs::write(&file, content).map_err(Into::into)
                })
                .unwrap()
        };
        edit("v2");
        state.undo().unwrap();
        assert!(state.status().redo.is_some());

        edit("v3");
        assert!(
            state.status().redo.is_none(),
            "a new mutation invalidates redo"
        );
        assert!(matches!(state.redo(), Err(AppError::InvalidRequest(_))));

        fs::remove_dir_all(&root).unwrap();
    }

    #[test]
    fn notifier_streams_every_journal_change() {
        let root = temp();
        let file = root.join("f.txt");
        fs::write(&file, "v1").unwrap();

        let state = UndoState::default();
        let seen: std::sync::Arc<Mutex<Vec<UndoStatus>>> = Default::default();
        let sink = seen.clone();
        state.set_notifier(move |status| sink.lock().unwrap().push(status));

        state
            .record("edit request", None, std::slice::from_ref(&file), |_| {
                fs::write(&file, "v2").map_err(Into::into)
            })
            .unwrap();
        state.undo().unwrap();
        state.redo().unwrap();

        let seen = seen.lock().unwrap();
        assert_eq!(seen.len(), 3, "push, undo, redo each notified");
        assert_eq!(seen[0].undo.as_deref(), Some("edit request"));
        assert_eq!(seen[1].redo.as_deref(), Some("edit request"));
        assert_eq!(seen[2].undo.as_deref(), Some("edit request"));

        fs::remove_dir_all(&root).unwrap();
    }

    #[test]
    fn move_across_dirs_round_trips_orders() {
        let root = temp();
        let (_, src) = crate::storage::workspace::create_request(&root, "Mover").unwrap();
        crate::storage::order::set_order(&root, &["Mover.relay.yaml".into()]).unwrap();
        let folder = crate::storage::workspace::create_folder(&root, "Dest").unwrap();
        let order = root.join(".order.yaml");
        let order_before = read(&order);

        // Mirrors the move_nodes command enrollment.
        let state = UndoState::default();
        state
            .record("move request", None, &[src.clone(), order.clone()], |tx| {
                let dest = crate::storage::workspace::move_node(&src, &folder)?;
                tx.adopt(&dest);
                Ok(())
            })
            .unwrap();
        assert!(!src.exists());

        state.undo().unwrap();
        assert!(src.exists());
        assert_eq!(read(&order), order_before);

        fs::remove_dir_all(&root).unwrap();
    }
}
