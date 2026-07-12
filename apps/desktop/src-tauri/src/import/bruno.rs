//! Bruno collection importer.
//!
//! A Bruno collection is a directory of `.bru` files (block DSL) marked by a
//! `bruno.json`. Folders map to directories, requests to request files, and
//! Bruno's `seq` ordering is pinned with `.order.yaml`. The `environments/`
//! directory maps onto a single vault: one variant per environment file,
//! keys unioned across them, `vars:secret` names becoming secret keys whose
//! values never land in files. Scripts, tests and asserts are counted and
//! reported, never silently dropped.

use std::path::Path;

use base64::Engine as _;

use super::ImportReport;
use crate::error::{AppError, AppResult};
use crate::http::types::{HttpRequest, KeyValue, MultipartField, RequestBody, RequestOptions};
use crate::storage::order::{file_name_of, set_order};
use crate::storage::workspace;
use crate::vault::schema::{Cell, CellKind, Vault, VaultKey, Variant};
use crate::vault::store as vault_store;

// ── .bru block parsing ──────────────────────────────────────────────────────

/// One `name { … }` or `name [ … ]` block; `content` is the inner text.
struct Block {
    name: String,
    content: String,
}

/// A dict-block row: `key: value`, with a `~` prefix marking a disabled row.
struct Row {
    name: String,
    value: String,
    enabled: bool,
}

fn blocks(text: &str) -> Vec<Block> {
    let mut out: Vec<Block> = Vec::new();
    let mut current: Option<(String, char, i32, Vec<String>)> = None;

    for line in text.lines() {
        match &mut current {
            None => {
                let trimmed = line.trim();
                for (open, _) in [('{', '}'), ('[', ']')] {
                    if let Some(name) = trimmed.strip_suffix(open) {
                        let name = name.trim();
                        if !name.is_empty() && !name.contains(' ') {
                            current = Some((name.to_string(), open, 1, Vec::new()));
                        }
                        break;
                    }
                }
            }
            Some((name, open, depth, lines)) => {
                let (open_ch, close_ch) = if *open == '{' { ('{', '}') } else { ('[', ']') };
                let opens = line.matches(open_ch).count() as i32;
                let closes = line.matches(close_ch).count() as i32;
                *depth += opens - closes;
                if *depth <= 0 {
                    // The closing delimiter sits on this line; keep what precedes it.
                    let cut = line.rfind(close_ch).unwrap_or(0);
                    let rest = &line[..cut];
                    if !rest.trim().is_empty() {
                        lines.push(rest.to_string());
                    }
                    out.push(Block {
                        name: name.clone(),
                        content: dedent(lines),
                    });
                    current = None;
                } else {
                    lines.push(line.to_string());
                }
            }
        }
    }
    out
}

/// Strip the uniform two-space indent Bruno writes inside blocks.
fn dedent(lines: &[String]) -> String {
    let all_indented = lines
        .iter()
        .filter(|l| !l.trim().is_empty())
        .all(|l| l.starts_with("  "));
    lines
        .iter()
        .map(|l| if all_indented && l.len() >= 2 { &l[2..] } else { l.as_str() })
        .collect::<Vec<_>>()
        .join("\n")
}

fn dict(content: &str) -> Vec<Row> {
    content
        .lines()
        .filter_map(|line| {
            let line = line.trim();
            let (name, value) = line.split_once(':')?;
            let (name, enabled) = match name.trim().strip_prefix('~') {
                Some(stripped) => (stripped, false),
                None => (name.trim(), true),
            };
            if name.is_empty() {
                return None;
            }
            Some(Row {
                name: name.to_string(),
                value: value.trim().to_string(),
                enabled,
            })
        })
        .collect()
}

fn get<'a>(rows: &'a [Row], name: &str) -> Option<&'a str> {
    rows.iter().find(|r| r.name == name).map(|r| r.value.as_str())
}

/// Items of a `name [ … ]` list block.
fn list_items(content: &str) -> Vec<String> {
    content
        .split([',', '\n'])
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(String::from)
        .collect()
}

// ── Import ──────────────────────────────────────────────────────────────────

const METHODS: [&str; 9] =
    ["get", "post", "put", "patch", "delete", "head", "options", "trace", "connect"];

struct Ctx {
    requests: u32,
    folders: u32,
    scripts: u32,
    warnings: Vec<String>,
    /// The collection-level auth blocks from `collection.bru` (for `auth: inherit`).
    collection: Vec<Block>,
}

