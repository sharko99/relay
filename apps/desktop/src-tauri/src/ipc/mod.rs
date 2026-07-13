//! Tauri command surface — the only entry points the frontend can call.
//! Every command is `#[specta::specta]` so its signature is exported to
//! `src/ipc/bindings.ts`.

use std::collections::HashMap;
use std::path::PathBuf;

use serde::{Deserialize, Serialize};
use specta::Type;

use crate::ai;
use crate::curl;
use crate::error::{AppError, AppResult};
use crate::history::{self, HistoryEntry, HistorySummary};
use crate::http::{self, HttpRequest, HttpResponse};
use crate::mcp::protocol::{McpResource, McpServerConfig, McpServerInfo, McpTool, McpToolResult};
use crate::mcp::{self, McpState};
use crate::routine::{self, Routine, RoutineNode};
use crate::storage::workspace;
use crate::storage::{RequestNode, Workspace};
use crate::vault::{self, store as vault_store, Vault};
use crate::webhook::{self, WebhookState};

#[derive(Debug, Clone, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct AppInfo {
    pub name: String,
    pub version: String,
    pub tauri_version: String,
}

/// A freshly created/duplicated request plus the path it was written to.
#[derive(Debug, Clone, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct CreatedRequest {
    pub node: RequestNode,
    pub path: String,
}

/// A vault paired with the file it lives in.
#[derive(Debug, Clone, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct VaultFile {
    pub path: String,
    pub vault: Vault,
}

/// A freshly created routine plus the path it was written to.
#[derive(Debug, Clone, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct CreatedRoutine {
    pub routine: Routine,
    pub path: String,
}

/// Points the engine at a (vault, variant) for `{{var}}` resolution at send time.
#[derive(Debug, Clone, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct EnvRef {
    pub vault_path: String,
    pub variant: String,
}

/// A resolved variable for display. Secret values are masked, never exposed.
#[derive(Debug, Clone, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct ResolvedVar {
    pub key: String,
    pub value: Option<String>,
    pub secret: bool,
}

#[tauri::command]
#[specta::specta]
pub fn app_info() -> AppInfo {
    AppInfo {
        name: "Relay".to_string(),
        version: env!("CARGO_PKG_VERSION").to_string(),
        tauri_version: tauri::VERSION.to_string(),
    }
}

/// Cancel handles for in-flight sends, keyed by request id — sends from
/// different requests run concurrently and stop independently. The token
/// keeps a finished send from sweeping away a successor under the same id.
#[derive(Default)]
pub struct SendControl {
    seq: std::sync::atomic::AtomicU64,
    live: std::sync::Mutex<HashMap<String, (u64, tokio::sync::watch::Sender<bool>)>>,
}

#[tauri::command]
#[specta::specta]
pub async fn send_request(
    control: tauri::State<'_, SendControl>,
    send_id: String,
    request: HttpRequest,
    env: Option<EnvRef>,
) -> AppResult<HttpResponse> {
    // When an environment is selected, resolve {{vars}} (incl. keychain secrets)
    // and interpolate the request here — secrets never reach the frontend.
    let request = match env {
        Some(env) => {
            // Refresh an OAuth-backed token first, so sends never fail on a
            // merely-stale token (docs/design/auth.md).
            crate::oauth::ensure_fresh(std::path::Path::new(&env.vault_path), &env.variant).await?;
            let vars = vault_store::resolve_env(&PathBuf::from(&env.vault_path), &env.variant)?;
            vault::resolve::interpolate_request(&request, &vars)
        }
        None => request,
    };

    let token = control.seq.fetch_add(1, std::sync::atomic::Ordering::Relaxed);
    let (tx, rx) = tokio::sync::watch::channel(false);
    // A rare same-id resend supersedes (and stops) the previous send.
    if let Some((_, old)) = control.live.lock().unwrap().insert(send_id.clone(), (token, tx)) {
        let _ = old.send(true);
    }
    let result = http::engine::send_with_cancel(request, rx).await;
    {
        let mut live = control.live.lock().unwrap();
        if live.get(&send_id).is_some_and(|(t, _)| *t == token) {
            live.remove(&send_id);
        }
    }
    result
}

/// Stop the in-flight send for this request id, if any.
#[tauri::command]
#[specta::specta]
pub fn cancel_send(control: tauri::State<'_, SendControl>, send_id: String) {
    if let Some((_, tx)) = control.live.lock().unwrap().remove(&send_id) {
        let _ = tx.send(true);
    }
}

// ── curl ─────────────────────────────────────────────────────────────────────

#[tauri::command]
#[specta::specta]
pub fn import_curl(command: String) -> AppResult<HttpRequest> {
    curl::parse(&command)
}

/// Import a Postman v2.x collection file into the workspace: a folder of
/// request files (collection order pinned) plus a vault from its variables.
#[tauri::command]
#[specta::specta]
pub fn import_postman(root: String, path: String) -> AppResult<crate::import::ImportReport> {
    crate::import::postman::import(&PathBuf::from(root), &PathBuf::from(path))
}

/// Import an OpenAPI 3.x spec (JSON or YAML): a folder per tag, one request
/// per operation, plus a vault with baseUrl and security keys.
#[tauri::command]
#[specta::specta]
pub fn import_openapi(root: String, path: String) -> AppResult<crate::import::ImportReport> {
    crate::import::openapi::import(&PathBuf::from(root), &PathBuf::from(path))
}

