//! Workspace → Postman Collection v2.1 export, the inverse of the importer.
//!
//! The requests tree becomes the item tree (sidebar order preserved — the
//! loaded tree already applies `.order.yaml`), disabled rows keep their
//! disabled flag, and vault keys become collection variables: literals from
//! each vault's default variant, secret keys as empty `secret`-typed
//! variables. Routines deliberately do not export — Postman has no
//! equivalent of a flow, and flattening one would misrepresent it.

use std::path::Path;

use serde_json::{json, Value};

use crate::error::AppResult;
use crate::http::types::{HttpRequest, RequestBody};
use crate::storage::schema::TreeNode;
use crate::storage::workspace;
use crate::vault::schema::CellKind;
use crate::vault::store as vault_store;

const SCHEMA: &str = "https://schema.getpostman.com/json/collection/v2.1.0/collection.json";

pub fn export(root: &Path, dest: &Path) -> AppResult<u32> {
    let ws = workspace::load(root)?;
    let mut count = 0u32;
    let items = items_from(&ws.tree, &mut count)?;
    let doc = json!({
        "info": { "name": ws.name, "schema": SCHEMA },
        "item": items,
        "variable": variables_from(root)?,
    });
    std::fs::write(dest, serde_json::to_string_pretty(&doc)?)?;
    Ok(count)
}

fn items_from(nodes: &[TreeNode], count: &mut u32) -> AppResult<Vec<Value>> {
    let mut items = Vec::new();
    for node in nodes {
        match node {
            TreeNode::Folder { name, children, .. } => {
                items.push(json!({ "name": name, "item": items_from(children, count)? }));
            }
            TreeNode::Request { name, path, .. } => {
                let node = workspace::read_request(Path::new(path))?;
                items.push(json!({ "name": name, "request": request_json(&node.request) }));
                *count += 1;
            }
        }
    }
    Ok(items)
}

fn request_json(request: &HttpRequest) -> Value {
    let headers: Vec<Value> = request
        .headers
        .iter()
        .map(|h| json!({ "key": h.name, "value": h.value, "disabled": !h.enabled }))
        .collect();
    let query: Vec<Value> = request
        .query
        .iter()
        .map(|q| json!({ "key": q.name, "value": q.value, "disabled": !q.enabled }))
        .collect();

    let mut out = json!({
        "method": request.method,
        "header": headers,
        "url": { "raw": request.url, "query": query },
    });
    if let Some(body) = body_json(&request.body) {
        out["body"] = body;
    }
    out
}

fn body_json(body: &RequestBody) -> Option<Value> {
    match body {
        RequestBody::None => None,
        RequestBody::Json { text } => Some(json!({
            "mode": "raw",
            "raw": text,
            "options": { "raw": { "language": "json" } },
        })),
        RequestBody::Text { text, content_type } => {
            let language = match content_type.as_deref() {
                Some(ct) if ct.contains("xml") => "xml",
                Some(ct) if ct.contains("html") => "html",
                Some(ct) if ct.contains("javascript") => "javascript",
                _ => "text",
            };
            Some(json!({
                "mode": "raw",
                "raw": text,
                "options": { "raw": { "language": language } },
            }))
        }
        RequestBody::Form { fields } => Some(json!({
            "mode": "urlencoded",
            "urlencoded": fields
                .iter()
                .map(|f| json!({ "key": f.name, "value": f.value, "disabled": !f.enabled }))
                .collect::<Vec<_>>(),
        })),
        RequestBody::Multipart { fields } => Some(json!({
            "mode": "formdata",
            "formdata": fields
                .iter()
                .map(|f| match &f.file_path {
                    Some(src) => json!({
                        "key": f.name, "type": "file", "src": src, "disabled": !f.enabled,
                    }),
                    None => json!({
                        "key": f.name, "type": "text", "value": f.value, "disabled": !f.enabled,
                    }),
                })
                .collect::<Vec<_>>(),
        })),
        RequestBody::File { path, .. } => Some(json!({
            "mode": "file",
            "file": { "src": path },
        })),
        RequestBody::Graphql { query, variables } => Some(json!({
            "mode": "graphql",
            "graphql": { "query": query, "variables": variables },
        })),
    }
}

/// Vault keys as collection variables: literal values from each vault's
/// default variant; secret keys export as names with empty, secret-typed
/// values (their real values never leave the keychain). First vault wins a
/// name collision.
fn variables_from(root: &Path) -> AppResult<Vec<Value>> {
    let mut out: Vec<Value> = Vec::new();
    let mut seen: Vec<String> = Vec::new();
    for (_, vault) in vault_store::list(root)? {
        let default = vault.default_variant().map(|v| v.id.clone()).unwrap_or_default();
        for key in &vault.keys {
            if seen.contains(&key.key) {
                continue;
            }
            seen.push(key.key.clone());
            if key.secret {
                out.push(json!({ "key": key.key, "value": "", "type": "secret" }));
                continue;
            }
            let value = key
                .cells
                .iter()
                .find(|c| c.variant == default)
                .and_then(|c| match &c.kind {
                    CellKind::Value { value } => Some(value.clone()),
                    _ => None,
                })
                .unwrap_or_default();
            out.push(json!({ "key": key.key, "value": value }));
        }
    }
    Ok(out)
}

