//! Tool surface of Relay's MCP server. Every handler returns a JSON payload
//! that is serialized into one text content block; execution failures come
//! back as `isError` results so agents can read and react to them.
//!
//! Environment rules, shared by every sending tool: `vault` / `variant`
//! arguments override the app's active selection; a routine's own binding
//! sits between the two. Resolution happens here in the core — resolved
//! secret values are redacted from results before they leave.

use std::collections::{HashMap, HashSet};
use std::path::{Component, Path, PathBuf};

use serde_json::{json, Map, Value};

use super::{RpcError, Shared, UndoHook};
use crate::error::{AppError, AppResult};
use crate::history;
use crate::http::types::{KeyValue, RequestBody, ResponseBody};
use crate::http::{HttpRequest, HttpResponse, RequestAuth, RequestOptions};
use crate::routine::run::{self as routine_run, InputReply, PendingReply, RunReport};
use crate::routine::schema::{Routine, RoutineNode, Step};
use crate::routine::store as routine_store;
use crate::storage::schema::TreeNode;
use crate::storage::workspace;
use crate::vault::schema::Vault;
use crate::vault::store as vault_store;

/// Response bodies are capped in tool results; agents page via list_history
/// or narrow the request instead of streaming megabytes into context.
const BODY_CAP: usize = 50_000;
/// Per-step body preview in a routine run summary.
const PREVIEW_CAP: usize = 2_000;
/// A routine run without its own `max_duration_ms` still ends: agents can't
/// answer interactive pauses and must never hang on a tool call.
const RUN_BUDGET_MS: u64 = 120_000;

pub fn definitions() -> Value {
    json!([
        tool(
            "list_requests",
            "List every request in the workspace: name, method, workspace-relative path, folder.",
            json!({}),
            &[],
        ),
        tool(
            "get_request",
            "Read a request definition (method, url, headers, query, body, auth). Values may contain {{key}} references; they resolve at send time.",
            json!({
                "path": { "type": "string", "description": "Workspace-relative path from list_requests, e.g. requests/Login.relay.yaml" }
            }),
            &["path"],
        ),
        tool(
            "send_request",
            "Send a saved request through Relay's engine (auth, cookies, {{key}} resolution included) and return the response. The send is recorded in the request's history.",
            json!({
                "path": { "type": "string", "description": "Workspace-relative path from list_requests" },
                "vault": { "type": "string", "description": "Vault name to resolve {{key}} references against; defaults to the app's active vault" },
                "variant": { "type": "string", "description": "Variant name, e.g. Production; defaults to the active variant" }
            }),
            &["path"],
        ),
        tool(
            "send_http",
            "Send an ad-hoc HTTP request through Relay's engine without saving it. Url, headers, query and body may use {{key}} references from the vaults; secrets resolve inside Relay and never appear in the result.",
            json!({
                "method": { "type": "string", "description": "HTTP method; defaults to GET" },
                "url": { "type": "string" },
                "headers": { "type": "object", "additionalProperties": { "type": "string" } },
                "query": { "type": "object", "additionalProperties": { "type": "string" } },
                "body": { "type": "string", "description": "Raw body text; JSON is detected unless contentType says otherwise" },
                "contentType": { "type": "string" },
                "vault": { "type": "string", "description": "Vault name for {{key}} resolution; defaults to the active vault" },
                "variant": { "type": "string", "description": "Variant name; defaults to the active variant" }
            }),
            &["url"],
        ),
        tool(
            "create_request",
            "Create a request file in the workspace (visible in the sidebar immediately, undoable in the app). Values may contain {{key}} references.",
            json!({
                "name": { "type": "string", "description": "Display name; the file name follows it" },
                "method": { "type": "string", "description": "Defaults to GET" },
                "url": { "type": "string" },
                "folder": { "type": "string", "description": "Folder path under requests/, e.g. auth or auth/tokens; created when missing" },
                "headers": { "type": "object", "additionalProperties": { "type": "string" } },
                "query": { "type": "object", "additionalProperties": { "type": "string" } },
                "body": { "type": "string" },
                "contentType": { "type": "string" }
            }),
            &["name", "url"],
        ),
        tool(
            "list_routines",
            "List every routine: name, workspace-relative path, step count, declared inputs, bound environment.",
            json!({}),
            &[],
        ),
        tool(
            "run_routine",
            "Run a routine top to bottom and return the per-step report. Routines that pause for operator input (select/prompt steps) must be run from the app instead.",
            json!({
                "path": { "type": "string", "description": "Workspace-relative path from list_routines" },
                "inputs": { "type": "object", "description": "Values for the routine's declared inputs, by name", "additionalProperties": { "type": "string" } },
                "vault": { "type": "string", "description": "Vault name; defaults to the routine's bound environment, then the active one" },
                "variant": { "type": "string", "description": "Variant name" }
            }),
            &["path"],
        ),
        tool(
            "list_vaults",
            "List vaults with their variants and key names, so you know which {{key}} references exist. Values are never returned; secret keys are flagged.",
            json!({}),
            &[],
        ),
        tool(
            "list_history",
            "Recent sends of a request: timestamp, method, url, status, timing.",
            json!({
                "path": { "type": "string", "description": "Workspace-relative path from list_requests" },
                "limit": { "type": "integer", "description": "Defaults to 10, max 50" }
            }),
            &["path"],
        ),
    ])
}

