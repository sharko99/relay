//! Small cross-cutting helpers shared across modules.

use std::path::PathBuf;
use std::time::{SystemTime, UNIX_EPOCH};

/// Current time as Unix epoch milliseconds (0 if the clock is before the epoch).
pub fn now_millis() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as i64)
        .unwrap_or(0)
}

/// Expand a leading `~` to the user's home directory. Body file paths live in
/// hand-editable YAML, so `~/fixtures/payload.json` must mean the same thing
/// to the send engine as it does in a shell.
pub fn expand_user(path: &str) -> PathBuf {
    if let Some(home) = dirs::home_dir() {
        if path == "~" {
            return home;
        }
        if let Some(rest) = path.strip_prefix("~/") {
            return home.join(rest);
        }
    }
    PathBuf::from(path)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn expand_user_handles_tilde_forms() {
        let home = dirs::home_dir().expect("home dir");
        assert_eq!(expand_user("~"), home);
        assert_eq!(expand_user("~/a/b.json"), home.join("a/b.json"));
        // Untouched: absolute paths and mid-string tildes.
        assert_eq!(expand_user("/tmp/x"), PathBuf::from("/tmp/x"));
        assert_eq!(expand_user("/tmp/~x"), PathBuf::from("/tmp/~x"));
        assert_eq!(expand_user("~user/x"), PathBuf::from("~user/x"));
    }
}
