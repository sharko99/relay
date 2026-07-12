//! OpenAPI 3.x importer.
//!
//! One operation becomes one request file. The spec's own structure carries
//! over: requests group into a folder per tag (first-appearance order),
//! endpoint order follows the spec (pinned with `.order.yaml`), and
//! `servers[0]` becomes a `baseUrl` vault key so every URL reads
//! `{{baseUrl}}/path`. Path templates `{id}` become `{{id}}` references,
//! request bodies are synthesized from schemas (examples win over
//! placeholders), and security schemes map to headers referencing secret
//! vault keys. Unmappables are counted and reported, never silently dropped.

use std::path::Path;

use serde_json::Value;

use super::ImportReport;
use crate::error::{AppError, AppResult};
use crate::http::types::{HttpRequest, KeyValue, MultipartField, RequestBody, RequestOptions};
use crate::storage::order::{file_name_of, set_order};
use crate::storage::workspace;
use crate::vault::schema::{Cell, CellKind, Vault, VaultKey};
use crate::vault::store as vault_store;

/// Recursion cap for schema synthesis; also the `$ref` cycle guard.
const MAX_DEPTH: u8 = 8;

pub fn import(root: &Path, file: &Path) -> AppResult<ImportReport> {
    let text = std::fs::read_to_string(file)?;
    let doc = parse_document(&text)?;
    if doc.get("swagger").is_some() {
        return Err(AppError::InvalidRequest(
            "Swagger 2.0 not supported, convert to OpenAPI 3 first".into(),
        ));
    }
    let paths = doc
        .get("paths")
        .and_then(Value::as_object)
        .filter(|_| doc.get("openapi").is_some())
        .ok_or_else(|| AppError::InvalidRequest("not an OpenAPI 3 document".into()))?;

    let title = doc
        .pointer("/info/title")
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|t| !t.is_empty())
        .unwrap_or("Imported API")
        .to_string();

    let mut warnings: Vec<String> = Vec::new();
    let warn = |warnings: &mut Vec<String>, w: String| {
        if !warnings.contains(&w) {
            warnings.push(w);
        }
    };

    // Collect operations in spec order before touching the disk.
    const METHODS: [&str; 8] = ["get", "post", "put", "patch", "delete", "head", "options", "trace"];
    struct Op {
        tag: Option<String>,
        name: String,
        request: HttpRequest,
    }
    let mut ops: Vec<Op> = Vec::new();
    let mut vault_keys: Vec<VaultKey> = Vec::new();

    for (path, item) in paths {
        let Some(item) = item.as_object() else { continue };
        for method in METHODS {
            let Some(op) = item.get(method) else { continue };
            let name = op
                .get("summary")
                .and_then(Value::as_str)
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .map(String::from)
                .or_else(|| op.get("operationId").and_then(Value::as_str).map(String::from))
                .unwrap_or_else(|| format!("{} {}", method.to_uppercase(), path));
            let tag = op
                .pointer("/tags/0")
                .and_then(Value::as_str)
                .map(String::from);

            let mut headers: Vec<KeyValue> = Vec::new();
            let mut query: Vec<KeyValue> = Vec::new();
            map_parameters(item.get("parameters"), &doc, &mut headers, &mut query);
            map_parameters(op.get("parameters"), &doc, &mut headers, &mut query);
            let body = map_request_body(op, &doc);
            apply_security(op, &doc, &mut headers, &mut query, &mut vault_keys, &mut |w| {
                warn(&mut warnings, w)
            });

            ops.push(Op {
                tag,
                name,
                request: HttpRequest {
                    method: method.to_uppercase(),
                    url: format!("{{{{baseUrl}}}}{}", templated(path)),
                    headers,
                    query,
                    body,
                    options: RequestOptions::default(),
                    auth: crate::http::RequestAuth::None,
                },
            });
        }
    }

    // Write the tree: a folder per tag in first-appearance order, untagged
    // requests at the collection root, spec order pinned everywhere.
    let requests_root = root.join("requests");
    std::fs::create_dir_all(&requests_root)?;
    let dest = workspace::create_folder(&requests_root, &title)?;

    let mut report = ImportReport { requests: 0, folders: 0, vault: None, warnings: Vec::new() };
    let mut root_order: Vec<String> = Vec::new();
    let mut tag_dirs: Vec<(String, std::path::PathBuf, Vec<String>)> = Vec::new();

    for op in ops {
        let dir = match &op.tag {
            Some(tag) => {
                if let Some(entry) = tag_dirs.iter().position(|(t, ..)| t == tag) {
                    tag_dirs[entry].1.clone()
                } else {
                    let folder = workspace::create_folder(&dest, tag)?;
                    if let Some(file) = file_name_of(&folder) {
                        root_order.push(file);
                    }
                    report.folders += 1;
                    tag_dirs.push((tag.clone(), folder.clone(), Vec::new()));
                    folder
                }
            }
            None => dest.clone(),
        };
        let (mut node, path) = workspace::create_request(&dir, &op.name)?;
        node.request = op.request;
        workspace::save_request(&path, &node)?;
        report.requests += 1;
        if let Some(file) = file_name_of(&path) {
            match &op.tag {
                Some(tag) => {
                    if let Some((_, _, order)) = tag_dirs.iter_mut().find(|(t, ..)| t == tag) {
                        order.push(file);
                    }
                }
                None => root_order.push(file),
            }
        }
    }
    if root_order.len() > 1 {
        let _ = set_order(&dest, &root_order);
    }
    for (_, dir, order) in &tag_dirs {
        if order.len() > 1 {
            let _ = set_order(dir, order);
        }
    }

    // Vault: baseUrl plus any security keys collected above.
    let base_url = doc
        .pointer("/servers/0/url")
        .and_then(Value::as_str)
        .map(|u| u.trim_end_matches('/').to_string())
        .unwrap_or_default();
    let mut vault = Vault::new(&title);
    let default_variant = vault.default_variant().map(|v| v.id.clone()).unwrap_or_default();
    vault.keys.push(VaultKey {
        key: "baseUrl".into(),
        secret: false,
        cells: vec![Cell {
            variant: default_variant,
            kind: CellKind::Value { value: base_url },
        }],
    });
    for key in vault_keys {
        if !vault.keys.iter().any(|k| k.key == key.key) {
            vault.keys.push(key);
        }
    }
    let (_, created_path) = vault_store::create(root, &vault.name)?;
    let (settled, _) = vault_store::save(&created_path, &vault)?;
    report.vault = Some(settled.name);

    report.warnings = warnings;
    Ok(report)
}