fn tool(name: &str, description: &str, properties: Value, required: &[&str]) -> Value {
    json!({
        "name": name,
        "description": description,
        "inputSchema": { "type": "object", "properties": properties, "required": required }
    })
}

pub(crate) async fn call(
    shared: &Shared,
    undo: &UndoHook,
    name: &str,
    args: Value,
) -> Result<Value, RpcError> {
    let outcome: AppResult<Value> = match name {
        "list_requests" => list_requests(shared),
        "get_request" => get_request(shared, &args),
        "send_request" => send_saved(shared, &args).await,
        "send_http" => send_http(shared, &args).await,
        "create_request" => create_request(shared, undo, &args),
        "list_routines" => list_routines(shared),
        "run_routine" => run_routine(shared, &args).await,
        "list_vaults" => list_vaults(shared),
        "list_history" => list_history(shared, &args),
        _ => return Err(RpcError::invalid_params(format!("unknown tool `{name}`"))),
    };
    Ok(match outcome {
        Ok(value) => tool_result(&value, false),
        Err(e) => tool_result(&json!({ "error": e.to_string() }), true),
    })
}

fn tool_result(value: &Value, is_error: bool) -> Value {
    json!({
        "content": [{
            "type": "text",
            "text": serde_json::to_string_pretty(value).unwrap_or_default()
        }],
        "isError": is_error
    })
}

// ── Arguments ────────────────────────────────────────────────────────────────

fn str_arg<'a>(args: &'a Value, name: &str) -> AppResult<&'a str> {
    args.get(name)
        .and_then(Value::as_str)
        .filter(|s| !s.is_empty())
        .ok_or_else(|| AppError::Mcp(format!("missing `{name}`")))
}

fn opt_str<'a>(args: &'a Value, name: &str) -> Option<&'a str> {
    args.get(name).and_then(Value::as_str).filter(|s| !s.is_empty())
}

fn kv_arg(args: &Value, name: &str) -> Vec<KeyValue> {
    args.get(name)
        .and_then(Value::as_object)
        .map(|object| {
            object
                .iter()
                .map(|(key, value)| KeyValue {
                    name: key.clone(),
                    value: match value {
                        Value::String(s) => s.clone(),
                        other => other.to_string(),
                    },
                    enabled: true,
                })
                .collect()
        })
        .unwrap_or_default()
}

