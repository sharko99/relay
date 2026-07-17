//! Resolving a (vault, variant) into a flat variable map, and interpolating
//! `{{ key }}` placeholders into a request.
//!
//! Resolution per key under variant V:
//!   literal      → the value
//!   secret       → looked up via the injected getter (keychain in prod)
//!   inherit(X)   → resolve the same key under X (cycle-guarded)
//!   unset        → resolve under the default variant (unless V *is* default)

use std::collections::HashMap;

use super::schema::{CellKind, Vault, VaultKey};
use crate::http::types::KeyValue;
use crate::http::{HttpRequest, RequestBody};

/// `(vault_id, key, variant) -> secret value`. Injected so resolution is
/// testable without touching the keychain.
pub type SecretGetter<'a> = dyn Fn(&str, &str, &str) -> Option<String> + 'a;

pub fn resolve(vault: &Vault, variant_id: &str, get_secret: &SecretGetter) -> HashMap<String, String> {
    let mut out = HashMap::new();
    for key in &vault.keys {
        if let Some(value) = resolve_key(vault, key, variant_id, get_secret, &mut Vec::new()) {
            out.insert(key.key.clone(), value);
        }
    }
    out
}

/// Resolve a single key under a variant (public entry for previews).
pub fn resolve_one(
    vault: &Vault,
    key: &VaultKey,
    variant_id: &str,
    get_secret: &SecretGetter,
) -> Option<String> {
    resolve_key(vault, key, variant_id, get_secret, &mut Vec::new())
}

fn resolve_key(
    vault: &Vault,
    key: &VaultKey,
    variant_id: &str,
    get_secret: &SecretGetter,
    visited: &mut Vec<String>,
) -> Option<String> {
    if visited.iter().any(|v| v == variant_id) {
        return None; // inheritance cycle
    }
    visited.push(variant_id.to_string());

    match key.cell(variant_id).map(|c| &c.kind) {
        Some(CellKind::Value { value }) => Some(value.clone()),
        Some(CellKind::Secret) => get_secret(&vault.id, &key.key, variant_id),
        Some(CellKind::Inherit { from }) => {
            let from = from.clone();
            resolve_key(vault, key, &from, get_secret, visited)
        }
        None => {
            let default = vault.default_variant()?.id.clone();
            if default == variant_id {
                None
            } else {
                resolve_key(vault, key, &default, get_secret, visited)
            }
        }
    }
}

/// Replace `{{ key }}` occurrences with resolved values. Unknown keys are left
/// untouched so the user can see what didn't resolve.
pub fn interpolate(input: &str, vars: &HashMap<String, String>) -> String {
    if !input.contains("{{") {
        return input.to_string();
    }
    let mut out = String::with_capacity(input.len());
    let bytes = input.as_bytes();
    let mut i = 0;
    while i < bytes.len() {
        if i + 1 < bytes.len() && bytes[i] == b'{' && bytes[i + 1] == b'{' {
            if let Some(close) = input[i + 2..].find("}}") {
                let name = input[i + 2..i + 2 + close].trim();
                if let Some(value) = vars.get(name) {
                    out.push_str(value);
                } else {
                    out.push_str(&input[i..i + 2 + close + 2]);
                }
                i = i + 2 + close + 2;
                continue;
            }
        }
        out.push(bytes[i] as char);
        i += 1;
    }
    out
}

fn interp_kv(items: &[KeyValue], vars: &HashMap<String, String>) -> Vec<KeyValue> {
    items
        .iter()
        .map(|kv| KeyValue {
            name: interpolate(&kv.name, vars),
            value: interpolate(&kv.value, vars),
            enabled: kv.enabled,
        })
        .collect()
}

