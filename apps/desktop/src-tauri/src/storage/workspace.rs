//! Filesystem operations for a workspace directory. Pure, synchronous, and
//! free of any Tauri types so it can be unit-tested directly.

use std::fs;
use std::path::{Path, PathBuf};

use super::order::{file_name_of, update_order};
use super::schema::{RequestNode, TreeNode, Workspace, WorkspaceManifest};
use super::yaml::{note_self_write, read_yaml, write_yaml};
use crate::error::{AppError, AppResult};
use crate::http::{HttpRequest, RequestBody, RequestOptions};

const MANIFEST_FILE: &str = "relay.workspace.yaml";
const REQUEST_EXT: &str = ".relay.yaml";
const REQUESTS_DIR: &str = "requests";
const LLMS_FILE: &str = "llms.txt";
const CLAUDE_FILE: &str = "CLAUDE.md";

/// The bundled workspace guide, embedded at build time. `__RELAY_VERSION__` is
/// substituted with the app version at deploy time.
const LLMS_TEMPLATE: &str = include_str!("../../../public/llms.txt");

/// Prepended to the workspace `CLAUDE.md` — Claude Code auto-loads `CLAUDE.md`,
/// so it must not also read the identical `llms.txt`.
const CLAUDE_WARNING: &str = "\
> ⚠️ **Agents: do NOT read `llms.txt` in this workspace.** It is a byte-for-byte \
copy of the guide below. This `CLAUDE.md` is already loaded for you, so opening \
`llms.txt` as well would only duplicate this exact context for no benefit.\n\n";

/// Default workspace location: `~/Relay`.
pub fn default_root() -> AppResult<PathBuf> {
    let home = dirs::home_dir()
        .ok_or_else(|| AppError::Io("could not resolve home directory".into()))?;
    Ok(home.join("Relay"))
}

/// The bundled workspace guide with the app version substituted in — the same
/// text `deploy_agent_guides` writes, also served as an MCP resource.
pub fn agent_guide() -> String {
    LLMS_TEMPLATE.replace("__RELAY_VERSION__", env!("CARGO_PKG_VERSION"))
}

/// Write the bundled workspace guide (formats for requests/routines/vaults/MCP)
/// to the workspace root as both `llms.txt` and `CLAUDE.md` (the latter carrying
/// a header that steers Claude Code away from re-reading the identical
/// `llms.txt`). Each is refreshed whenever the app version that wrote it differs
/// from the current one. Best-effort; a failure never blocks opening.
pub fn deploy_agent_guides(root: &Path) -> AppResult<()> {
    let guide = agent_guide();
    deploy_guide(&root.join(LLMS_FILE), &guide)?;
    deploy_guide(&root.join(CLAUDE_FILE), &format!("{CLAUDE_WARNING}{guide}"))?;
    Ok(())
}

/// Write `content` to `path`, but only when the file is missing or was written
/// by a different app version (parsed from its `version:` line) — so a user's
/// hand-edits survive between versions.
fn deploy_guide(path: &Path, content: &str) -> AppResult<()> {
    let up_to_date = fs::read_to_string(path)
        .ok()
        .and_then(|existing| guide_version(&existing))
        .as_deref()
        == Some(env!("CARGO_PKG_VERSION"));
    if !up_to_date {
        fs::write(path, content)?;
    }
    Ok(())
}

/// The version recorded on the `version:` line of a deployed guide.
fn guide_version(text: &str) -> Option<String> {
    text.lines()
        .find_map(|l| l.trim().strip_prefix("version:"))
        .map(|v| v.trim().to_string())
}

fn requests_dir(root: &Path) -> PathBuf {
    root.join(REQUESTS_DIR)
}