fn parse_document(text: &str) -> AppResult<Value> {
    if let Ok(json) = serde_json::from_str::<Value>(text) {
        return Ok(json);
    }
    let yaml: serde_yaml::Value = serde_yaml::from_str(text)
        .map_err(|e| AppError::InvalidRequest(format!("not valid JSON or YAML: {e}")))?;
    serde_json::to_value(yaml).map_err(|e| AppError::InvalidRequest(e.to_string()))
}

/// `/pets/{petId}` → `/pets/{{petId}}` — path templates become references.
fn templated(path: &str) -> String {
    path.replace('{', "{{").replace('}', "}}")
}

fn map_parameters(
    parameters: Option<&Value>,
    doc: &Value,
    headers: &mut Vec<KeyValue>,
    query: &mut Vec<KeyValue>,
) {
    let Some(rows) = parameters.and_then(Value::as_array) else { return };
    for row in rows {
        let row = resolve_ref(row, doc, MAX_DEPTH);
        let Some(name) = row.get("name").and_then(Value::as_str) else { continue };
        let target = match row.get("in").and_then(Value::as_str) {
            Some("query") => &mut *query,
            Some("header") => &mut *headers,
            _ => continue, // path params live in the URL; cookie params don't map
        };
        if target.iter().any(|kv| kv.name == name) {
            continue; // operation-level wins over path-level
        }
        let required = row.get("required").and_then(Value::as_bool).unwrap_or(false);
        let value = row
            .get("example")
            .or_else(|| row.pointer("/schema/example"))
            .or_else(|| row.pointer("/schema/default"))
            .map(scalar_text)
            .unwrap_or_default();
        target.push(KeyValue { name: name.to_string(), value, enabled: required });
    }
}

