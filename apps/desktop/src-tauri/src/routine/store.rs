//! Routine persistence: one YAML file per routine under `<workspace>/routines/`.

use std::fs;
use std::path::{Path, PathBuf};

use super::schema::{Capture, Combinator, Condition, Routine, RoutineNode, Rule, RuleOp, Step};
use crate::error::{AppError, AppResult};
use crate::http::{HttpRequest, RequestBody, RequestOptions};
use crate::storage::named::NamedDoc;
use crate::storage::order::{apply_order, file_name_of, update_order};
use crate::storage::workspace::unique_slot;
use crate::storage::yaml::{note_self_write, read_yaml, write_yaml};

const DIR: &str = "routines";
const EXT: &str = ".routine.yaml";

impl NamedDoc for Routine {
    const EXT: &'static str = EXT;
    const KIND: &'static str = "Routine";
    fn doc_name(&self) -> &str {
        &self.name
    }
    fn set_doc_name(&mut self, name: String) {
        self.name = name;
    }
    fn new_named(name: &str) -> Self {
        Routine::new(name)
    }
}

/// The routines directory under a workspace root.
pub fn routines_dir(root: &Path) -> PathBuf {
    root.join(DIR)
}

fn id() -> String {
    uuid::Uuid::new_v4().to_string()
}

fn req(method: &str, url: &str) -> HttpRequest {
    HttpRequest {
        method: method.into(),
        url: url.into(),
        headers: vec![],
        query: vec![],
        body: RequestBody::None,
        options: RequestOptions::default(),
        auth: crate::http::RequestAuth::None,
    }
}

fn count_steps(steps: &[Step]) -> u32 {
    steps
        .iter()
        .map(|s| match s {
            Step::Condition { then_branch, else_branch, .. } => {
                1 + count_steps(then_branch) + count_steps(else_branch)
            }
            _ => 1,
        })
        .sum()
}

/// Create the routines dir and seed one example flow (with a branch) on first run.
pub fn ensure(root: &Path) -> AppResult<()> {
    let d = routines_dir(root);
    fs::create_dir_all(&d)?;
    if fs::read_dir(&d)?.next().is_none() {
        let mut routine = Routine::new("Signup flow");
        routine.steps = vec![
            Step::Request {
                id: id(),
                name: "Login".into(),
                request: req("POST", "https://api.example.com/auth/login"),
                source_id: None,
                frozen: false,
            },
            Step::Extract {
                id: id(),
                name: "Capture token".into(),
                captures: vec![Capture { var: "token".into(), path: "login.body.access_token".into() }],
            },
            Step::Condition {
                id: id(),
                name: "If authorized".into(),
                condition: Condition {
                    combinator: Combinator::And,
                    rules: vec![Rule {
                        left: "login.status".into(),
                        op: RuleOp::Eq,
                        right: "200".into(),
                    }],
                },
                then_branch: vec![Step::Request {
                    id: id(),
                    name: "Get profile".into(),
                    request: req("GET", "https://api.example.com/me"),
                    source_id: None,
                    frozen: false,
                }],
                else_branch: vec![Step::Delay {
                    id: id(),
                    name: "Backoff".into(),
                    ms: 1000,
                }],
            },
        ];
        let (path, _) = unique_slot(&d, &routine.name, EXT, "Routine", None);
        write_yaml(&path, &routine)?;
    }
    Ok(())
}

/// Build the routines sidebar tree: folders are real directories, routines are
/// `.routine.yaml` leaves. Same shape and ordering rules as the requests tree.
pub fn tree(root: &Path) -> AppResult<Vec<RoutineNode>> {
    build_tree(&routines_dir(root))
}

