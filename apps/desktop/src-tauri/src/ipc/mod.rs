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
use crate::mcp::protocol::{
    McpResource, McpServeConfig, McpServeStatus, McpServerConfig, McpServerInfo, McpTool,
    McpToolResult,
};
use crate::mcp::{self, McpState};
use crate::routine::{self, Routine, RoutineNode};
use crate::storage::workspace;
use crate::storage::{RequestNode, Workspace};
use crate::undo::{UndoApplied, UndoState, UndoStatus};
use crate::vault::{self, store as vault_store, Vault};
use crate::webhook::{self, WebhookState};

// ── Undo enrollment helpers ──────────────────────────────────────────────────
// Every workspace/routine mutation below runs through `UndoState::record`
// (CLAUDE.md system #7, docs/design/undo.md). The watch set is the paths the
// operation may touch; destinations only known afterwards are adopted.

/// The `.order.yaml` governing `path`'s position among its siblings.
fn sibling_order(path: &std::path::Path) -> Option<PathBuf> {
    path.parent()
        .map(|dir| dir.join(crate::storage::order::ORDER_FILE))
}

/// Watch set for tree nodes: the nodes themselves plus each parent's order
/// file, de-duplicated.
fn nodes_watch(paths: &[PathBuf]) -> Vec<PathBuf> {
    let mut watch: Vec<PathBuf> = Vec::new();
    for path in paths {
        for candidate in [Some(path.clone()), sibling_order(path)]
            .into_iter()
            .flatten()
        {
            if !watch.contains(&candidate) {
                watch.push(candidate);
            }
        }
    }
    watch
}

/// Order files only — for operations that leave their sources untouched
/// (duplicates slot the copy into the parent's manual order).
fn orders_watch(paths: &[PathBuf]) -> Vec<PathBuf> {
    let mut watch: Vec<PathBuf> = Vec::new();
    for order in paths.iter().filter_map(|p| sibling_order(p)) {
        if !watch.contains(&order) {
            watch.push(order);
        }
    }
    watch
}

/// "delete request" / "delete folder" / "delete 3 items" — the transaction
/// label a toast or the palette shows after "Undid …" / "Undo …".
fn batch_label(
    verb: &str,
    paths: &[PathBuf],
    kind: fn(&std::path::Path) -> &'static str,
) -> String {
    match paths {
        [only] => format!("{verb} {}", kind(only)),
        many => format!("{verb} {} items", many.len()),
    }
}

fn request_kind(path: &std::path::Path) -> &'static str {
    if path.is_dir() {
        "folder"
    } else {
        "request"
    }
}

fn routine_kind(path: &std::path::Path) -> &'static str {
    if path.is_dir() {
        "folder"
    } else {
        "routine"
    }
}

fn into_paths(paths: Vec<String>) -> Vec<PathBuf> {
    paths.into_iter().map(PathBuf::from).collect()
}

fn path_str(path: &std::path::Path) -> String {
    path.to_string_lossy().to_string()
}

/// A node moved by [`move_nodes`] / [`move_routine_nodes`]: the frontend
/// remaps its held paths from these pairs.
#[derive(Debug, Clone, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct MovedNode {
    pub from: String,
    pub to: String,
}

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

/// The persisted UI language tag, if the user (or first-run detection) has
/// chosen one. The frontend falls back to the system locale when None.
#[tauri::command]
#[specta::specta]
pub fn app_language() -> Option<String> {
    crate::storage::config::load().language
}

/// Persist the UI language and rebuild the native menu to match. The tag is
/// normalized through [`crate::menu::Locale`], so junk input folds to "en".
#[tauri::command]
#[specta::specta]
pub fn set_app_language(app: tauri::AppHandle, language: String) -> AppResult<()> {
    let locale = crate::menu::Locale::from_tag(&language);
    let mut config = crate::storage::config::load();
    config.language = Some(locale.tag().to_string());
    crate::storage::config::save(&config)?;
    let menu = crate::menu::build(&app, locale).map_err(|e| AppError::Io(e.to_string()))?;
    app.set_menu(menu).map_err(|e| AppError::Io(e.to_string()))?;
    Ok(())
}

/// Cancel handles for in-flight sends, keyed by request id — sends from
/// different requests run concurrently and stop independently. The token
/// keeps a finished send from sweeping away a successor under the same id.
#[derive(Default)]
pub struct SendControl {
    seq: std::sync::atomic::AtomicU64,
    live: std::sync::Mutex<HashMap<String, (u64, tokio::sync::watch::Sender<bool>)>>,
}