fn body_arg(args: &Value) -> RequestBody {
    let Some(text) = opt_str(args, "body") else {
        return RequestBody::None;
    };
    match opt_str(args, "contentType") {
        Some(ct) if ct.contains("json") => RequestBody::Json { text: text.into() },
        Some(ct) => RequestBody::Text {
            text: text.into(),
            content_type: Some(ct.into()),
        },
        None if serde_json::from_str::<Value>(text).is_ok() => {
            RequestBody::Json { text: text.into() }
        }
        None => RequestBody::Text {
            text: text.into(),
            content_type: None,
        },
    }
}

/// Resolve a workspace-relative path defensively: agents never address files
/// outside the workspace root.
fn workspace_path(shared: &Shared, rel: &str) -> AppResult<PathBuf> {
    let path = Path::new(rel);
    if path.is_absolute() || path.components().any(|c| matches!(c, Component::ParentDir)) {
        return Err(AppError::Mcp(format!("path must be workspace-relative: {rel}")));
    }
    Ok(shared.root.join(path))
}

fn rel(shared: &Shared, path: &Path) -> String {
    path.strip_prefix(&shared.root)
        .unwrap_or(path)
        .to_string_lossy()
        .into_owned()
}

// ── Environment ──────────────────────────────────────────────────────────────

type ResolvedEnv = Option<(HashMap<String, String>, Vec<String>)>;

/// Resolve variables + the secret values to redact for a (vault path, variant
/// id) pair, refreshing an OAuth-backed token first like the app's sends do.
async fn env_pair(path: &Path, variant_id: &str, vault: &Vault) -> AppResult<ResolvedEnv> {
    crate::oauth::ensure_fresh(path, variant_id).await?;
    let vars = vault_store::resolve_env(path, variant_id)?;
    let secrets = vault
        .keys
        .iter()
        .filter(|k| k.secret)
        .filter_map(|k| vars.get(&k.key).cloned())
        .collect();
    Ok(Some((vars, secrets)))
}

fn find_vault(root: &Path, name: &str) -> AppResult<(PathBuf, Vault)> {
    let vaults = vault_store::list(root)?;
    let known: Vec<String> = vaults.iter().map(|(_, v)| v.name.clone()).collect();
    vaults
        .into_iter()
        .find(|(_, v)| v.name.eq_ignore_ascii_case(name))
        .ok_or_else(|| AppError::Mcp(format!("no vault named `{name}` (has: {})", known.join(", "))))
}

fn variant_id(vault: &Vault, wanted: Option<&str>, fallback: Option<String>) -> AppResult<String> {
    match wanted {
        Some(v) => vault
            .variants
            .iter()
            .find(|x| x.id == v || x.name.eq_ignore_ascii_case(v))
            .map(|x| x.id.clone())
            .ok_or_else(|| {
                let known: Vec<&str> = vault.variants.iter().map(|x| x.name.as_str()).collect();
                AppError::Mcp(format!(
                    "vault `{}` has no variant `{v}` (has: {})",
                    vault.name,
                    known.join(", ")
                ))
            }),
        None => fallback
            .filter(|id| vault.variants.iter().any(|x| &x.id == id))
            .or_else(|| vault.default_variant().map(|x| x.id.clone()))
            .ok_or_else(|| AppError::Mcp(format!("vault `{}` has no variants", vault.name))),
    }
}

/// The environment a call resolves against: explicit `vault`/`variant`
/// arguments first, then the app's active selection, else none.
async fn call_env(shared: &Shared, args: &Value) -> AppResult<ResolvedEnv> {
    let active = shared.env.read().await.clone();
    let (path, vault) = match (opt_str(args, "vault"), &active) {
        (Some(name), _) => find_vault(&shared.root, name)?,
        (None, Some(env)) => (env.vault_path.clone(), vault_store::read(&env.vault_path)?),
        (None, None) => {
            if opt_str(args, "variant").is_some() {
                return Err(AppError::Mcp(
                    "`variant` given but no vault is active; pass `vault` too".into(),
                ));
            }
            return Ok(None);
        }
    };
    let fallback = active
        .filter(|env| env.vault_path == path)
        .map(|env| env.variant);
    let variant = variant_id(&vault, opt_str(args, "variant"), fallback)?;
    env_pair(&path, &variant, &vault).await
}

