//! Postman Collection v2.x importer.
//!
//! Maps a collection onto the workspace's own primitives: the collection
//! becomes a folder under `requests/`, folders become directories, requests
//! become request files, and the collection's item order is pinned with
//! `.order.yaml`. Collection variables become a vault — Postman's `{{var}}`
//! syntax is already Relay's, so imports arrive runnable. What cannot map
//! (scripts, exotic auth) is counted and reported, never silently dropped.
//!
//! The reader is deliberately tolerant: real-world exports vary, so it
//! navigates JSON loosely and skips malformed entries instead of failing the
//! whole import.

use std::path::Path;

use base64::Engine as _;
use serde::Serialize;
use serde_json::Value;
use specta::Type;

use crate::error::{AppError, AppResult};
use crate::http::types::{HttpRequest, KeyValue, MultipartField, RequestBody, RequestOptions};
use crate::storage::order::{file_name_of, set_order};
use crate::storage::workspace;
use crate::vault::schema::{Cell, CellKind, Vault, VaultKey};
use crate::vault::store as vault_store;

/// What an import did — the toast copy is built from this.
#[derive(Debug, Clone, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct ImportReport {
    pub requests: u32,
    pub folders: u32,
    /// Settled name of the vault created from collection variables, if any.
    pub vault: Option<String>,
    pub warnings: Vec<String>,
}

struct Ctx {
    requests: u32,
    folders: u32,
    scripts: u32,
    warnings: Vec<String>,
    collection_auth: Value,
}

impl Ctx {
    fn warn(&mut self, message: String) {
        if !self.warnings.contains(&message) {
            self.warnings.push(message);
        }
    }
}

pub fn import(root: &Path, file: &Path) -> AppResult<ImportReport> {
    let text = std::fs::read_to_string(file)?;
    let doc: Value = serde_json::from_str(&text)
        .map_err(|e| AppError::InvalidRequest(format!("not valid JSON: {e}")))?;
    let items = doc
        .get("item")
        .and_then(Value::as_array)
        .ok_or_else(|| AppError::InvalidRequest("not a Postman v2 collection (no items)".into()))?
        .clone();

    let name = doc
        .pointer("/info/name")
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|n| !n.is_empty())
        .unwrap_or("Imported collection")
        .to_string();

    let requests_root = root.join("requests");
    std::fs::create_dir_all(&requests_root)?;
    let dest = workspace::create_folder(&requests_root, &name)?;

    let mut ctx = Ctx {
        requests: 0,
        folders: 0,
        scripts: 0,
        warnings: Vec::new(),
        collection_auth: doc.get("auth").cloned().unwrap_or(Value::Null),
    };
    import_items(&dest, &items, &mut ctx)?;

    let vault = import_variables(root, &name, doc.get("variable"), &mut ctx)?;

    if ctx.scripts > 0 {
        let s = if ctx.scripts == 1 { "" } else { "s" };
        ctx.warn(format!("{} script{s} skipped", ctx.scripts));
    }

    Ok(ImportReport {
        requests: ctx.requests,
        folders: ctx.folders,
        vault,
        warnings: ctx.warnings,
    })
}

fn import_items(dir: &Path, items: &[Value], ctx: &mut Ctx) -> AppResult<()> {
    let mut names: Vec<String> = Vec::new();
    for item in items {
        ctx.scripts += item
            .get("event")
            .and_then(Value::as_array)
            .map_or(0, |e| e.len() as u32);
        let item_name = item
            .get("name")
            .and_then(Value::as_str)
            .map(str::trim)
            .filter(|n| !n.is_empty())
            .unwrap_or("Untitled");

        if let Some(children) = item.get("item").and_then(Value::as_array) {
            let sub = workspace::create_folder(dir, item_name)?;
            if let Some(file) = file_name_of(&sub) {
                names.push(file);
            }
            ctx.folders += 1;
            import_items(&sub, children, ctx)?;
        } else if let Some(request) = item.get("request") {
            let mapped = map_request(request, ctx);
            let (mut node, path) = workspace::create_request(dir, item_name)?;
            node.request = mapped;
            workspace::save_request(&path, &node)?;
            if let Some(file) = file_name_of(&path) {
                names.push(file);
            }
            ctx.requests += 1;
        }
    }
    // Pin the collection's order; alphabetical would silently reshuffle it.
    if names.len() > 1 {
        let _ = set_order(dir, &names);
    }
    Ok(())
}

// ── Request mapping ─────────────────────────────────────────────────────────

