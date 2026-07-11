# Contributing

Relay aims to be a codebase you enjoy reading. A few standards keep it that way.

## Prerequisites

- Node ≥ 20 and pnpm
- Rust (stable) with the Tauri prerequisites — see <https://tauri.app/start/prerequisites/>
- macOS for the on-device AI features (v0.2+); the rest is cross-platform

## Setup

```sh
pnpm install
pnpm dev          # tauri dev — builds the Rust core, opens the app
```

## Day-to-day

```sh
pnpm build        # typecheck + production frontend build
pnpm lint         # biome (run cargo clippy for Rust)
pnpm test         # frontend + rust test suites
```

In `apps/desktop/src-tauri`:

```sh
cargo clippy --all-targets -- -D warnings
cargo test                       # also regenerates src/ipc/bindings.ts
cargo fmt
```

## Conventions

- **Typed boundary.** Never add `fetch`/`fs` to the frontend. Expose a Tauri
  command and let `tauri-specta` generate the types (`bindings.ts` is generated;
  don't edit it).
- **Semantic styling.** Use design tokens (`bg-surface`, `text-muted`,
  `text-method-get`), not raw colors.
- **Small modules, clear names.** Match the surrounding code's density and idiom.
- **Tests that matter.** Cover the engine, the curl round-trip, and storage;
  cover UI logic, not pixels.

## Commit messages

Conventional Commits: `feat:`, `fix:`, `refactor:`, `docs:`, `chore:`, …