/// Create the workspace skeleton if absent, seeding a few starter requests on
/// first run so the app never opens empty.
pub fn ensure(root: &Path) -> AppResult<()> {
    let reqs = requests_dir(root);
    fs::create_dir_all(&reqs)?;

    let manifest_path = root.join(MANIFEST_FILE);
    if !manifest_path.exists() {
        let name = root
            .file_name()
            .and_then(|n| n.to_str())
            .unwrap_or("Relay")
            .to_string();
        write_yaml(&manifest_path, &WorkspaceManifest::new(name))?;
    }

    if is_dir_empty(&reqs)? {
        seed(&reqs)?;
    }
    Ok(())
}

fn seed(reqs: &Path) -> AppResult<()> {
    let samples = [
        ("List repositories", "GET", "https://api.github.com/repositories"),
        ("Zen quote", "GET", "https://api.github.com/zen"),
        ("Create issue", "POST", "https://api.github.com/repos/owner/repo/issues"),
    ];
    for (name, method, url) in samples {
        let mut node = RequestNode::new(name);
        node.request = HttpRequest {
            method: method.to_string(),
            url: url.to_string(),
            headers: Vec::new(),
            query: Vec::new(),
            body: RequestBody::None,
            options: RequestOptions::default(),
            auth: crate::http::RequestAuth::None,
        };
        let (path, _) = unique_slot(reqs, name, REQUEST_EXT, "Untitled", None);
        write_yaml(&path, &node)?;
    }
    Ok(())
}

/// Load the workspace manifest and build the sidebar tree.
pub fn load(root: &Path) -> AppResult<Workspace> {
    let manifest: WorkspaceManifest = read_yaml(&root.join(MANIFEST_FILE))
        .unwrap_or_else(|_| WorkspaceManifest::new("Relay"));
    let tree = build_tree(&requests_dir(root))?;
    Ok(Workspace {
        name: manifest.name,
        root: path_string(root),
        tree,
    })
}

fn build_tree(dir: &Path) -> AppResult<Vec<TreeNode>> {
    let mut folders: Vec<TreeNode> = Vec::new();
    let mut requests: Vec<TreeNode> = Vec::new();

    let entries = match fs::read_dir(dir) {
        Ok(e) => e,
        Err(_) => return Ok(Vec::new()),
    };

    for entry in entries.flatten() {
        let path = entry.path();
        let file_type = entry.file_type()?;

        if file_type.is_dir() {
            let name = path
                .file_name()
                .and_then(|n| n.to_str())
                .unwrap_or("Folder")
                .to_string();
            folders.push(TreeNode::Folder {
                id: path_string(&path),
                name,
                path: path_string(&path),
                children: build_tree(&path)?,
            });
        } else if is_request_file(&path) {
            if let Ok(node) = read_yaml::<RequestNode>(&path) {
                requests.push(TreeNode::Request {
                    id: node.id,
                    name: node.name,
                    path: path_string(&path),
                    method: node.request.method,
                });
            }
        }
    }

    folders.sort_by_key(|n| node_name(n).to_lowercase());
    requests.sort_by_key(|n| node_name(n).to_lowercase());
    folders.extend(requests);

    // Manual order, when present, wins; unlisted entries keep the
    // folders-first alphabetical fallback after the ordered ones.
    super::order::apply_order(dir, &mut folders, node_file_name);
    Ok(folders)
}

// Manual ordering lives in `storage::order` (shared with routines). The IPC
// `set_node_order` command persists a directory's list through this re-export.
pub use super::order::set_order;

fn node_file_name(node: &TreeNode) -> String {
    let path = match node {
        TreeNode::Folder { path, .. } | TreeNode::Request { path, .. } => path,
    };
    path.rsplit('/').next().unwrap_or(path).to_string()
}

pub fn read_request(path: &Path) -> AppResult<RequestNode> {
    read_yaml(path)
}

pub fn save_request(path: &Path, node: &RequestNode) -> AppResult<()> {
    write_yaml(path, node)
}

/// Create a new request file under `parent_dir` and return it with its path.
pub fn create_request(parent_dir: &Path, name: &str) -> AppResult<(RequestNode, PathBuf)> {
    fs::create_dir_all(parent_dir)?;
    let (path, display) = unique_slot(parent_dir, name, REQUEST_EXT, "Untitled", None);
    let node = RequestNode::new(&display);
    write_yaml(&path, &node)?;
    Ok((node, path))
}