fn build_tree(dir: &Path) -> AppResult<Vec<RoutineNode>> {
    let mut folders: Vec<RoutineNode> = Vec::new();
    let mut routines: Vec<RoutineNode> = Vec::new();

    let entries = match fs::read_dir(dir) {
        Ok(e) => e,
        Err(_) => return Ok(Vec::new()),
    };
    for entry in entries.flatten() {
        let path = entry.path();
        let Ok(file_type) = entry.file_type() else {
            continue;
        };
        if file_type.is_dir() {
            let name = path.file_name().and_then(|n| n.to_str()).unwrap_or("Folder");
            folders.push(RoutineNode::Folder {
                id: path_string(&path),
                name: name.to_string(),
                path: path_string(&path),
                children: build_tree(&path)?,
            });
        } else if is_routine_file(&path) {
            if let Ok(r) = read_yaml::<Routine>(&path) {
                routines.push(RoutineNode::Routine {
                    id: r.id,
                    name: r.name,
                    path: path_string(&path),
                    step_count: count_steps(&r.steps),
                });
            }
        }
    }

    folders.sort_by_key(|n| node_name(n).to_lowercase());
    routines.sort_by_key(|n| node_name(n).to_lowercase());
    folders.extend(routines);

    // Manual order, when present, wins; unlisted entries keep the
    // folders-first alphabetical fallback after the ordered ones.
    apply_order(dir, &mut folders, node_file_name);
    Ok(folders)
}

fn is_routine_file(path: &Path) -> bool {
    path.file_name().and_then(|n| n.to_str()).map(|n| n.ends_with(EXT)).unwrap_or(false)
}

fn path_string(path: &Path) -> String {
    path.to_string_lossy().to_string()
}

fn node_name(node: &RoutineNode) -> &str {
    match node {
        RoutineNode::Folder { name, .. } | RoutineNode::Routine { name, .. } => name,
    }
}

fn node_file_name(node: &RoutineNode) -> String {
    let path = match node {
        RoutineNode::Folder { path, .. } | RoutineNode::Routine { path, .. } => path,
    };
    path.rsplit('/').next().unwrap_or(path).to_string()
}

pub fn read(path: &Path) -> AppResult<Routine> {
    read_yaml(path)
}

/// Every routine keyed by id — for resolving `subroutine` references at run
/// time (a nested routine is looked up by the referencing step's `source_id`).
pub fn all_by_id(root: &Path) -> std::collections::HashMap<String, Routine> {
    let mut files = Vec::new();
    collect_routine_files(&routines_dir(root), &mut files);
    files
        .into_iter()
        .filter_map(|p| read(&p).ok())
        .map(|r| (r.id.clone(), r))
        .collect()
}

/// Save a routine. The workspace is files-first, so the file follows the
/// routine's visible name: a diverging name renames the file (case-only
/// changes included), and a sibling collision suffixes both the file and the
/// name. Returns the settled routine and its (possibly new) path.
pub fn save(path: &Path, routine: &Routine) -> AppResult<(Routine, PathBuf)> {
    crate::storage::named::save_named(path, routine)
}

/// Create a new routine under `parent_dir` (the routines root or a subfolder).
pub fn create(parent_dir: &Path, name: &str) -> AppResult<(Routine, PathBuf)> {
    fs::create_dir_all(parent_dir)?;
    crate::storage::named::create_named(parent_dir, name)
}

/// Create a new routine folder (a real directory) under `parent_dir`.
pub fn create_folder(parent_dir: &Path, name: &str) -> AppResult<PathBuf> {
    let (path, _) = unique_slot(parent_dir, name, "", "Folder", None);
    fs::create_dir_all(&path)?;
    Ok(path)
}

/// Rename a routine or a folder: the file name and (for a routine) the stored
/// name move together; a sibling collision suffixes both. Returns the new path.
pub fn rename_node(path: &Path, new_name: &str) -> AppResult<PathBuf> {
    let parent = path.parent().unwrap_or(path);
    let ext = if path.is_dir() { "" } else { EXT };
    let (dest, display) = unique_slot(parent, new_name, ext, "Folder", Some(path));
    if dest != path {
        fs::rename(path, &dest)?;
        note_self_write(path);
        note_self_write(&dest);
    }
    if !dest.is_dir() {
        let mut routine = read(&dest)?;
        if routine.name != display {
            routine.name = display;
            write_yaml(&dest, &routine)?;
        }
    }
    // A rename changes the file name; keep its manual-order slot.
    if let (Some(old), Some(new)) = (file_name_of(path), file_name_of(&dest)) {
        if old != new {
            update_order(parent, |names| {
                if let Some(slot) = names.iter_mut().find(|n| **n == old) {
                    *slot = new;
                }
            });
        }
    }
    Ok(dest)
}

