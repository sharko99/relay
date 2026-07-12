//! Auto-saved response history, backed by SQLite at `<workspace>/.relay/history.db`.
//! Entries are keyed by a request's stable id, so history follows a request
//! across renames and moves. The DB lives under `.relay/` (gitignored).

use std::path::{Path, PathBuf};

use rusqlite::{Connection, OptionalExtension};
use serde::{Deserialize, Serialize};
use specta::Type;

use crate::error::{AppError, AppResult};
use crate::http::{HttpRequest, HttpResponse};
use crate::routine::run::RunReport;
use crate::util::now_millis;

/// Lightweight row for the history list (no bodies).
#[derive(Debug, Clone, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct HistorySummary {
    pub id: String,
    pub request_id: String,
    /// Unix epoch milliseconds.
    pub ts: i64,
    pub method: String,
    pub url: String,
    pub status: u16,
    pub status_text: String,
    pub duration_ms: f64,
    pub size_bytes: i64,
}

/// A full history entry, including the request snapshot and the response.
#[derive(Debug, Clone, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct HistoryEntry {
    pub id: String,
    pub request_id: String,
    pub ts: i64,
    pub request: HttpRequest,
    pub response: HttpResponse,
}

fn db_path(root: &Path) -> PathBuf {
    root.join(".relay").join("history.db")
}

fn open(root: &Path) -> AppResult<Connection> {
    let path = db_path(root);
    if let Some(parent) = path.parent() {
        std::fs::create_dir_all(parent)?;
    }
    let conn = Connection::open(&path).map_err(sql_err)?;
    ensure_schema(&conn)?;
    Ok(conn)
}

fn ensure_schema(conn: &Connection) -> AppResult<()> {
    conn.execute_batch(
        "CREATE TABLE IF NOT EXISTS history (
            id            TEXT PRIMARY KEY,
            request_id    TEXT NOT NULL,
            ts            INTEGER NOT NULL,
            method        TEXT NOT NULL,
            url           TEXT NOT NULL,
            status        INTEGER NOT NULL,
            status_text   TEXT NOT NULL,
            duration_ms   REAL NOT NULL,
            size_bytes    INTEGER NOT NULL,
            request_json  TEXT NOT NULL,
            response_json TEXT NOT NULL
        );
        CREATE INDEX IF NOT EXISTS idx_history_request ON history(request_id, ts DESC);

        CREATE TABLE IF NOT EXISTS routine_runs (
            routine_id  TEXT PRIMARY KEY,
            ts          INTEGER NOT NULL,
            ok          INTEGER NOT NULL,
            error       TEXT,
            report_json TEXT NOT NULL
        );

        CREATE TABLE IF NOT EXISTS webhook_captures (
            id           TEXT PRIMARY KEY,
            ts           REAL NOT NULL,
            capture_json TEXT NOT NULL
        );
        CREATE INDEX IF NOT EXISTS idx_webhook_ts ON webhook_captures(ts DESC);",
    )
    .map_err(sql_err)
}

// ── Webhook captures ────────────────────────────────────────────────────────

/// Cap on stored webhook captures — the inbox is a log, not an archive.
const WEBHOOK_CAPTURE_CAP: u32 = 500;

/// Persist one capture, trimming the log to the newest [`WEBHOOK_CAPTURE_CAP`].
pub fn record_webhook_capture(
    root: &Path,
    capture: &crate::webhook::WebhookCapture,
) -> AppResult<()> {
    let conn = open(root)?;
    conn.execute(
        "INSERT OR REPLACE INTO webhook_captures (id, ts, capture_json) VALUES (?1, ?2, ?3)",
        rusqlite::params![capture.id, capture.timestamp, serde_json::to_string(capture)?],
    )
    .map_err(sql_err)?;
    conn.execute(
        "DELETE FROM webhook_captures WHERE id NOT IN
            (SELECT id FROM webhook_captures ORDER BY ts DESC LIMIT ?1)",
        rusqlite::params![WEBHOOK_CAPTURE_CAP],
    )
    .map_err(sql_err)?;
    Ok(())
}