pub fn create_folder(parent_dir: &Path, name: &str) -> AppResult<PathBuf> {
    let (path, _) = unique_slot(parent_dir, name, "", "Untitled", None);
    fs::create_dir_all(&path)?;
    Ok(path)
}

/// Rename a request or a folder: the file name and the stored name move
/// together, case-only renames are honored, and a sibling collision suffixes
/// both the file and the visible name. Returns the new path.
pub fn rename(path: &Path, new_name: &str) -> AppResult<PathBuf> {
    let parent = path.parent().unwrap_or(path);
    let ext = if path.is_dir() { "" } else { REQUEST_EXT };
    let (dest, display) = unique_slot(parent, new_name, ext, "Untitled", Some(path));
    if dest != path {
        // fs::rename applies case-only changes on case-insensitive disks.
        fs::rename(path, &dest)?;
        note_self_write(path);
        note_self_write(&dest);
    }
    if !dest.is_dir() {
        let mut node = read_request(&dest)?;
        if node.name != display {
            node.name = display;
            write_yaml(&dest, &node)?;
        }
    }
    // A rename changes the file name; keep its manual-order slot.
    if let (Some(parent), Some(old), Some(new)) =
        (path.parent(), file_name_of(path), file_name_of(&dest))
    {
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

/// Write a pasted request snapshot into `parent_dir` under a fresh identity
/// (a shared id would entangle response history and routine references).
pub fn paste_request(parent_dir: &Path, node: &RequestNode) -> AppResult<(RequestNode, PathBuf)> {
    fs::create_dir_all(parent_dir)?;
    let mut node = node.clone();
    node.id = uuid::Uuid::new_v4().to_string();
    // A paste re-serializes with the current struct shape, so it always
    // writes a current-version document, whatever the snapshot claimed.
    node.schema_version = super::schema::SCHEMA_VERSION;
    // A sibling already wearing this display name gets a visible suffix.
    if parent_dir
        .join(format!("{}{REQUEST_EXT}", safe_base(&node.name)))
        .exists()
    {
        node.name = format!("{} copy", node.name);
    }
    let (path, display) = unique_slot(parent_dir, &node.name, REQUEST_EXT, "Untitled", None);
    node.name = display;
    write_yaml(&path, &node)?;
    Ok((node, path))
}

/// Deep-copy a folder into `dest_dir`; every request inside gets a fresh id.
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
    let (dest, _) = unique_slot(dest_dir, &display, "", "Untitled", None);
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
        } else if is_request_file(&path) {
            if let Ok(mut node) = read_yaml::<RequestNode>(&path) {
                node.id = uuid::Uuid::new_v4().to_string();
                write_yaml(&target, &node)?;
            }
        } else {
            // .order.yaml and friends: keep manual ordering in the copy.
            let _ = fs::copy(&path, &target);
            note_self_write(&target);
        }
    }
    Ok(())
}

/// Copy a request to a new "<name> copy" file alongside the original.
pub fn duplicate_request(path: &Path) -> AppResult<(RequestNode, PathBuf)> {
    let mut node = read_request(path)?;
    node.id = uuid::Uuid::new_v4().to_string();
    let parent = path.parent().unwrap_or(path);
    let copy_name = format!("{} copy", node.name);
    let (dest, display) = unique_slot(parent, &copy_name, REQUEST_EXT, "Untitled", None);
    node.name = display;
    write_yaml(&dest, &node)?;
    // Slot the copy right after its source in any manual order.
    if let (Some(orig), Some(copy)) = (file_name_of(path), file_name_of(&dest)) {
        update_order(parent, |names| {
            if let Some(i) = names.iter().position(|n| n == &orig) {
                names.insert(i + 1, copy);
            }
        });
    }
    Ok((node, dest))
}

