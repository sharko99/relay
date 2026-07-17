//! Domain models for the HTTP engine. These are the canonical request/response
//! shapes; `tauri-specta` projects them straight into TypeScript so the
//! frontend and core can never drift.

use serde::{Deserialize, Serialize};
use specta::Type;

/// A key/value pair that can be toggled off without being deleted — used for
/// both headers and query params so the UI can keep "disabled" rows around.
#[derive(Debug, Clone, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct KeyValue {
    pub name: String,
    pub value: String,
    #[serde(default = "default_true")]
    pub enabled: bool,
}

fn default_true() -> bool {
    true
}

#[derive(Debug, Clone, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct MultipartField {
    pub name: String,
    /// When `file_path` is set this field is uploaded as a file; otherwise
    /// `value` is sent as a plain text part.
    pub value: String,
    pub file_path: Option<String>,
    pub content_type: Option<String>,
    #[serde(default = "default_true")]
    pub enabled: bool,
}

/// The request body. Adjacently tagged so TypeScript gets a clean discriminated
/// union: `{ type: "json", value: { text } }`, etc.
#[derive(Debug, Clone, Default, Serialize, Deserialize, Type)]
#[serde(tag = "type", content = "value", rename_all = "camelCase")]
pub enum RequestBody {
    #[default]
    None,
    Text {
        text: String,
        #[serde(rename = "contentType")]
        content_type: Option<String>,
    },
    Json {
        text: String,
    },
    Form {
        fields: Vec<KeyValue>,
    },
    Multipart {
        fields: Vec<MultipartField>,
    },
    File {
        path: String,
        #[serde(rename = "contentType")]
        content_type: Option<String>,
    },
    /// A GraphQL operation. Sent as a JSON POST `{"query":…,"variables":…}`
    /// with `Content-Type: application/json`. `variables` is a raw JSON string
    /// (like `Json.text`); both fields carry `{{references}}`.
    Graphql {
        query: String,
        variables: String,
    },
}

impl RequestBody {
    /// The wire body for a GraphQL request: `{"query":…,"variables":…}`, always
    /// valid JSON. Blank or unparseable `variables` become `null` — never
    /// double-encoded, since `variables` is already JSON text.
    pub fn graphql_payload(query: &str, variables: &str) -> String {
        let vars: serde_json::Value = if variables.trim().is_empty() {
            serde_json::Value::Null
        } else {
            serde_json::from_str(variables).unwrap_or(serde_json::Value::Null)
        };
        serde_json::json!({ "query": query, "variables": vars }).to_string()
    }
}

#[derive(Debug, Clone, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct RequestOptions {
    /// Per-request timeout. `None` means "no explicit timeout".
    pub timeout_ms: Option<u64>,
    pub follow_redirects: bool,
    pub max_redirects: Option<u32>,
    /// When false, invalid TLS certificates are accepted (dev only).
    pub verify_tls: bool,
    /// When false, this request bypasses the session cookie jar.
    #[serde(default = "default_true")]
    pub use_cookies: bool,
}

impl Default for RequestOptions {
    fn default() -> Self {
        RequestOptions {
            timeout_ms: Some(30_000),
            follow_redirects: true,
            max_redirects: Some(10),
            verify_tls: true,
            use_cookies: true,
        }
    }
}

/// How a request authenticates. Kept as a first-class field (not baked into
/// `headers`) so the Auth tab owns it cleanly and it materializes into the
/// effective header/query only at send time — see `crate::http::auth`.
#[derive(Debug, Clone, Default, Serialize, Deserialize, Type)]
#[serde(tag = "type", rename_all = "camelCase")]
pub enum RequestAuth {
    #[default]
    None,
    Bearer {
        token: String,
    },
    Basic {
        username: String,
        password: String,
    },
    ApiKey {
        key: String,
        value: String,
        #[serde(rename = "in")]
        location: ApiKeyLocation,
    },
}

#[derive(Debug, Clone, Copy, PartialEq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub enum ApiKeyLocation {
    Header,
    Query,
}

#[derive(Debug, Clone, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct HttpRequest {
    pub method: String,
    pub url: String,
    pub headers: Vec<KeyValue>,
    pub query: Vec<KeyValue>,
    pub body: RequestBody,
    pub options: RequestOptions,
    /// Optional; defaults to `None` so pre-auth request files still parse.
    #[serde(default)]
    pub auth: RequestAuth,
}

/// Wall-clock timing breakdown. `dns`/`tcp`/`tls` are reserved for a future
/// custom connector; today we capture the phases reqwest exposes directly.
#[derive(Debug, Clone, Default, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct Timing {
    pub dns_ms: Option<f64>,
    pub tcp_ms: Option<f64>,
    pub tls_ms: Option<f64>,
    /// Time until the response status + headers arrived.
    pub ttfb_ms: f64,
    /// Time spent streaming the response body.
    pub download_ms: f64,
    pub total_ms: f64,
}

#[derive(Debug, Clone, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub enum ResponseBody {
    /// UTF-8 decodable body, returned as-is.
    Text { text: String },
    /// Binary body, base64-encoded.
    Binary { base64: String },
    /// Body omitted because it exceeded the in-memory cap.
    Empty,
}

#[derive(Debug, Clone, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct HttpResponse {
    pub status: u16,
    pub status_text: String,
    pub http_version: String,
    pub headers: Vec<KeyValue>,
    pub body: ResponseBody,
    /// Total decoded body size in bytes.
    pub size_bytes: u64,
    pub truncated: bool,
    pub final_url: String,
    pub redirected: bool,
    pub timing: Timing,
}
