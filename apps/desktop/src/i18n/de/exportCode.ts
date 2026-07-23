/** The "Export as code" dialog: modes and options, the run-data soft gate,
 *  analysis warnings, and the .env secrets opt-in. Generated code and its
 *  comments are not UI copy and stay in the emitters. */
import type { Messages } from '../messages';

export const exportCode: Messages['exportCode'] = {
  dialog: {
    title: 'Als Code exportieren',
    modeLibrary: 'Bibliothek',
    modeLibraryCaption: 'src/ in ein bestehendes Projekt legen.',
    modeProject: 'Lauffähiges Projekt',
    modeProjectCaption: 'Eigenständiger Ordner mit package.json und einem main für npm start.',
    language: 'Sprache',
    zeroDeps: 'Keine Abhängigkeiten',
    zeroDepsCaption: 'eigener .env-Loader statt dotenv',
    chooseFolder: 'Ordner auswählen…',
    exported: (n: number) => (n === 1 ? '1 Datei exportiert' : `${n} Dateien exportiert`),
    revealInFinder: 'Im Finder zeigen',
    openIn: (app: string) => `In ${app} öffnen`,
    noWorkspace: 'Kein Arbeitsbereich geöffnet',
    warnings: {
      sourceRequestMissing: (step: string) =>
        `„${step}“ übersprungen: Die Quellanfrage existiert nicht mehr.`,
      noCaptureName: (step: string) => `„${step}“ übersprungen: kein Aufzeichnungsname.`,
      noVariableName: (step: string) => `„${step}“ übersprungen: kein Variablenname.`,
      routineMissing: (step: string) => `„${step}“ übersprungen: Die Routine existiert nicht mehr.`,
      circularReference: (step: string) => `„${step}“ übersprungen: zirkuläre Routinen-Referenz.`,
      noSourceHere: (name: string, ref: string) =>
        `„${name}“: {{${ref}}} hat hier keine Quelle und bleibt unverändert.`,
      unresolved: (ref: string) =>
        `{{${ref}}} kann hier nicht aufgelöst werden und bleibt unverändert.`,
    },
  },
  gating: {
    analyzing: 'Analyse…',
    typesInferred: 'Typen aus Ausführungsdaten abgeleitet',
    missingSteps: (n: number) =>
      n === 1
        ? '1 Schritt ohne Ausführungsdaten wird als unknown exportiert'
        : `${n} Schritte ohne Ausführungsdaten werden als unknown exportiert`,
    runMissingSteps: 'Fehlende Schritte ausführen',
    sendRequestOnce: 'Die Anfrage einmal senden, um Typen abzuleiten.',
  },
  env: {
    includeSecrets: 'Secret-Werte in .env aufnehmen',
    includeSecretsCaption: 'schreibt echte Werte aus dem Schlüsselbund',
    confirmTitle: 'Echte Secret-Werte schreiben?',
    confirmMessage: (vault: string, variant: string) =>
      `Die exportierte .env enthält Klartext-Secrets aus ${vault} · ${variant}.`,
    confirmLabel: 'Secrets aufnehmen',
    vaultFallback: 'dem Tresor',
  },
};