fn map_request(request: &Value, ctx: &mut Ctx) -> HttpRequest {
    // A bare string item is shorthand for a GET.
    if let Some(url) = request.as_str() {
        return HttpRequest {
            method: "GET".into(),
            url: url.to_string(),
            headers: vec![],
            query: vec![],
            body: RequestBody::None,
            options: RequestOptions::default(),
        };
    }

    let method = request
        .get("method")
        .and_then(Value::as_str)
        .unwrap_or("GET")
        .to_uppercase();

    let (url, query) = map_url(request.get("url"));

    let mut headers: Vec<KeyValue> = request
        .get("header")
        .and_then(Value::as_array)
        .map(|rows| rows.iter().filter_map(key_value).collect())
        .unwrap_or_default();

    let mut query = query;
    let body = map_body(request.get("body"), ctx);

    // Request-level auth wins; the collection's applies where a request has none.
    let auth = match request.get("auth") {
        Some(auth) => auth.clone(),
        None => ctx.collection_auth.clone(),
    };
    apply_auth(&auth, &mut headers, &mut query, ctx);

    HttpRequest {
        method,
        url,
        headers,
        query,
        body,
        options: RequestOptions::default(),
    }
}

/// A Postman URL is a string or an object; query rows live in the table
/// (disabled ones included) while the raw string keeps whatever it had —
/// the engine already skips re-appending pairs present in the URL.
fn map_url(url: Option<&Value>) -> (String, Vec<KeyValue>) {
    match url {
        Some(Value::String(raw)) => (raw.clone(), vec![]),
        Some(Value::Object(o)) => {
            let raw = o
                .get("raw")
                .and_then(Value::as_str)
                .map(String::from)
                .unwrap_or_else(|| {
                    // No raw form: rebuild host/path minimally.
                    let host = match o.get("host") {
                        Some(Value::Array(parts)) => parts
                            .iter()
                            .filter_map(Value::as_str)
                            .collect::<Vec<_>>()
                            .join("."),
                        Some(Value::String(h)) => h.clone(),
                        _ => String::new(),
                    };
                    let path = match o.get("path") {
                        Some(Value::Array(parts)) => parts
                            .iter()
                            .filter_map(Value::as_str)
                            .collect::<Vec<_>>()
                            .join("/"),
                        Some(Value::String(p)) => p.clone(),
                        _ => String::new(),
                    };
                    if path.is_empty() { host } else { format!("{host}/{path}") }
                });
            let query = o
                .get("query")
                .and_then(Value::as_array)
                .map(|rows| rows.iter().filter_map(key_value).collect())
                .unwrap_or_default();
            (raw, query)
        }
        _ => (String::new(), vec![]),
    }
}

fn map_body(body: Option<&Value>, ctx: &mut Ctx) -> RequestBody {
    let Some(body) = body.filter(|b| !b.is_null()) else {
        return RequestBody::None;
    };
    match body.get("mode").and_then(Value::as_str) {
        Some("raw") => {
            let text = body
                .get("raw")
                .and_then(Value::as_str)
                .unwrap_or_default()
                .to_string();
            match body
                .pointer("/options/raw/language")
                .and_then(Value::as_str)
            {
                Some("json") | None => RequestBody::Json { text },
                Some(language) => RequestBody::Text {
                    text,
                    content_type: raw_content_type(language),
                },
            }
        }
        Some("urlencoded") => RequestBody::Form {
            fields: body
                .get("urlencoded")
                .and_then(Value::as_array)
                .map(|rows| rows.iter().filter_map(key_value).collect())
                .unwrap_or_default(),
        },
        Some("formdata") => RequestBody::Multipart {
            fields: body
                .get("formdata")
                .and_then(Value::as_array)
                .map(|rows| rows.iter().filter_map(multipart_field).collect())
                .unwrap_or_default(),
        },
        Some("file") => RequestBody::File {
            path: body
                .pointer("/file/src")
                .and_then(Value::as_str)
                .unwrap_or_default()
                .to_string(),
            content_type: None,
        },
        Some("graphql") => {
            // GraphQL over HTTP is a JSON POST; keep query + variables intact.
            let query = body.pointer("/graphql/query").and_then(Value::as_str);
            let variables = body
                .pointer("/graphql/variables")
                .and_then(Value::as_str)
                .and_then(|v| serde_json::from_str::<Value>(v).ok())
                .unwrap_or(Value::Object(Default::default()));
            let payload = serde_json::json!({ "query": query.unwrap_or(""), "variables": variables });
            RequestBody::Json {
                text: serde_json::to_string_pretty(&payload).unwrap_or_default(),
            }
        }
        Some(other) => {
            ctx.warn(format!("body mode \"{other}\" not supported"));
            RequestBody::None
        }
        None => RequestBody::None,
    }
}

