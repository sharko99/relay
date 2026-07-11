//! On-device AI via the Swift Foundation Models sidecar (`sidecars/bin/relay-ai`).
//! Everything is best-effort and gracefully degrades: if the sidecar is missing
//! or the model is unavailable, callers get `false` / `None`.

use std::path::PathBuf;
use std::process::Stdio;

use serde::Deserialize;
use serde_json::json;
use tokio::io::AsyncWriteExt;

use crate::error::{AppError, AppResult};

#[derive(Debug, Deserialize)]
struct SidecarOut {
    ok: bool,
    available: Option<bool>,
    text: Option<String>,
    error: Option<String>,
}

fn binary_path() -> PathBuf {
    // Dev location baked at compile time. A bundled app would resolve this from
    // the resource directory instead (follow-up for packaging).
    PathBuf::from(concat!(env!("CARGO_MANIFEST_DIR"), "/sidecars/bin/relay-ai"))
}

async fn invoke(input: serde_json::Value) -> AppResult<SidecarOut> {
    let bin = binary_path();
    if !bin.exists() {
        return Err(AppError::Io("AI sidecar not built".into()));
    }

    let mut child = tokio::process::Command::new(&bin)
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .spawn()
        .map_err(|e| AppError::Io(format!("ai spawn: {e}")))?;

    let mut stdin = child.stdin.take().ok_or_else(|| AppError::Io("no stdin".into()))?;
    let bytes = serde_json::to_vec(&input)?;
    stdin.write_all(&bytes).await.map_err(|e| AppError::Io(e.to_string()))?;
    drop(stdin); // EOF so the sidecar stops reading

    let output = child.wait_with_output().await.map_err(|e| AppError::Io(e.to_string()))?;
    serde_json::from_slice(&output.stdout)
        .map_err(|e| AppError::Io(format!("ai output: {e}")))
}

/// Whether on-device generation is currently usable.
pub async fn available() -> bool {
    matches!(
        invoke(json!({ "op": "check" })).await,
        Ok(SidecarOut { ok: true, available: Some(true), .. })
    )
}

// ── Context budget ───────────────────────────────────────────────────────────
//
// The on-device Foundation Model has a 4096-token context window shared by
// instructions, prompt, and output. Chars are a conservative proxy (~3 chars
// per token worst case): these caps keep the whole prompt under ~1.2k tokens,
// leaving ample room for the instructions and the generated name.

/// Max chars of request context (method + URL + body snippet).
const MAX_CONTEXT_CHARS: usize = 800;
/// Max number of workspace names passed for stylistic context.
const MAX_EXISTING_NAMES: usize = 40;
/// Max chars per workspace name.
const MAX_NAME_CHARS: usize = 60;
/// Max cumulative chars across all workspace names.
const MAX_EXISTING_TOTAL_CHARS: usize = 2000;

fn truncate_chars(s: &str, max: usize) -> String {
    s.chars().take(max).collect()
}

/// Trim, drop empties and duplicates, and enforce the per-name, per-list, and
/// cumulative-size caps.
fn cap_existing(existing: Vec<String>) -> Vec<String> {
    let mut seen = std::collections::HashSet::new();
    let mut total = 0usize;
    let mut out = Vec::new();
    for name in existing {
        let name = truncate_chars(name.trim(), MAX_NAME_CHARS);
        if name.is_empty() || !seen.insert(name.to_lowercase()) {
            continue;
        }
        total += name.chars().count();
        if out.len() >= MAX_EXISTING_NAMES || total > MAX_EXISTING_TOTAL_CHARS {
            break;
        }
        out.push(name);
    }
    out
}

/// Suggest a concise name for an item, or `None` if unavailable/empty.
/// `existing` carries sibling names so suggestions match the workspace style;
/// it is capped here so the sidecar prompt always fits the model's window.
pub async fn suggest_name(
    kind: &str,
    context: &str,
    existing: Vec<String>,
) -> AppResult<Option<String>> {
    let out = invoke(json!({
        "op": "name",
        "kind": kind,
        "context": truncate_chars(context, MAX_CONTEXT_CHARS),
        "existing": cap_existing(existing),
    }))
    .await?;
    if !out.ok {
        return Err(AppError::Io(out.error.unwrap_or_else(|| "ai failed".into())));
    }
    if out.available != Some(true) {
        return Ok(None);
    }
    Ok(out.text.map(|t| t.trim().to_string()).filter(|t| !t.is_empty()))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn context_is_truncated() {
        let long = "x".repeat(10_000);
        assert_eq!(truncate_chars(&long, MAX_CONTEXT_CHARS).len(), MAX_CONTEXT_CHARS);
    }

    #[test]
    fn existing_names_are_capped_and_deduped() {
        let many: Vec<String> = (0..200).map(|i| format!("Request {i}")).collect();
        assert_eq!(cap_existing(many).len(), MAX_EXISTING_NAMES);

        let dupes = vec!["List Users".into(), "list users".into(), " ".into(), "Get Repo".into()];
        assert_eq!(cap_existing(dupes), vec!["List Users".to_string(), "Get Repo".to_string()]);

        let long_name = vec!["n".repeat(500)];
        assert_eq!(cap_existing(long_name)[0].chars().count(), MAX_NAME_CHARS);
    }

    #[test]
    fn existing_names_respect_total_budget() {
        let many: Vec<String> = (0..200).map(|i| format!("{i:->60}")).collect();
        let capped = cap_existing(many);
        let total: usize = capped.iter().map(|n| n.chars().count()).sum();
        assert!(total <= MAX_EXISTING_TOTAL_CHARS);
    }

    /// End-to-end through the Swift sidecar. Ignored by default: needs the
    /// compiled sidecar + Apple Intelligence. Run: `cargo test -- --ignored ai`.
    #[test]
    #[ignore = "requires built sidecar + on-device model"]
    fn available_then_name() {
        let rt = tokio::runtime::Builder::new_current_thread()
            .enable_all()
            .build()
            .unwrap();
        rt.block_on(async {
            assert!(available().await, "model should be available on this machine");
            let name = suggest_name(
                "request",
                "GET https://api.github.com/repos/octocat/hello-world/issues?state=open",
                vec!["Create Customer".into(), "Update User Profile".into()],
            )
            .await
            .unwrap();
            assert!(name.is_some(), "expected a suggested name");
            let name = name.unwrap();
            println!("suggested: {name}");
            assert!(!name.is_empty());
        });
    }
}