impl Ctx {
    fn warn(&mut self, message: String) {
        if !self.warnings.contains(&message) {
            self.warnings.push(message);
        }
    }
}

pub fn import(root: &Path, dir: &Path) -> AppResult<ImportReport> {
    if !dir.join("bruno.json").is_file() {
        return Err(AppError::InvalidRequest(
            "not a Bruno collection (bruno.json missing)".into(),
        ));
    }
    let name = std::fs::read_to_string(dir.join("bruno.json"))
        .ok()
        .and_then(|t| serde_json::from_str::<serde_json::Value>(&t).ok())
        .and_then(|v| v.get("name").and_then(|n| n.as_str().map(String::from)))
        .filter(|n| !n.trim().is_empty())
        .unwrap_or_else(|| {
            dir.file_name()
                .and_then(|n| n.to_str())
                .unwrap_or("Imported collection")
                .to_string()
        });

    let mut ctx = Ctx {
        requests: 0,
        folders: 0,
        scripts: 0,
        warnings: Vec::new(),
        collection: std::fs::read_to_string(dir.join("collection.bru"))
            .map(|t| blocks(&t))
            .unwrap_or_default(),
    };

    let requests_root = root.join("requests");
    std::fs::create_dir_all(&requests_root)?;
    let dest = workspace::create_folder(&requests_root, &name)?;
    import_dir(dir, &dest, &mut ctx)?;

    let vault = import_environments(root, &name, dir)?;

    if ctx.scripts > 0 {
        let s = if ctx.scripts == 1 { "" } else { "s" };
        ctx.warn(format!("{} script/test block{s} skipped", ctx.scripts));
    }
    Ok(ImportReport {
        requests: ctx.requests,
        folders: ctx.folders,
        vault,
        warnings: ctx.warnings,
    })
}

/// One source directory: subfolders and `.bru` requests, ordered by `seq`.
fn import_dir(src: &Path, dest: &Path, ctx: &mut Ctx) -> AppResult<()> {
    enum Entry {
        Folder { name: String, path: std::path::PathBuf, seq: i64 },
        Request { name: String, parsed: Vec<Block>, seq: i64 },
    }

    let mut entries: Vec<Entry> = Vec::new();
    let mut listing: Vec<_> = std::fs::read_dir(src)?.filter_map(Result::ok).collect();
    listing.sort_by_key(|e| e.file_name());

    for item in listing {
        let path = item.path();
        let file_name = item.file_name().to_string_lossy().into_owned();
        if path.is_dir() {
            if file_name == "environments" || file_name.starts_with('.') {
                continue;
            }
            let meta = std::fs::read_to_string(path.join("folder.bru"))
                .map(|t| blocks(&t))
                .unwrap_or_default();
            let meta_rows = meta
                .iter()
                .find(|b| b.name == "meta")
                .map(|b| dict(&b.content))
                .unwrap_or_default();
            let name = get(&meta_rows, "name")
                .filter(|n| !n.is_empty())
                .unwrap_or(&file_name)
                .to_string();
            let seq = get(&meta_rows, "seq").and_then(|s| s.parse().ok()).unwrap_or(i64::MAX);
            entries.push(Entry::Folder { name, path, seq });
        } else if file_name.ends_with(".bru")
            && file_name != "folder.bru"
            && file_name != "collection.bru"
        {
            let text = std::fs::read_to_string(&path)?;
            let parsed = blocks(&text);
            let meta = parsed
                .iter()
                .find(|b| b.name == "meta")
                .map(|b| dict(&b.content))
                .unwrap_or_default();
            let name = get(&meta, "name")
                .filter(|n| !n.is_empty())
                .map(String::from)
                .unwrap_or_else(|| file_name.trim_end_matches(".bru").to_string());
            let seq = get(&meta, "seq").and_then(|s| s.parse().ok()).unwrap_or(i64::MAX);
            entries.push(Entry::Request { name, parsed, seq });
        }
    }

    entries.sort_by_key(|e| match e {
        Entry::Folder { seq, .. } | Entry::Request { seq, .. } => *seq,
    });

    let mut order: Vec<String> = Vec::new();
    for entry in entries {
        match entry {
            Entry::Folder { name, path, .. } => {
                let sub = workspace::create_folder(dest, &name)?;
                if let Some(file) = file_name_of(&sub) {
                    order.push(file);
                }
                ctx.folders += 1;
                import_dir(&path, &sub, ctx)?;
            }
            Entry::Request { name, parsed, .. } => {
                let request = map_request(&parsed, ctx);
                let (mut node, path) = workspace::create_request(dest, &name)?;
                node.request = request;
                workspace::save_request(&path, &node)?;
                if let Some(file) = file_name_of(&path) {
                    order.push(file);
                }
                ctx.requests += 1;
            }
        }
    }
    if order.len() > 1 {
        let _ = set_order(dest, &order);
    }
    Ok(())
}