/// The workspace root currently open in the window. Frontend-driven sends carry
/// the request but not the root, so we record it on open and read it here to
/// resolve machine-local network settings (proxy / mTLS / CA) at send time.
#[derive(Default)]
pub struct ActiveWorkspace(std::sync::Mutex<Option<PathBuf>>);

impl ActiveWorkspace {
    fn set(&self, root: &std::path::Path) {
        *self.0.lock().unwrap() = Some(root.to_path_buf());
    }

    /// The active workspace's resolved network context (empty when no workspace
    /// is open — i.e. no proxy or client cert applied).
    fn network(&self) -> crate::storage::network::NetworkContext {
        self.0
            .lock()
            .unwrap()
            .as_deref()
            .map(crate::storage::network::context_for)
            .unwrap_or_default()
    }
}

#[tauri::command]
#[specta::specta]
pub async fn send_request(
    control: tauri::State<'_, SendControl>,
    active: tauri::State<'_, ActiveWorkspace>,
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

    let net = active.network();
    let token = control.seq.fetch_add(1, std::sync::atomic::Ordering::Relaxed);
    let (tx, rx) = tokio::sync::watch::channel(false);
    // A rare same-id resend supersedes (and stops) the previous send.
    if let Some((_, old)) = control.live.lock().unwrap().insert(send_id.clone(), (token, tx)) {
        let _ = old.send(true);
    }
    let result = http::engine::send_with_cancel(request, &net, rx).await;
    {
        let mut live = control.live.lock().unwrap();
        if live.get(&send_id).is_some_and(|(t, _)| *t == token) {
            live.remove(&send_id);
        }
    }
    result
}

/// The standard GraphQL introspection document — asks the endpoint to describe
/// its own schema so the editor can offer field/argument completion.
const INTROSPECTION_QUERY: &str = r#"query IntrospectionQuery { __schema { queryType { name } mutationType { name } subscriptionType { name } types { ...FullType } directives { name description locations args { ...InputValue } } } }
fragment FullType on __Type { kind name description fields(includeDeprecated: true) { name description args { ...InputValue } type { ...TypeRef } isDeprecated deprecationReason } inputFields { ...InputValue } interfaces { ...TypeRef } enumValues(includeDeprecated: true) { name description isDeprecated deprecationReason } possibleTypes { ...TypeRef } }
fragment InputValue on __InputValue { name description type { ...TypeRef } defaultValue }
fragment TypeRef on __Type { kind name ofType { kind name ofType { kind name ofType { kind name ofType { kind name ofType { kind name ofType { kind name ofType { kind name } } } } } } } }"#;

/// Introspect a GraphQL endpoint: send the standard introspection query against
/// the request's URL/headers/auth (env-resolved like a real send, so authed and
/// vault-backed endpoints work) and return the raw introspection JSON for the
/// editor to build a schema from. Not cancellable — introspection is quick and
/// the frontend caches the result per URL.
#[tauri::command]
#[specta::specta]
pub async fn introspect_graphql(
    active: tauri::State<'_, ActiveWorkspace>,
    request: HttpRequest,
    env: Option<EnvRef>,
) -> AppResult<String> {
    let mut request = match env {
        Some(env) => {
            crate::oauth::ensure_fresh(std::path::Path::new(&env.vault_path), &env.variant).await?;
            let vars = vault_store::resolve_env(&PathBuf::from(&env.vault_path), &env.variant)?;
            vault::resolve::interpolate_request(&request, &vars)
        }
        None => request,
    };
    // Introspection is always a POST of the introspection query, whatever the
    // request's own method/body were.
    request.method = "POST".into();
    request.body = crate::http::types::RequestBody::Graphql {
        query: INTROSPECTION_QUERY.into(),
        variables: String::new(),
    };
    let response = http::engine::send(request, &active.network()).await?;
    match response.body {
        crate::http::types::ResponseBody::Text { text } => Ok(text),
        _ => Err(AppError::InvalidRequest("endpoint returned a non-text response".into())),
    }
}

/// Stop the in-flight send for this request id, if any.
#[tauri::command]
#[specta::specta]
pub fn cancel_send(control: tauri::State<'_, SendControl>, send_id: String) {
    if let Some((_, tx)) = control.live.lock().unwrap().remove(&send_id) {
        let _ = tx.send(true);
    }
}

// ── Network settings (machine-local, per workspace) ───────────────────────────

use crate::storage::network::{self, CertFormat, ClientCert, ProxyConfig};

/// Proxy as shown to the frontend: the password never crosses, only whether one
/// is stored (mirrors the vault's secret discipline — invariant #8).
#[derive(Debug, Clone, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct ProxyView {
    pub url: String,
    pub no_proxy: Vec<String>,
    pub username: Option<String>,
    pub has_password: bool,
}

