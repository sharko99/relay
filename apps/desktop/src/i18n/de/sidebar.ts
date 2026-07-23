/** Sidebar trees, context menus, workspace switcher, Claude Code launcher,
 *  and the undo/redo toasts. Undo labels arrive from the Rust journal
 *  untranslated; only the wording around them lives here. */
import type { Messages } from '../messages';

export const sidebar: Messages['sidebar'] = {
  tree: {
    routines: 'Routinen',
    emptyRequests: 'Noch keine Anfragen.',
    emptyRequestsBefore: 'Zum Erstellen',
    emptyRequestsAfter: 'drücken.',
    emptyRoutines: 'Noch keine Routinen.',
    newRequestTooltip: 'Neue Anfrage  ⌘N',
    newFolderTooltip: 'Neuer Ordner',
    newRoutineTooltip: 'Neue Routine',
    newRoutineFolderTooltip: 'Neuer Routinen-Ordner',
    routineSettingsTooltip: 'Routinen-Einstellungen',
  },
  contextMenu: {
    newRequest: 'Neue Anfrage',
    newFolder: 'Neuer Ordner',
    newRoutine: 'Neue Routine',
    paste: 'Einsetzen',
    pasteInside: 'Darin einsetzen',
    settings: 'Einstellungen…',
    exportAsCode: 'Als Code exportieren…',
    duplicateItems: (n) => `${n} Objekte duplizieren`,
    deleteItems: (n) => `${n} Objekte löschen`,
  },
  fileActions: {
    revealInFinder: 'Im Finder zeigen',
    openIn: (app) => `In ${app} öffnen`,
  },
  workspace: {
    switchTooltip: 'Arbeitsbereich wechseln',
    missing: 'fehlt',
    openWorkspace: 'Arbeitsbereich öffnen…',
    newWorkspace: 'Neuer Arbeitsbereich…',
    removeFromRecent: 'Aus „Zuletzt benutzt“ entfernen',
    openDialogTitle: 'Arbeitsbereich öffnen',
    newDialogTitle: 'Neuer Arbeitsbereich: Ordner auswählen oder erstellen',
    openFailed: (message) => `Arbeitsbereich konnte nicht geöffnet werden: ${message}`,
  },
  claude: {
    openTooltip: 'In Claude Code öffnen',
    openFailed: 'Claude Code konnte nicht geöffnet werden',
  },
  undo: {
    undid: (label) => `Widerrufen: ${label}`,
    redid: (label) => `Wiederholt: ${label}`,
    undoConflict: 'Auf der Festplatte geändert. Widerrufen übersprungen.',
    redoConflict: 'Auf der Festplatte geändert. Wiederholen übersprungen.',
    undoFailed: 'Widerrufen fehlgeschlagen.',
    redoFailed: 'Wiederholen fehlgeschlagen.',
  },
};