fn raw_content_type(language: &str) -> Option<String> {
    match language {
        "xml" => Some("application/xml".into()),
        "html" => Some("text/html".into()),
        "javascript" => Some("application/javascript".into()),
        "text" => Some("text/plain".into()),
        _ => None,
    }
}

// ── Auth ────────────────────────────────────────────────────────────────────

/// Postman v2.1 auth params are arrays of `{key, value}`; v2.0 used plain
/// objects. Read both.
fn auth_param(auth: &Value, kind: &str, key: &str) -> Option<String> {
    let section = auth.get(kind)?;
    if let Some(rows) = section.as_array() {
        return rows
            .iter()
            .find(|r| r.get("key").and_then(Value::as_str) == Some(key))
            .and_then(|r| r.get("value"))
            .and_then(Value::as_str)
            .map(String::from);
    }
    section.get(key).and_then(Value::as_str).map(String::from)
}

fn apply_auth(
    auth: &Value,
    headers: &mut Vec<KeyValue>,
    query: &mut Vec<KeyValue>,
    ctx: &mut Ctx,
) {
    let Some(kind) = auth.get("type").and_then(Value::as_str) else {
        return;
    };
    let header = |value: String| KeyValue {
        name: "Authorization".into(),
        value,
        enabled: true,
    };
    match kind {
        "noauth" => {}
        "bearer" => {
            let token = auth_param(auth, "bearer", "token").unwrap_or_default();
            headers.push(header(format!("Bearer {token}")));
        }
        "basic" => {
            let username = auth_param(auth, "basic", "username").unwrap_or_default();
            let password = auth_param(auth, "basic", "password").unwrap_or_default();
            if username.contains("{{") || password.contains("{{") {
                // Base64 would freeze the {{references}} — not representable.
                ctx.warn("basic auth with variables skipped".into());
            } else {
                let encoded = base64::engine::general_purpose::STANDARD
                    .encode(format!("{username}:{password}"));
                headers.push(header(format!("Basic {encoded}")));
            }
        }
        "apikey" => {
            let key = auth_param(auth, "apikey", "key").unwrap_or_default();
            let value = auth_param(auth, "apikey", "value").unwrap_or_default();
            let row = KeyValue { name: key, value, enabled: true };
            if auth_param(auth, "apikey", "in").as_deref() == Some("query") {
                query.push(row);
            } else {
                headers.push(row);
            }
        }
        other => ctx.warn(format!("auth \"{other}\" not supported")),
    }
}

// ── Collection variables → vault ────────────────────────────────────────────

fn import_variables(
    root: &Path,
    collection_name: &str,
    variables: Option<&Value>,
    ctx: &mut Ctx,
) -> AppResult<Option<String>> {
    let Some(rows) = variables.and_then(Value::as_array) else {
        return Ok(None);
    };

    let mut vault = Vault::new(collection_name);
    let default_variant = vault.default_variant().map(|v| v.id.clone()).unwrap_or_default();
    let mut secrets = 0u32;

    for row in rows {
        if row.get("disabled").and_then(Value::as_bool).unwrap_or(false) {
            continue;
        }
        let Some(key) = row
            .get("key")
            .and_then(Value::as_str)
            .map(str::trim)
            .filter(|k| !k.is_empty())
        else {
            continue;
        };
        let secret = row.get("type").and_then(Value::as_str) == Some("secret");
        let cells = if secret {
            // Secret values go to the keychain only, never to a file — the
            // user re-enters them in the vault editor.
            secrets += 1;
            vec![]
        } else {
            let value = row
                .get("value")
                .and_then(Value::as_str)
                .unwrap_or_default()
                .to_string();
            vec![Cell {
                variant: default_variant.clone(),
                kind: CellKind::Value { value },
            }]
        };
        vault.keys.push(VaultKey { key: key.to_string(), secret, cells });
    }

    if vault.keys.is_empty() {
        return Ok(None);
    }
    if secrets > 0 {
        let s = if secrets == 1 { "" } else { "s" };
        ctx.warn(format!("{secrets} secret value{s} to re-enter in the vault"));
    }

    let (_, created_path) = vault_store::create(root, &vault.name)?;
    let (settled, _) = vault_store::save(&created_path, &vault)?;
    Ok(Some(settled.name))
}