// ── Request mapping ─────────────────────────────────────────────────────────

fn map_request(parsed: &[Block], ctx: &mut Ctx) -> HttpRequest {
    ctx.scripts += parsed
        .iter()
        .filter(|b| {
            b.name.starts_with("script:") || b.name == "tests" || b.name.starts_with("assert")
        })
        .count() as u32;

    let find = |name: &str| parsed.iter().find(|b| b.name == name);
    let method_block = parsed
        .iter()
        .find(|b| METHODS.contains(&b.name.as_str()))
        .map(|b| (b.name.clone(), dict(&b.content)))
        .unwrap_or_else(|| ("get".into(), Vec::new()));
    let (method, settings) = method_block;

    let mut url = get(&settings, "url").unwrap_or_default().to_string();

    // Bruno path params (`/users/:id` + a params:path block) become references.
    if let Some(path_params) = find("params:path") {
        for row in dict(&path_params.content) {
            url = url.replace(&format!(":{}", row.name), &format!("{{{{{}}}}}", row.name));
        }
    }

    let mut headers: Vec<KeyValue> = Vec::new();
    // Collection-wide headers first; the request's own rows come after (and
    // win at send time, headers being ordered).
    let collection_headers = ctx
        .collection
        .iter()
        .find(|b| b.name == "headers")
        .map(|b| dict(&b.content))
        .unwrap_or_default();
    for row in collection_headers {
        headers.push(KeyValue { name: row.name, value: row.value, enabled: row.enabled });
    }
    if let Some(block) = find("headers") {
        for row in dict(&block.content) {
            headers.retain(|h| h.name != row.name);
            headers.push(KeyValue { name: row.name, value: row.value, enabled: row.enabled });
        }
    }

    let mut query: Vec<KeyValue> = Vec::new();
    for name in ["params:query", "query"] {
        if let Some(block) = find(name) {
            for row in dict(&block.content) {
                query.push(KeyValue { name: row.name, value: row.value, enabled: row.enabled });
            }
            break;
        }
    }

    let body = map_body(get(&settings, "body").unwrap_or("none"), parsed, ctx);
    apply_auth(
        get(&settings, "auth").unwrap_or("none"),
        parsed,
        &mut headers,
        &mut query,
        ctx,
    );

    HttpRequest {
        method: method.to_uppercase(),
        url,
        headers,
        query,
        body,
        options: RequestOptions::default(),
        auth: crate::http::RequestAuth::None,
    }
}

fn map_body(selector: &str, parsed: &[Block], ctx: &mut Ctx) -> RequestBody {
    let find = |name: &str| parsed.iter().find(|b| b.name == name);
    match selector {
        "none" => RequestBody::None,
        "json" => RequestBody::Json {
            text: find("body:json").map(|b| b.content.clone()).unwrap_or_default(),
        },
        "text" => RequestBody::Text {
            text: find("body:text").map(|b| b.content.clone()).unwrap_or_default(),
            content_type: Some("text/plain".into()),
        },
        "xml" => RequestBody::Text {
            text: find("body:xml").map(|b| b.content.clone()).unwrap_or_default(),
            content_type: Some("application/xml".into()),
        },
        // Selectors are camelCase in newer exports, kebab in older ones.
        "form-urlencoded" | "formUrlEncoded" => RequestBody::Form {
            fields: find("body:form-urlencoded")
                .map(|b| {
                    dict(&b.content)
                        .into_iter()
                        .map(|r| KeyValue { name: r.name, value: r.value, enabled: r.enabled })
                        .collect()
                })
                .unwrap_or_default(),
        },
        "multipart-form" | "multipartForm" => RequestBody::Multipart {
            fields: find("body:multipart-form")
                .map(|b| {
                    dict(&b.content)
                        .into_iter()
                        .map(|r| {
                            // File parts use `field: @file(path/to/file)`.
                            let file_path = r
                                .value
                                .strip_prefix("@file(")
                                .and_then(|v| v.strip_suffix(')'))
                                .map(String::from);
                            MultipartField {
                                name: r.name,
                                value: if file_path.is_some() { String::new() } else { r.value },
                                file_path,
                                content_type: None,
                                enabled: r.enabled,
                            }
                        })
                        .collect()
                })
                .unwrap_or_default(),
        },
        "graphql" => {
            let query = find("body:graphql").map(|b| b.content.clone()).unwrap_or_default();
            let variables = find("body:graphql:vars")
                .and_then(|b| serde_json::from_str::<serde_json::Value>(&b.content).ok())
                .unwrap_or(serde_json::Value::Object(Default::default()));
            let payload = serde_json::json!({ "query": query, "variables": variables });
            RequestBody::Json {
                text: serde_json::to_string_pretty(&payload).unwrap_or_default(),
            }
        }
        other => {
            ctx.warn(format!("body mode \"{other}\" not supported"));
            RequestBody::None
        }
    }
}

