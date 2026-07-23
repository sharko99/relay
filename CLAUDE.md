# Relay — project instructions

Relay is a keyboard-first, file-based API client (Tauri 2 + React 19). The
workspace is plain YAML on disk (`~/Relay`); the Rust core owns execution,
storage, and secrets, the frontend owns editing.

## Repository map

- `apps/desktop` — the app. `src/` is the React frontend (`features/`,
  `stores/`, `design-system/`, `ipc/`), `src-tauri/` the Rust core.
  `public/llms.txt` is the workspace guide deployed to users (system 11).
  `scripts/` holds the render harnesses: `pnpm promo` (marketing shots to
  `promo/`), `pnpm banners` (docs page banners to `apps/docs/src/assets`).
- `apps/docs` — the documentation site (Astro 5 + MDX). See "Documentation
  surfaces" below.
- `docs/` — contributor docs: `ARCHITECTURE.md`, `CONTRIBUTING.md`, and
  `design/` notes (undo, auth, export-code, mcp-server) that record why the
  larger systems are shaped the way they are. Read the relevant one before
  reworking such a system; add one when you build something of that size.

## Architecture ground rules

- The frontend never touches the network or the filesystem. All I/O crosses a
  `#[tauri::command]` in `src-tauri/src/ipc`; the typed bindings are generated
  (system 9). If a feature needs a new capability, it gets a command, not a
  webview workaround.
- Vault secrets live Rust-side only. This is system 8 and it is the one rule
  with zero exceptions beyond the single sanctioned Reveal path.
- The files on disk are the source of truth, and users edit them outside the
  app ("Open in VS Code" is a feature). Never assume the app is the only
  writer: verify before overwriting, reload on external change.

## Cross-cutting systems — enroll every new feature

Relay's quality comes from a handful of cross-cutting systems. **When adding
or changing a feature, walk this list and enroll the feature in each system
that applies.** A feature that skips one (a menu without file actions, a
mutation the undo stack can't see, a selectable thing outside the focus
system) degrades the whole app, not just itself.

### 1. One-focus-at-a-time selection

`src/stores/selection.ts`. Exactly one thing holds focus (canvas node >
sidebar tree item > open routine), and every keyboard action routes by it.
New selectable types must go through the setters there (never set
`selectedPath`/`selectedStepId` directly) and must route ⌘D/⌘⌫/⌘C in
`App.tsx` by the same priority.

### 2. Global keymap

`App.tsx`. All app-level shortcuts live in the one window listener. Escape
contract: overlays that consume Escape (viewers, settings, menus, popovers)
must call `e.preventDefault()` — a bare Escape cancels a running routine, and
the handler defers one tick to check `defaultPrevented`. Text-editing
surfaces are guarded with `inEditable()`.

### 3. Context menus

`src/design-system/ContextMenu.tsx`. The native menu is suppressed app-wide;
every right-clickable surface provides its own entries. File-backed items
(requests, folders, routines) also get the file actions from `Sidebar.tsx`'s
`fileEntries` (Reveal in Finder, Open in installed editors). Chrome with
context menus is `select-none` (WebKit otherwise selects the word under a
right-click); editable children opt back in with `select-text`.

### 4. The `{{reference}}` grammar

One grammar, many enrollment points. Character class is `[\w.$:@-]` and must
stay identical across: `CodeEditor.tsx` (highlighter, completion, ⌘-click),
`VarInput.tsx` (mirror, completion, ⌘-click), `features/routines/deps.ts`
(dependency analysis), `features/routines/extractToSidebar.ts` (interpolation
on extraction), and semantically mirrored in Rust `routine/run.rs`
(`resolve_path`/`interpolate`) and its frontend twin
`features/routines/peekRef.ts`. New reference sources must also enroll in the
suggestion pools (`conditions.ts` `valueSuggestions`/`runSuggestions`,
`config.ts` `inputSuggestions`, vault keys) and the ⌘-click peek
(`stores/refPeek.ts`).

### 5. Clipboard

`src/stores/clipboard.ts`. Typed kinds (request / folder / step); cross-kind
pastes are explicit no-ops. ⌘V precedence: internal request > OS-clipboard
curl > internal step. New copyable things get a kind here, not an ad-hoc
mechanism.

