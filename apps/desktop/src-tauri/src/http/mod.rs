//! HTTP engine: request/response domain models and the `reqwest`-based sender.

pub mod auth;
pub mod cookies;
pub mod dns;
pub mod engine;
pub mod types;

pub use engine::send;
pub use types::{HttpRequest, HttpResponse, RequestAuth, RequestBody, RequestOptions};