/// Stored captures, newest first. Rows that no longer decode are skipped.
pub fn list_webhook_captures(
    root: &Path,
    limit: u32,
) -> AppResult<Vec<crate::webhook::WebhookCapture>> {
    let conn = open(root)?;
    let mut stmt = conn
        .prepare("SELECT capture_json FROM webhook_captures ORDER BY ts DESC LIMIT ?1")
        .map_err(sql_err)?;
    let rows = stmt
        .query_map(rusqlite::params![limit], |row| row.get::<_, String>(0))
        .map_err(sql_err)?;
    let mut out = Vec::new();
    for json in rows {
        if let Ok(capture) = serde_json::from_str(&json.map_err(sql_err)?) {
            out.push(capture);
        }
    }
    Ok(out)
}

pub fn delete_webhook_capture(root: &Path, id: &str) -> AppResult<()> {
    open(root)?
        .execute("DELETE FROM webhook_captures WHERE id = ?1", rusqlite::params![id])
        .map_err(sql_err)?;
    Ok(())
}

pub fn clear_webhook_captures(root: &Path) -> AppResult<()> {
    open(root)?
        .execute("DELETE FROM webhook_captures", [])
        .map_err(sql_err)?;
    Ok(())
}

fn sql_err(e: rusqlite::Error) -> AppError {
    AppError::Io(format!("history db: {e}"))
}

/// Append a response to a request's history; returns the new summary row.
pub fn record(
    root: &Path,
    request_id: &str,
    request: &HttpRequest,
    response: &HttpResponse,
) -> AppResult<HistorySummary> {
    record_in(&open(root)?, request_id, request, response)
}

fn record_in(
    conn: &Connection,
    request_id: &str,
    request: &HttpRequest,
    response: &HttpResponse,
) -> AppResult<HistorySummary> {
    let id = uuid::Uuid::new_v4().to_string();
    let ts = now_millis();
    let request_json = serde_json::to_string(request)?;
    let response_json = serde_json::to_string(response)?;

    conn.execute(
        "INSERT INTO history
            (id, request_id, ts, method, url, status, status_text, duration_ms, size_bytes, request_json, response_json)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11)",
        rusqlite::params![
            id,
            request_id,
            ts,
            request.method,
            request.url,
            response.status,
            response.status_text,
            response.timing.total_ms,
            response.size_bytes as i64,
            request_json,
            response_json,
        ],
    )
    .map_err(sql_err)?;

    Ok(HistorySummary {
        id,
        request_id: request_id.to_string(),
        ts,
        method: request.method.clone(),
        url: request.url.clone(),
        status: response.status,
        status_text: response.status_text.clone(),
        duration_ms: response.timing.total_ms,
        size_bytes: response.size_bytes as i64,
    })
}

pub fn list(root: &Path, request_id: &str, limit: u32) -> AppResult<Vec<HistorySummary>> {
    list_in(&open(root)?, request_id, limit)
}

fn list_in(conn: &Connection, request_id: &str, limit: u32) -> AppResult<Vec<HistorySummary>> {
    let mut stmt = conn
        .prepare(
            "SELECT id, request_id, ts, method, url, status, status_text, duration_ms, size_bytes
             FROM history WHERE request_id = ?1 ORDER BY ts DESC LIMIT ?2",
        )
        .map_err(sql_err)?;
    let rows = stmt
        .query_map(rusqlite::params![request_id, limit], |row| {
            Ok(HistorySummary {
                id: row.get(0)?,
                request_id: row.get(1)?,
                ts: row.get(2)?,
                method: row.get(3)?,
                url: row.get(4)?,
                status: row.get(5)?,
                status_text: row.get(6)?,
                duration_ms: row.get(7)?,
                size_bytes: row.get(8)?,
            })
        })
        .map_err(sql_err)?;
    rows.collect::<Result<Vec<_>, _>>().map_err(sql_err)
}

