//! Small cross-cutting helpers shared across modules.

use std::time::{SystemTime, UNIX_EPOCH};

/// Current time as Unix epoch milliseconds (0 if the clock is before the epoch).
pub fn now_millis() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as i64)
        .unwrap_or(0)
}
