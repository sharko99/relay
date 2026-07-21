import type { Messages } from '../messages';

export const exportCode: Messages['exportCode'] = {
  dialog: {
    title: 'Exporter en code',
    modeLibrary: 'Bibliothèque',
    modeLibraryCaption: 'Déposez src/ dans un projet existant.',
    modeProject: 'Projet exécutable',
    modeProjectCaption: 'Dossier autonome avec package.json et un main pour npm start.',
    language: 'Langage',
    zeroDeps: 'Zéro dépendance',
    zeroDepsCaption: 'chargeur .env maison au lieu de dotenv',
    chooseFolder: 'Choisir un dossier…',
    exported: (n) => (n === 1 ? '1 fichier exporté' : `${n} fichiers exportés`),
    revealInFinder: 'Afficher dans le Finder',
    openIn: (app) => `Ouvrir dans ${app}`,
    noWorkspace: 'Aucun espace de travail ouvert',
    warnings: {
      sourceRequestMissing: (step) => `« ${step} » ignorée : sa requête source n’existe plus.`,
      noCaptureName: (step) => `« ${step} » ignorée : aucun nom de capture.`,
      noVariableName: (step) => `« ${step} » ignorée : aucun nom de variable.`,
      routineMissing: (step) => `« ${step} » ignorée : sa routine n’existe plus.`,
      circularReference: (step) => `« ${step} » ignorée : référence de routine circulaire.`,
      noSourceHere: (name, ref) =>
        `« ${name} » : {{${ref}}} n’a pas de source ici et reste littéral.`,
      unresolved: (ref) => `{{${ref}}} ne peut pas être résolu ici et reste littéral.`,
    },
  },
  gating: {
    analyzing: 'Analyse…',
    typesInferred: 'Types inférés des données d’exécution',
    missingSteps: (n) =>
      n === 1
        ? '1 étape sans données d’exécution est exportée en unknown'
        : `${n} étapes sans données d’exécution sont exportées en unknown`,
    runMissingSteps: 'Exécuter les étapes manquantes',
    sendRequestOnce: 'Envoyez la requête une fois pour inférer les types.',
  },
  env: {
    includeSecrets: 'Inclure les valeurs secrètes dans .env',
    includeSecretsCaption: 'écrit les valeurs réelles du trousseau',
    confirmTitle: 'Écrire les valeurs secrètes réelles ?',
    confirmMessage: (vault, variant) =>
      `Le fichier .env exporté contiendra des secrets en clair depuis ${vault} · ${variant}.`,
    confirmLabel: 'Inclure les secrets',
    vaultFallback: 'le coffre',
  },
};