/// A routine run's environment: explicit arguments, then the routine's own
/// binding, then the active selection. A dangling binding falls through.
async fn routine_env(shared: &Shared, args: &Value, routine: &Routine) -> AppResult<ResolvedEnv> {
    if opt_str(args, "vault").is_none() && opt_str(args, "variant").is_none() {
        if let Some(bound) = &routine.vault_path {
            let path = PathBuf::from(bound);
            if path.exists() {
                let vault = vault_store::read(&path)?;
                let variant = variant_id(&vault, None, routine.variant.clone())?;
                return env_pair(&path, &variant, &vault).await;
            }
        }
    }
    call_env(shared, args).await
}

// ── Results ──────────────────────────────────────────────────────────────────

fn cap(text: &str, max: usize) -> (String, bool) {
    if text.len() <= max {
        return (text.to_string(), false);
    }
    let mut end = max;
    while !text.is_char_boundary(end) {
        end -= 1;
    }
    (text[..end].to_string(), true)
}

fn headers_object(headers: &[KeyValue]) -> Value {
    let mut object = Map::new();
    for header in headers {
        match object.get_mut(&header.name) {
            Some(Value::String(existing)) => {
                existing.push_str(", ");
                existing.push_str(&header.value);
            }
            _ => {
                object.insert(header.name.clone(), Value::String(header.value.clone()));
            }
        }
    }
    Value::Object(object)
}

fn response_summary(response: &HttpResponse) -> Value {
    let (body, body_truncated) = match &response.body {
        ResponseBody::Text { text } => {
            let (text, truncated) = cap(text, BODY_CAP);
            (Value::String(text), truncated || response.truncated)
        }
        ResponseBody::Binary { .. } => (
            Value::String(format!("[binary body, {} bytes]", response.size_bytes)),
            false,
        ),
        ResponseBody::Empty => (Value::Null, response.truncated),
    };
    json!({
        "status": response.status,
        "statusText": response.status_text,
        "durationMs": response.timing.total_ms,
        "sizeBytes": response.size_bytes,
        "finalUrl": response.final_url,
        "headers": headers_object(&response.headers),
        "body": body,
        "bodyTruncated": body_truncated,
    })
}

/// Replace resolved secret values in a result. Works on the serialized text so
/// a secret is caught wherever it landed (echoed body, redirect url, header);
/// the JSON-escaped form is replaced too. When redaction breaks the JSON (a
/// secret spanning structure), the whole result is withheld rather than leaked.
fn redact_json(value: Value, secrets: &[String]) -> Value {
    if secrets.is_empty() {
        return value;
    }
    let mut text = value.to_string();
    for secret in secrets.iter().filter(|s| !s.is_empty()) {
        text = text.replace(secret, "•••••");
        if let Ok(quoted) = serde_json::to_string(secret) {
            let escaped = &quoted[1..quoted.len() - 1];
            if escaped != secret {
                text = text.replace(escaped, "•••••");
            }
        }
    }
    serde_json::from_str(&text)
        .unwrap_or_else(|_| json!({ "error": "result withheld: redaction failed" }))
}

// ── Tools ────────────────────────────────────────────────────────────────────

fn list_requests(shared: &Shared) -> AppResult<Value> {
    let loaded = workspace::load(&shared.root)?;
    let mut requests = Vec::new();
    fn walk(nodes: &[TreeNode], folder: &str, shared: &Shared, out: &mut Vec<Value>) {
        for node in nodes {
            match node {
                TreeNode::Folder { name, children, .. } => {
                    let child = if folder.is_empty() {
                        name.clone()
                    } else {
                        format!("{folder}/{name}")
                    };
                    walk(children, &child, shared, out);
                }
                TreeNode::Request { name, path, method, .. } => out.push(json!({
                    "name": name,
                    "method": method,
                    "folder": folder,
                    "path": rel(shared, Path::new(path)),
                })),
            }
        }
    }
    walk(&loaded.tree, "", shared, &mut requests);
    Ok(json!({ "requests": requests }))
}