/// Import a Bruno collection directory (bruno.json at its root): folders,
/// seq-ordered requests, and environments as one vault's variants.
#[tauri::command]
#[specta::specta]
pub fn import_bruno(root: String, path: String) -> AppResult<crate::import::ImportReport> {
    crate::import::bruno::import(&PathBuf::from(root), &PathBuf::from(path))
}

/// Export the workspace's requests as a Postman v2.1 collection; returns the
/// request count. Vault keys become variables, secret values never leave.
#[tauri::command]
#[specta::specta]
pub fn export_postman(root: String, dest: String) -> AppResult<u32> {
    crate::export::postman::export(&PathBuf::from(root), &PathBuf::from(dest))
}

/// Export one vault variant's literal values as a .env file.
#[tauri::command]
#[specta::specta]
pub fn export_vault_env(vault_path: String, variant_id: String, dest: String) -> AppResult<()> {
    crate::export::env::export(&PathBuf::from(vault_path), &variant_id, &PathBuf::from(dest))
}

// ── OAuth ───────────────────────────────────────────────────────────────────

/// Run the vault's configured OAuth flow for one variant and store the token.
#[tauri::command]
#[specta::specta]
pub async fn oauth_begin(
    app: tauri::AppHandle,
    cancel: tauri::State<'_, crate::oauth::OauthCancel>,
    vault_path: String,
    variant_id: String,
) -> AppResult<()> {
    crate::oauth::begin(app, &cancel, std::path::Path::new(&vault_path), &variant_id).await
}

/// Abort a waiting browser sign-in.
#[tauri::command]
#[specta::specta]
pub fn oauth_cancel(cancel: tauri::State<'_, crate::oauth::OauthCancel>) {
    cancel.0.store(true, std::sync::atomic::Ordering::Relaxed);
}

#[tauri::command]
#[specta::specta]
pub fn oauth_status(vault_path: String, variant_id: String) -> AppResult<crate::oauth::OauthStatus> {
    crate::oauth::status(std::path::Path::new(&vault_path), &variant_id)
}

#[tauri::command]
#[specta::specta]
pub fn oauth_clear(vault_path: String, variant_id: String) -> AppResult<()> {
    crate::oauth::clear(std::path::Path::new(&vault_path), &variant_id)
}

#[tauri::command]
#[specta::specta]
pub fn export_curl(request: HttpRequest) -> String {
    curl::export(&request)
}

// ── Workspace ───────────────────────────────────────────────────────────────

/// A known workspace root for the switcher — its display name (folder basename)
/// and whether the directory still exists on disk (stale entries are dimmed).
#[derive(Debug, Clone, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct WorkspaceInfo {
    pub path: String,
    pub name: String,
    pub exists: bool,
}

/// Scaffold (if new), refresh the bundled agent guides, load, watch, and
/// remember a workspace at `root`. The single entry point shared by the
/// default-on-launch path and explicit workspace switches.
fn open_workspace_at(
    app: &tauri::AppHandle,
    watcher: &tauri::State<'_, crate::watch::WatcherState>,
    root: &std::path::Path,
) -> AppResult<Workspace> {
    workspace::ensure(root)?;
    vault_store::ensure(root)?;
    routine::store::ensure(root)?;
    // Refresh the bundled LLM/agent guides (llms.txt + CLAUDE.md) on version change.
    let _ = workspace::deploy_agent_guides(root);
    let ws = workspace::load(root)?;
    // Auto-refresh is best-effort: a failed watcher must not block opening.
    let _ = crate::watch::start(app, watcher, root);
    crate::storage::config::record_open(root);
    Ok(ws)
}

/// The workspace to open on launch: the last-opened one if it still exists,
/// otherwise the default `~/Relay` (created on first run).
fn startup_root() -> AppResult<PathBuf> {
    if let Some(last) = crate::storage::config::load().last {
        let path = PathBuf::from(&last);
        if path.is_dir() {
            return Ok(path);
        }
    }
    workspace::default_root()
}

#[tauri::command]
#[specta::specta]
pub fn open_default_workspace(
    app: tauri::AppHandle,
    watcher: tauri::State<'_, crate::watch::WatcherState>,
) -> AppResult<Workspace> {
    open_workspace_at(&app, &watcher, &startup_root()?)
}

/// Open (scaffolding if empty) an arbitrary workspace root — the switcher's
/// "Open…"/"New…" flows and recent-list entries all land here.
#[tauri::command]
#[specta::specta]
pub fn open_workspace(
    app: tauri::AppHandle,
    watcher: tauri::State<'_, crate::watch::WatcherState>,
    root: String,
) -> AppResult<Workspace> {
    open_workspace_at(&app, &watcher, &PathBuf::from(root))
}

/// The recent-workspaces list (most-recent-first) for the switcher.
#[tauri::command]
#[specta::specta]
pub fn list_workspaces() -> Vec<WorkspaceInfo> {
    crate::storage::config::load()
        .recent
        .into_iter()
        .map(|path| {
            let p = PathBuf::from(&path);
            let name = p
                .file_name()
                .and_then(|n| n.to_str())
                .unwrap_or("Relay")
                .to_string();
            let exists = p.is_dir();
            WorkspaceInfo { path, name, exists }
        })
        .collect()
}

