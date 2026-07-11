# Architecture

Relay is a Tauri 2 desktop app: a Rust core behind an OS-native webview running
a React frontend. The two halves communicate over a **typed IPC contract** that
is generated, never hand-written.

## Layers

```
┌─────────────────────────────────────────────┐
│  React 19 + TypeScript + Tailwind (webview)  │   presentation only
│  features/ · design-system/ · stores/        │   no network, no fs
└───────────────┬─────────────────────────────┘
                │  commands.*  (generated bindings.ts)
┌───────────────┴─────────────────────────────┐
│  Rust core  (apps/desktop/src-tauri)         │   all I/O lives here
│  http · storage · history · secrets · …      │
└──────────────────────────────────────────────┘
```

The hard rule: **the frontend never touches the network or the filesystem.**
Everything goes through a `#[tauri::command]`. This keeps the security surface
small and the data flow obvious.

## The typed contract (anti-drift)

`apps/desktop/src-tauri/src/ipc` defines the commands. Each is annotated with
`#[specta::specta]`, and `tauri-specta` emits
`apps/desktop/src/ipc/bindings.ts` — typed wrappers plus every domain type as a
TypeScript definition.

Regenerate after changing any command or model:

```sh
cd apps/desktop/src-tauri && cargo test export_typescript_bindings
```

`tauri dev` also regenerates it on launch (debug builds only). Treat
`bindings.ts` as generated output; never edit it by hand. The frontend imports
through `src/ipc/index.ts`, which adds `unwrap()` to convert the `Result` union
into value-or-throw.

## Rust modules

| Module | Responsibility |
|---|---|
| `http/` | `reqwest` engine, request/response models, wire timings |
| `ipc/` | Tauri command surface + specta export |
| `error` | `AppError`, a serialized tagged union the frontend can discriminate |
| `storage/` *(next)* | workspace dir model, versioned YAML schema |
| `history/` *(next)* | SQLite auto-saved responses |
| `secrets/` *(next)* | OS keychain; files reference secret keys |

## Frontend structure

| Path | Responsibility |
|---|---|
| `design-system/` | tokens (in `styles/globals.css`) + primitives |
| `features/shell/` | title bar, layout chrome |
| `features/requests/` | request bar, response pane, (next) editor |
| `features/sidebar/` | workspace tree, inline create/rename |
| `stores/` | Zustand app/UI state |
| `ipc/` | generated bindings + thin wrapper |

## Theming

Tokens are CSS variables in `:root` / `[data-theme="dark"]`, mapped to Tailwind
utilities via `@theme inline`. Flipping `data-theme` reskins the app with no
rebuild. Components use semantic utilities (`bg-surface`, `text-muted`,
`text-method-get`) — never raw hex.