/// Move a routine or folder into `new_parent`. Returns the new path, resolving
/// name collisions and refusing to nest a folder inside itself.
pub fn move_node(path: &Path, new_parent: &Path) -> AppResult<PathBuf> {
    if path.is_dir() && new_parent.starts_with(path) {
        return Err(AppError::InvalidRequest("cannot move a folder into itself".into()));
    }
    if path.parent() == Some(new_parent) {
        return Ok(path.to_path_buf()); // already here
    }
    fs::create_dir_all(new_parent)?;
    // A routine re-derives its file from the visible name, so a landing
    // collision suffixes both together; folders move by file name.
    let routine = (!path.is_dir()).then(|| read(path).ok()).flatten();
    let dest = if let Some(mut r) = routine {
        let (dest, display) = unique_slot(new_parent, &r.name, EXT, "Routine", None);
        fs::rename(path, &dest)?;
        note_self_write(path);
        note_self_write(&dest);
        if r.name != display {
            r.name = display;
            write_yaml(&dest, &r)?;
        }
        dest
    } else {
        let file_name = path
            .file_name()
            .and_then(|n| n.to_str())
            .ok_or_else(|| AppError::InvalidRequest("invalid path".into()))?;
        let (dest, _) = unique_slot(new_parent, file_name, "", "Folder", None);
        fs::rename(path, &dest)?;
        note_self_write(path);
        note_self_write(&dest);
        dest
    };
    if let (Some(parent), Some(old)) = (path.parent(), file_name_of(path)) {
        update_order(parent, |names| names.retain(|n| n != &old));
    }
    Ok(dest)
}

/// Delete a routine file or a whole folder tree — moved to the OS trash so an
/// accidental delete is recoverable. Drops its manual-order slot.
pub fn delete_node(path: &Path) -> AppResult<()> {
    note_self_write(path);
    crate::storage::trash::delete(path)?;
    if let (Some(parent), Some(old)) = (path.parent(), file_name_of(path)) {
        update_order(parent, |names| names.retain(|n| n != &old));
    }
    Ok(())
}

/// Copy a routine alongside itself as "<name> copy" with a fresh routine id.
/// Step ids stay: they only need uniqueness within one file.
pub fn duplicate(path: &Path) -> AppResult<(Routine, PathBuf)> {
    let mut routine = read(path)?;
    routine.id = uuid::Uuid::new_v4().to_string();
    let copy_name = format!("{} copy", routine.name);
    let parent = path.parent().unwrap_or(path);
    let (dest, display) = unique_slot(parent, &copy_name, EXT, "Routine", None);
    routine.name = display;
    write_yaml(&dest, &routine)?;
    // Slot the copy right after its source in any manual order.
    if let (Some(orig), Some(copy)) = (file_name_of(path), file_name_of(&dest)) {
        update_order(parent, |names| {
            if let Some(i) = names.iter().position(|n| n == &orig) {
                names.insert(i + 1, copy);
            }
        });
    }
    Ok((routine, dest))
}

/// Write a pasted routine snapshot into `parent_dir` under a fresh id (a shared
/// id would entangle run history). Same contract as `workspace::paste_request`.
pub fn paste(parent_dir: &Path, routine: &Routine) -> AppResult<(Routine, PathBuf)> {
    fs::create_dir_all(parent_dir)?;
    let mut routine = routine.clone();
    routine.id = uuid::Uuid::new_v4().to_string();
    // A paste re-serializes with the current struct shape, so it always
    // writes a current-version document, whatever the snapshot claimed.
    routine.schema_version = super::schema::SCHEMA_VERSION;
    // A sibling already wearing this display name gets a visible "copy" suffix.
    let base = crate::storage::workspace::safe_base(&routine.name);
    if parent_dir.join(format!("{base}{EXT}")).exists() {
        routine.name = format!("{} copy", routine.name);
    }
    let (path, display) = unique_slot(parent_dir, &routine.name, EXT, "Routine", None);
    routine.name = display;
    write_yaml(&path, &routine)?;
    Ok((routine, path))
}