/// Drop a workspace from the recent list (never touches files on disk). Returns
/// the pruned list.
#[tauri::command]
#[specta::specta]
pub fn forget_workspace(root: String) -> Vec<WorkspaceInfo> {
    crate::storage::config::forget(&PathBuf::from(root));
    list_workspaces()
}

/// Reload a workspace's tree without re-scaffolding — the external-edit refresh
/// path. Switching workspaces goes through [`open_workspace`] instead.
#[tauri::command]
#[specta::specta]
pub fn load_workspace(
    app: tauri::AppHandle,
    watcher: tauri::State<'_, crate::watch::WatcherState>,
    root: String,
) -> AppResult<Workspace> {
    let root = PathBuf::from(root);
    let ws = workspace::load(&root)?;
    let _ = crate::watch::start(&app, &watcher, &root);
    Ok(ws)
}

#[tauri::command]
#[specta::specta]
pub fn read_request(path: String) -> AppResult<RequestNode> {
    workspace::read_request(&PathBuf::from(path))
}

#[tauri::command]
#[specta::specta]
pub fn save_request(path: String, node: RequestNode) -> AppResult<()> {
    workspace::save_request(&PathBuf::from(path), &node)
}

#[tauri::command]
#[specta::specta]
pub fn create_request(parent_dir: String, name: String) -> AppResult<CreatedRequest> {
    let (node, path) = workspace::create_request(&PathBuf::from(parent_dir), &name)?;
    Ok(CreatedRequest {
        node,
        path: path.to_string_lossy().to_string(),
    })
}

#[tauri::command]
#[specta::specta]
pub fn create_folder(parent_dir: String, name: String) -> AppResult<String> {
    let path = workspace::create_folder(&PathBuf::from(parent_dir), &name)?;
    Ok(path.to_string_lossy().to_string())
}

#[tauri::command]
#[specta::specta]
pub fn rename_node(path: String, new_name: String) -> AppResult<String> {
    let dest = workspace::rename(&PathBuf::from(path), &new_name)?;
    Ok(dest.to_string_lossy().to_string())
}

#[tauri::command]
#[specta::specta]
pub fn duplicate_request(path: String) -> AppResult<CreatedRequest> {
    let (node, dest) = workspace::duplicate_request(&PathBuf::from(path))?;
    Ok(CreatedRequest {
        node,
        path: dest.to_string_lossy().to_string(),
    })
}

/// Paste a request snapshot into a directory under a fresh id.
#[tauri::command]
#[specta::specta]
pub fn paste_request(parent_dir: String, node: RequestNode) -> AppResult<CreatedRequest> {
    let (node, path) = workspace::paste_request(&PathBuf::from(parent_dir), &node)?;
    Ok(CreatedRequest {
        node,
        path: path.to_string_lossy().to_string(),
    })
}

/// Deep-copy a folder into a directory; contained requests get fresh ids.
#[tauri::command]
#[specta::specta]
pub fn paste_folder(src: String, dest_dir: String) -> AppResult<String> {
    let dest = workspace::paste_folder(&PathBuf::from(src), &PathBuf::from(dest_dir))?;
    Ok(dest.to_string_lossy().to_string())
}

/// Delete a request or folder. Routine steps referencing deleted requests are
/// first detached into isolated copies holding the request's final state;
/// returns the ids whose references were detached.
#[tauri::command]
#[specta::specta]
pub fn delete_node(root: String, path: String) -> AppResult<Vec<String>> {
    let p = PathBuf::from(&path);
    let snapshots = workspace::collect_requests(&p);
    workspace::delete_node(&p)?;
    routine::store::detach_references(&PathBuf::from(root), &snapshots)
}

#[tauri::command]
#[specta::specta]
pub fn move_node(path: String, new_parent_dir: String) -> AppResult<String> {
    let dest = workspace::move_node(&PathBuf::from(path), &PathBuf::from(new_parent_dir))?;
    Ok(dest.to_string_lossy().to_string())
}

/// Persist the manual sidebar order for a directory: the full list of entry
/// file names (requests and folders) in display order.
#[tauri::command]
#[specta::specta]
pub fn set_node_order(dir: String, names: Vec<String>) -> AppResult<()> {
    workspace::set_order(&PathBuf::from(dir), &names)
}

// ── Vaults & environments ────────────────────────────────────────────────────

#[tauri::command]
#[specta::specta]
pub fn list_vaults(root: String) -> AppResult<Vec<VaultFile>> {
    Ok(vault_store::list(&PathBuf::from(root))?
        .into_iter()
        .map(|(path, vault)| VaultFile {
            path: path.to_string_lossy().to_string(),
            vault,
        })
        .collect())
}

#[tauri::command]
#[specta::specta]
pub fn read_vault(path: String) -> AppResult<Vault> {
    vault_store::read(&PathBuf::from(path))
}

/// Save a vault. The file follows the vault's name (see vault::store::save),
/// so the settled vault and its possibly-moved path come back to the caller.
#[tauri::command]
#[specta::specta]
pub fn save_vault(path: String, vault: Vault) -> AppResult<VaultFile> {
    let (vault, dest) = vault_store::save(&PathBuf::from(path), &vault)?;
    Ok(VaultFile {
        path: dest.to_string_lossy().to_string(),
        vault,
    })
}