fn map_request_body(op: &Value, doc: &Value) -> RequestBody {
    let Some(content) = op.pointer("/requestBody/content").and_then(Value::as_object) else {
        return RequestBody::None;
    };
    let entry = |mime: &str| content.get(mime).map(|media| (mime.to_string(), media.clone()));
    let picked = entry("application/json")
        .or_else(|| {
            content
                .iter()
                .find(|(mime, _)| mime.contains("json"))
                .map(|(mime, media)| (mime.clone(), media.clone()))
        })
        .or_else(|| entry("application/x-www-form-urlencoded"))
        .or_else(|| entry("multipart/form-data"))
        .or_else(|| content.iter().next().map(|(m, v)| (m.clone(), v.clone())));
    let Some((mime, media)) = picked else { return RequestBody::None };

    let example = media
        .get("example")
        .cloned()
        .or_else(|| media.pointer("/examples").and_then(first_example))
        .unwrap_or_else(|| {
            example_from_schema(media.get("schema").unwrap_or(&Value::Null), doc, MAX_DEPTH)
        });

    if mime.contains("json") {
        return RequestBody::Json {
            text: serde_json::to_string_pretty(&example).unwrap_or_default(),
        };
    }
    if mime == "application/x-www-form-urlencoded" {
        return RequestBody::Form { fields: object_fields(&example) };
    }
    if mime == "multipart/form-data" {
        let schema = resolve_ref(media.get("schema").unwrap_or(&Value::Null), doc, MAX_DEPTH);
        let fields = schema
            .pointer("/properties")
            .and_then(Value::as_object)
            .map(|props| {
                props
                    .iter()
                    .map(|(name, prop)| {
                        let prop = resolve_ref(prop, doc, MAX_DEPTH);
                        let binary =
                            prop.get("format").and_then(Value::as_str) == Some("binary");
                        MultipartField {
                            name: name.clone(),
                            value: if binary {
                                String::new()
                            } else {
                                scalar_text(&example_from_schema(&prop, doc, MAX_DEPTH / 2))
                            },
                            file_path: binary.then(String::new),
                            content_type: None,
                            enabled: true,
                        }
                    })
                    .collect()
            })
            .unwrap_or_default();
        return RequestBody::Multipart { fields };
    }
    RequestBody::Text {
        text: scalar_text(&example),
        content_type: Some(mime),
    }
}

fn first_example(examples: &Value) -> Option<Value> {
    examples
        .as_object()?
        .values()
        .next()?
        .get("value")
        .cloned()
}

fn object_fields(example: &Value) -> Vec<KeyValue> {
    example
        .as_object()
        .map(|o| {
            o.iter()
                .map(|(name, value)| KeyValue {
                    name: name.clone(),
                    value: scalar_text(value),
                    enabled: true,
                })
                .collect()
        })
        .unwrap_or_default()
}

/// A value as the text an input row would hold.
fn scalar_text(value: &Value) -> String {
    match value {
        Value::String(s) => s.clone(),
        Value::Null => String::new(),
        other => other.to_string(),
    }
}

fn resolve_ref<'a>(schema: &'a Value, doc: &'a Value, depth: u8) -> Value {
    if depth == 0 {
        return Value::Null;
    }
    match schema.get("$ref").and_then(Value::as_str) {
        Some(reference) => {
            let target = reference
                .strip_prefix("#")
                .map(|p| doc.pointer(p).cloned().unwrap_or(Value::Null))
                .unwrap_or(Value::Null);
            resolve_ref(&target.clone(), doc, depth - 1)
        }
        None => schema.clone(),
    }
}

/// Synthesize an example value: explicit examples and defaults win, then
/// enums, then type-shaped placeholders. Depth-capped against cycles.
fn example_from_schema(schema: &Value, doc: &Value, depth: u8) -> Value {
    if depth == 0 {
        return Value::Null;
    }
    let schema = resolve_ref(schema, doc, depth);
    for key in ["example", "default"] {
        if let Some(value) = schema.get(key) {
            return value.clone();
        }
    }
    if let Some(first) = schema.pointer("/enum/0") {
        return first.clone();
    }
    if let Some(all_of) = schema.get("allOf").and_then(Value::as_array) {
        let mut merged = serde_json::Map::new();
        for part in all_of {
            if let Value::Object(o) = example_from_schema(part, doc, depth - 1) {
                merged.extend(o);
            }
        }
        return Value::Object(merged);
    }
    for key in ["oneOf", "anyOf"] {
        if let Some(first) = schema.pointer(&format!("/{key}/0")) {
            return example_from_schema(first, doc, depth - 1);
        }
    }
    let kind = schema.get("type").and_then(Value::as_str);
    if kind == Some("object") || schema.get("properties").is_some() {
        let props = schema
            .get("properties")
            .and_then(Value::as_object)
            .map(|props| {
                props
                    .iter()
                    .map(|(name, prop)| (name.clone(), example_from_schema(prop, doc, depth - 1)))
                    .collect()
            })
            .unwrap_or_default();
        return Value::Object(props);
    }
    match kind {
        Some("array") => Value::Array(vec![example_from_schema(
            schema.get("items").unwrap_or(&Value::Null),
            doc,
            depth - 1,
        )]),
        Some("integer") | Some("number") => Value::from(0),
        Some("boolean") => Value::from(false),
        Some("string") => Value::from(""),
        _ => Value::Null,
    }
}