pub fn get(root: &Path, id: &str) -> AppResult<HistoryEntry> {
    get_in(&open(root)?, id)
}

fn get_in(conn: &Connection, id: &str) -> AppResult<HistoryEntry> {
    conn.query_row(
        "SELECT id, request_id, ts, request_json, response_json FROM history WHERE id = ?1",
        rusqlite::params![id],
        |row| {
            let request_json: String = row.get(3)?;
            let response_json: String = row.get(4)?;
            Ok((
                row.get::<_, String>(0)?,
                row.get::<_, String>(1)?,
                row.get::<_, i64>(2)?,
                request_json,
                response_json,
            ))
        },
    )
    .map_err(sql_err)
    .and_then(|(id, request_id, ts, req_json, res_json)| {
        Ok(HistoryEntry {
            id,
            request_id,
            ts,
            request: serde_json::from_str(&req_json)?,
            response: serde_json::from_str(&res_json)?,
        })
    })
}

pub fn clear(root: &Path, request_id: &str) -> AppResult<()> {
    let conn = open(root)?;
    conn.execute("DELETE FROM history WHERE request_id = ?1", rusqlite::params![request_id])
        .map_err(sql_err)?;
    Ok(())
}

// ── Routine runs ──────────────────────────────────────────────────────────────
//
// Unlike request history, only the *latest* run per routine is kept (keyed by
// the routine's stable id, so it follows renames). The full `RunReport` — every
// step's resolved request, response, and timing — is serialized to JSON, so
// reopening a routine restores its last run onto the canvas.

/// Save (replacing) the last run for a routine.
pub fn record_routine_run(root: &Path, routine_id: &str, report: &RunReport) -> AppResult<()> {
    record_routine_run_in(&open(root)?, routine_id, report)
}

fn record_routine_run_in(conn: &Connection, routine_id: &str, report: &RunReport) -> AppResult<()> {
    let report_json = serde_json::to_string(report)?;
    conn.execute(
        "INSERT INTO routine_runs (routine_id, ts, ok, error, report_json)
         VALUES (?1, ?2, ?3, ?4, ?5)
         ON CONFLICT(routine_id) DO UPDATE SET
            ts = excluded.ts, ok = excluded.ok,
            error = excluded.error, report_json = excluded.report_json",
        rusqlite::params![
            routine_id,
            now_millis(),
            report.ok as i64,
            report.error,
            report_json,
        ],
    )
    .map_err(sql_err)?;
    Ok(())
}

/// The last saved run for a routine, if any.
pub fn latest_routine_run(root: &Path, routine_id: &str) -> AppResult<Option<RunReport>> {
    latest_routine_run_in(&open(root)?, routine_id)
}