/// Deep-copy a routine folder into `dest_dir`; every routine inside gets a fresh
/// id. Refuses to paste a folder into itself.
pub fn paste_folder(src: &Path, dest_dir: &Path) -> AppResult<PathBuf> {
    if !src.is_dir() {
        return Err(AppError::InvalidRequest("source folder no longer exists".into()));
    }
    if dest_dir.starts_with(src) {
        return Err(AppError::InvalidRequest("cannot paste a folder into itself".into()));
    }
    let name = src.file_name().and_then(|n| n.to_str()).unwrap_or("Folder");
    let mut display = name.to_string();
    if dest_dir.join(&display).exists() {
        display = format!("{display} copy");
    }
    let (dest, _) = unique_slot(dest_dir, &display, "", "Folder", None);
    copy_dir(src, &dest)?;
    Ok(dest)
}

fn copy_dir(src: &Path, dest: &Path) -> AppResult<()> {
    fs::create_dir_all(dest)?;
    // Collect first so the copy never walks into what it is creating.
    let entries: Vec<_> = fs::read_dir(src)?.flatten().collect();
    for entry in entries {
        let path = entry.path();
        let Some(file_name) = path.file_name() else {
            continue;
        };
        let target = dest.join(file_name);
        if path.is_dir() {
            copy_dir(&path, &target)?;
        } else if is_routine_file(&path) {
            if let Ok(mut routine) = read_yaml::<Routine>(&path) {
                routine.id = uuid::Uuid::new_v4().to_string();
                write_yaml(&target, &routine)?;
            }
        } else {
            // .order.yaml and friends: keep manual ordering in the copy.
            let _ = fs::copy(&path, &target);
            note_self_write(&target);
        }
    }
    Ok(())
}

/// Detach every reference step whose source request is being deleted: the
/// step keeps the request's final state as an isolated copy. Returns the ids
/// whose references were detached.
pub fn detach_references(
    root: &Path,
    deleted: &[crate::storage::schema::RequestNode],
) -> AppResult<Vec<String>> {
    if deleted.is_empty() {
        return Ok(Vec::new());
    }
    let by_id: std::collections::HashMap<&str, &crate::storage::schema::RequestNode> =
        deleted.iter().map(|n| (n.id.as_str(), n)).collect();
    let mut touched = std::collections::HashSet::new();

    let mut files = Vec::new();
    collect_routine_files(&routines_dir(root), &mut files);
    for path in files {
        let Ok(mut routine) = read_yaml::<Routine>(&path) else {
            continue;
        };
        let mut changed = false;
        detach_in(&mut routine.steps, &by_id, &mut changed, &mut touched);
        if changed {
            write_yaml(&path, &routine)?;
        }
    }
    Ok(touched.into_iter().collect())
}

/// Every `.routine.yaml` under `dir`, recursing into folders.
fn collect_routine_files(dir: &Path, out: &mut Vec<PathBuf>) {
    let Ok(entries) = fs::read_dir(dir) else {
        return;
    };
    for entry in entries.flatten() {
        let path = entry.path();
        if path.is_dir() {
            collect_routine_files(&path, out);
        } else if is_routine_file(&path) {
            out.push(path);
        }
    }
}