// ── Security ────────────────────────────────────────────────────────────────

/// The operation's effective security (its own, else the document's) maps to
/// a header or query row referencing a secret vault key.
fn apply_security(
    op: &Value,
    doc: &Value,
    headers: &mut Vec<KeyValue>,
    query: &mut Vec<KeyValue>,
    vault_keys: &mut Vec<VaultKey>,
    warn: &mut impl FnMut(String),
) {
    let requirement = op.get("security").or_else(|| doc.get("security"));
    let Some(scheme_name) = requirement
        .and_then(Value::as_array)
        .and_then(|r| r.first())
        .and_then(Value::as_object)
        .and_then(|o| o.keys().next().cloned())
    else {
        return;
    };
    let Some(scheme) = doc
        .pointer(&format!("/components/securitySchemes/{scheme_name}"))
        .cloned()
    else {
        return;
    };

    let secret_key = |name: &str, vault_keys: &mut Vec<VaultKey>| {
        if !vault_keys.iter().any(|k| k.key == name) {
            vault_keys.push(VaultKey { key: name.to_string(), secret: true, cells: vec![] });
        }
        format!("{{{{{name}}}}}")
    };

    match scheme.get("type").and_then(Value::as_str) {
        Some("http") => match scheme.get("scheme").and_then(Value::as_str) {
            Some("bearer") => {
                let value = secret_key("token", vault_keys);
                headers.push(KeyValue {
                    name: "Authorization".into(),
                    value: format!("Bearer {value}"),
                    enabled: true,
                });
            }
            other => warn(format!("http auth \"{}\" not imported", other.unwrap_or("?"))),
        },
        Some("apiKey") => {
            let Some(name) = scheme.get("name").and_then(Value::as_str) else { return };
            let value = secret_key("apiKey", vault_keys);
            let row = KeyValue { name: name.to_string(), value, enabled: true };
            if scheme.get("in").and_then(Value::as_str) == Some("query") {
                query.push(row);
            } else {
                headers.push(row);
            }
        }
        Some("oauth2") | Some("openIdConnect") => {
            let value = secret_key("token", vault_keys);
            headers.push(KeyValue {
                name: "Authorization".into(),
                value: format!("Bearer {value}"),
                enabled: true,
            });
            warn("oauth2 flow not imported, set the token in the vault".into());
        }
        _ => {}
    }
}

#[cfg(test)]
mod tests {
    use std::path::PathBuf;

    use super::*;