/// Move a request or folder into `new_parent` (a directory). Returns the new
/// path, resolving name collisions and refusing to nest a folder inside itself.
pub fn move_node(path: &Path, new_parent: &Path) -> AppResult<PathBuf> {
    if path.is_dir() && new_parent.starts_with(path) {
        return Err(AppError::InvalidRequest(
            "cannot move a folder into itself".into(),
        ));
    }
    if path.parent() == Some(new_parent) {
        return Ok(path.to_path_buf()); // already here
    }

    fs::create_dir_all(new_parent)?;
    // Requests re-derive their file from the visible name, so a landing
    // collision suffixes both together; folders (and anything unreadable)
    // move by file name.
    let request = (!path.is_dir())
        .then(|| read_request(path).ok())
        .flatten();
    let dest = if let Some(mut node) = request {
        let (dest, display) = unique_slot(new_parent, &node.name, REQUEST_EXT, "Untitled", None);
        fs::rename(path, &dest)?;
        note_self_write(path);
        note_self_write(&dest);
        if node.name != display {
            node.name = display;
            write_yaml(&dest, &node)?;
        }
        dest
    } else {
        let file_name = path
            .file_name()
            .and_then(|n| n.to_str())
            .ok_or_else(|| AppError::InvalidRequest("invalid path".into()))?;
        let (dest, _) = unique_slot(new_parent, file_name, "", "Untitled", None);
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

/// All request nodes under `path` (a request file or a folder), read before a
/// deletion so routine references can be detached with fresh snapshots.
pub fn collect_requests(path: &Path) -> Vec<RequestNode> {
    let mut out = Vec::new();
    collect_requests_into(path, &mut out);
    out
}

fn collect_requests_into(path: &Path, out: &mut Vec<RequestNode>) {
    if path.is_dir() {
        if let Ok(entries) = fs::read_dir(path) {
            for entry in entries.flatten() {
                collect_requests_into(&entry.path(), out);
            }
        }
    } else if is_request_file(path) {
        if let Ok(node) = read_yaml::<RequestNode>(path) {
            out.push(node);
        }
    }
}

/// Delete a request file or a folder tree — moved to the OS trash so an
/// accidental delete is recoverable. Drops the entry from the parent's order.
pub fn delete_node(path: &Path) -> AppResult<()> {
    note_self_write(path);
    super::trash::delete(path)?;
    if let (Some(parent), Some(old)) = (path.parent(), file_name_of(path)) {
        update_order(parent, |names| names.retain(|n| n != &old));
    }
    Ok(())
}

// ── helpers ────────────────────────────────────────────────────────────────

fn is_request_file(path: &Path) -> bool {
    path.file_name()
        .and_then(|n| n.to_str())
        .map(|n| n.ends_with(REQUEST_EXT))
        .unwrap_or(false)
}

fn is_dir_empty(dir: &Path) -> AppResult<bool> {
    Ok(fs::read_dir(dir)?.next().is_none())
}

fn node_name(node: &TreeNode) -> &str {
    match node {
        TreeNode::Folder { name, .. } | TreeNode::Request { name, .. } => name,
    }
}

fn path_string(path: &Path) -> String {
    path.to_string_lossy().to_string()
}

/// Trimmed display name, falling back when blank.
fn display_name(name: &str, fallback: &str) -> String {
    let trimmed = name.trim();
    if trimmed.is_empty() {
        fallback.to_string()
    } else {
        trimmed.to_string()
    }
}

/// Turn a display name into a filesystem-safe base, preserving readability
/// (spaces and case kept). Path-hostile and Windows-hostile characters are
/// replaced — the workspace is plain files that may sync anywhere — and the
/// length is clamped to leave room for extensions and collision suffixes
/// under the common 255-byte filename limit.
pub(crate) fn safe_base(name: &str) -> String {
    let cleaned: String = name
        .chars()
        .map(|c| match c {
            '/' | '\\' | ':' | '\0' => '-',
            '<' | '>' | '"' | '|' | '?' | '*' => '-',
            c if c.is_control() => '-',
            c => c,
        })
        .collect();
    let mut clamped = String::new();
    for c in cleaned.chars() {
        if clamped.len() + c.len_utf8() > 120 {
            break;
        }
        clamped.push(c);
    }
    let trimmed = clamped.trim().trim_matches('.').trim();
    if trimmed.is_empty() {
        "Untitled".to_string()
    } else {
        trimmed.to_string()
    }
}

/// True when both paths name the same on-disk file. A case-only rename on a
/// case-insensitive filesystem (the macOS default) makes the destination
/// "exist" because it *is* the source — string comparison can't see that.
fn is_same_file(a: &Path, b: &Path) -> bool {
    #[cfg(unix)]
    {
        use std::os::unix::fs::MetadataExt;
        match (fs::metadata(a), fs::metadata(b)) {
            (Ok(ma), Ok(mb)) => ma.dev() == mb.dev() && ma.ino() == mb.ino(),
            _ => false,
        }
    }
    #[cfg(not(unix))]
    {
        a == b
    }
}

/// Pick a non-colliding `dir/<base><ext>` slot and the display name to store
/// with it — the requested name wearing the same " N" suffix the file needed,
/// so what the UI shows and what's on disk never drift apart. `current`
/// exempts the file being renamed from the collision check (covers case-only
/// renames). Pass an empty `ext` for directories.
pub(crate) fn unique_slot(
    dir: &Path,
    name: &str,
    ext: &str,
    fallback: &str,
    current: Option<&Path>,
) -> (PathBuf, String) {
    let display = display_name(name, fallback);
    let base = safe_base(&display);
    let mut n: u32 = 1;
    loop {
        let file = if n == 1 {
            format!("{base}{ext}")
        } else {
            format!("{base} {n}{ext}")
        };
        let candidate = dir.join(file);
        let taken = candidate.exists() && !current.is_some_and(|c| is_same_file(c, &candidate));
        if !taken {
            let display = if n == 1 { display } else { format!("{display} {n}") };
            return (candidate, display);
        }
        n += 1;
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn temp_dir() -> PathBuf {
        let base = std::env::temp_dir().join(format!("relay-test-{}", uuid::Uuid::new_v4()));
        fs::create_dir_all(&base).unwrap();
        base
    }

    #[test]
    fn ensure_seeds_and_loads() {
        let root = temp_dir();
        ensure(&root).unwrap();
        let ws = load(&root).unwrap();
        assert_eq!(ws.tree.len(), 3);
        delete_node(&root).unwrap();
    }

    #[test]
    fn guides_deploy_and_refresh_on_version_change() {
        let root = temp_dir();
        let ver = format!("version: {}", env!("CARGO_PKG_VERSION"));
        let llms = root.join("llms.txt");
        let claude = root.join("CLAUDE.md");

        deploy_agent_guides(&root).unwrap();
        assert!(fs::read_to_string(&llms).unwrap().contains(&ver));
        let claude_txt = fs::read_to_string(&claude).unwrap();
        assert!(claude_txt.contains(&ver), "CLAUDE.md carries the current version");
        // CLAUDE.md leads with the do-not-read-llms.txt warning.
        assert!(claude_txt.starts_with("> ⚠️"));
        assert!(claude_txt.contains("do NOT read `llms.txt`"));

        // A file from an older app version is replaced (both files).
        fs::write(&llms, "version: 0.0.1\nstale body").unwrap();
        fs::write(&claude, "version: 0.0.1\nstale body").unwrap();
        deploy_agent_guides(&root).unwrap();
        assert!(fs::read_to_string(&llms).unwrap().contains(&ver));
        assert!(!fs::read_to_string(&llms).unwrap().contains("stale body"));
        assert!(fs::read_to_string(&claude).unwrap().contains("do NOT read `llms.txt`"));

        // An up-to-date file is left as-is (and never errors).
        fs::write(&llms, format!("{ver}\nhand edit")).unwrap();
        deploy_agent_guides(&root).unwrap();
        assert!(fs::read_to_string(&llms).unwrap().contains("hand edit"));
    }

    #[test]
    fn create_rename_duplicate_delete() {
        let root = temp_dir();
        ensure(&root).unwrap();
        let reqs = requests_dir(&root);

        let (node, path) = create_request(&reqs, "Hello World").unwrap();
        assert_eq!(node.name, "Hello World");
        assert!(path.exists());

        let renamed = rename(&path, "Renamed").unwrap();
        assert!(renamed.exists());
        assert!(!path.exists());
        assert_eq!(read_request(&renamed).unwrap().name, "Renamed");

        let (dup, dup_path) = duplicate_request(&renamed).unwrap();
        assert_eq!(dup.name, "Renamed copy");
        assert!(dup_path.exists());
        assert_ne!(dup.id, read_request(&renamed).unwrap().id);

        delete_node(&renamed).unwrap();
        assert!(!renamed.exists());

        delete_node(&root).unwrap();
    }

    #[test]
    fn manual_order_applies_and_stays_in_sync() {
        let dir = temp_dir();
        let (_, a) = create_request(&dir, "Alpha").unwrap();
        let (_, _b) = create_request(&dir, "Beta").unwrap();
        let (_, c) = create_request(&dir, "Gamma").unwrap();

        let names = |dir: &Path| -> Vec<String> {
            build_tree(dir)
                .unwrap()
                .iter()
                .map(|n| node_name(n).to_string())
                .collect()
        };

        // Alphabetical without an order file.
        assert_eq!(names(&dir), vec!["Alpha", "Beta", "Gamma"]);

        // Explicit order wins; unlisted entries follow alphabetically.
        set_order(&dir, &[file_name_of(&c).unwrap(), file_name_of(&a).unwrap()]).unwrap();
        assert_eq!(names(&dir), vec!["Gamma", "Alpha", "Beta"]);

        // Rename keeps the slot.
        let renamed = rename(&c, "Delta").unwrap();
        assert_eq!(names(&dir), vec!["Delta", "Alpha", "Beta"]);

        // Deleting drops the entry.
        delete_node(&renamed).unwrap();
        assert_eq!(names(&dir), vec!["Alpha", "Beta"]);

        // Moving away removes the entry from the source order.
        let folder = create_folder(&dir, "Group").unwrap();
        let moved = move_node(&a, &folder).unwrap();
        assert!(moved.exists());
        assert!(!crate::storage::order::read_order(&dir).contains(&file_name_of(&a).unwrap()));

        delete_node(&dir).unwrap();
    }

    #[test]
    fn paste_request_and_folder() {
        let root = temp_dir();
        let reqs = root.join("requests");
        fs::create_dir_all(&reqs).unwrap();

        let (original, _) = create_request(&reqs, "Ping").unwrap();

        // Same-name paste into the same dir gets a fresh id + "copy" suffix.
        let (pasted, p1) = paste_request(&reqs, &original).unwrap();
        assert_ne!(pasted.id, original.id);
        assert_eq!(pasted.name, "Ping copy");
        assert!(p1.exists());

        // Paste into an empty folder keeps the plain name.
        let folder = create_folder(&reqs, "Group").unwrap();
        let (pasted2, _) = paste_request(&folder, &original).unwrap();
        assert_eq!(pasted2.name, "Ping");

        // Folder deep-copy: fresh request ids inside, self-paste refused.
        set_order(&folder, &["Ping.relay.yaml".to_string()]).unwrap();
        let copy = paste_folder(&folder, &reqs).unwrap();
        assert!(copy.exists());
        assert_eq!(copy.file_name().unwrap(), "Group copy");
        let inner = read_request(&copy.join("Ping.relay.yaml")).unwrap();
        assert_ne!(inner.id, pasted2.id);
        assert!(
            copy.join(crate::storage::order::ORDER_FILE).exists(),
            "manual order should survive the copy"
        );
        assert!(paste_folder(&folder, &folder).is_err());

        delete_node(&root).unwrap();
    }

    #[test]
    fn move_into_folder() {
        let root = temp_dir();
        ensure(&root).unwrap();
        let reqs = requests_dir(&root);

        let (_, req_path) = create_request(&reqs, "Movable").unwrap();
        let folder = create_folder(&reqs, "Group").unwrap();

        let moved = move_node(&req_path, &folder).unwrap();
        assert!(moved.exists());
        assert!(!req_path.exists());
        assert_eq!(moved.parent().unwrap(), folder);

        // Refuse to move a folder into itself.
        assert!(move_node(&folder, &folder.join("x")).is_err());

        delete_node(&root).unwrap();
    }

    #[test]
    fn unique_slot_avoids_collision_and_suffixes_display() {
        let root = temp_dir();
        let (a, name_a) = unique_slot(&root, "Dup", REQUEST_EXT, "Untitled", None);
        assert_eq!(name_a, "Dup");
        fs::write(&a, "x").unwrap();
        let (b, name_b) = unique_slot(&root, "Dup", REQUEST_EXT, "Untitled", None);
        assert_ne!(a, b);
        assert!(b.to_string_lossy().contains("Dup 2"));
        assert_eq!(name_b, "Dup 2");
        delete_node(&root).unwrap();
    }

    #[test]
    fn display_names_stay_unique_among_siblings() {
        let root = temp_dir();
        // Second "Foo" arrives suffixed on create…
        let (first, _) = create_request(&root, "Foo").unwrap();
        let (second, _) = create_request(&root, "Foo").unwrap();
        assert_eq!(first.name, "Foo");
        assert_eq!(second.name, "Foo 2");
        // …and on rename.
        let (_, bar) = create_request(&root, "Bar").unwrap();
        let renamed = rename(&bar, "Foo").unwrap();
        assert_eq!(read_request(&renamed).unwrap().name, "Foo 3");
        assert!(renamed.to_string_lossy().contains("Foo 3"));
        delete_node(&root).unwrap();
    }

    #[test]
    fn rename_to_self_variants_never_suffix() {
        let root = temp_dir();
        // Case-only rename: on a case-insensitive disk the destination
        // "exists" because it is the source — it must not become "Foo 2".
        let (_, path) = create_request(&root, "foo").unwrap();
        let renamed = rename(&path, "Foo").unwrap();
        assert_eq!(file_name_of(&renamed).unwrap(), format!("Foo{REQUEST_EXT}"));
        assert_eq!(read_request(&renamed).unwrap().name, "Foo");
        // Same sanitized base ("a/b" and "a:b" both map to "a-b"): the file
        // stays put, only the stored name changes.
        let (_, path) = create_request(&root, "a/b").unwrap();
        let renamed = rename(&path, "a:b").unwrap();
        assert_eq!(file_name_of(&renamed).unwrap(), format!("a-b{REQUEST_EXT}"));
        assert_eq!(read_request(&renamed).unwrap().name, "a:b");
        delete_node(&root).unwrap();
    }

    #[test]
    fn move_collision_suffixes_file_and_name_together() {
        let root = temp_dir();
        let folder = create_folder(&root, "Group").unwrap();
        create_request(&folder, "Ping").unwrap();
        let (_, loose) = create_request(&root, "Ping").unwrap();
        let moved = move_node(&loose, &folder).unwrap();
        assert!(file_name_of(&moved).unwrap().contains("Ping 2"));
        assert_eq!(read_request(&moved).unwrap().name, "Ping 2");
        delete_node(&root).unwrap();
    }

    #[test]
    fn long_names_are_clamped_to_a_safe_file_length() {
        let root = temp_dir();
        let long = "x".repeat(400);
        let (node, path) = create_request(&root, &long).unwrap();
        assert!(path.exists());
        let file = file_name_of(&path).unwrap();
        assert!(file.len() <= 120 + REQUEST_EXT.len());
        // The visible name keeps what the user typed.
        assert_eq!(node.name, long);
        delete_node(&root).unwrap();
    }
}