/// Apply interpolation across every string field of a request.
pub fn interpolate_request(req: &HttpRequest, vars: &HashMap<String, String>) -> HttpRequest {
    let body = match &req.body {
        RequestBody::None => RequestBody::None,
        RequestBody::Json { text } => RequestBody::Json {
            text: interpolate(text, vars),
        },
        RequestBody::Text { text, content_type } => RequestBody::Text {
            text: interpolate(text, vars),
            content_type: content_type.clone(),
        },
        RequestBody::Form { fields } => RequestBody::Form {
            fields: interp_kv(fields, vars),
        },
        RequestBody::Multipart { fields } => RequestBody::Multipart {
            fields: fields
                .iter()
                .map(|f| crate::http::types::MultipartField {
                    name: interpolate(&f.name, vars),
                    value: interpolate(&f.value, vars),
                    file_path: f.file_path.clone(),
                    content_type: f.content_type.clone(),
                    enabled: f.enabled,
                })
                .collect(),
        },
        RequestBody::File { path, content_type } => RequestBody::File {
            path: path.clone(),
            content_type: content_type.clone(),
        },
        RequestBody::Graphql { query, variables } => RequestBody::Graphql {
            query: interpolate(query, vars),
            variables: interpolate(variables, vars),
        },
    };

    use crate::http::types::RequestAuth;
    let auth = match &req.auth {
        RequestAuth::None => RequestAuth::None,
        RequestAuth::Bearer { token } => RequestAuth::Bearer { token: interpolate(token, vars) },
        RequestAuth::Basic { username, password } => RequestAuth::Basic {
            username: interpolate(username, vars),
            password: interpolate(password, vars),
        },
        RequestAuth::ApiKey { key, value, location } => RequestAuth::ApiKey {
            key: interpolate(key, vars),
            value: interpolate(value, vars),
            location: *location,
        },
    };

    HttpRequest {
        method: req.method.clone(),
        url: interpolate(&req.url, vars),
        headers: interp_kv(&req.headers, vars),
        query: interp_kv(&req.query, vars),
        body,
        options: req.options.clone(),
        auth,
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use super::super::schema::{Cell, Variant, VaultKey};

    fn vault() -> Vault {
        Vault {
            schema_version: 1,
            id: "v1".into(),
            name: "Main".into(),
            variants: vec![
                Variant { id: "dev".into(), name: "Development".into(), is_default: true },
                Variant { id: "prod".into(), name: "Production".into(), is_default: false },
            ],
            keys: vec![
                VaultKey {
                    key: "baseUrl".into(),
                    secret: false,
                    cells: vec![
                        Cell { variant: "dev".into(), kind: CellKind::Value { value: "http://localhost".into() } },
                        Cell { variant: "prod".into(), kind: CellKind::Value { value: "https://api.prod".into() } },
                    ],
                },
                // Only defined for default (dev); prod should fall back to it.
                VaultKey {
                    key: "shared".into(),
                    secret: false,
                    cells: vec![Cell { variant: "dev".into(), kind: CellKind::Value { value: "common".into() } }],
                },
                // prod inherits dev explicitly.
                VaultKey {
                    key: "token".into(),
                    secret: true,
                    cells: vec![
                        Cell { variant: "dev".into(), kind: CellKind::Secret },
                        Cell { variant: "prod".into(), kind: CellKind::Inherit { from: "dev".into() } },
                    ],
                },
            ],
            oauth: None,
        }
    }

    fn fake_secret(_v: &str, key: &str, variant: &str) -> Option<String> {
        if key == "token" && variant == "dev" { Some("sk-dev".into()) } else { None }
    }

    #[test]
    fn resolves_literals_and_default_fallback() {
        let v = vault();
        let prod = resolve(&v, "prod", &fake_secret);
        assert_eq!(prod.get("baseUrl").unwrap(), "https://api.prod");
        // "shared" only set on default (dev) → falls back.
        assert_eq!(prod.get("shared").unwrap(), "common");
    }

    #[test]
    fn resolves_inherited_secret() {
        let v = vault();
        let prod = resolve(&v, "prod", &fake_secret);
        // prod token inherits dev → keychain getter returns sk-dev.
        assert_eq!(prod.get("token").unwrap(), "sk-dev");
    }

    #[test]
    fn interpolation_replaces_known_leaves_unknown() {
        let mut vars = HashMap::new();
        vars.insert("baseUrl".to_string(), "https://x".to_string());
        assert_eq!(interpolate("{{baseUrl}}/users", &vars), "https://x/users");
        assert_eq!(interpolate("{{ baseUrl }}/u", &vars), "https://x/u");
        assert_eq!(interpolate("{{missing}}", &vars), "{{missing}}");
    }
}