#[derive(Debug, Clone, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct NetworkSettingsView {
    pub proxy: Option<ProxyView>,
    pub client_certs: Vec<ClientCert>,
    pub extra_ca_certs: Vec<String>,
    /// Pinned DNS server IP, or `None` for the system resolver.
    pub dns: Option<String>,
}

/// The non-secret proxy fields the frontend can set.
#[derive(Debug, Clone, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct ProxyInput {
    pub url: String,
    #[serde(default)]
    pub no_proxy: Vec<String>,
    pub username: Option<String>,
}

/// How a write-only secret changes across an edit: leave it, remove it, or
/// replace it. Lets the UI save proxy fields without re-entering the password.
#[derive(Debug, Clone, Deserialize, Type)]
#[serde(tag = "type", rename_all = "camelCase")]
pub enum SecretUpdate {
    Keep,
    Clear,
    Set { value: String },
}

/// This workspace's network settings, secrets redacted to presence booleans.
#[tauri::command]
#[specta::specta]
pub fn network_settings(root: String) -> NetworkSettingsView {
    let root = PathBuf::from(root);
    let settings = network::load(&root);
    NetworkSettingsView {
        proxy: settings.proxy.map(|p| ProxyView {
            has_password: network::proxy_password(&root).is_some(),
            url: p.url,
            no_proxy: p.no_proxy,
            username: p.username,
        }),
        client_certs: settings.client_certs,
        extra_ca_certs: settings.extra_ca_certs,
        dns: settings.dns,
    }
}

/// Set or clear the proxy. `None` removes it (and drops any stored password);
/// otherwise the password `SecretUpdate` decides the keychain side-effect.
#[tauri::command]
#[specta::specta]
pub fn save_network_proxy(
    root: String,
    proxy: Option<ProxyInput>,
    password: SecretUpdate,
) -> AppResult<()> {
    let root = PathBuf::from(root);
    let mut settings = network::load(&root);
    match proxy {
        None => {
            settings.proxy = None;
            network::save(&root, &settings)?;
            network::delete_proxy_password(&root)?;
        }
        Some(p) => {
            settings.proxy = Some(ProxyConfig {
                url: p.url,
                no_proxy: p.no_proxy,
                username: p.username,
            });
            network::save(&root, &settings)?;
            match password {
                SecretUpdate::Keep => {}
                SecretUpdate::Clear => network::delete_proxy_password(&root)?,
                SecretUpdate::Set { value } => network::set_proxy_password(&root, &value)?,
            }
        }
    }
    Ok(())
}

/// Add (new id) or update (matching id) a client certificate. Returns the id.
#[tauri::command]
#[specta::specta]
pub fn save_client_cert(
    root: String,
    id: Option<String>,
    host: String,
    path: String,
) -> AppResult<String> {
    let root = PathBuf::from(root);
    let mut settings = network::load(&root);
    let id = id.unwrap_or_else(|| uuid::Uuid::new_v4().simple().to_string());
    let cert = ClientCert { id: id.clone(), host, path, format: CertFormat::Pem };
    match settings.client_certs.iter_mut().find(|c| c.id == id) {
        Some(existing) => *existing = cert,
        None => settings.client_certs.push(cert),
    }
    network::save(&root, &settings)?;
    Ok(id)
}

/// Remove a client certificate by id.
#[tauri::command]
#[specta::specta]
pub fn delete_client_cert(root: String, id: String) -> AppResult<()> {
    let root = PathBuf::from(root);
    let mut settings = network::load(&root);
    settings.client_certs.retain(|c| c.id != id);
    network::save(&root, &settings)
}

/// Replace the list of extra trusted CA certificate paths.
#[tauri::command]
#[specta::specta]
pub fn save_extra_ca_certs(root: String, paths: Vec<String>) -> AppResult<()> {
    let root = PathBuf::from(root);
    let mut settings = network::load(&root);
    settings.extra_ca_certs = paths;
    network::save(&root, &settings)
}

/// Pin (or clear) the DNS server to resolve through. An empty/blank string
/// clears it, falling back to the system resolver.
#[tauri::command]
#[specta::specta]
pub fn save_network_dns(root: String, dns: Option<String>) -> AppResult<()> {
    let root = PathBuf::from(root);
    let mut settings = network::load(&root);
    settings.dns = dns.map(|s| s.trim().to_string()).filter(|s| !s.is_empty());
    network::save(&root, &settings)
}

// ── curl ─────────────────────────────────────────────────────────────────────

#[tauri::command]
#[specta::specta]
pub fn import_curl(command: String) -> AppResult<HttpRequest> {
    curl::parse(&command)
}