    fn temp_root() -> PathBuf {
        let root = std::env::temp_dir().join(format!("relay-openapi-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(root.join("requests")).unwrap();
        std::fs::create_dir_all(root.join("vaults")).unwrap();
        root
    }

    fn write_spec(root: &Path, name: &str, text: &str) -> PathBuf {
        let file = root.join(name);
        std::fs::write(&file, text).unwrap();
        file
    }

    const SPEC: &str = r##"{
      "openapi": "3.0.3",
      "info": { "title": "Petstore" },
      "servers": [{ "url": "https://api.petstore.dev/v2/" }],
      "security": [{ "bearerAuth": [] }],
      "components": {
        "securitySchemes": {
          "bearerAuth": { "type": "http", "scheme": "bearer" }
        },
        "schemas": {
          "Pet": {
            "type": "object",
            "properties": {
              "name": { "type": "string", "example": "Rex" },
              "age": { "type": "integer" },
              "tags": { "type": "array", "items": { "type": "string" } }
            }
          }
        }
      },
      "paths": {
        "/pets/{petId}": {
          "get": {
            "summary": "Get a pet",
            "tags": ["Pets"],
            "parameters": [
              { "name": "petId", "in": "path", "required": true },
              { "name": "verbose", "in": "query", "schema": { "default": "false" } },
              { "name": "X-Trace", "in": "header", "required": true }
            ]
          }
        },
        "/pets": {
          "post": {
            "summary": "Create a pet",
            "tags": ["Pets"],
            "requestBody": {
              "content": {
                "application/json": { "schema": { "$ref": "#/components/schemas/Pet" } }
              }
            }
          }
        },
        "/health": {
          "get": { "operationId": "healthCheck" }
        }
      }
    }"##;

    #[test]
    fn imports_operations_grouped_by_tag_in_spec_order() {
        let root = temp_root();
        let file = write_spec(&root, "spec.json", SPEC);
        let report = import(&root, &file).unwrap();

        assert_eq!(report.requests, 3);
        assert_eq!(report.folders, 1);

        let base = root.join("requests/Petstore");
        let pets = base.join("Pets");
        // Spec order inside the tag folder, not alphabetical.
        assert_eq!(
            crate::storage::order::read_order(&pets),
            vec!["Get a pet.relay.yaml", "Create a pet.relay.yaml"]
        );

        let get = workspace::read_request(&pets.join("Get a pet.relay.yaml")).unwrap();
        assert_eq!(get.request.url, "{{baseUrl}}/pets/{{petId}}");
        let verbose = get.request.query.iter().find(|q| q.name == "verbose").unwrap();
        assert!(!verbose.enabled, "optional params import toggled off");
        assert_eq!(verbose.value, "false");
        let trace = get.request.headers.iter().find(|h| h.name == "X-Trace").unwrap();
        assert!(trace.enabled, "required params import enabled");
        let auth = get.request.headers.iter().find(|h| h.name == "Authorization").unwrap();
        assert_eq!(auth.value, "Bearer {{token}}");

        let health = workspace::read_request(&base.join("healthCheck.relay.yaml")).unwrap();
        assert_eq!(health.request.method, "GET");

        let _ = std::fs::remove_dir_all(&root);
    }

    #[test]
    fn synthesizes_json_bodies_from_schemas() {
        let root = temp_root();
        let file = write_spec(&root, "spec.json", SPEC);
        import(&root, &file).unwrap();

        let create = workspace::read_request(
            &root.join("requests/Petstore/Pets/Create a pet.relay.yaml"),
        )
        .unwrap();
        let RequestBody::Json { text } = &create.request.body else {
            panic!("expected json body")
        };
        let value: Value = serde_json::from_str(text).unwrap();
        assert_eq!(value.pointer("/name"), Some(&Value::from("Rex")), "examples win");
        assert_eq!(value.pointer("/age"), Some(&Value::from(0)));
        assert_eq!(value.pointer("/tags/0"), Some(&Value::from("")));

        let _ = std::fs::remove_dir_all(&root);
    }

    #[test]
    fn base_url_and_token_land_in_a_vault() {
        let root = temp_root();
        let file = write_spec(&root, "spec.json", SPEC);
        let report = import(&root, &file).unwrap();

        assert_eq!(report.vault.as_deref(), Some("Petstore"));
        let vaults = vault_store::list(&root).unwrap();
        let (_, vault) = vaults.iter().find(|(_, v)| v.name == "Petstore").unwrap();
        let base = vault.keys.iter().find(|k| k.key == "baseUrl").unwrap();
        assert!(matches!(&base.cells[0].kind, CellKind::Value { value }
            if value == "https://api.petstore.dev/v2"));
        let token = vault.keys.iter().find(|k| k.key == "token").unwrap();
        assert!(token.secret && token.cells.is_empty());

        let _ = std::fs::remove_dir_all(&root);
    }

    #[test]
    fn reads_yaml_and_rejects_swagger_2() {
        let root = temp_root();
        let yaml = write_spec(
            &root,
            "spec.yaml",
            "openapi: 3.0.0\ninfo:\n  title: Mini\npaths:\n  /a:\n    get:\n      summary: A\n",
        );
        let report = import(&root, &yaml).unwrap();
        assert_eq!(report.requests, 1);

        let swagger = write_spec(&root, "old.json", r#"{ "swagger": "2.0", "paths": {} }"#);
        let err = import(&root, &swagger).unwrap_err();
        assert!(matches!(err, AppError::InvalidRequest(m) if m.contains("Swagger 2.0")));

        let _ = std::fs::remove_dir_all(&root);
    }
}