fn apply_auth(
    selector: &str,
    parsed: &[Block],
    headers: &mut Vec<KeyValue>,
    query: &mut Vec<KeyValue>,
    ctx: &mut Ctx,
) {
    // `inherit` falls back to the collection.bru auth blocks.
    let (selector, source): (&str, &[Block]) = if selector == "inherit" {
        let collection_selector = ctx
            .collection
            .iter()
            .find(|b| b.name == "auth")
            .map(|b| dict(&b.content))
            .and_then(|rows| get(&rows, "mode").map(String::from))
            .unwrap_or_else(|| "none".into());
        // Borrow dance: resolve the collection selector into a static-ish str.
        match collection_selector.as_str() {
            "bearer" => ("bearer", &ctx.collection[..]),
            "basic" => ("basic", &ctx.collection[..]),
            "apikey" => ("apikey", &ctx.collection[..]),
            _ => ("none", &ctx.collection[..]),
        }
    } else {
        (selector, parsed)
    };

    let rows = |name: &str| {
        source
            .iter()
            .find(|b| b.name == name)
            .map(|b| dict(&b.content))
            .unwrap_or_default()
    };
    let header = |value: String| KeyValue { name: "Authorization".into(), value, enabled: true };

    match selector {
        "none" => {}
        "bearer" => {
            let rows = rows("auth:bearer");
            let token = get(&rows, "token").unwrap_or_default();
            headers.push(header(format!("Bearer {token}")));
        }
        "basic" => {
            let rows = rows("auth:basic");
            let username = get(&rows, "username").unwrap_or_default();
            let password = get(&rows, "password").unwrap_or_default();
            if username.contains("{{") || password.contains("{{") {
                ctx.warn("basic auth with variables skipped".into());
            } else {
                let encoded = base64::engine::general_purpose::STANDARD
                    .encode(format!("{username}:{password}"));
                headers.push(header(format!("Basic {encoded}")));
            }
        }
        "apikey" => {
            let rows = rows("auth:apikey");
            let row = KeyValue {
                name: get(&rows, "key").unwrap_or_default().to_string(),
                value: get(&rows, "value").unwrap_or_default().to_string(),
                enabled: true,
            };
            if get(&rows, "placement") == Some("queryparams") {
                query.push(row);
            } else {
                headers.push(row);
            }
        }
        other => ctx.warn(format!("auth \"{other}\" not supported")),
    }
}

// ── Environments → vault ────────────────────────────────────────────────────

