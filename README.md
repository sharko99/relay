# Relay

A keyboard-first, open-source API client — a sleek alternative to Postman, Insomnia, and Yaak.

Built for developers who live on the keyboard, with a calm, intentional UI inspired by
**Notion** and **Things 3**.

## Why Relay

- **Friction-free** — create a request and name it inline, no dialogs. Paste a curl and go.
- **Local-first** — your workspace is a folder of human-readable, git-diffable files.
- **MCP-native** *(v0.2)* — connect MCP servers and call tools like any other request.
- **Routines** *(v0.3)* — chain requests with actions between them (wait, transform, branch),
  forkable and inheritable, n8n-style.
- **On-device AI** *(v0.2, Apple Silicon)* — Apple Foundation Models auto-name your
  requests, folders, and workspaces. Free and private.

## Stack

| Layer | Tech |
|---|---|
| Runtime | Tauri 2 (Rust core + OS webview) |
| Frontend | React 19 · TypeScript · Tailwind · Vite |
| HTTP engine | Rust (`reqwest`) with full wire timings |
| Storage | Local-first YAML files + SQLite history |
| IPC | Typed end-to-end via `tauri-specta` |

## Develop

```sh
pnpm install
pnpm dev          # launches the desktop app (tauri dev)
pnpm test         # run the test suites
pnpm lint         # biome + clippy
```

See [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) for the design.

## License

MIT