/// One transaction per import: everything an importer writes lands under the
/// requests and vaults directories, so those two subtrees are the watch set.
/// (An import-created vault is plaintext-only, so removing its file on undo
/// is clean; flagging a key secret later changes the file, and the conflict
/// check then refuses the undo.)
fn record_import(
    undo: &UndoState,
    root: &std::path::Path,
    run: impl FnOnce() -> AppResult<crate::import::ImportReport>,
) -> AppResult<crate::import::ImportReport> {
    let watch = [root.join("requests"), root.join("vaults")];
    undo.record("import", None, &watch, |_| run())
}

/// Import a Postman v2.x collection file into the workspace: a folder of
/// request files (collection order pinned) plus a vault from its variables.
#[tauri::command]
#[specta::specta]
pub fn import_postman(
    undo: tauri::State<'_, UndoState>,
    root: String,
    path: String,
) -> AppResult<crate::import::ImportReport> {
    let root = PathBuf::from(root);
    record_import(&undo, &root, || {
        crate::import::postman::import(&root, &PathBuf::from(path))
    })
}

/// Import an OpenAPI 3.x spec (JSON or YAML): a folder per tag, one request
/// per operation, plus a vault with baseUrl and security keys.
#[tauri::command]
#[specta::specta]
pub fn import_openapi(
    undo: tauri::State<'_, UndoState>,
    root: String,
    path: String,
) -> AppResult<crate::import::ImportReport> {
    let root = PathBuf::from(root);
    record_import(&undo, &root, || {
        crate::import::openapi::import(&root, &PathBuf::from(path))
    })
}