fn key_value(row: &Value) -> Option<KeyValue> {
    let name = row.get("key").and_then(Value::as_str)?;
    Some(KeyValue {
        name: name.to_string(),
        value: row
            .get("value")
            .and_then(Value::as_str)
            .unwrap_or_default()
            .to_string(),
        enabled: !row.get("disabled").and_then(Value::as_bool).unwrap_or(false),
    })
}

fn multipart_field(row: &Value) -> Option<MultipartField> {
    let name = row.get("key").and_then(Value::as_str)?;
    let is_file = row.get("type").and_then(Value::as_str) == Some("file");
    let file_path = if is_file {
        match row.get("src") {
            Some(Value::String(src)) => Some(src.clone()),
            // Multiple files per field collapse to the first; Relay's model
            // is one file per part.
            Some(Value::Array(srcs)) => srcs.first().and_then(Value::as_str).map(String::from),
            _ => Some(String::new()),
        }
    } else {
        None
    };
    Some(MultipartField {
        name: name.to_string(),
        value: row
            .get("value")
            .and_then(Value::as_str)
            .unwrap_or_default()
            .to_string(),
        file_path,
        content_type: row
            .get("contentType")
            .and_then(Value::as_str)
            .map(String::from),
        enabled: !row.get("disabled").and_then(Value::as_bool).unwrap_or(false),
    })
}

#[cfg(test)]
mod tests {
    use std::path::PathBuf;

    use super::*;
    use crate::storage::order::read_order;