#[tauri::command]
#[specta::specta]
pub fn create_vault(root: String, name: String) -> AppResult<VaultFile> {
    let (vault, path) = vault_store::create(&PathBuf::from(root), &name)?;
    Ok(VaultFile {
        path: path.to_string_lossy().to_string(),
        vault,
    })
}

#[tauri::command]
#[specta::specta]
pub fn delete_vault(path: String) -> AppResult<()> {
    vault_store::delete(&PathBuf::from(path))
}

#[tauri::command]
#[specta::specta]
pub fn set_secret(vault_id: String, key: String, variant: String, value: String) -> AppResult<()> {
    vault::secret::set(&vault_id, &key, &variant, &value)
}

#[tauri::command]
#[specta::specta]
pub fn delete_secret(vault_id: String, key: String, variant: String) -> AppResult<()> {
    vault::secret::delete(&vault_id, &key, &variant)
}

/// Convert a secret key back to a plaintext key. Each `Secret` cell's stored
/// value is inlined into the vault document (read from the keychain here,
/// Rust-side) and the keychain copies are then purged; the settled, now
/// plaintext vault comes back. The value never crosses to the frontend *as a
/// secret* — only as the post-conversion plain value — so invariant #8 holds.
/// A deliberate, dialog-gated user action (VaultEditor).
#[tauri::command]
#[specta::specta]
pub fn demote_secret_key(vault_path: String, vault: Vault, key: String) -> AppResult<VaultFile> {
    let demoted = vault_store::demote_secret(vault, &key, &|v, k, var| vault::secret::get(v, k, var));
    let (settled, dest) = vault_store::save(&PathBuf::from(vault_path), &demoted)?;
    // The values live on disk now; drop the keychain copies across every variant.
    for variant in &settled.variants {
        let _ = vault::secret::delete(&settled.id, &key, &variant.id);
    }
    Ok(VaultFile {
        path: dest.to_string_lossy().to_string(),
        vault: settled,
    })
}

/// Reveal a reference's resolved value for the active (vault, variant) — the
/// sanctioned, explicit exception to invariant #8 (secrets never reach the
/// frontend). Only ever called by a deliberate user "Reveal" gesture in the
/// peek card; resolves exactly what a send would substitute, so an OAuth
/// token key returns its access token. Never used in suggestion pools,
/// clipboards, logs, reports, or the normal resolution path.
#[tauri::command]
#[specta::specta]
pub fn reveal_secret(vault_path: String, variant_id: String, key: String) -> AppResult<Option<String>> {
    Ok(vault_store::resolve_env(&PathBuf::from(vault_path), &variant_id)?.remove(&key))
}

/// Resolved variables for the active (vault, variant), with secrets masked.
#[tauri::command]
#[specta::specta]
pub fn resolve_env_preview(path: String, variant: String) -> AppResult<Vec<ResolvedVar>> {
    Ok(vault_store::preview(&PathBuf::from(path), &variant)?
        .into_iter()
        .map(|(key, value, secret)| ResolvedVar { key, value, secret })
        .collect())
}

// ── Response history ─────────────────────────────────────────────────────────

#[tauri::command]
#[specta::specta]
pub fn record_response(
    root: String,
    request_id: String,
    request: HttpRequest,
    response: HttpResponse,
) -> AppResult<HistorySummary> {
    history::record(&PathBuf::from(root), &request_id, &request, &response)
}

#[tauri::command]
#[specta::specta]
pub fn list_history(root: String, request_id: String, limit: u32) -> AppResult<Vec<HistorySummary>> {
    history::list(&PathBuf::from(root), &request_id, limit)
}

#[tauri::command]
#[specta::specta]
pub fn get_history_entry(root: String, id: String) -> AppResult<HistoryEntry> {
    history::get(&PathBuf::from(root), &id)
}

#[tauri::command]
#[specta::specta]
pub fn clear_history(root: String, request_id: String) -> AppResult<()> {
    history::clear(&PathBuf::from(root), &request_id)
}

/// Persist a routine's latest run (all step responses + timing) so reopening
/// the routine restores it. Keyed by the routine's stable id.
#[tauri::command]
#[specta::specta]
pub fn save_routine_run(
    root: String,
    routine_id: String,
    report: routine::run::RunReport,
) -> AppResult<()> {
    history::record_routine_run(&PathBuf::from(root), &routine_id, &report)
}

/// The last saved run for a routine, if any.
#[tauri::command]
#[specta::specta]
pub fn latest_routine_run(
    root: String,
    routine_id: String,
) -> AppResult<Option<routine::run::RunReport>> {
    history::latest_routine_run(&PathBuf::from(root), &routine_id)
}

// ── MCP ──────────────────────────────────────────────────────────────────────

#[tauri::command]
#[specta::specta]
pub fn list_mcp_servers(root: String) -> AppResult<Vec<McpServerConfig>> {
    mcp::store::list(&PathBuf::from(root))
}

#[tauri::command]
#[specta::specta]
pub fn save_mcp_servers(root: String, servers: Vec<McpServerConfig>) -> AppResult<()> {
    mcp::store::save(&PathBuf::from(root), &servers)
}

