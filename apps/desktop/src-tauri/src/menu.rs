//! The native application menu — deliberately lean (see CLAUDE.md system #12).
//!
//! OS-standard actions come from predefined items so text fields and AppKit
//! behave correctly; a small set of app actions gets a mouse-reachable entry.
//! Custom items carry **no accelerators** — keyboard shortcuts live in the one
//! keydown map (`App.tsx`) and are taught by the command palette. Clicking a
//! custom item emits [`MenuAction`], which the frontend routes to the same
//! handler the key would.
//!
//! The bar is built for a [`Locale`] (config.json `language`, mirroring the
//! frontend dictionaries in `src/i18n`) and rebuilt in place by
//! `set_app_language` when the user switches. Every label carries its
//! English, French, and German text side by side at the item.

use serde::{Deserialize, Serialize};
use specta::Type;
use tauri::menu::{Menu, MenuBuilder, MenuId, PredefinedMenuItem, SubmenuBuilder};
use tauri::{AppHandle, Runtime};
use tauri_specta::Event;

/// Emitted when a custom menu item is clicked; `action` is the item id. The
/// predefined items (Quit, Copy, …) are handled by the OS and never emit this.
#[derive(Debug, Clone, Serialize, Deserialize, Type, Event)]
#[serde(rename_all = "camelCase")]
pub struct MenuAction {
    pub action: String,
}

/// The native-menu language. Unknown or region-suffixed tags fold to their
/// base language; anything unrecognized reads as English.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub enum Locale {
    #[default]
    En,
    Fr,
    De,
}

impl Locale {
    pub fn from_tag(tag: &str) -> Self {
        match tag.split('-').next().unwrap_or_default() {
            "fr" => Locale::Fr,
            "de" => Locale::De,
            _ => Locale::En,
        }
    }

    /// The normalized tag persisted to config.json.
    pub fn tag(self) -> &'static str {
        match self {
            Locale::En => "en",
            Locale::Fr => "fr",
            Locale::De => "de",
        }
    }
}

/// Ids of the app-action items (everything else on the bar is predefined).
const CUSTOM: &[&str] = &[
    "settings",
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
    "browse-guides",
    "keyboard-shortcuts",
];