    fn temp_root() -> PathBuf {
        let root = std::env::temp_dir().join(format!("relay-postman-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(root.join("requests")).unwrap();
        std::fs::create_dir_all(root.join("vaults")).unwrap();
        root
    }

    fn write_collection(root: &Path, json: &str) -> PathBuf {
        let file = root.join("collection.json");
        std::fs::write(&file, json).unwrap();
        file
    }

    const COLLECTION: &str = r#"{
      "info": { "name": "Stripe API", "schema": "https://schema.getpostman.com/json/collection/v2.1.0/collection.json" },
      "auth": { "type": "bearer", "bearer": [{ "key": "token", "value": "{{apiKey}}" }] },
      "variable": [
        { "key": "baseUrl", "value": "https://api.stripe.com" },
        { "key": "apiKey", "value": "", "type": "secret" },
        { "key": "old", "value": "x", "disabled": true }
      ],
      "item": [
        {
          "name": "Charges",
          "item": [
            {
              "name": "Create charge",
              "event": [{ "listen": "test", "script": {} }],
              "request": {
                "method": "POST",
                "url": {
                  "raw": "{{baseUrl}}/v1/charges?expand=balance",
                  "query": [
                    { "key": "expand", "value": "balance" },
                    { "key": "debug", "value": "1", "disabled": true }
                  ]
                },
                "header": [
                  { "key": "Idempotency-Key", "value": "abc", "disabled": true }
                ],
                "body": {
                  "mode": "urlencoded",
                  "urlencoded": [{ "key": "amount", "value": "100" }]
                }
              }
            },
            {
              "name": "Upload file",
              "request": {
                "method": "POST",
                "url": "{{baseUrl}}/v1/files",
                "auth": { "type": "basic", "basic": [
                  { "key": "username", "value": "user" },
                  { "key": "password", "value": "pw" }
                ]},
                "body": {
                  "mode": "formdata",
                  "formdata": [
                    { "key": "purpose", "value": "receipt", "type": "text" },
                    { "key": "file", "type": "file", "src": "/tmp/receipt.pdf" }
                  ]
                }
              }
            }
          ]
        },
        {
          "name": "Ping",
          "request": {
            "method": "GET",
            "url": "{{baseUrl}}/ping",
            "auth": { "type": "apikey", "apikey": [
              { "key": "key", "value": "X-Api-Key" },
              { "key": "value", "value": "{{apiKey}}" },
              { "key": "in", "value": "header" }
            ]},
            "body": { "mode": "raw", "raw": "{}", "options": { "raw": { "language": "json" } } }
          }
        }
      ]
    }"#;

    #[test]
    fn imports_tree_bodies_auth_and_order() {
        let root = temp_root();
        let file = write_collection(&root, COLLECTION);
        let report = import(&root, &file).unwrap();

        assert_eq!(report.requests, 3);
        assert_eq!(report.folders, 1);
        assert!(report.warnings.iter().any(|w| w.contains("script skipped")), "{:?}", report.warnings);

        let base = root.join("requests/Stripe API");
        // Collection order pinned, not alphabetical ("Charges" then "Ping").
        assert_eq!(read_order(&base), vec!["Charges", "Ping.relay.yaml"]);

        let charge = workspace::read_request(&base.join("Charges/Create charge.relay.yaml")).unwrap();
        assert_eq!(charge.request.method, "POST");
        assert_eq!(charge.request.url, "{{baseUrl}}/v1/charges?expand=balance");
        assert!(matches!(&charge.request.body, RequestBody::Form { fields } if fields[0].name == "amount"));
        let disabled_header = charge.request.headers.iter().find(|h| h.name == "Idempotency-Key").unwrap();
        assert!(!disabled_header.enabled);
        let auth = charge.request.headers.iter().find(|h| h.name == "Authorization").unwrap();
        assert_eq!(auth.value, "Bearer {{apiKey}}", "collection auth applies");
        let debug = charge.request.query.iter().find(|q| q.name == "debug").unwrap();
        assert!(!debug.enabled);

        let upload = workspace::read_request(&base.join("Charges/Upload file.relay.yaml")).unwrap();
        let basic = upload.request.headers.iter().find(|h| h.name == "Authorization").unwrap();
        assert_eq!(basic.value, format!("Basic {}", base64::engine::general_purpose::STANDARD.encode("user:pw")));
        assert!(matches!(&upload.request.body, RequestBody::Multipart { fields }
            if fields[1].file_path.as_deref() == Some("/tmp/receipt.pdf")));

        let ping = workspace::read_request(&base.join("Ping.relay.yaml")).unwrap();
        assert!(matches!(&ping.request.body, RequestBody::Json { text } if text == "{}"));
        let apikey = ping.request.headers.iter().find(|h| h.name == "X-Api-Key").unwrap();
        assert_eq!(apikey.value, "{{apiKey}}");

        let _ = std::fs::remove_dir_all(&root);
    }

    #[test]
    fn collection_variables_become_a_vault() {
        let root = temp_root();
        let file = write_collection(&root, COLLECTION);
        let report = import(&root, &file).unwrap();

        assert_eq!(report.vault.as_deref(), Some("Stripe API"));
        let vaults = vault_store::list(&root).unwrap();
        let (_, vault) = vaults.iter().find(|(_, v)| v.name == "Stripe API").unwrap();
        assert_eq!(vault.keys.len(), 2, "disabled variable dropped");
        let base_url = vault.keys.iter().find(|k| k.key == "baseUrl").unwrap();
        assert!(!base_url.secret);
        assert!(matches!(&base_url.cells[0].kind, CellKind::Value { value } if value == "https://api.stripe.com"));
        let api_key = vault.keys.iter().find(|k| k.key == "apiKey").unwrap();
        assert!(api_key.secret);
        assert!(api_key.cells.is_empty(), "secret values never land in files");
        assert!(report.warnings.iter().any(|w| w.contains("secret value")));

        let _ = std::fs::remove_dir_all(&root);
    }

    #[test]
    fn rejects_non_collections() {
        let root = temp_root();
        let not_json = write_collection(&root, "not json at all");
        assert!(matches!(import(&root, &not_json), Err(AppError::InvalidRequest(_))));
        let no_items = write_collection(&root, r#"{ "info": { "name": "x" } }"#);
        assert!(matches!(import(&root, &no_items), Err(AppError::InvalidRequest(_))));
        let _ = std::fs::remove_dir_all(&root);
    }

    #[test]
    fn graphql_and_url_object_forms() {
        let root = temp_root();
        let file = write_collection(&root, r#"{
          "info": { "name": "GQL" },
          "item": [{
            "name": "Query",
            "request": {
              "method": "POST",
              "url": { "host": ["api", "example", "com"], "path": ["graphql"] },
              "body": { "mode": "graphql", "graphql": { "query": "{ user { id } }", "variables": "{\"id\":1}" } }
            }
          }]
        }"#);
        let report = import(&root, &file).unwrap();
        assert_eq!(report.requests, 1);
        let node = workspace::read_request(&root.join("requests/GQL/Query.relay.yaml")).unwrap();
        assert_eq!(node.request.url, "api.example.com/graphql");
        let RequestBody::Json { text } = &node.request.body else { panic!("expected json body") };
        assert!(text.contains("{ user { id } }") && text.contains("\"id\": 1"), "{text}");
        let _ = std::fs::remove_dir_all(&root);
    }
}
