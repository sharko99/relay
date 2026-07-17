# Relay as MCP server

Agents (Claude Code, Claude Desktop, …) connect to Relay and drive the open
workspace. This is the reverse of the v0.2 MCP *client* (Relay connecting out
to external servers); both live under `src-tauri/src/mcp/` and share
`mcp.relay.yaml`.

## Deployment model

Figma-style bundled local server, not a hosted one: Relay is local-first and
the desktop app owns the data, so the app *is* the server. A toggle in the MCP
manager ("Serve this workspace") starts a listener on
`http://127.0.0.1:<port>/mcp`; default port 7352 (RELA on a keypad),
configurable via the `serve.port` field in `mcp.relay.yaml`. The setting is
workspace-scoped and survives restarts; the store auto-starts the server on
workspace open and re-points it on workspace switch.

## Transport

MCP streamable HTTP, hand-rolled over a tokio `TcpListener`
(`mcp/serve/mod.rs`) like the rest of Relay's protocol code. Each client
message is one `POST /mcp` answered with `application/json`; notifications get
`202`. No SSE stream (`GET /mcp` → 405) and no sessions — every tool call is
self-contained, so the server needs neither. `initialize` echoes the client's
protocol revision when known (2024-11-05 … 2025-06-18).

Security posture:
- binds loopback only; never `0.0.0.0`.
- an `Origin` header, when present (i.e. a browser), must be local — refused
  with 403 otherwise (DNS-rebinding hardening, per the MCP spec).
- request bodies over 1 MB are dropped.
- tool `path` arguments are workspace-relative and refuse `..`/absolute paths.

## Tool surface (`mcp/serve/tools.rs`)

`list_requests`, `get_request`, `send_request`, `send_http`, `create_request`,
`list_routines`, `run_routine`, `list_vaults`, `list_history`, plus the
`relay://guide` resource (the deployed llms.txt). Results are one text content
block of pretty-printed JSON; execution failures return `isError` results so
agents can read them, protocol misuse returns JSON-RPC errors.

The point of sending *through Relay* rather than curl: the engine applies
auth, cookies and `{{key}}` resolution, and the agent gets to use secrets
without ever seeing them.

## Enrollment in app systems

- **Secrets invariant** — resolution happens in the core; resolved secret
  values are redacted from results at the serialization layer (raw and
  JSON-escaped forms; a result whose redaction breaks is withheld entirely).
  `list_vaults` returns key names and secret flags only.
- **Environment** — calls resolve against the app's active (vault, variant),
  kept in sync by the frontend store (`mcp_serve_set_env`); explicit
  `vault`/`variant` arguments override, a routine's own binding sits between.
  OAuth-backed tokens refresh before sends, like in-app sends.
- **Undo** — `create_request` journals through the app's `UndoState`
  (`UndoHook`), so agent mutations sit on the same ⌘Z stack the user sees.
- **History** — `send_request` records to the request's history and
  `run_routine` persists the run report, so agent activity is visible in the
  app afterwards.
- **Runs** — headless rules: routines with interactive steps
  (`select`/`prompt`, transitively through subroutines) are refused upfront; a
  stray prompt mid-run answers itself with its default so a tool call can
  never hang; runs without their own `max_duration_ms` get a 120 s budget.

## Non-goals (for now)

stdio transport (the HTTP endpoint covers Claude Code and Claude Desktop),
sessions/SSE streaming, exposing delete/rename mutations, and tool-level
authentication (loopback-only is the trust boundary; revisit if a remote
transport ever lands).