#[cfg(test)]
mod tests {
    use std::path::PathBuf;

    use super::*;
    use crate::http::types::KeyValue;
    use crate::import;
    use crate::vault::schema::{Cell, VaultKey};

    fn temp_root(tag: &str) -> PathBuf {
        let root = std::env::temp_dir().join(format!("relay-export-{tag}-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(root.join("requests")).unwrap();
        std::fs::create_dir_all(root.join("vaults")).unwrap();
        std::fs::write(
            root.join("relay.workspace.yaml"),
            "schemaVersion: 1\nname: Demo\n",
        )
        .unwrap();
        root
    }

    fn seed(root: &Path) {
        let folder = workspace::create_folder(&root.join("requests"), "Billing").unwrap();
        let (mut charge, charge_path) = workspace::create_request(&folder, "Charge").unwrap();
        charge.request = HttpRequest {
            method: "POST".into(),
            url: "{{baseUrl}}/charges".into(),
            headers: vec![
                KeyValue { name: "Authorization".into(), value: "Bearer {{token}}".into(), enabled: true },
                KeyValue { name: "X-Debug".into(), value: "1".into(), enabled: false },
            ],
            query: vec![KeyValue { name: "expand".into(), value: "card".into(), enabled: false }],
            body: RequestBody::Json { text: "{\"amount\":100}".into() },
            options: Default::default(),
            auth: crate::http::RequestAuth::None,
        };
        workspace::save_request(&charge_path, &charge).unwrap();
        workspace::create_request(&root.join("requests"), "Ping").unwrap();

        let (mut vault, vault_path) = vault_store::create(root, "Demo").unwrap();
        let default = vault.default_variant().unwrap().id.clone();
        vault.keys = vec![
            VaultKey {
                key: "baseUrl".into(),
                secret: false,
                cells: vec![Cell { variant: default, kind: CellKind::Value { value: "https://api.demo.dev".into() } }],
            },
            VaultKey { key: "token".into(), secret: true, cells: vec![] },
        ];
        vault_store::save(&vault_path, &vault).unwrap();
    }

    #[test]
    fn exports_tree_bodies_flags_and_variables() {
        let root = temp_root("shape");
        seed(&root);
        let dest = root.join("out.postman_collection.json");
        let count = export(&root, &dest).unwrap();
        assert_eq!(count, 2);

        let doc: Value = serde_json::from_str(&std::fs::read_to_string(&dest).unwrap()).unwrap();
        assert_eq!(doc.pointer("/info/name"), Some(&Value::from("Demo")));

        let billing = doc.pointer("/item/0").unwrap();
        assert_eq!(billing["name"], "Billing");
        let charge = billing.pointer("/item/0/request").unwrap();
        assert_eq!(charge["method"], "POST");
        assert_eq!(charge.pointer("/url/raw"), Some(&Value::from("{{baseUrl}}/charges")));
        assert_eq!(charge.pointer("/header/1/disabled"), Some(&Value::from(true)));
        assert_eq!(charge.pointer("/body/options/raw/language"), Some(&Value::from("json")));

        let variables = doc["variable"].as_array().unwrap();
        let token = variables.iter().find(|v| v["key"] == "token").unwrap();
        assert_eq!(token["value"], "", "secret values never export");
        assert_eq!(token["type"], "secret");
        let base = variables.iter().find(|v| v["key"] == "baseUrl").unwrap();
        assert_eq!(base["value"], "https://api.demo.dev");

        let _ = std::fs::remove_dir_all(&root);
    }

    #[test]
    fn round_trips_through_the_importer() {
        let root = temp_root("roundtrip");
        seed(&root);
        let dest = root.join("out.json");
        export(&root, &dest).unwrap();

        let other = temp_root("roundtrip-in");
        let report = import::postman::import(&other, &dest).unwrap();
        assert_eq!(report.requests, 2);

        let charge = workspace::read_request(
            &other.join("requests/Demo/Billing/Charge.relay.yaml"),
        )
        .unwrap();
        assert_eq!(charge.request.method, "POST");
        assert_eq!(charge.request.url, "{{baseUrl}}/charges");
        let debug = charge.request.headers.iter().find(|h| h.name == "X-Debug").unwrap();
        assert!(!debug.enabled, "disabled rows survive the round trip");
        assert!(matches!(&charge.request.body, RequestBody::Json { text } if text.contains("100")));

        let _ = std::fs::remove_dir_all(&root);
        let _ = std::fs::remove_dir_all(&other);
    }

    #[test]
    fn graphql_body_exports_as_graphql_mode() {
        // The importer's graphql test covers the reverse direction.
        let body = RequestBody::Graphql {
            query: "{ me { id } }".into(),
            variables: "{\"id\":1}".into(),
        };
        let json = body_json(&body).unwrap();
        assert_eq!(json["mode"], "graphql");
        assert_eq!(json.pointer("/graphql/query"), Some(&Value::from("{ me { id } }")));
        assert_eq!(json.pointer("/graphql/variables"), Some(&Value::from("{\"id\":1}")));
    }
}
