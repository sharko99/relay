//! Crate-wide error type. Serializes to a tagged union so the frontend can
//! discriminate failures without parsing message strings.

use serde::Serialize;
use specta::Type;

pub type AppResult<T> = Result<T, AppError>;

#[derive(Debug, thiserror::Error, Serialize, Type)]
#[serde(tag = "kind", content = "message", rename_all = "camelCase")]
pub enum AppError {
    #[error("network error: {0}")]
    Network(String),

    #[error("request timed out")]
    Timeout(String),

    #[error("invalid request: {0}")]
    InvalidRequest(String),

    #[error("i/o error: {0}")]
    Io(String),

    #[error("mcp error: {0}")]
    Mcp(String),

    /// The user stopped an in-flight send — a state, not a failure.
    #[error("cancelled: {0}")]
    Cancelled(String),

    /// A file changed on disk since the undo journal recorded it, so the
    /// restore was refused (docs/design/undo.md).
    #[error("conflict: {0}")]
    Conflict(String),
}

impl From<reqwest::Error> for AppError {
    fn from(err: reqwest::Error) -> Self {
        if err.is_timeout() {
            AppError::Timeout(err.to_string())
        } else if err.is_builder() {
            AppError::InvalidRequest(err.to_string())
        } else {
            AppError::Network(err.to_string())
        }
    }
}

impl From<std::io::Error> for AppError {
    fn from(err: std::io::Error) -> Self {
        AppError::Io(err.to_string())
    }
}

impl From<serde_json::Error> for AppError {
    fn from(err: serde_json::Error) -> Self {
        AppError::Io(err.to_string())
    }
}