#[tauri::command]
#[specta::specta]
pub async fn mcp_connect(
    state: tauri::State<'_, McpState>,
    config: McpServerConfig,
) -> AppResult<McpServerInfo> {
    state.connect(&config).await
}

#[tauri::command]
#[specta::specta]
pub async fn mcp_disconnect(state: tauri::State<'_, McpState>, id: String) -> AppResult<()> {
    state.disconnect(&id).await;
    Ok(())
}

#[tauri::command]
#[specta::specta]
pub async fn mcp_is_connected(state: tauri::State<'_, McpState>, id: String) -> AppResult<bool> {
    Ok(state.is_connected(&id).await)
}

#[tauri::command]
#[specta::specta]
pub async fn mcp_list_tools(
    state: tauri::State<'_, McpState>,
    id: String,
) -> AppResult<Vec<McpTool>> {
    state.list_tools(&id).await
}

#[tauri::command]
#[specta::specta]
pub async fn mcp_list_resources(
    state: tauri::State<'_, McpState>,
    id: String,
) -> AppResult<Vec<McpResource>> {
    state.list_resources(&id).await
}

// ── Routines ─────────────────────────────────────────────────────────────────

#[tauri::command]
#[specta::specta]
pub fn list_routines(root: String) -> AppResult<Vec<RoutineNode>> {
    routine::store::tree(&PathBuf::from(root))
}

#[tauri::command]
#[specta::specta]
pub fn read_routine(path: String) -> AppResult<Routine> {
    routine::store::read(&PathBuf::from(path))
}

/// Save a routine. The file follows the routine's name (see store::save), so
/// the settled routine and its possibly-moved path come back to the caller.
#[tauri::command]
#[specta::specta]
pub fn save_routine(path: String, routine: Routine) -> AppResult<CreatedRoutine> {
    let (routine, dest) = routine::store::save(&PathBuf::from(path), &routine)?;
    Ok(CreatedRoutine {
        routine,
        path: dest.to_string_lossy().to_string(),
    })
}

/// Create a routine under `parent_dir` (the routines root or a subfolder).
#[tauri::command]
#[specta::specta]
pub fn create_routine(parent_dir: String, name: String) -> AppResult<CreatedRoutine> {
    let (routine, path) = routine::store::create(&PathBuf::from(parent_dir), &name)?;
    Ok(CreatedRoutine {
        routine,
        path: path.to_string_lossy().to_string(),
    })
}

/// Create a routine folder (a real directory) under `parent_dir`.
#[tauri::command]
#[specta::specta]
pub fn create_routine_folder(parent_dir: String, name: String) -> AppResult<String> {
    let path = routine::store::create_folder(&PathBuf::from(parent_dir), &name)?;
    Ok(path.to_string_lossy().to_string())
}

/// Rename a routine or folder; the file (and a routine's stored name) follow.
#[tauri::command]
#[specta::specta]
pub fn rename_routine_node(path: String, new_name: String) -> AppResult<String> {
    let dest = routine::store::rename_node(&PathBuf::from(path), &new_name)?;
    Ok(dest.to_string_lossy().to_string())
}

/// Move a routine or folder into `new_parent_dir`.
#[tauri::command]
#[specta::specta]
pub fn move_routine_node(path: String, new_parent_dir: String) -> AppResult<String> {
    let dest = routine::store::move_node(&PathBuf::from(path), &PathBuf::from(new_parent_dir))?;
    Ok(dest.to_string_lossy().to_string())
}

/// Persist a routines directory's manual sidebar order (`.order.yaml`).
#[tauri::command]
#[specta::specta]
pub fn set_routine_order(dir: String, names: Vec<String>) -> AppResult<()> {
    crate::storage::order::set_order(&PathBuf::from(dir), &names)
}

/// Paste a routine snapshot into `parent_dir` under a fresh id.
#[tauri::command]
#[specta::specta]
pub fn paste_routine(parent_dir: String, routine: Routine) -> AppResult<CreatedRoutine> {
    let (routine, path) = routine::store::paste(&PathBuf::from(parent_dir), &routine)?;
    Ok(CreatedRoutine {
        routine,
        path: path.to_string_lossy().to_string(),
    })
}

/// Deep-copy a routine folder into `dest_dir` (fresh ids inside).
#[tauri::command]
#[specta::specta]
pub fn paste_routine_folder(src: String, dest_dir: String) -> AppResult<String> {
    let path = routine::store::paste_folder(&PathBuf::from(src), &PathBuf::from(dest_dir))?;
    Ok(path.to_string_lossy().to_string())
}

/// Execute a routine (optionally up to and including `until_step`), streaming
/// per-step progress over the channel and returning the full run report.
/// The active environment's vault variables resolve as the lowest-priority
/// references; secret values are redacted from the report.
/// Resolve the active environment for a routine run: variables plus the
/// secret values that must be redacted from the report.
fn run_env(env: Option<EnvRef>) -> AppResult<(HashMap<String, String>, Vec<String>)> {
    match env {
        Some(env) => {
            let path = PathBuf::from(&env.vault_path);
            let vars = vault_store::resolve_env(&path, &env.variant)?;
            // Values of secret-flagged keys must never appear in the report.
            let vault = vault_store::read(&path)?;
            let secrets = vault
                .keys
                .iter()
                .filter(|k| k.secret)
                .filter_map(|k| vars.get(&k.key).cloned())
                .collect();
            Ok((vars, secrets))
        }
        None => Ok((Default::default(), Vec::new())),
    }
}