fn get_request(shared: &Shared, args: &Value) -> AppResult<Value> {
    let path = workspace_path(shared, str_arg(args, "path")?)?;
    let node = workspace::read_request(&path)?;
    Ok(serde_json::to_value(&node)?)
}

async fn send_saved(shared: &Shared, args: &Value) -> AppResult<Value> {
    let path = workspace_path(shared, str_arg(args, "path")?)?;
    let node = workspace::read_request(&path)?;
    let env = call_env(shared, args).await?;
    let (request, secrets) = match env {
        Some((vars, secrets)) => (
            crate::vault::resolve::interpolate_request(&node.request, &vars),
            secrets,
        ),
        None => (node.request.clone(), Vec::new()),
    };
    let net = crate::storage::network::context_for(&shared.root);
    let response = crate::http::send(request, &net).await?;
    // Recorded like an in-app send, so the response shows up in the app's
    // history dropdown. Best-effort — a history failure doesn't fail the send.
    let _ = history::record(&shared.root, &node.id, &node.request, &response);
    Ok(redact_json(response_summary(&response), &secrets))
}

async fn send_http(shared: &Shared, args: &Value) -> AppResult<Value> {
    let request = HttpRequest {
        method: opt_str(args, "method").unwrap_or("GET").to_ascii_uppercase(),
        url: str_arg(args, "url")?.to_string(),
        headers: kv_arg(args, "headers"),
        query: kv_arg(args, "query"),
        body: body_arg(args),
        options: RequestOptions::default(),
        auth: RequestAuth::None,
    };
    let env = call_env(shared, args).await?;
    let (request, secrets) = match env {
        Some((vars, secrets)) => (
            crate::vault::resolve::interpolate_request(&request, &vars),
            secrets,
        ),
        None => (request, Vec::new()),
    };
    let net = crate::storage::network::context_for(&shared.root);
    let response = crate::http::send(request, &net).await?;
    Ok(redact_json(response_summary(&response), &secrets))
}

fn create_request(shared: &Shared, undo: &UndoHook, args: &Value) -> AppResult<Value> {
    let name = str_arg(args, "name")?;
    let url = str_arg(args, "url")?;
    undo.with(|journal| {
        journal.record("new request", None, &[], |tx| {
            let mut dir = shared.root.join("requests");
            for segment in opt_str(args, "folder")
                .unwrap_or("")
                .split('/')
                .filter(|s| !s.is_empty())
            {
                let existing = dir.join(segment);
                dir = if existing.is_dir() {
                    existing
                } else {
                    let created = workspace::create_folder(&dir, segment)?;
                    tx.adopt(&created);
                    created
                };
            }
            let (mut node, path) = workspace::create_request(&dir, name)?;
            tx.adopt(&path);
            node.request.method = opt_str(args, "method").unwrap_or("GET").to_ascii_uppercase();
            node.request.url = url.to_string();
            node.request.headers = kv_arg(args, "headers");
            node.request.query = kv_arg(args, "query");
            node.request.body = body_arg(args);
            workspace::save_request(&path, &node)?;
            Ok(json!({
                "path": rel(shared, &path),
                "id": node.id,
                "name": node.name,
            }))
        })
    })
}

