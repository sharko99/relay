# Undo — design

App-wide undo/redo for workspace mutations (CLAUDE.md system #7). The
workspace is plain files and the Rust core owns every mutation, so undo is a
**file-level transaction journal in Rust**: each mutating command records the
byte-exact before/after state of the files it touched; undo verifies the disk
still matches the recorded after-state, then restores the before-state.
Nothing is inferred or replayed through op-specific inverse logic — a
transaction is data, so undo and redo are the same code path mirrored.

## Model

- `Journal` (per workspace root, in Tauri-managed `UndoState`): an undo stack
  and a redo stack of `Transaction`s. Rebound (cleared) when the open
  workspace root changes.
- `Transaction`: a label ("rename request"), an optional coalesce key, and a
  list of `FileOp { path, before, after }` where each side is
  `Absent | File(bytes) | Dir`.
- **Recording**: a command wraps its existing storage call in
  `UndoState::record(label, coalesce, watch, |tx| { … })`. `record` snapshots
  the watched paths (recursively for directories), runs the closure, snapshots
  again (plus any paths the closure adopted via `tx.adopt(..)` — e.g. the
  settled destination of a rename), and diffs the two into ops. An empty diff
  pushes nothing. Storage-layer code is untouched; enrollment lives entirely
  at the command boundary.
- **Undo/redo**: pop, verify every op's current disk state equals the
  recorded after (before, for redo) — byte compare for files, exact-case
  existence probe via the parent directory listing (case-insensitive
  filesystems lie to `Path::exists` on case-only renames) — then apply the
  other side: writes/dirs parents-first, removals children-first reduced to
  subtree roots. Partially failed applies roll back best-effort.

## Safety rules

- **External edits**: any verification mismatch aborts the whole transaction,
  drops it, and surfaces `AppError::Conflict`; the frontend toasts "Changed on
  disk. Undo skipped." Older transactions stay — they verify their own paths.
- **Trash, always**: every file/folder an undo or redo removes goes through
  `storage::trash` (hermetic under `cfg(test)`), never a hard delete — even
  though the journal holds the bytes. No delete path bypasses trash-or-confirm.
- **Secrets invariant (#8)**: vault mutations are not journaled (below), and
  secret values never live in workspace files — journal snapshots contain only
  bytes already on disk. Nothing new crosses to the frontend.
- **Self-writes**: every path undo touches is marked via `note_self_write`, so
  the file watcher stays quiet; the frontend refreshes deterministically from
  the command result instead.
- **Caps**: 200 transactions / 32 MiB of journal bytes, evicting oldest. A
  single oversized transaction (huge import) is simply not journaled — the
  redo stack still clears, the stack stays consistent.

## Scope

Enrolled (label → watch set; "adopt" = paths discovered by the closure):

| Command | Label | Coalesce | Watch / adopt |
|---|---|---|---|
| `save_request` | edit request | `save-request:<path>` | path |
| `create_request` / `create_folder` | new request / new folder | — | adopt created |
| `rename_node` | rename request/folder | — | path + parent order; adopt dest |
| `duplicate_requests` | duplicate … | — | parent orders; adopt dests |
| `paste_request` / `paste_folder` | paste … | — | adopt created |
| `delete_nodes` | delete … | — | paths + parent orders + routines dir (reference detaching) |
| `move_nodes` | move … | — | paths + source orders; adopt dests |
| `set_node_order` | reorder | — | dir order file |
| `save_routine` | edit routine | `save-routine:<id>` | path + parent order; adopt dest |
| routine create/folder/rename/move/order/paste/duplicate/delete | mirror of the above | — | mirror of the above |
| `import_postman/openapi/bruno` | import | — | requests dir + vaults dir (recursive) |

Multi-select gestures (delete/duplicate/move) become **batch commands** so one
gesture is one transaction (and one `detach_references` pass): `delete_nodes`,
`duplicate_requests`, `move_nodes`, `delete_routines`, `duplicate_routines`,
`move_routine_nodes`. The frontend loops move into Rust. Known exception: a
drag that both crosses directories *and* drops at a position is a move
transaction plus a reorder transaction — two ⌘Z presses revert it fully.

Excluded, with reasons:

- **Vaults** (`save_vault`, `create_vault`, `delete_vault`, `set_secret`,
  `delete_secret`, `demote_secret_key`): keychain writes are not reversible
  from a file journal; a restored vault file with dangling or resurrected
  secret cells would be worse than no undo. Vault deletes stay permanent and
  confirmed. Import-created vaults are the one exception — plaintext-only at
  creation, so removing the file cleanly reverses; if the user later flags a
  key secret the vault file changes and import-undo verification refuses.
- **MCP config**: the file references live connection state; undoing it would
  desync the manager. Explicit modal editing surface.
- **Webhook channel regenerate**: minting a new URL is deliberately one-way
  (the old one leaked).
- **Exports, response history, webhook captures, cookies**: not workspace
  documents (or written outside the workspace).

Coalescing: consecutive same-key transactions within 5 s merge (earliest
before, latest after, per path), so a debounced typing burst is one undo step.
Any other transaction in between breaks the chain; recording anything clears
the redo stack.

## Surfaces

- **Keymap** (`App.tsx`): ⌘Z undo, ⇧⌘Z redo — only outside editable fields
  (`inEditable()`), so text fields keep native undo. Before undoing, pending
  debounced saves are flushed (they become the transaction being undone).
- **Menu**: Edit ▸ Undo/Redo stay the OS-predefined items (they make ⌘Z work
  in WKWebView text fields at all). App-undo gets **no menu item**: it is
  overloaded by context exactly like ⌘V precedence, which system #12 keeps in
  the keymap. The palette teaches it.
- **Palette**: dynamic "Undo <label>" / "Redo <label>" entries, present only
  when available, fed by the `UndoStatus` event (emitted on every journal
  change) + an `undo_status` command for initial hydration.
- **Toasts**: "Undid <label>" / "Redid <label>" (short), conflict copy on
  verification failure.
- **After apply**: the frontend reloads both trees, then reconciles open
  documents **by id** (a rename/move undone re-points the open editor; a
  vanished document closes it) and prunes dead selection paths.

## Test plan

- Rust (`undo.rs` + command-level, tempdir + hermetic trash): save/create/
  rename/move/delete/folder-tree round trips (bytes + order files restored
  exactly, redo mirrors), reference-detach restore, coalescing merge/break/
  window, conflict refusal drops only the top, caps eviction, no-op saves
  push nothing, case-only rename probing.
- Frontend (vitest): reconcile-by-id tree walkers.
- Manual: type→pause→type (one step per burst), ⌘Z in a text field stays
  native text undo, undo after external edit shows the conflict toast.

## Non-goals

- Persisting the journal across app restarts (files-on-disk plus OS trash
  already cover cross-session recovery).
- Undoing runs, sends, or anything network-side.
- Per-step canvas undo granularity beyond save-transaction granularity (the
  500 ms debounced autosave makes each structural canvas gesture its own
  transaction already).