/// Cancel handle for the routine run in flight (the app runs one at a time).
#[derive(Default)]
pub struct RunControl(pub std::sync::Mutex<Option<tokio::sync::watch::Sender<bool>>>);

/// Reply channel for the interactive prompt the running routine is waiting on.
#[derive(Default)]
pub struct PendingInput(pub routine::run::PendingReply);

/// Answer the prompt the running routine is paused on. A no-op when nothing is
/// waiting (e.g. the run was cancelled first).
#[tauri::command]
#[specta::specta]
pub fn submit_run_input(
    pending: tauri::State<'_, PendingInput>,
    reply: routine::run::InputReply,
) {
    if let Some(tx) = pending.0.lock().unwrap().take() {
        let _ = tx.send(reply);
    }
}

impl RunControl {
    /// Arm a fresh cancel signal and hand back its receiver.
    fn arm(&self) -> tokio::sync::watch::Receiver<bool> {
        let (tx, rx) = tokio::sync::watch::channel(false);
        *self.0.lock().unwrap() = Some(tx);
        rx
    }

    fn disarm(&self) {
        self.0.lock().unwrap().take();
    }
}

/// Stop the routine run in flight, if any. The run resolves normally with a
/// "run cancelled" report — completed steps keep their records.
#[tauri::command]
#[specta::specta]
pub fn cancel_run(control: tauri::State<'_, RunControl>) {
    if let Some(tx) = control.0.lock().unwrap().as_ref() {
        let _ = tx.send(true);
    }
}

type ProgressSink = Box<dyn Fn(routine::run::RunProgress) + Send + Sync>;
type PromptSink = Box<dyn Fn(routine::run::RunPrompt) + Send + Sync>;

/// Wrap a run's two frontend channels as the progress + prompt sinks the runner
/// emits into (shared by `run_routine` and `run_routine_steps`).
fn run_sinks(
    on_progress: tauri::ipc::Channel<routine::run::RunProgress>,
    on_prompt: tauri::ipc::Channel<routine::run::RunPrompt>,
) -> (ProgressSink, PromptSink) {
    (
        Box::new(move |p| {
            let _ = on_progress.send(p);
        }),
        Box::new(move |p| {
            let _ = on_prompt.send(p);
        }),
    )
}

#[tauri::command]
#[specta::specta]
#[allow(clippy::too_many_arguments)] // Tauri injects state; the rest is the run contract
pub async fn run_routine(
    control: tauri::State<'_, RunControl>,
    pending: tauri::State<'_, PendingInput>,
    root: String,
    routine: Routine,
    until_step: Option<String>,
    seed: Vec<routine::run::StepRunRecord>,
    env: Option<EnvRef>,
    on_progress: tauri::ipc::Channel<routine::run::RunProgress>,
    on_prompt: tauri::ipc::Channel<routine::run::RunPrompt>,
) -> AppResult<routine::run::RunReport> {
    let (vault_vars, secret_values) = run_env(env)?;
    let cancel = control.arm();
    let (emit, emit_prompt) = run_sinks(on_progress, on_prompt);
    let report = routine::run::run(
        &PathBuf::from(root),
        &routine,
        until_step,
        &seed,
        vault_vars,
        secret_values,
        Some(cancel),
        pending.0.clone(),
        emit,
        emit_prompt,
    )
    .await;
    control.disarm();
    report
}

/// Execute only the listed steps (in order) against a context rebuilt from
/// `seed` — the previous run's records. Powers "run this step" on the canvas.
#[tauri::command]
#[specta::specta]
#[allow(clippy::too_many_arguments)] // Tauri injects state; the rest is the run contract
pub async fn run_routine_steps(
    control: tauri::State<'_, RunControl>,
    pending: tauri::State<'_, PendingInput>,
    root: String,
    routine: Routine,
    step_ids: Vec<String>,
    seed: Vec<routine::run::StepRunRecord>,
    env: Option<EnvRef>,
    on_progress: tauri::ipc::Channel<routine::run::RunProgress>,
    on_prompt: tauri::ipc::Channel<routine::run::RunPrompt>,
) -> AppResult<routine::run::RunReport> {
    let (vault_vars, secret_values) = run_env(env)?;
    let cancel = control.arm();
    let (emit, emit_prompt) = run_sinks(on_progress, on_prompt);
    let report = routine::run::run_steps(
        &PathBuf::from(root),
        &routine,
        &step_ids,
        &seed,
        vault_vars,
        secret_values,
        Some(cancel),
        pending.0.clone(),
        emit,
        emit_prompt,
    )
    .await;
    control.disarm();
    report
}

/// Copy a routine alongside itself as "<name> copy".
#[tauri::command]
#[specta::specta]
pub fn duplicate_routine(path: String) -> AppResult<CreatedRoutine> {
    let (routine, dest) = routine::store::duplicate(&PathBuf::from(path))?;
    Ok(CreatedRoutine {
        routine,
        path: dest.to_string_lossy().to_string(),
    })
}

/// Delete a routine file or a whole routine folder tree.
#[tauri::command]
#[specta::specta]
pub fn delete_routine(path: String) -> AppResult<()> {
    routine::store::delete_node(&PathBuf::from(path))
}