fn latest_routine_run_in(conn: &Connection, routine_id: &str) -> AppResult<Option<RunReport>> {
    let json: Option<String> = conn
        .query_row(
            "SELECT report_json FROM routine_runs WHERE routine_id = ?1",
            rusqlite::params![routine_id],
            |row| row.get(0),
        )
        .optional()
        .map_err(sql_err)?;
    json.map(|j| serde_json::from_str(&j).map_err(AppError::from)).transpose()
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::http::types::{ResponseBody, Timing};
    use crate::http::{RequestBody, RequestOptions};

    fn req(url: &str) -> HttpRequest {
        HttpRequest {
            method: "GET".into(),
            url: url.into(),
            headers: vec![],
            query: vec![],
            body: RequestBody::None,
            options: RequestOptions::default(),
            auth: crate::http::RequestAuth::None,
        }
    }

    fn res(status: u16) -> HttpResponse {
        HttpResponse {
            status,
            status_text: "OK".into(),
            http_version: "HTTP/1.1".into(),
            headers: vec![],
            body: ResponseBody::Text { text: "{}".into() },
            size_bytes: 2,
            truncated: false,
            final_url: "https://x.test".into(),
            redirected: false,
            timing: Timing { total_ms: 12.0, ttfb_ms: 8.0, ..Default::default() },
        }
    }

    #[test]
    fn webhook_capture_roundtrip() {
        let root =
            std::env::temp_dir().join(format!("relay-history-webhook-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&root).unwrap();

        let capture = |id: &str, ts: f64| crate::webhook::WebhookCapture {
            id: id.into(),
            timestamp: ts,
            headers: vec![],
            query: vec![],
            body: Some(r#"{"a":1}"#.into()),
            content_type: Some("application/json".into()),
        };

        record_webhook_capture(&root, &capture("c1", 1.0)).unwrap();
        record_webhook_capture(&root, &capture("c2", 2.0)).unwrap();

        let list = list_webhook_captures(&root, 10).unwrap();
        let ids: Vec<_> = list.iter().map(|c| c.id.as_str()).collect();
        assert_eq!(ids, ["c2", "c1"], "newest first");
        assert_eq!(list[1].body.as_deref(), Some(r#"{"a":1}"#));

        delete_webhook_capture(&root, "c2").unwrap();
        assert_eq!(list_webhook_captures(&root, 10).unwrap().len(), 1);

        clear_webhook_captures(&root).unwrap();
        assert!(list_webhook_captures(&root, 10).unwrap().is_empty());

        let _ = std::fs::remove_dir_all(&root);
    }

    #[test]
    fn record_list_get_clear_roundtrip() {
        let conn = Connection::open_in_memory().unwrap();
        ensure_schema(&conn).unwrap();

        let s1 = record_in(&conn, "r1", &req("https://a.test"), &res(200)).unwrap();
        record_in(&conn, "r1", &req("https://b.test"), &res(404)).unwrap();
        record_in(&conn, "other", &req("https://c.test"), &res(500)).unwrap();

        let list = list_in(&conn, "r1", 10).unwrap();
        assert_eq!(list.len(), 2); // scoped to request id

        let full = get_in(&conn, &s1.id).unwrap();
        assert_eq!(full.request.url, "https://a.test");
        assert_eq!(full.response.status, 200);

        conn.execute("DELETE FROM history WHERE request_id = ?1", rusqlite::params!["r1"]).unwrap();
        assert_eq!(list_in(&conn, "r1", 10).unwrap().len(), 0);
    }

    #[test]
    fn db_lives_under_the_given_workspace_root() {
        let root = std::env::temp_dir().join(format!("relay-hist-{}", uuid::Uuid::new_v4()));
        assert_eq!(db_path(&root), root.join(".relay").join("history.db"));

        // open() creates the `.relay` dir on demand and the roundtrip persists
        // under this root (not the default `~/Relay`).
        record(&root, "r1", &req("https://a.test"), &res(200)).unwrap();
        assert!(db_path(&root).exists());
        assert_eq!(list(&root, "r1", 10).unwrap().len(), 1);

        std::fs::remove_dir_all(&root).ok();
    }

    #[test]
    fn routine_run_upsert_keeps_only_latest() {
        let conn = Connection::open_in_memory().unwrap();
        ensure_schema(&conn).unwrap();

        assert!(latest_routine_run_in(&conn, "rt1").unwrap().is_none());

        record_routine_run_in(&conn, "rt1", &RunReport { ok: true, error: None, steps: vec![] })
            .unwrap();
        assert!(latest_routine_run_in(&conn, "rt1").unwrap().unwrap().ok);

        // A second run replaces the first — one row per routine.
        record_routine_run_in(
            &conn,
            "rt1",
            &RunReport { ok: false, error: Some("boom".into()), steps: vec![] },
        )
        .unwrap();
        let latest = latest_routine_run_in(&conn, "rt1").unwrap().unwrap();
        assert!(!latest.ok);
        assert_eq!(latest.error.as_deref(), Some("boom"));

        let count: i64 = conn
            .query_row("SELECT COUNT(*) FROM routine_runs", [], |r| r.get(0))
            .unwrap();
        assert_eq!(count, 1);
    }
}