/// `environments/*.bru` become one vault: a variant per file, keys unioned,
/// `vars:secret` names as secret keys (values stay out of files).
fn import_environments(
    root: &Path,
    collection_name: &str,
    dir: &Path,
) -> AppResult<Option<String>> {
    let env_dir = dir.join("environments");
    let mut files: Vec<_> = match std::fs::read_dir(&env_dir) {
        Ok(entries) => entries
            .filter_map(Result::ok)
            .map(|e| e.path())
            .filter(|p| p.extension().is_some_and(|e| e == "bru"))
            .collect(),
        Err(_) => return Ok(None),
    };
    files.sort();
    if files.is_empty() {
        return Ok(None);
    }

    let mut vault = Vault::new(collection_name);
    vault.variants = Vec::new();
    let mut keys: Vec<VaultKey> = Vec::new();

    for (index, file) in files.iter().enumerate() {
        let variant_id = uuid::Uuid::new_v4().to_string();
        let variant_name = file
            .file_stem()
            .and_then(|s| s.to_str())
            .unwrap_or("Environment")
            .to_string();
        vault.variants.push(Variant {
            id: variant_id.clone(),
            name: variant_name,
            is_default: index == 0,
        });

        let parsed = blocks(&std::fs::read_to_string(file)?);
        let secrets: Vec<String> = parsed
            .iter()
            .find(|b| b.name == "vars:secret")
            .map(|b| list_items(&b.content))
            .unwrap_or_default();
        for name in &secrets {
            if !keys.iter().any(|k| k.key == *name) {
                keys.push(VaultKey { key: name.clone(), secret: true, cells: vec![] });
            }
        }
        if let Some(vars) = parsed.iter().find(|b| b.name == "vars") {
            for row in dict(&vars.content).into_iter().filter(|r| r.enabled) {
                if secrets.contains(&row.name) {
                    continue;
                }
                let key = match keys.iter_mut().find(|k| k.key == row.name) {
                    Some(key) => key,
                    None => {
                        keys.push(VaultKey { key: row.name.clone(), secret: false, cells: vec![] });
                        keys.last_mut().unwrap()
                    }
                };
                if !key.secret {
                    key.cells.push(Cell {
                        variant: variant_id.clone(),
                        kind: CellKind::Value { value: row.value },
                    });
                }
            }
        }
    }

    vault.keys = keys;
    let (_, created_path) = vault_store::create(root, &vault.name)?;
    let (settled, _) = vault_store::save(&created_path, &vault)?;
    Ok(Some(settled.name))
}

#[cfg(test)]
mod tests {
    use std::path::PathBuf;

    use super::*;

    fn write(path: &Path, text: &str) {
        std::fs::create_dir_all(path.parent().unwrap()).unwrap();
        std::fs::write(path, text).unwrap();
    }

    fn temp() -> (PathBuf, PathBuf) {
        let base = std::env::temp_dir().join(format!("relay-bruno-{}", uuid::Uuid::new_v4()));
        let root = base.join("workspace");
        std::fs::create_dir_all(root.join("requests")).unwrap();
        std::fs::create_dir_all(root.join("vaults")).unwrap();
        let collection = base.join("Acme API");
        std::fs::create_dir_all(&collection).unwrap();
        (root, collection)
    }