// ── File access ──────────────────────────────────────────────────────────────
// The workspace is plain files on disk; these commands hand them back to the
// OS — reveal in the file manager, or open in an installed external editor.

/// External editors the context menu knows how to target.
/// (id, macOS app bundle name, CLI fallback for other platforms)
const EDITORS: &[(&str, &str, &str)] = &[
    ("vscode", "Visual Studio Code", "code"),
    ("cursor", "Cursor", "cursor"),
];

#[cfg(target_os = "macos")]
fn editor_installed(app: &str, _cli: &str) -> bool {
    let bundle = format!("{app}.app");
    if PathBuf::from("/Applications").join(&bundle).exists() {
        return true;
    }
    dirs::home_dir().is_some_and(|h| h.join("Applications").join(&bundle).exists())
}

#[cfg(not(target_os = "macos"))]
fn editor_installed(_app: &str, cli: &str) -> bool {
    std::process::Command::new(cli)
        .arg("--version")
        .output()
        .is_ok()
}

/// Reveal a workspace file (or folder) in Finder / the OS file manager.
#[tauri::command]
#[specta::specta]
pub fn reveal_in_finder(path: String) -> AppResult<()> {
    tauri_plugin_opener::reveal_item_in_dir(&path).map_err(|e| AppError::Io(e.to_string()))
}

/// Editor ids from `EDITORS` that are installed — menu items only show for
/// these, so the actions never fail on a missing app.
#[tauri::command]
#[specta::specta]
pub fn available_editors() -> Vec<String> {
    EDITORS
        .iter()
        .filter(|(_, app, cli)| editor_installed(app, cli))
        .map(|(id, ..)| (*id).to_string())
        .collect()
}

/// Open a workspace file in one of the known external editors.
#[tauri::command]
#[specta::specta]
pub fn open_in_editor(editor: String, path: String) -> AppResult<()> {
    let Some((_, app, cli)) = EDITORS.iter().find(|(id, ..)| *id == editor) else {
        return Err(AppError::InvalidRequest(format!("unknown editor `{editor}`")));
    };
    open_with(app, cli, &path)
}

#[cfg(target_os = "macos")]
fn open_with(app: &str, _cli: &str, path: &str) -> AppResult<()> {
    let status = std::process::Command::new("open")
        .args(["-a", app, path])
        .status()
        .map_err(|e| AppError::Io(e.to_string()))?;
    if status.success() {
        Ok(())
    } else {
        Err(AppError::Io(format!("`open -a {app}` failed")))
    }
}

#[cfg(not(target_os = "macos"))]
fn open_with(_app: &str, cli: &str, path: &str) -> AppResult<()> {
    std::process::Command::new(cli)
        .arg(path)
        .spawn()
        .map(|_| ())
        .map_err(|e| AppError::Io(e.to_string()))
}

// ── Claude Code launcher ─────────────────────────────────────────────────────
// Open the workspace in Claude Code (`claude`) inside a terminal of choice. The
// terminals we can script (Terminal.app, iTerm) auto-run `claude`; others open
// at the project directory and the operator runs it.

/// Terminal emulators the launcher knows how to target. (id, macOS app bundle.)
const TERMINALS: &[(&str, &str)] = &[
    ("terminal", "Terminal"),
    ("iterm", "iTerm"),
    ("ghostty", "Ghostty"),
    ("warp", "Warp"),
    ("kitty", "kitty"),
    ("alacritty", "Alacritty"),
    ("wezterm", "WezTerm"),
    ("hyper", "Hyper"),
];

/// A detected terminal the launcher can open Claude Code in.
#[derive(serde::Serialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct TerminalApp {
    pub id: String,
    pub name: String,
}

/// Whether the `claude` CLI is installed. Resolved through the login shell so
/// the reduced PATH of a macOS GUI app doesn't hide a shell-installed binary.
#[tauri::command]
#[specta::specta]
pub fn claude_available() -> bool {
    let shell = std::env::var("SHELL").unwrap_or_else(|_| "/bin/zsh".into());
    std::process::Command::new(shell)
        .args(["-lc", "command -v claude"])
        .output()
        .map(|o| o.status.success() && !o.stdout.is_empty())
        .unwrap_or(false)
}

/// Installed terminals from `TERMINALS` (Terminal.app is always present on macOS).
#[tauri::command]
#[specta::specta]
pub fn available_terminals() -> Vec<TerminalApp> {
    TERMINALS
        .iter()
        .filter(|(id, app)| *id == "terminal" || terminal_installed(app))
        .map(|(id, app)| TerminalApp { id: (*id).to_string(), name: (*app).to_string() })
        .collect()
}

#[cfg(target_os = "macos")]
fn terminal_installed(app: &str) -> bool {
    let bundle = format!("{app}.app");
    PathBuf::from("/Applications").join(&bundle).exists()
        || dirs::home_dir().is_some_and(|h| h.join("Applications").join(&bundle).exists())
}

#[cfg(not(target_os = "macos"))]
fn terminal_installed(_app: &str) -> bool {
    false
}

