/** Sidebar trees, context menus, workspace switcher, Claude Code launcher,
 *  and the undo/redo toasts. Undo labels arrive from the Rust journal
 *  untranslated; only the wording around them lives here. */
export const sidebar = {
  tree: {
    routines: 'Routines',
    emptyRequests: 'No requests yet.',
    emptyRequestsBefore: 'Press',
    emptyRequestsAfter: 'to create one.',
    emptyRoutines: 'No routines yet.',
    newRequestTooltip: 'New request  ⌘N',
    newFolderTooltip: 'New folder',
    newRoutineTooltip: 'New routine',
    newRoutineFolderTooltip: 'New routine folder',
    routineSettingsTooltip: 'Routine settings',
  },
  contextMenu: {
    newRequest: 'New request',
    newFolder: 'New folder',
    newRoutine: 'New routine',
    paste: 'Paste',
    pasteInside: 'Paste inside',
    settings: 'Settings…',
    exportAsCode: 'Export as code…',
    duplicateItems: (n: number) => `Duplicate ${n} items`,
    deleteItems: (n: number) => `Delete ${n} items`,
  },
  fileActions: {
    revealInFinder: 'Reveal in Finder',
    openIn: (app: string) => `Open in ${app}`,
  },
  workspace: {
    switchTooltip: 'Switch workspace',
    missing: 'missing',
    openWorkspace: 'Open Workspace…',
    newWorkspace: 'New Workspace…',
    removeFromRecent: 'Remove from Recent',
    openDialogTitle: 'Open Workspace',
    newDialogTitle: 'New Workspace — choose or create a folder',
    openFailed: (message: string) => `Couldn't open workspace: ${message}`,
  },
  claude: {
    openTooltip: 'Open in Claude Code',
    openFailed: 'Could not open Claude Code',
  },
  undo: {
    undid: (label: string) => `Undid ${label}`,
    redid: (label: string) => `Redid ${label}`,
    undoConflict: 'Changed on disk. Undo skipped.',
    redoConflict: 'Changed on disk. Redo skipped.',
    undoFailed: 'Undo failed.',
    redoFailed: 'Redo failed.',
  },
};