/// A Help-menu leaf: (guide id, English, French, German title).
type GuideItem = (&'static str, &'static str, &'static str, &'static str);
/// A Help-menu category: ((English, French, German name), items).
type GuideCategory = ((&'static str, &'static str, &'static str), &'static [GuideItem]);

/// Guide catalog mirror for the native Help menu, kept in sync **by id** with
/// the canonical TS catalog in `src/features/guides/content.tsx` (`GUIDES`).
/// Each leaf emits `guide:<id>`, routed in `App.tsx` to open that guide.
/// Guide *content* lives on the TS side only (per-locale copy overlays in
/// `features/guides/`); this holds the menu structure with its item titles.
const GUIDE_MENU: &[GuideCategory] = &[
    (
        ("Getting Started", "Premiers pas", "Erste Schritte"),
        &[
            ("welcome", "Welcome to Relay", "Bienvenue dans Relay", "Willkommen bei Relay"),
            (
                "command-palette",
                "The Command Palette",
                "La palette de commandes",
                "Die Befehlspalette",
            ),
            ("workspace", "Your Workspace", "Votre espace de travail", "Dein Arbeitsbereich"),
        ],
    ),
    (
        ("Requests", "Requêtes", "Anfragen"),
        &[
            ("sending-requests", "Sending a Request", "Envoyer une requête", "Eine Anfrage senden"),
            (
                "params-headers-body",
                "Headers, Query & Body",
                "En-têtes, paramètres et corps",
                "Header, Query und Body",
            ),
            ("authentication", "Authentication", "Authentification", "Authentifizierung"),
            (
                "references",
                "The {{reference}} Grammar",
                "La grammaire {{reference}}",
                "Die {{reference}}-Grammatik",
            ),
            ("responses", "Reading Responses", "Lire les réponses", "Antworten lesen"),
            ("cookies", "Cookies", "Cookies", "Cookies"),
        ],
    ),
    (
        ("Routines", "Routines", "Routinen"),
        &[
            ("routines-intro", "What Routines Are", "Ce que sont les routines", "Was Routinen sind"),
            (
                "routine-steps",
                "Steps & Dependencies",
                "Étapes et dépendances",
                "Schritte und Abhängigkeiten",
            ),
            (
                "routine-conditions",
                "Conditions & Interactive Steps",
                "Conditions et étapes interactives",
                "Bedingungen und interaktive Schritte",
            ),
            ("running-routines", "Running a Routine", "Exécuter une routine", "Eine Routine ausführen"),
        ],
    ),
    (
        ("Data & Secrets", "Données et secrets", "Daten und Secrets"),
        &[
            ("vaults", "Environments & Vaults", "Environnements et coffres", "Umgebungen und Tresore"),
            ("secrets", "Secrets & the Keychain", "Secrets et trousseau", "Secrets und der Schlüsselbund"),
        ],
    ),
    (
        ("Integrations", "Intégrations", "Integrationen"),
        &[
            ("webhook-listener", "Webhook Listener", "Écouteur de webhooks", "Webhook-Listener"),
            ("mcp", "MCP Servers", "Serveurs MCP", "MCP-Server"),
        ],
    ),
    (
        ("Import & Export", "Import et export", "Import und Export"),
        &[
            ("importing", "Importing Collections", "Importer des collections", "Collections importieren"),
            ("exporting", "Exporting", "Exporter", "Exportieren"),
        ],
    ),
    (
        ("Preferences", "Préférences", "Einstellungen"),
        &[
            ("network", "Network", "Réseau", "Netzwerk"),
            ("shortcuts-theme", "Shortcuts & Theme", "Raccourcis et thème", "Kurzbefehle und Design"),
        ],
    ),
];

/// Build the full menu bar for `locale`.
pub fn build<R: Runtime>(app: &AppHandle<R>, locale: Locale) -> tauri::Result<Menu<R>> {
    let t = |en: &'static str, fr: &'static str, de: &'static str| match locale {
        Locale::En => en,
        Locale::Fr => fr,
        Locale::De => de,
    };

    let app_menu = SubmenuBuilder::new(app, "Relay")
        .item(&PredefinedMenuItem::about(
            app,
            Some(t("About Relay", "À propos de Relay", "Über Relay")),
            None,
        )?)
        .separator()
        // OS convention (⌘, lives in the keymap, so no accelerator here — system #12).
        .text("settings", t("Settings…", "Réglages…", "Einstellungen…"))
        .separator()
        .item(&PredefinedMenuItem::hide(
            app,
            Some(t("Hide Relay", "Masquer Relay", "Relay ausblenden")),
        )?)
        .item(&PredefinedMenuItem::hide_others(
            app,
            Some(t("Hide Others", "Masquer les autres", "Andere ausblenden")),
        )?)
        .item(&PredefinedMenuItem::show_all(
            app,
            Some(t("Show All", "Tout afficher", "Alle einblenden")),
        )?)
        .separator()
        .item(&PredefinedMenuItem::quit(
            app,
            Some(t("Quit Relay", "Quitter Relay", "Relay beenden")),
        )?)
        .build()?;

    let import = SubmenuBuilder::new(app, t("Import", "Importer", "Importieren"))
        .text(
            "import-postman",
            t("Postman Collection…", "Collection Postman…", "Postman-Collection…"),
        )
        .text(
            "import-openapi",
            t("OpenAPI Spec…", "Spécification OpenAPI…", "OpenAPI-Spezifikation…"),
        )
        .text(
            "import-bruno",
            t("Bruno Collection…", "Collection Bruno…", "Bruno-Collection…"),
        )
        .build()?;

    let export = SubmenuBuilder::new(app, t("Export", "Exporter", "Exportieren"))
        .text(
            "export-postman",
            t("Postman Collection…", "Collection Postman…", "Postman-Collection…"),
        )
        .text("export-vault-env", t("Vault as .env…", "Coffre en .env…", "Tresor als .env…"))
        // Acts on the open routine or request (the frontend routes/toasts).
        .text("export-code", t("Code…", "Code…", "Code…"))
        .build()?;

    let file = SubmenuBuilder::new(app, t("File", "Fichier", "Ablage"))
        .text("new-request", t("New Request", "Nouvelle requête", "Neue Anfrage"))
        .text("new-folder", t("New Folder", "Nouveau dossier", "Neuer Ordner"))
        .text("new-routine", t("New Routine", "Nouvelle routine", "Neue Routine"))
        .separator()
        .text(
            "open-workspace",
            t("Open Workspace…", "Ouvrir un espace de travail…", "Arbeitsbereich öffnen…"),
        )
        .text(
            "new-workspace",
            t("New Workspace…", "Nouvel espace de travail…", "Neuer Arbeitsbereich…"),
        )
        .separator()
        .item(&import)
        .item(&export)
        .separator()
        .text(
            "reload-editor",
            t("Reload from Disk", "Recharger depuis le disque", "Von der Festplatte neu laden"),
        )
        .build()?;

    // Predefined text items — these route to the focused field natively, and
    // must not be re-mirrored as custom accelerators (system #12 / #5).
    // Undo/Redo here are *text* undo (they make ⌘Z work in WKWebView fields
    // at all); app-level undo is keymap-only — ⌘Z outside editables — because
    // it is context-overloaded like ⌘V precedence (docs/design/undo.md).
    let edit = SubmenuBuilder::new(app, t("Edit", "Édition", "Bearbeiten"))
        .item(&PredefinedMenuItem::undo(app, Some(t("Undo", "Annuler", "Widerrufen")))?)
        .item(&PredefinedMenuItem::redo(app, Some(t("Redo", "Rétablir", "Wiederholen")))?)
        .separator()
        .item(&PredefinedMenuItem::cut(app, Some(t("Cut", "Couper", "Ausschneiden")))?)
        .item(&PredefinedMenuItem::copy(app, Some(t("Copy", "Copier", "Kopieren")))?)
        .item(&PredefinedMenuItem::paste(app, Some(t("Paste", "Coller", "Einsetzen")))?)
        .item(&PredefinedMenuItem::select_all(
            app,
            Some(t("Select All", "Tout sélectionner", "Alles auswählen")),
        )?)
        .build()?;

    let view = SubmenuBuilder::new(app, t("View", "Présentation", "Darstellung"))
        .text(
            "command-palette",
            t("Command Palette", "Palette de commandes", "Befehlspalette"),
        )
        .text("toggle-theme", t("Toggle Theme", "Changer de thème", "Design umschalten"))
        .separator()
        .item(&PredefinedMenuItem::fullscreen(
            app,
            Some(t("Full Screen", "Plein écran", "Vollbild")),
        )?)
        .build()?;

    let tools = SubmenuBuilder::new(app, t("Tools", "Outils", "Werkzeuge"))
        .text("manage-vaults", t("Manage Vaults", "Gérer les coffres", "Tresore verwalten"))
        .text(
            "manage-mcp",
            t("Manage MCP Servers", "Gérer les serveurs MCP", "MCP-Server verwalten"),
        )
        .text("cookies", t("Cookies", "Cookies", "Cookies"))
        .text(
            "webhook-listener",
            t("Webhook Listener", "Écouteur de webhooks", "Webhook-Listener"),
        )
        .build()?;

    let window = SubmenuBuilder::new(app, t("Window", "Fenêtre", "Fenster"))
        .item(&PredefinedMenuItem::minimize(
            app,
            Some(t("Minimize", "Réduire", "Im Dock ablegen")),
        )?)
        .item(&PredefinedMenuItem::maximize(app, Some(t("Zoom", "Agrandir", "Zoomen")))?)
        .build()?;

    // Help: a comprehensive, browsable guide index. "How To" nests one submenu
    // per category (GUIDE_MENU, mirroring the TS catalog); each leaf opens a
    // guide. No accelerators (system #12) — custom items only.
    let mut how_to = SubmenuBuilder::new(app, t("How To", "Guides pratiques", "Kurzanleitungen"));
    for ((cat_en, cat_fr, cat_de), guides) in GUIDE_MENU {
        let mut category = SubmenuBuilder::new(app, t(cat_en, cat_fr, cat_de));
        for (id, title_en, title_fr, title_de) in *guides {
            category = category.text(format!("guide:{id}"), t(title_en, title_fr, title_de));
        }
        how_to = how_to.item(&category.build()?);
    }
    let how_to = how_to.build()?;

    let help = SubmenuBuilder::new(app, t("Help", "Aide", "Hilfe"))
        .text(
            "guide:welcome",
            t("Welcome to Relay", "Bienvenue dans Relay", "Willkommen bei Relay"),
        )
        .separator()
        .item(&how_to)
        .separator()
        .text(
            "browse-guides",
            t("Browse All Guides…", "Parcourir tous les guides…", "Alle Guides durchsuchen…"),
        )
        .text(
            "keyboard-shortcuts",
            t("Keyboard Shortcuts", "Raccourcis clavier", "Tastaturkurzbefehle"),
        )
        .build()?;

    MenuBuilder::new(app)
        .item(&app_menu)
        .item(&file)
        .item(&edit)
        .item(&view)
        .item(&tools)
        .item(&window)
        .item(&help)
        .build()
}

/// Route a clicked menu item: emit [`MenuAction`] for our custom ids and ignore
/// the OS-handled predefined ones.
pub fn on_event<R: Runtime>(app: &AppHandle<R>, id: &MenuId) {
    let action = id.as_ref();
    // Guide items carry a `guide:<id>` id built from GUIDE_MENU; everything else
    // is an exact custom id. Predefined items never reach here.
    if action.starts_with("guide:") || CUSTOM.contains(&action) {
        let _ = MenuAction { action: action.to_string() }.emit(app);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn locale_tags_normalize_and_round_trip() {
        assert_eq!(Locale::from_tag("fr"), Locale::Fr);
        assert_eq!(Locale::from_tag("fr-CA"), Locale::Fr);
        assert_eq!(Locale::from_tag("de"), Locale::De);
        assert_eq!(Locale::from_tag("de-AT"), Locale::De);
        assert_eq!(Locale::from_tag("en-US"), Locale::En);
        assert_eq!(Locale::from_tag(""), Locale::En);
        assert_eq!(Locale::from_tag("nl"), Locale::En);
        for locale in [Locale::En, Locale::Fr, Locale::De] {
            assert_eq!(Locale::from_tag(locale.tag()), locale);
        }
    }
}