fn list_routines(shared: &Shared) -> AppResult<Value> {
    let tree = routine_store::tree(&shared.root)?;
    let mut routines = Vec::new();
    fn walk(nodes: &[RoutineNode], shared: &Shared, out: &mut Vec<Value>) {
        for node in nodes {
            match node {
                RoutineNode::Folder { children, .. } => walk(children, shared, out),
                RoutineNode::Routine { path, .. } => {
                    let Ok(routine) = routine_store::read(Path::new(path)) else {
                        continue;
                    };
                    out.push(json!({
                        "name": routine.name,
                        "path": rel(shared, Path::new(path)),
                        "steps": routine.steps.len(),
                        "inputs": routine.config.inputs.iter().map(|i| json!({
                            "name": i.name, "default": i.default,
                        })).collect::<Vec<_>>(),
                        "boundVault": routine.vault_path.as_deref().map(|p| rel(shared, Path::new(p))),
                    }));
                }
            }
        }
    }
    walk(&tree, shared, &mut routines);
    Ok(json!({ "routines": routines }))
}

/// Steps that pause a run for the operator — an agent call can't answer them.
fn interactive_steps(
    steps: &[Step],
    routines: &HashMap<String, Routine>,
    visited: &mut HashSet<String>,
    found: &mut Vec<String>,
) {
    for step in steps {
        match step {
            Step::Select { name, .. } | Step::Prompt { name, .. } => found.push(name.clone()),
            Step::Condition {
                then_branch,
                else_branch,
                ..
            } => {
                interactive_steps(then_branch, routines, visited, found);
                interactive_steps(else_branch, routines, visited, found);
            }
            Step::Subroutine {
                source_id: Some(id),
                ..
            } => {
                if visited.insert(id.clone()) {
                    if let Some(child) = routines.get(id) {
                        interactive_steps(&child.steps, routines, visited, found);
                    }
                }
            }
            _ => {}
        }
    }
}

async fn run_routine(shared: &Shared, args: &Value) -> AppResult<Value> {
    let path = workspace_path(shared, str_arg(args, "path")?)?;
    let mut routine = routine_store::read(&path)?;

    let known = routine_store::all_by_id(&shared.root);
    let mut interactive = Vec::new();
    interactive_steps(&routine.steps, &known, &mut HashSet::new(), &mut interactive);
    if !interactive.is_empty() {
        return Err(AppError::Mcp(format!(
            "routine pauses for operator input ({}); run it from the Relay app instead",
            interactive.join(", ")
        )));
    }

    if let Some(inputs) = args.get("inputs").and_then(Value::as_object) {
        for (name, value) in inputs {
            let declared: Vec<String> =
                routine.config.inputs.iter().map(|i| i.name.clone()).collect();
            let entry = routine
                .config
                .inputs
                .iter_mut()
                .find(|i| &i.name == name)
                .ok_or_else(|| {
                    AppError::Mcp(format!(
                        "routine has no input `{name}` (declared: {})",
                        if declared.is_empty() { "none".to_string() } else { declared.join(", ") }
                    ))
                })?;
            entry.default = match value {
                Value::String(s) => s.clone(),
                other => other.to_string(),
            };
        }
    }

    let env = routine_env(shared, args, &routine).await?;
    let (vars, secrets) = env.unwrap_or_default();

    if routine.config.max_duration_ms == 0 {
        routine.config.max_duration_ms = RUN_BUDGET_MS;
    }

    // Headless run: no progress consumer, and any interactive step the scan
    // missed (raced edits) answers itself with its default so the call can
    // never hang.
    let pending = PendingReply::default();
    let answerer = pending.clone();
    let report = routine_run::run(
        &shared.root,
        &routine,
        None,
        &[],
        vars,
        secrets,
        None,
        pending,
        |_| {},
        move |prompt| {
            if let Some(tx) = answerer.lock().unwrap().take() {
                let _ = tx.send(InputReply {
                    index: Some(0),
                    text: Some(prompt.default),
                });
            }
        },
    )
    .await?;
    // Recorded like an in-app run, so the canvas shows this as the last run.
    let _ = history::record_routine_run(&shared.root, &routine.id, &report);
    Ok(report_summary(&report))
}

