import type { Messages } from '../messages';

export const sidebar: Messages['sidebar'] = {
  tree: {
    routines: 'Routines',
    emptyRequests: 'Aucune requête pour le moment.',
    emptyRequestsBefore: 'Appuyez sur',
    emptyRequestsAfter: 'pour en créer une.',
    emptyRoutines: 'Aucune routine pour le moment.',
    newRequestTooltip: 'Nouvelle requête  ⌘N',
    newFolderTooltip: 'Nouveau dossier',
    newRoutineTooltip: 'Nouvelle routine',
    newRoutineFolderTooltip: 'Nouveau dossier de routines',
    routineSettingsTooltip: 'Réglages de la routine',
  },
  contextMenu: {
    newRequest: 'Nouvelle requête',
    newFolder: 'Nouveau dossier',
    newRoutine: 'Nouvelle routine',
    paste: 'Coller',
    pasteInside: 'Coller à l’intérieur',
    settings: 'Réglages…',
    exportAsCode: 'Exporter en code…',
    duplicateItems: (n) => `Dupliquer ${n} éléments`,
    deleteItems: (n) => `Supprimer ${n} éléments`,
  },
  fileActions: {
    revealInFinder: 'Afficher dans le Finder',
    openIn: (app) => `Ouvrir dans ${app}`,
  },
  workspace: {
    switchTooltip: 'Changer d’espace de travail',
    missing: 'introuvable',
    openWorkspace: 'Ouvrir un espace de travail…',
    newWorkspace: 'Nouvel espace de travail…',
    removeFromRecent: 'Retirer des récents',
    openDialogTitle: 'Ouvrir un espace de travail',
    newDialogTitle: 'Nouvel espace de travail : choisir ou créer un dossier',
    openFailed: (message) => `Impossible d’ouvrir l’espace de travail : ${message}`,
  },
  claude: {
    openTooltip: 'Ouvrir dans Claude Code',
    openFailed: 'Impossible d’ouvrir Claude Code',
  },
  undo: {
    undid: (label) => `Annulé : ${label}`,
    redid: (label) => `Rétabli : ${label}`,
    undoConflict: 'Modifié sur le disque. Annulation ignorée.',
    redoConflict: 'Modifié sur le disque. Rétablissement ignoré.',
    undoFailed: 'Échec de l’annulation.',
    redoFailed: 'Échec du rétablissement.',
  },
};