    fn seed_collection(dir: &Path) {
        write(&dir.join("bruno.json"), r#"{ "version": "1", "name": "Acme API", "type": "collection" }"#);
        write(
            &dir.join("collection.bru"),
            "auth {\n  mode: bearer\n}\n\nauth:bearer {\n  token: {{token}}\n}\n",
        );
        // seq puts "Second" before "Alpha" — alphabetical would invert it.
        write(
            &dir.join("second.bru"),
            "meta {\n  name: Second\n  type: http\n  seq: 1\n}\n\npost {\n  url: {{baseUrl}}/users/:id\n  body: json\n  auth: inherit\n}\n\nparams:path {\n  id: 7\n}\n\nheaders {\n  Content-Type: application/json\n  ~X-Debug: 1\n}\n\nbody:json {\n  {\n    \"name\": \"Ada\"\n  }\n}\n\nscript:post-response {\n  console.log(1);\n}\n",
        );
        write(
            &dir.join("alpha.bru"),
            "meta {\n  name: Alpha\n  type: http\n  seq: 2\n}\n\nget {\n  url: {{baseUrl}}/ping\n  body: none\n  auth: none\n}\n\nparams:query {\n  verbose: true\n  ~debug: 1\n}\n",
        );
        write(
            &dir.join("Admin/folder.bru"),
            "meta {\n  name: Admin\n  seq: 3\n}\n",
        );
        write(
            &dir.join("Admin/upload.bru"),
            "meta {\n  name: Upload\n  seq: 1\n}\n\npost {\n  url: {{baseUrl}}/files\n  body: multipartForm\n  auth: apikey\n}\n\nauth:apikey {\n  key: X-Api-Key\n  value: {{apiKey}}\n  placement: header\n}\n\nbody:multipart-form {\n  file: @file(/tmp/a.pdf)\n  purpose: receipt\n}\n",
        );
        write(
            &dir.join("environments/Development.bru"),
            "vars {\n  baseUrl: https://dev.acme.test\n  region: eu\n}\nvars:secret [\n  token,\n  apiKey\n]\n",
        );
        write(
            &dir.join("environments/Production.bru"),
            "vars {\n  baseUrl: https://api.acme.test\n}\nvars:secret [\n  token\n]\n",
        );
    }

    #[test]
    fn imports_tree_in_seq_order_with_inherit_auth() {
        let (root, collection) = temp();
        seed_collection(&collection);
        let report = import(&root, &collection).unwrap();

        assert_eq!(report.requests, 3);
        assert_eq!(report.folders, 1);
        assert!(report.warnings.iter().any(|w| w.contains("script")));

        let base = root.join("requests/Acme API");
        assert_eq!(
            crate::storage::order::read_order(&base),
            vec!["Second.relay.yaml", "Alpha.relay.yaml", "Admin"],
            "seq order pinned, not alphabetical"
        );

        let second = workspace::read_request(&base.join("Second.relay.yaml")).unwrap();
        assert_eq!(second.request.method, "POST");
        assert_eq!(second.request.url, "{{baseUrl}}/users/{{id}}", "path param converted");
        let auth = second.request.headers.iter().find(|h| h.name == "Authorization").unwrap();
        assert_eq!(auth.value, "Bearer {{token}}", "inherit resolves collection auth");
        let debug = second.request.headers.iter().find(|h| h.name == "X-Debug").unwrap();
        assert!(!debug.enabled);
        assert!(matches!(&second.request.body, RequestBody::Json { text } if text.contains("\"Ada\"")));

        let alpha = workspace::read_request(&base.join("Alpha.relay.yaml")).unwrap();
        let verbose = alpha.request.query.iter().find(|q| q.name == "verbose").unwrap();
        assert!(verbose.enabled);
        let disabled = alpha.request.query.iter().find(|q| q.name == "debug").unwrap();
        assert!(!disabled.enabled);

        let _ = std::fs::remove_dir_all(root.parent().unwrap());
    }

    #[test]
    fn maps_apikey_auth_and_multipart_files() {
        let (root, collection) = temp();
        seed_collection(&collection);
        import(&root, &collection).unwrap();

        let upload =
            workspace::read_request(&root.join("requests/Acme API/Admin/Upload.relay.yaml"))
                .unwrap();
        let key = upload.request.headers.iter().find(|h| h.name == "X-Api-Key").unwrap();
        assert_eq!(key.value, "{{apiKey}}");
        let RequestBody::Multipart { fields } = &upload.request.body else {
            panic!("expected multipart body")
        };
        let file = fields.iter().find(|f| f.name == "file").unwrap();
        assert_eq!(file.file_path.as_deref(), Some("/tmp/a.pdf"));
        let purpose = fields.iter().find(|f| f.name == "purpose").unwrap();
        assert_eq!(purpose.value, "receipt");

        let _ = std::fs::remove_dir_all(root.parent().unwrap());
    }

    #[test]
    fn environments_become_vault_variants() {
        let (root, collection) = temp();
        seed_collection(&collection);
        let report = import(&root, &collection).unwrap();

        assert_eq!(report.vault.as_deref(), Some("Acme API"));
        let vaults = vault_store::list(&root).unwrap();
        let (_, vault) = vaults.iter().find(|(_, v)| v.name == "Acme API").unwrap();
        let names: Vec<_> = vault.variants.iter().map(|v| v.name.as_str()).collect();
        assert_eq!(names, ["Development", "Production"]);
        assert!(vault.variants[0].is_default);

        let base_url = vault.keys.iter().find(|k| k.key == "baseUrl").unwrap();
        assert_eq!(base_url.cells.len(), 2, "one literal per environment");
        let region = vault.keys.iter().find(|k| k.key == "region").unwrap();
        assert_eq!(region.cells.len(), 1, "dev-only key has one cell");
        let token = vault.keys.iter().find(|k| k.key == "token").unwrap();
        assert!(token.secret && token.cells.is_empty());

        let _ = std::fs::remove_dir_all(root.parent().unwrap());
    }

    #[test]
    fn rejects_directories_without_bruno_json() {
        let (root, collection) = temp();
        let err = import(&root, &collection).unwrap_err();
        assert!(matches!(err, AppError::InvalidRequest(m) if m.contains("bruno.json")));
        let _ = std::fs::remove_dir_all(root.parent().unwrap());
    }
}