/// A compact per-step view of a (already secret-redacted) run report.
fn report_summary(report: &RunReport) -> Value {
    let steps: Vec<Value> = report
        .steps
        .iter()
        .map(|record| {
            let mut step = Map::new();
            step.insert("step".into(), json!(record.slug));
            step.insert("state".into(), json!(record.state));
            if let Some(detail) = &record.detail {
                step.insert("detail".into(), json!(detail));
            }
            if let Some(ms) = record.duration_ms {
                step.insert("durationMs".into(), json!(ms));
            }
            if let Some(response) = &record.response {
                step.insert("status".into(), json!(response.status));
                if let ResponseBody::Text { text } = &response.body {
                    let (preview, truncated) = cap(text, PREVIEW_CAP);
                    step.insert("bodyPreview".into(), json!(preview));
                    if truncated {
                        step.insert("bodyPreviewTruncated".into(), json!(true));
                    }
                }
            }
            if let Some(verdict) = record.condition_result {
                step.insert("conditionResult".into(), json!(verdict));
            }
            if let Some(vars) = &record.vars {
                step.insert("vars".into(), headers_object(vars));
            }
            if let Some(outputs) = &record.outputs {
                step.insert("outputs".into(), json!(outputs));
            }
            Value::Object(step)
        })
        .collect();
    json!({ "ok": report.ok, "error": report.error, "steps": steps })
}

fn list_vaults(shared: &Shared) -> AppResult<Value> {
    let vaults: Vec<Value> = vault_store::list(&shared.root)?
        .into_iter()
        .map(|(path, vault)| {
            json!({
                "name": vault.name,
                "path": rel(shared, &path),
                "variants": vault.variants.iter().map(|v| json!({
                    "name": v.name, "isDefault": v.is_default,
                })).collect::<Vec<_>>(),
                "keys": vault.keys.iter().map(|k| json!({
                    "key": k.key, "secret": k.secret,
                })).collect::<Vec<_>>(),
            })
        })
        .collect();
    Ok(json!({ "vaults": vaults }))
}

fn list_history(shared: &Shared, args: &Value) -> AppResult<Value> {
    let path = workspace_path(shared, str_arg(args, "path")?)?;
    let node = workspace::read_request(&path)?;
    let limit = args
        .get("limit")
        .and_then(Value::as_u64)
        .unwrap_or(10)
        .clamp(1, 50) as u32;
    let entries: Vec<Value> = history::list(&shared.root, &node.id, limit)?
        .into_iter()
        .map(|entry| {
            json!({
                "ts": entry.ts,
                "method": entry.method,
                "url": entry.url,
                "status": entry.status,
                "statusText": entry.status_text,
                "durationMs": entry.duration_ms,
                "sizeBytes": entry.size_bytes,
            })
        })
        .collect();
    Ok(json!({ "entries": entries }))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn redaction_masks_secrets_wherever_they_land() {
        let value = json!({
            "finalUrl": "https://x.test?key=sk-live-42",
            "body": "echoed sk-live-42 and quo\"ted end",
        });
        let redacted = redact_json(value, &["sk-live-42".into(), "quo\"ted".into()]);
        let text = redacted.to_string();
        assert!(!text.contains("sk-live-42"));
        assert!(!text.contains("quo"), "escaped secret survived: {text}");
        assert!(text.contains("•••••"));
    }

    #[test]
    fn body_arg_detects_json_and_honors_content_type() {
        assert!(matches!(
            body_arg(&json!({ "body": "{\"a\":1}" })),
            RequestBody::Json { .. }
        ));
        assert!(matches!(
            body_arg(&json!({ "body": "plain words" })),
            RequestBody::Text { content_type: None, .. }
        ));
        assert!(matches!(
            body_arg(&json!({ "body": "{}", "contentType": "text/plain" })),
            RequestBody::Text { .. }
        ));
        assert!(matches!(body_arg(&json!({})), RequestBody::None));
    }
}