### 6. Run system

`src/stores/run.ts` + Rust `routine/run.rs`. Runs carry a `plan` (progress
strip), stream `live` states, are cancellable (watch channel raced against
the runner future — Escape / Stop). New step kinds must ping progress,
produce a `StepRunRecord`, support single-step seeding (`seed_context`) and
`missingDependencies`, and enroll their text fields in the ⌘F find & replace
walker (`features/routines/search.ts` — one walker shared by search and
replace; new request fields enroll there too, or find & replace silently
misses them).

### 7. Undo

`src-tauri/src/undo.rs` + `stores/undo.ts` (docs/design/undo.md). A Rust
journal of byte-exact before/after file snapshots per command; undo verifies
the disk still matches before restoring (files can be edited externally) and
anything a restore removes goes through the trash. **Every new mutating
command must wrap its work in `UndoState::record(label, coalesce, watch,
op)`** — watch the paths it touches (plus parent `.order.yaml`s via
`nodes_watch`), `tx.adopt()` destinations discovered mid-op, and coalesce
debounced document saves by stable id. One user gesture = one transaction
(multi-select actions are batch commands, not frontend loops). Vault and
keychain mutations stay outside the journal, by design. ⌘Z/⇧⌘Z live in the
keymap (outside editables only — text fields keep native undo via the
predefined menu items) and the palette shows "Undo <label>". After undo/redo
the stores reload and `reconcile()` re-points open documents by id. Deletes
stay recoverable independently of the journal: request/routine deletes route
through the OS trash (`storage/trash.rs`, hermetic under `cfg(test)`), and
⌘⌫ confirms first (`stores/confirm.ts` / `ConfirmHost`) while right-click
Delete is deliberate enough to skip it. Vaults stay permanent (their keychain
secrets are purged) but always confirm. Never add a delete path that bypasses
trash-or-confirm.

### 8. Secrets invariant (hard rule)

Vault secrets never reach the frontend. They resolve Rust-side at send time,
are redacted (`•••••`) from reports, show as "secret" in peeks, and must
never enter suggestion pools, clipboards, logs, or undo journal snapshots
(the journal only ever holds bytes already on disk; vault mutations aren't
journaled at all). **One sanctioned exception:** the peek card's explicit
"Reveal" button (`reveal_secret` command → `revealActiveSecret`) fetches a
single secret's resolved value on a deliberate user gesture, held transiently
in that card only. This is the *only* path secrets may cross; never widen
it — no automatic reveal, no reveal in pools/reports/logs/clipboards (the
user may still copy a value they chose to reveal).

### 9. IPC bindings

`src/ipc/bindings.ts` is generated (tauri-specta). Never hand-edit; add
commands in `ipc/mod.rs`, register in `lib.rs` `collect_commands!`,
regenerate via `cargo test`. Icon or config changes need a
`touch tauri.conf.json` for dev builds to re-embed.

### 10. Files-on-disk invariants

File names follow visible names, always, via `unique_slot` in
`storage/workspace.rs` (one shared implementation — requests, folders,
routines, vaults): renames move the file (case-only included, self-excluded
from the collision check), sibling collisions suffix the file *and* the
display name together (" 2", " 3"), and routine / vault saves rename their
file when the name changed — so their save commands return the settled path +
name, which every caller must adopt (see `stores/routines.ts` `save`,
`stores/vaults.ts` `persistVault`). `.order.yaml` must stay in sync on
rename/move/delete/duplicate; deleting a request detaches canvas reference
steps; external edits are always possible, so verify before overwriting.

### 11. `llms.txt` workspace guide

`apps/desktop/public/llms.txt` is the bundled guide that documents the
on-disk file formats (requests, routines and every step kind, the
`{{reference}}` grammar, vaults, MCP) for LLMs/agents working in a `~/Relay`
workspace. It's `include_str!`'d into the core and deployed to the workspace
root on startup as **both `llms.txt` and `CLAUDE.md`** (the latter prefixed
with a "don't also read llms.txt" note), version-gated by `CARGO_PKG_VERSION`
(`workspace::deploy_agent_guides`). **When you add or change a feature that
affects any on-disk format, a step kind, the reference grammar, run behavior,
vaults, or MCP, update `public/llms.txt` in the same change** — it ships to
users' workspaces on the next version and is the contract agents read. Keep
the `version:` line's `__RELAY_VERSION__` token intact.