/// Import a Bruno collection directory (bruno.json at its root): folders,
/// seq-ordered requests, and environments as one vault's variants.
#[tauri::command]
#[specta::specta]
pub fn import_bruno(
    undo: tauri::State<'_, UndoState>,
    root: String,
    path: String,
) -> AppResult<crate::import::ImportReport> {
    let root = PathBuf::from(root);
    record_import(&undo, &root, || {
        crate::import::bruno::import(&root, &PathBuf::from(path))
    })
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

/// Write a generated code bundle into `<dest>/<bundle_name>`. Env files are
/// composed here so secret values never cross to the frontend (CLAUDE.md #8).
#[tauri::command]
#[specta::specta]
pub fn export_code_bundle(
    dest: String,
    bundle_name: String,
    files: Vec<crate::export::code_bundle::BundleFile>,
    env: Option<crate::export::code_bundle::BundleEnvSpec>,
) -> AppResult<crate::export::code_bundle::CodeBundleReport> {
    let (dir, files) = crate::export::code_bundle::write_bundle(
        &PathBuf::from(dest),
        &bundle_name,
        &files,
        env.as_ref(),
    )?;
    Ok(crate::export::code_bundle::CodeBundleReport {
        dir: dir.to_string_lossy().into_owned(),
        files,
    })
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
    // Point the undo journal here; switching roots clears it.
    tauri::Manager::state::<UndoState>(app).rebind(root);
    // Remember the active root so sends can resolve this workspace's network settings.
    tauri::Manager::state::<ActiveWorkspace>(app).set(root);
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
pub fn save_request(
    undo: tauri::State<'_, UndoState>,
    path: String,
    node: RequestNode,
) -> AppResult<()> {
    let p = PathBuf::from(&path);
    // Coalesced by path: a debounced typing burst is one undo step.
    let coalesce = Some(format!("save-request:{path}"));
    undo.record("edit request", coalesce, std::slice::from_ref(&p), |_| {
        workspace::save_request(&p, &node)
    })
}

#[tauri::command]
#[specta::specta]
pub fn create_request(
    undo: tauri::State<'_, UndoState>,
    parent_dir: String,
    name: String,
) -> AppResult<CreatedRequest> {
    undo.record("new request", None, &[], |tx| {
        let (node, path) = workspace::create_request(&PathBuf::from(parent_dir), &name)?;
        tx.adopt(&path);
        Ok(CreatedRequest {
            node,
            path: path_str(&path),
        })
    })
}

#[tauri::command]
#[specta::specta]
pub fn create_folder(
    undo: tauri::State<'_, UndoState>,
    parent_dir: String,
    name: String,
) -> AppResult<String> {
    undo.record("new folder", None, &[], |tx| {
        let path = workspace::create_folder(&PathBuf::from(parent_dir), &name)?;
        tx.adopt(&path);
        Ok(path_str(&path))
    })
}

#[tauri::command]
#[specta::specta]
pub fn rename_node(
    undo: tauri::State<'_, UndoState>,
    path: String,
    new_name: String,
) -> AppResult<String> {
    let p = PathBuf::from(path);
    let label = format!("rename {}", request_kind(&p));
    undo.record(&label, None, &nodes_watch(std::slice::from_ref(&p)), |tx| {
        let dest = workspace::rename(&p, &new_name)?;
        tx.adopt(&dest);
        Ok(path_str(&dest))
    })
}

/// Copy each request to a "<name> copy" alongside its source. A source that
/// vanished mid-batch is skipped, matching the sidebar's tolerance.
#[tauri::command]
#[specta::specta]
pub fn duplicate_requests(
    undo: tauri::State<'_, UndoState>,
    paths: Vec<String>,
) -> AppResult<Vec<CreatedRequest>> {
    let paths = into_paths(paths);
    let label = batch_label("duplicate", &paths, request_kind);
    // Sources don't change; only the copies (adopted) and order slots do.
    undo.record(&label, None, &orders_watch(&paths), |tx| {
        let mut created = Vec::new();
        for path in &paths {
            let Ok((node, dest)) = workspace::duplicate_request(path) else {
                continue;
            };
            tx.adopt(&dest);
            created.push(CreatedRequest {
                node,
                path: path_str(&dest),
            });
        }
        Ok(created)
    })
}

/// Paste a request snapshot into a directory under a fresh id.
#[tauri::command]
#[specta::specta]
pub fn paste_request(
    undo: tauri::State<'_, UndoState>,
    parent_dir: String,
    node: RequestNode,
) -> AppResult<CreatedRequest> {
    undo.record("paste request", None, &[], |tx| {
        let (node, path) = workspace::paste_request(&PathBuf::from(parent_dir), &node)?;
        tx.adopt(&path);
        Ok(CreatedRequest {
            node,
            path: path_str(&path),
        })
    })
}

/// Deep-copy a folder into a directory; contained requests get fresh ids.
#[tauri::command]
#[specta::specta]
pub fn paste_folder(
    undo: tauri::State<'_, UndoState>,
    src: String,
    dest_dir: String,
) -> AppResult<String> {
    undo.record("paste folder", None, &[], |tx| {
        let dest = workspace::paste_folder(&PathBuf::from(src), &PathBuf::from(dest_dir))?;
        tx.adopt(&dest);
        Ok(path_str(&dest))
    })
}

/// Delete requests/folders as one undoable transaction. Routine steps
/// referencing deleted requests are first detached into isolated copies
/// holding the request's final state; returns the ids whose references were
/// detached. A path a sibling folder already removed is skipped.
#[tauri::command]
#[specta::specta]
pub fn delete_nodes(
    undo: tauri::State<'_, UndoState>,
    root: String,
    paths: Vec<String>,
) -> AppResult<Vec<String>> {
    let root = PathBuf::from(root);
    let paths = into_paths(paths);
    let label = batch_label("delete", &paths, request_kind);
    // Detaching can rewrite any routine, so the routines tree rides along.
    let mut watch = nodes_watch(&paths);
    watch.push(routine::store::routines_dir(&root));
    undo.record(&label, None, &watch, |_| {
        let snapshots: Vec<_> = paths
            .iter()
            .flat_map(|p| workspace::collect_requests(p))
            .collect();
        for path in &paths {
            if path.exists() {
                workspace::delete_node(path)?;
            }
        }
        routine::store::detach_references(&root, &snapshots)
    })
}

/// Move requests/folders into `new_parent_dir` as one undoable transaction.
/// Invalid moves (a folder into its own subtree) are skipped; the returned
/// pairs tell the frontend how to remap its held paths.
#[tauri::command]
#[specta::specta]
pub fn move_nodes(
    undo: tauri::State<'_, UndoState>,
    paths: Vec<String>,
    new_parent_dir: String,
) -> AppResult<Vec<MovedNode>> {
    let parent = PathBuf::from(new_parent_dir);
    let paths = into_paths(paths);
    let label = batch_label("move", &paths, request_kind);
    undo.record(&label, None, &nodes_watch(&paths), |tx| {
        let mut moved = Vec::new();
        for path in &paths {
            let Ok(dest) = workspace::move_node(path, &parent) else {
                continue;
            };
            tx.adopt(&dest);
            moved.push(MovedNode {
                from: path_str(path),
                to: path_str(&dest),
            });
        }
        Ok(moved)
    })
}

/// Persist the manual sidebar order for a directory: the full list of entry
/// file names (requests and folders) in display order.
#[tauri::command]
#[specta::specta]
pub fn set_node_order(
    undo: tauri::State<'_, UndoState>,
    dir: String,
    names: Vec<String>,
) -> AppResult<()> {
    let dir = PathBuf::from(dir);
    let order = dir.join(crate::storage::order::ORDER_FILE);
    undo.record("reorder", None, &[order], |_| {
        workspace::set_order(&dir, &names)
    })
}

// ── Undo / redo ──────────────────────────────────────────────────────────────

/// Undo the newest journaled transaction (docs/design/undo.md). Refuses with
/// `Conflict` when the disk no longer matches what was recorded.
#[tauri::command]
#[specta::specta]
pub fn undo(state: tauri::State<'_, UndoState>) -> AppResult<UndoApplied> {
    state.undo()
}

#[tauri::command]
#[specta::specta]
pub fn redo(state: tauri::State<'_, UndoState>) -> AppResult<UndoApplied> {
    state.redo()
}

/// Stack-top labels for initial hydration; changes stream as `UndoStatus`
/// events afterwards.
#[tauri::command]
#[specta::specta]
pub fn undo_status(state: tauri::State<'_, UndoState>) -> UndoStatus {
    state.status()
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

// Relay's own MCP server (agents connect *to* Relay) ──────────────────────────

#[tauri::command]
#[specta::specta]
pub fn mcp_serve_config(root: String) -> AppResult<McpServeConfig> {
    mcp::store::serve_config(&PathBuf::from(root))
}

#[tauri::command]
#[specta::specta]
pub fn mcp_set_serve_config(root: String, config: McpServeConfig) -> AppResult<()> {
    mcp::store::set_serve_config(&PathBuf::from(root), &config)
}

fn serve_env(env: Option<EnvRef>) -> Option<mcp::serve::ActiveEnv> {
    env.map(|e| mcp::serve::ActiveEnv {
        vault_path: PathBuf::from(e.vault_path),
        variant: e.variant,
    })
}

/// Start Relay's MCP server for `root`, replacing any server already running
/// (a workspace switch re-points it). Returns the bound port.
#[tauri::command]
#[specta::specta]
pub async fn mcp_serve_start(
    app: tauri::AppHandle,
    state: tauri::State<'_, mcp::serve::ServeState>,
    root: String,
    port: u16,
    env: Option<EnvRef>,
) -> AppResult<u16> {
    state
        .start(
            PathBuf::from(root),
            port,
            serve_env(env),
            mcp::serve::UndoHook::App(app),
        )
        .await
}

#[tauri::command]
#[specta::specta]
pub fn mcp_serve_stop(state: tauri::State<'_, mcp::serve::ServeState>) {
    state.stop();
}

#[tauri::command]
#[specta::specta]
pub fn mcp_serve_status(state: tauri::State<'_, mcp::serve::ServeState>) -> McpServeStatus {
    let port = state.port();
    McpServeStatus {
        running: port.is_some(),
        port: port.unwrap_or(0),
    }
}

/// Keep tool calls resolving against the environment selected in the app.
#[tauri::command]
#[specta::specta]
pub async fn mcp_serve_set_env(
    state: tauri::State<'_, mcp::serve::ServeState>,
    env: Option<EnvRef>,
) -> AppResult<()> {
    state.set_env(serve_env(env)).await;
    Ok(())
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
pub fn save_routine(
    undo: tauri::State<'_, UndoState>,
    path: String,
    routine: Routine,
) -> AppResult<CreatedRoutine> {
    let p = PathBuf::from(path);
    // Coalesced by the routine's stable id — the file can move mid-burst.
    let coalesce = format!("save-routine:{}", routine.id);
    undo.record(
        "edit routine",
        Some(coalesce),
        &nodes_watch(std::slice::from_ref(&p)),
        |tx| {
            let (routine, dest) = routine::store::save(&p, &routine)?;
            tx.adopt(&dest);
            Ok(CreatedRoutine {
                routine,
                path: path_str(&dest),
            })
        },
    )
}

/// Create a routine under `parent_dir` (the routines root or a subfolder).
#[tauri::command]
#[specta::specta]
pub fn create_routine(
    undo: tauri::State<'_, UndoState>,
    parent_dir: String,
    name: String,
) -> AppResult<CreatedRoutine> {
    undo.record("new routine", None, &[], |tx| {
        let (routine, path) = routine::store::create(&PathBuf::from(parent_dir), &name)?;
        tx.adopt(&path);
        Ok(CreatedRoutine {
            routine,
            path: path_str(&path),
        })
    })
}

/// Create a routine folder (a real directory) under `parent_dir`.
#[tauri::command]
#[specta::specta]
pub fn create_routine_folder(
    undo: tauri::State<'_, UndoState>,
    parent_dir: String,
    name: String,
) -> AppResult<String> {
    undo.record("new folder", None, &[], |tx| {
        let path = routine::store::create_folder(&PathBuf::from(parent_dir), &name)?;
        tx.adopt(&path);
        Ok(path_str(&path))
    })
}

/// Rename a routine or folder; the file (and a routine's stored name) follow.
#[tauri::command]
#[specta::specta]
pub fn rename_routine_node(
    undo: tauri::State<'_, UndoState>,
    path: String,
    new_name: String,
) -> AppResult<String> {
    let p = PathBuf::from(path);
    let label = format!("rename {}", routine_kind(&p));
    undo.record(&label, None, &nodes_watch(std::slice::from_ref(&p)), |tx| {
        let dest = routine::store::rename_node(&p, &new_name)?;
        tx.adopt(&dest);
        Ok(path_str(&dest))
    })
}

/// Move routines/folders into `new_parent_dir` as one undoable transaction.
/// Same contract as [`move_nodes`].
#[tauri::command]
#[specta::specta]
pub fn move_routine_nodes(
    undo: tauri::State<'_, UndoState>,
    paths: Vec<String>,
    new_parent_dir: String,
) -> AppResult<Vec<MovedNode>> {
    let parent = PathBuf::from(new_parent_dir);
    let paths = into_paths(paths);
    let label = batch_label("move", &paths, routine_kind);
    undo.record(&label, None, &nodes_watch(&paths), |tx| {
        let mut moved = Vec::new();
        for path in &paths {
            let Ok(dest) = routine::store::move_node(path, &parent) else {
                continue;
            };
            tx.adopt(&dest);
            moved.push(MovedNode {
                from: path_str(path),
                to: path_str(&dest),
            });
        }
        Ok(moved)
    })
}

/// Persist a routines directory's manual sidebar order (`.order.yaml`).
#[tauri::command]
#[specta::specta]
pub fn set_routine_order(
    undo: tauri::State<'_, UndoState>,
    dir: String,
    names: Vec<String>,
) -> AppResult<()> {
    let dir = PathBuf::from(dir);
    let order = dir.join(crate::storage::order::ORDER_FILE);
    undo.record("reorder", None, &[order], |_| {
        crate::storage::order::set_order(&dir, &names)
    })
}

/// Paste a routine snapshot into `parent_dir` under a fresh id.
#[tauri::command]
#[specta::specta]
pub fn paste_routine(
    undo: tauri::State<'_, UndoState>,
    parent_dir: String,
    routine: Routine,
) -> AppResult<CreatedRoutine> {
    undo.record("paste routine", None, &[], |tx| {
        let (routine, path) = routine::store::paste(&PathBuf::from(parent_dir), &routine)?;
        tx.adopt(&path);
        Ok(CreatedRoutine {
            routine,
            path: path_str(&path),
        })
    })
}

/// Deep-copy a routine folder into `dest_dir` (fresh ids inside).
#[tauri::command]
#[specta::specta]
pub fn paste_routine_folder(
    undo: tauri::State<'_, UndoState>,
    src: String,
    dest_dir: String,
) -> AppResult<String> {
    undo.record("paste folder", None, &[], |tx| {
        let path = routine::store::paste_folder(&PathBuf::from(src), &PathBuf::from(dest_dir))?;
        tx.adopt(&path);
        Ok(path_str(&path))
    })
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

/// Copy each routine alongside itself as "<name> copy", as one undoable
/// transaction. A source that vanished mid-batch is skipped.
#[tauri::command]
#[specta::specta]
pub fn duplicate_routines(
    undo: tauri::State<'_, UndoState>,
    paths: Vec<String>,
) -> AppResult<Vec<CreatedRoutine>> {
    let paths = into_paths(paths);
    let label = batch_label("duplicate", &paths, routine_kind);
    undo.record(&label, None, &orders_watch(&paths), |tx| {
        let mut created = Vec::new();
        for path in &paths {
            let Ok((routine, dest)) = routine::store::duplicate(path) else {
                continue;
            };
            tx.adopt(&dest);
            created.push(CreatedRoutine {
                routine,
                path: path_str(&dest),
            });
        }
        Ok(created)
    })
}

/// Delete routine files or whole routine folder trees as one undoable
/// transaction. A path a sibling folder already removed is skipped.
#[tauri::command]
#[specta::specta]
pub fn delete_routines(undo: tauri::State<'_, UndoState>, paths: Vec<String>) -> AppResult<()> {
    let paths = into_paths(paths);
    let label = batch_label("delete", &paths, routine_kind);
    undo.record(&label, None, &nodes_watch(&paths), |_| {
        for path in &paths {
            if path.exists() {
                routine::store::delete_node(path)?;
            }
        }
        Ok(())
    })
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

/// Reveal a file (or folder) in Finder / the OS file manager. `~` expands so
/// hand-typed body-file paths reveal like picked ones.
#[tauri::command]
#[specta::specta]
pub fn reveal_in_finder(path: String) -> AppResult<()> {
    tauri_plugin_opener::reveal_item_in_dir(crate::util::expand_user(&path))
        .map_err(|e| AppError::Io(e.to_string()))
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

/// What the File body tab shows for a chosen path. `path` may start with `~`,
/// expanded exactly as the send engine does (`util::expand_user`).
#[derive(Debug, Clone, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct FileBodyInfo {
    pub file_name: String,
    pub exists: bool,
    pub is_dir: bool,
    /// Regular-file size; `None` for directories or missing paths.
    pub size_bytes: Option<u64>,
    pub modified_ms: Option<i64>,
    /// Content-Type inferred from the extension; `None` when unknown.
    pub content_type: Option<String>,
}

/// Stat a candidate body file. Missing files are a state, not an error — the
/// tab shows them as such (paths outlive the files they point to).
#[tauri::command]
#[specta::specta]
pub fn inspect_body_file(path: String) -> FileBodyInfo {
    let expanded = crate::util::expand_user(&path);
    let meta = std::fs::metadata(&expanded).ok();
    FileBodyInfo {
        file_name: expanded
            .file_name()
            .and_then(|n| n.to_str())
            .unwrap_or(&path)
            .to_string(),
        exists: meta.is_some(),
        is_dir: meta.as_ref().is_some_and(|m| m.is_dir()),
        size_bytes: meta.as_ref().filter(|m| m.is_file()).map(|m| m.len()),
        modified_ms: meta
            .as_ref()
            .and_then(|m| m.modified().ok())
            .and_then(|t| t.duration_since(std::time::UNIX_EPOCH).ok())
            .map(|d| d.as_millis() as i64),
        content_type: mime_guess::from_path(&expanded)
            .first()
            .map(|m| m.essence_str().to_string()),
    }
}

/// Absolute paths of the files in the current drag session.
///
/// Tauri's native drag-drop handler stays disabled (it would swallow the HTML5
/// DnD the sidebar and canvas are built on), and a WKWebView drop event exposes
/// `File` objects with no paths. The macOS drag pasteboard still holds the
/// dragged file URLs while a JS drop handler runs, so it reads them from here.
/// Empty on other platforms and for non-file drags.
#[tauri::command]
#[specta::specta]
pub fn dragged_file_paths() -> Vec<String> {
    #[cfg(target_os = "macos")]
    {
        use objc2_app_kit::{NSPasteboard, NSPasteboardNameDrag, NSPasteboardTypeFileURL};
        use objc2_foundation::NSURL;

        let mut out = Vec::new();
        // SAFETY: framework statics and plain AppKit reads — the same
        // pasteboard wry's own drag handler consumes when it is enabled.
        unsafe {
            let pb = NSPasteboard::pasteboardWithName(NSPasteboardNameDrag);
            if let Some(items) = pb.pasteboardItems() {
                for item in items {
                    let path = item
                        .stringForType(NSPasteboardTypeFileURL)
                        .and_then(|url| NSURL::URLWithString(&url))
                        .and_then(|url| url.path());
                    if let Some(path) = path {
                        out.push(path.to_string());
                    }
                }
            }
        }
        out
    }
    #[cfg(not(target_os = "macos"))]
    Vec::new()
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

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn inspect_body_file_reports_each_path_state() {
        let dir = std::env::temp_dir().join(format!("relay-inspect-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&dir).unwrap();
        let file = dir.join("payload.json");
        std::fs::write(&file, b"{}").unwrap();

        let info = inspect_body_file(file.to_string_lossy().into_owned());
        assert!(info.exists && !info.is_dir);
        assert_eq!(info.size_bytes, Some(2));
        assert!(info.modified_ms.is_some());
        assert_eq!(info.content_type.as_deref(), Some("application/json"));
        assert_eq!(info.file_name, "payload.json");

        let missing = inspect_body_file(dir.join("gone.pdf").to_string_lossy().into_owned());
        assert!(!missing.exists);
        // The type still infers from the name — it fills Content-Type on pick.
        assert_eq!(missing.content_type.as_deref(), Some("application/pdf"));

        let folder = inspect_body_file(dir.to_string_lossy().into_owned());
        assert!(folder.exists && folder.is_dir);
        assert_eq!(folder.size_bytes, None);

        std::fs::remove_dir_all(&dir).ok();
    }
}