/// Open `project_path` in Claude Code inside the chosen terminal.
#[tauri::command]
#[specta::specta]
pub fn open_in_claude_code(terminal: String, project_path: String) -> AppResult<()> {
    let Some((_, app)) = TERMINALS.iter().find(|(id, _)| *id == terminal) else {
        return Err(AppError::InvalidRequest(format!("unknown terminal `{terminal}`")));
    };
    launch_claude(&terminal, app, &project_path)
}

#[cfg(target_os = "macos")]
fn launch_claude(id: &str, app: &str, project_path: &str) -> AppResult<()> {
    // Single-quote the path for the shell; a literal ' becomes '\'' .
    let quoted = format!("'{}'", project_path.replace('\'', "'\\''"));
    let command = format!("cd {quoted} && claude");
    let script = match id {
        "terminal" => format!(
            "tell application \"Terminal\"\nactivate\ndo script \"{}\"\nend tell",
            command.replace('"', "\\\"")
        ),
        "iterm" => format!(
            "tell application \"iTerm\"\nactivate\ncreate window with default profile\n\
             tell current session of current window to write text \"{}\"\nend tell",
            command.replace('"', "\\\"")
        ),
        // Not scriptable — open the terminal at the directory; the operator runs claude.
        _ => {
            let status = std::process::Command::new("open")
                .args(["-a", app, project_path])
                .status()
                .map_err(|e| AppError::Io(e.to_string()))?;
            return status
                .success()
                .then_some(())
                .ok_or_else(|| AppError::Io(format!("`open -a {app}` failed")));
        }
    };
    let status = std::process::Command::new("osascript")
        .args(["-e", &script])
        .status()
        .map_err(|e| AppError::Io(e.to_string()))?;
    status
        .success()
        .then_some(())
        .ok_or_else(|| AppError::Io("failed to launch the terminal".into()))
}

#[cfg(not(target_os = "macos"))]
fn launch_claude(_id: &str, _app: &str, _project_path: &str) -> AppResult<()> {
    Err(AppError::InvalidRequest("only supported on macOS".into()))
}

// ── On-device AI ─────────────────────────────────────────────────────────────

#[tauri::command]
#[specta::specta]
pub async fn ai_available() -> bool {
    ai::available().await
}

#[tauri::command]
#[specta::specta]
pub async fn ai_suggest_name(
    kind: String,
    context: String,
    existing: Vec<String>,
) -> AppResult<Option<String>> {
    ai::suggest_name(&kind, &context, existing).await
}

#[tauri::command]
#[specta::specta]
pub async fn mcp_call_tool(
    state: tauri::State<'_, McpState>,
    id: String,
    name: String,
    arguments_json: String,
) -> AppResult<McpToolResult> {
    let args = if arguments_json.trim().is_empty() {
        serde_json::json!({})
    } else {
        serde_json::from_str(&arguments_json)
            .map_err(|e| crate::error::AppError::InvalidRequest(format!("arguments: {e}")))?
    };
    state.call_tool(&id, &name, args).await
}

// ── Webhook listener ────────────────────────────────────────────────────────

/// The workspace's webhook channel URL, minting one on first use.
#[tauri::command]
#[specta::specta]
pub fn webhook_channel(root: String) -> AppResult<String> {
    webhook::channel_url(&PathBuf::from(root))
}

/// Mint a fresh channel URL (the old one leaked or collects spam). The
/// frontend disarms/re-arms around this.
#[tauri::command]
#[specta::specta]
pub fn webhook_regenerate(root: String) -> AppResult<String> {
    webhook::regenerate_channel(&PathBuf::from(root))
}

/// Start listening on `url`; captures persist to `root`'s history DB and
/// stream back as `WebhookCapture` events, connection state as
/// `WebhookStatus` events. Replaces any armed session.
#[tauri::command]
#[specta::specta]
pub fn webhook_arm(
    app: tauri::AppHandle,
    state: tauri::State<'_, WebhookState>,
    root: String,
    url: String,
) {
    webhook::arm(&app, &state, PathBuf::from(root), url);
}

/// Stop the armed listener, if any.
#[tauri::command]
#[specta::specta]
pub fn webhook_disarm(state: tauri::State<'_, WebhookState>) {
    webhook::disarm(&state);
}

/// Persisted captures, newest first.
#[tauri::command]
#[specta::specta]
pub fn list_webhook_captures(root: String, limit: u32) -> AppResult<Vec<webhook::WebhookCapture>> {
    history::list_webhook_captures(&PathBuf::from(root), limit)
}

#[tauri::command]
#[specta::specta]
pub fn delete_webhook_capture(root: String, id: String) -> AppResult<()> {
    history::delete_webhook_capture(&PathBuf::from(root), &id)
}

#[tauri::command]
#[specta::specta]
pub fn clear_webhook_captures(root: String) -> AppResult<()> {
    history::clear_webhook_captures(&PathBuf::from(root))
}

// ── Cookies ─────────────────────────────────────────────────────────────────

/// The session cookie jar's contents (memory only, cleared on quit).
#[tauri::command]
#[specta::specta]
pub fn list_cookies() -> Vec<http::cookies::CookieInfo> {
    http::cookies::list()
}

#[tauri::command]
#[specta::specta]
pub fn delete_cookie(domain: String, path: String, name: String) {
    http::cookies::remove(&domain, &path, &name);
}

#[tauri::command]
#[specta::specta]
pub fn clear_cookies() {
    http::cookies::clear();
}
