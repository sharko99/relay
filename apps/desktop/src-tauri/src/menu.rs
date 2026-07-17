//! The native application menu — deliberately lean (see CLAUDE.md system #12).
//!
//! OS-standard actions come from predefined items so text fields and AppKit
//! behave correctly; a small set of app actions gets a mouse-reachable entry.
//! Custom items carry **no accelerators** — keyboard shortcuts live in the one
//! keydown map (`App.tsx`) and are taught by the command palette. Clicking a
//! custom item emits [`MenuAction`], which the frontend routes to the same
//! handler the key would.

use serde::{Deserialize, Serialize};
use specta::Type;
use tauri::menu::{Menu, MenuBuilder, MenuId, SubmenuBuilder};
use tauri::{AppHandle, Runtime};
use tauri_specta::Event;

/// Emitted when a custom menu item is clicked; `action` is the item id. The
/// predefined items (Quit, Copy, …) are handled by the OS and never emit this.
#[derive(Debug, Clone, Serialize, Deserialize, Type, Event)]
#[serde(rename_all = "camelCase")]
pub struct MenuAction {
    pub action: String,
}

/// Ids of the app-action items (everything else on the bar is predefined).
const CUSTOM: &[&str] = &[
    "network-settings",
    "new-request",
    "new-folder",
    "new-routine",
    "open-workspace",
    "import-postman",
    "import-openapi",
    "import-bruno",
    "export-postman",
    "export-vault-env",
    "export-code",
    "new-workspace",
    "reload-editor",
    "command-palette",
    "toggle-theme",
    "manage-vaults",
    "manage-mcp",
    "cookies",
    "webhook-listener",
];

/// Build the full menu bar.
pub fn build<R: Runtime>(app: &AppHandle<R>) -> tauri::Result<Menu<R>> {
    let app_menu = SubmenuBuilder::new(app, "Relay")
        .about(None)
        .separator()
        // OS convention (⌘, lives in the keymap, so no accelerator here — system #12).
        .text("network-settings", "Settings…")
        .separator()
        .hide()
        .hide_others()
        .show_all()
        .separator()
        .quit()
        .build()?;

    let import = SubmenuBuilder::new(app, "Import")
        .text("import-postman", "Postman Collection…")
        .text("import-openapi", "OpenAPI Spec…")
        .text("import-bruno", "Bruno Collection…")
        .build()?;

    let export = SubmenuBuilder::new(app, "Export")
        .text("export-postman", "Postman Collection…")
        .text("export-vault-env", "Vault as .env…")
        // Acts on the open routine or request (the frontend routes/toasts).
        .text("export-code", "Code…")
        .build()?;

    let file = SubmenuBuilder::new(app, "File")
        .text("new-request", "New Request")
        .text("new-folder", "New Folder")
        .text("new-routine", "New Routine")
        .separator()
        .text("open-workspace", "Open Workspace…")
        .text("new-workspace", "New Workspace…")
        .separator()
        .item(&import)
        .item(&export)
        .separator()
        .text("reload-editor", "Reload from Disk")
        .build()?;

    // Predefined text items — these route to the focused field natively, and
    // must not be re-mirrored as custom accelerators (system #12 / #5).
    // Undo/Redo here are *text* undo (they make ⌘Z work in WKWebView fields
    // at all); app-level undo is keymap-only — ⌘Z outside editables — because
    // it is context-overloaded like ⌘V precedence (docs/design/undo.md).
    let edit = SubmenuBuilder::new(app, "Edit")
        .undo()
        .redo()
        .separator()
        .cut()
        .copy()
        .paste()
        .select_all()
        .build()?;

    let view = SubmenuBuilder::new(app, "View")
        .text("command-palette", "Command Palette")
        .text("toggle-theme", "Toggle Theme")
        .separator()
        .fullscreen()
        .build()?;

    let tools = SubmenuBuilder::new(app, "Tools")
        .text("manage-vaults", "Manage Vaults")
        .text("manage-mcp", "Manage MCP Servers")
        .text("cookies", "Cookies")
        .text("webhook-listener", "Webhook Listener")
        .build()?;

    let window = SubmenuBuilder::new(app, "Window")
        .minimize()
        .maximize()
        .build()?;

    MenuBuilder::new(app)
        .item(&app_menu)
        .item(&file)
        .item(&edit)
        .item(&view)
        .item(&tools)
        .item(&window)
        .build()
}

/// Route a clicked menu item: emit [`MenuAction`] for our custom ids and ignore
/// the OS-handled predefined ones.
pub fn on_event<R: Runtime>(app: &AppHandle<R>, id: &MenuId) {
    let action = id.as_ref();
    if CUSTOM.contains(&action) {
        let _ = MenuAction { action: action.to_string() }.emit(app);
    }
}