fn detach_in(
    steps: &mut [Step],
    by_id: &std::collections::HashMap<&str, &crate::storage::schema::RequestNode>,
    changed: &mut bool,
    touched: &mut std::collections::HashSet<String>,
) {
    for step in steps {
        match step {
            Step::Request { name, request, source_id, .. } => {
                if let Some(sid) = source_id.clone() {
                    if let Some(src) = by_id.get(sid.as_str()) {
                        *request = src.request.clone();
                        *name = src.name.clone();
                        *source_id = None;
                        *changed = true;
                        touched.insert(sid);
                    }
                }
            }
            Step::Condition { then_branch, else_branch, .. } => {
                detach_in(then_branch, by_id, changed, touched);
                detach_in(else_branch, by_id, changed, touched);
            }
            _ => {}
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn temp() -> PathBuf {
        let p = std::env::temp_dir().join(format!("relay-routine-{}", uuid::Uuid::new_v4()));
        fs::create_dir_all(&p).unwrap();
        p
    }

    fn step_count(node: &RoutineNode) -> u32 {
        match node {
            RoutineNode::Routine { step_count, .. } => *step_count,
            _ => panic!("expected routine leaf"),
        }
    }

    fn names(nodes: &[RoutineNode]) -> Vec<String> {
        nodes
            .iter()
            .map(|n| match n {
                RoutineNode::Folder { name, .. } | RoutineNode::Routine { name, .. } => name.clone(),
            })
            .collect()
    }

    #[test]
    fn duplicate_routine_gets_fresh_identity() {
        let root = temp();
        let (original, path) = create(&routines_dir(&root), "Flow").unwrap();

        let (copy, copy_path) = duplicate(&path).unwrap();
        assert_ne!(copy.id, original.id);
        assert_eq!(copy.name, "Flow copy");
        assert!(copy_path.exists());
        assert!(path.exists(), "original must remain");
        assert_eq!(tree(&root).unwrap().len(), 2);

        fs::remove_dir_all(&root).unwrap();
    }

    #[test]
    fn save_renames_the_file_to_follow_the_name() {
        let root = temp();
        let rdir = routines_dir(&root);
        let (mut routine, path) = create(&rdir, "Flow").unwrap();

        routine.name = "Signup flow".into();
        let (settled, new_path) = save(&path, &routine).unwrap();
        assert!(!path.exists(), "old file must be gone");
        assert!(new_path.to_string_lossy().ends_with("Signup flow.routine.yaml"));
        assert_eq!(settled.name, "Signup flow");

        // Saving again without a name change keeps the path.
        let (_, same) = save(&new_path, &settled).unwrap();
        assert_eq!(same, new_path);

        // A sibling collision suffixes the file and the name together.
        let (mut other, other_path) = create(&rdir, "Other").unwrap();
        other.name = "Signup flow".into();
        let (settled2, p2) = save(&other_path, &other).unwrap();
        assert_eq!(settled2.name, "Signup flow 2");
        assert!(p2.to_string_lossy().contains("Signup flow 2"));

        fs::remove_dir_all(&root).unwrap();
    }

    #[test]
    fn folders_hold_routines_and_move_both_ways() {
        let root = temp();
        let rdir = routines_dir(&root);
        let (_, rpath) = create(&rdir, "Solo").unwrap();
        let folder = create_folder(&rdir, "Group").unwrap();

        // Move the routine into the folder.
        let moved = move_node(&rpath, &folder).unwrap();
        assert!(moved.starts_with(&folder));
        assert!(!rpath.exists());

        let t = tree(&root).unwrap();
        assert_eq!(t.len(), 1, "only the folder is top-level now");
        match &t[0] {
            RoutineNode::Folder { name, children, .. } => {
                assert_eq!(name, "Group");
                assert_eq!(names(children), ["Solo"]);
            }
            other => panic!("expected folder, got {other:?}"),
        }

        // A folder can't be moved into itself; a move to the current parent is a no-op.
        assert!(move_node(&folder, &folder).is_err(), "self-nest is rejected");
        assert_eq!(move_node(&moved, &folder).unwrap(), moved, "no-op move stays put");

        // Move the routine back out to the top level.
        let back = move_node(&moved, &rdir).unwrap();
        assert_eq!(back.parent().unwrap(), rdir);
        assert_eq!(names(&tree(&root).unwrap()), ["Group", "Solo"]);

        fs::remove_dir_all(&root).unwrap();
    }

    #[test]
    fn rename_follows_file_for_routine_and_folder() {
        let root = temp();
        let rdir = routines_dir(&root);
        let (_, path) = create(&rdir, "Old").unwrap();

        let renamed = rename_node(&path, "New Name").unwrap();
        assert!(renamed.to_string_lossy().ends_with("New Name.routine.yaml"));
        assert!(!path.exists());
        assert_eq!(read(&renamed).unwrap().name, "New Name", "inner name follows the file");

        let folder = create_folder(&rdir, "F1").unwrap();
        let f2 = rename_node(&folder, "F2").unwrap();
        assert!(f2.is_dir());
        assert!(f2.to_string_lossy().ends_with("/F2"));

        fs::remove_dir_all(&root).unwrap();
    }

    #[test]
    fn manual_order_wins_and_survives_rename() {
        let root = temp();
        let rdir = routines_dir(&root);
        create(&rdir, "Alpha").unwrap();
        create(&rdir, "Beta").unwrap();
        create(&rdir, "Gamma").unwrap();
        assert_eq!(names(&tree(&root).unwrap()), ["Alpha", "Beta", "Gamma"]);

        crate::storage::order::set_order(
            &rdir,
            &["Gamma.routine.yaml".into(), "Alpha.routine.yaml".into()],
        )
        .unwrap();
        assert_eq!(names(&tree(&root).unwrap()), ["Gamma", "Alpha", "Beta"]);

        // Renaming a listed entry keeps its slot in the order.
        let gamma = rdir.join("Gamma.routine.yaml");
        rename_node(&gamma, "Zeta").unwrap();
        assert_eq!(names(&tree(&root).unwrap()), ["Zeta", "Alpha", "Beta"]);

        fs::remove_dir_all(&root).unwrap();
    }

    #[test]
    fn detach_references_reaches_into_subfolders() {
        let root = temp();
        let reqs = root.join("requests");
        fs::create_dir_all(&reqs).unwrap();
        let (source, req_path) =
            crate::storage::workspace::create_request(&reqs, "Price A").unwrap();

        // Put the referencing routine inside a nested folder.
        let folder = create_folder(&routines_dir(&root), "Nested").unwrap();
        let (mut routine, r_path) = create(&folder, "Flow").unwrap();
        routine.steps = vec![Step::Request {
            id: id(),
            name: source.name.clone(),
            request: source.request.clone(),
            source_id: Some(source.id.clone()),
            frozen: false,
        }];
        let (_, r_path) = save(&r_path, &routine).unwrap();

        let snapshots = crate::storage::workspace::collect_requests(&req_path);
        crate::storage::workspace::delete_node(&req_path).unwrap();
        let converted = detach_references(&root, &snapshots).unwrap();
        assert_eq!(converted, vec![source.id.clone()]);

        match &read(&r_path).unwrap().steps[0] {
            Step::Request { source_id, name, .. } => {
                assert!(source_id.is_none(), "reference should be detached");
                assert_eq!(name, "Price A");
            }
            other => panic!("expected request step, got {other:?}"),
        }
        fs::remove_dir_all(&root).unwrap();
    }

    #[test]
    fn paste_routine_and_folder_get_fresh_ids() {
        let root = temp();
        let rdir = routines_dir(&root);
        let (original, _) = create(&rdir, "Flow").unwrap();

        // Same-name paste into the same dir gets a fresh id + "copy" suffix.
        let (pasted, p1) = paste(&rdir, &original).unwrap();
        assert_ne!(pasted.id, original.id);
        assert_eq!(pasted.name, "Flow copy");
        assert!(p1.exists());

        // Paste into an empty folder keeps the plain name.
        let folder = create_folder(&rdir, "Group").unwrap();
        let (pasted2, _) = paste(&folder, &original).unwrap();
        assert_eq!(pasted2.name, "Flow");

        // Folder deep-copy: fresh routine ids inside, self-paste refused.
        let copy = paste_folder(&folder, &rdir).unwrap();
        assert_eq!(copy.file_name().unwrap(), "Group copy");
        let inner = read(&copy.join("Flow.routine.yaml")).unwrap();
        assert_ne!(inner.id, pasted2.id);
        assert!(paste_folder(&folder, &folder).is_err());

        fs::remove_dir_all(&root).unwrap();
    }

    #[test]
    fn ensure_seeds_then_crud() {
        let root = temp();
        ensure(&root).unwrap();
        let t = tree(&root).unwrap();
        assert_eq!(t.len(), 1);
        // seeded routine has a branch → recursive count > top-level (3)
        assert_eq!(step_count(&t[0]), 5);

        let (r, path) = create(&routines_dir(&root), "My Flow").unwrap();
        assert!(path.exists());
        assert_eq!(read(&path).unwrap().id, r.id);

        delete_node(&path).unwrap();
        assert!(!path.exists());
        assert_eq!(tree(&root).unwrap().len(), 1);

        fs::remove_dir_all(&root).unwrap();
    }
}