### 12. Native menu (curated, not mirrored)

`src-tauri/src/menu.rs` builds the macOS menu; custom items emit a
`MenuAction` event routed to the same handlers in `App.tsx` that the keymap
uses. The menu is deliberately **not** a mirror of every shortcut. **For each
new feature/shortcut, decide whether it earns a menu item and justify it.** A
menu item is warranted when the action is (a) app-level and worth a
mouse-reachable entry (New Request, Command Palette, Manage Vaults…), or (b)
an OS convention users expect there (About, Quit, Window, text
Cut/Copy/Paste). It is **not** warranted for contextual, overloaded, or modal
actions — ⌘V precedence, Escape-cancels-run, ⌘⌫ delete, ⌘-click
multi-select, Send/Find (open-editor-dependent) — those stay in the keymap.
**Custom items carry no accelerators:** shortcuts live in the one keydown map
(system 2) and are taught by the command palette (⌘K), and a custom
accelerator would double-fire against the keydown on WKWebView. Use
predefined items (`SubmenuBuilder::copy()/quit()/fullscreen()/…`) for
OS-standard actions so text fields and AppKit behave correctly.

### 13. Localization

`src/i18n` — typed dictionaries; English (`en/`) is the source of truth and
every other locale (`fr/`, `de/`) must match it key for key: each translated
area module is annotated with its `Messages` slice, so a missing, extra, or
mis-typed key is a `tsc` error. **All user-facing copy goes through the
dictionary** — components subscribe with `const t = useI18n((s) => s.t)`;
code outside React calls `tr()` at use time (never captured at module
scope). Dynamic strings are template functions with typed params; plurals
are functions of the count; a memo that computes labels lists `t` in its
deps. The locale is canonical in config.json `language` (machine-local, like
network settings): `set_app_language` persists it and rebuilds the native
menu, whose labels live en/fr/de side by side in `menu.rs` (including the
GUIDE_MENU mirror), and `main.tsx` resolves the locale before first paint.
Guide *copy* is localized separately: structure (ids, page counts, bullet
counts, image flags) is canonical in `features/guides/content.tsx`; words
live in per-locale overlays (`content.fr.ts`, `content.de.ts`) merged by
`localized.ts`, with parity enforced by `tests/localized.test.ts` — adding
or reshaping a guide means updating every overlay in the same change.
Deliberately English: the docs site, `llms.txt`, Rust-provided strings (undo
labels, engine errors), and persisted default names (Untitled, New Folder,
step names — they mirror Rust file-naming/slug logic). French style: vous,
typographic apostrophes, « » quotes. German style: macOS conventions
(Sichern, Widerrufen, Einsetzen, Ablage), neutral infinitive UI labels, du
prose in guides, „…" quotes. No em dashes in any locale. New UI copy means
adding the key to en *and every* locale twin in the same change; a new
language means a `Locale` tag, a dictionary directory, a `menu.rs` column,
and a guide copy overlay.

## Documentation surfaces

A user-visible feature isn't done until its documentation is. Four surfaces,
in the order they usually need touching:

- **In-app guides** — `features/guides/content.tsx` (`GUIDES`): paged modals
  shown once on a feature's first open and browsable from Settings > Help and
  the native Help menu. A notable feature gets a guide (and, if it warrants
  first-open onboarding, a `firstOpen` key wired in the feature's store). The
  native `Help > How To` menu mirrors the catalog by id in
  `src-tauri/src/menu.rs` (`GUIDE_MENU`) — keep the two in sync. Copy lives
  on the TS side only.
- **`llms.txt`** — the agent contract, see system 11.
- **The docs site** — `apps/docs`, Astro 5 + MDX, design tokens ported from
  the app. Pages are `.mdx` under `src/content/docs/<section>/` and are
  discovered automatically (glob loader); the sidebar, prev/next, search
  index, and home-page section index all derive from frontmatter (`title`,
  `description`, `section`, `order`, `banner`, `hidden`) — nothing is listed
  by hand. Section order lives in `src/lib/nav.ts` `SECTION_ORDER`. The MDX
  components `Callout`, `Card`, `CardGrid`, `Kbd`, `Method` are available
  without import. Each page's `banner` slug (docs path with `/` → `-`) maps
  to a generated JPEG in `src/assets/banners` — regenerate with `pnpm
  banners` in `apps/desktop` after changing illustrations or adding pages
  (the build fails on unknown slugs). Verify with `astro build` and `astro
  check` in `apps/docs`. Docs claims must be checked against the code, not
  written from memory (two recurring traps: Export Code emits TypeScript and
  JavaScript only; keyboard shortcuts are not user-editable).
- **README.md** — the repo front page. Update its feature list when a
  capability is added or removed; keep every claim grounded in shipped code.
  The screenshots come from `apps/desktop/promo/` (`pnpm promo` regenerates).

## Non-goals

- **No `foreach`/iteration in routines.** Running a step per array element is
  deliberately out of scope — it pushes Relay toward an n8n-style workflow
  engine and away from its "simple, file-based API tester" DNA. Interactive
  steps (`select`/`prompt`) capture a single pick; dynamic indexing
  (`items.{{idx}}.id`) covers "choose one". Don't add loop primitives.
- **No schedulers, monitors, or alerting.** Relay is a prototyping tool for
  building and testing APIs, not production or observability tooling.
  Anything that watches endpoints over time (cron runs, uptime checks,
  notification rules) is out of scope, however small it seems.
- **No accounts, no cloud sync.** The filesystem is the sync layer; git and
  file-sync services already do this job. Features must not depend on a
  Relay-operated service.

## UI conventions

- Design tokens in `src/styles/globals.css`. Icons come from the central
  `@/design-system/icons` module using `*Icon`-suffixed exports only — never
  import an icon library directly. Iconography is Solar (`@solar-icons/react`),
  **solid (`Bold`) by default**; use outline (`Linear`) only where design
  requires it (e.g. carets — a filled chevron reads wrong). The bare `+ × − ✓`
  have no bare Solar equivalent (Solar only encloses them in a circle/square),
  so they stay as Phosphor glyphs. Adding a new icon = add a mapping in
  `icons.tsx`, not a new library import.
- Popovers/dropdowns portal to `document.body` with fixed, viewport-clamped
  positioning (see VarInput/RefPeek) — never rely on overflow parents.
- Transient notices go through the toast system (`stores/toast.ts`,
  `ToastHost` in App): one at a time, quiet bottom-right, optional action
  button, auto-dismiss; toasts never bind Escape (it belongs to the run
  system). Don't invent ad-hoc notification UI.
- Padding rule: shapes/icons get larger edge padding than text.
- Copy is terse and product-grade (e.g. "Incompatible data ({format})") — no
  filler phrasing. Write like a professional-grade app, never like an AI:
  no over-explaining (a control's label doesn't restate its consequences,
  an empty state isn't an essay), no parenthetical asides, no cheerleading.
  Tooltips only where the control isn't self-explanatory. **No em dashes in
  user-facing copy** (they're fine in code comments). The same restraint
  applies to comments: say why, once, plainly — no narrated obviousness. All
  of this holds for the docs site and README too.
- Transitions: prefer `transition` / explicit property lists over
  `transition-all` — positioned elements with recycled keys will otherwise
  animate position changes.

## Formatting gotchas

- `rustfmt.toml` uses nightly-only options (`imports_granularity`,
  `group_imports`), which stable rustfmt ignores — a repo-wide `cargo fmt` on
  stable reformats dozens of untouched files. Don't run it; keep edits
  matching the surrounding style (or use nightly rustfmt on just your files).
- Biome only parses the frontmatter of `.astro` files, so it reports
  template-used imports as unused there — pre-existing noise, not yours to
  fix.

## Quality bar

Before finishing any change: `pnpm exec tsc --noEmit` clean, `biome` format +
no new lint errors, `cargo clippy` warning-free, `cargo test` green (this also
regenerates bindings), `pnpm vitest run` green; for `apps/docs` changes,
`astro build` + `astro check` green. Mirror-critical logic (reference
resolution, slugify) has tests on both sides — extend them when touching
either.
