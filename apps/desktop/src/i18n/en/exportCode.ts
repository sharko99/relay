/** The "Export as code" dialog: modes and options, the run-data soft gate,
 *  analysis warnings, and the .env secrets opt-in. Generated code and its
 *  comments are not UI copy and stay in the emitters. */
export const exportCode = {
  dialog: {
    title: 'Export as code',
    modeLibrary: 'Library',
    modeLibraryCaption: 'Drop src/ into an existing project.',
    modeProject: 'Runnable project',
    modeProjectCaption: 'Standalone folder with package.json and a main to npm start.',
    language: 'Language',
    zeroDeps: 'Zero dependencies',
    zeroDepsCaption: 'hand-rolled .env loader instead of dotenv',
    chooseFolder: 'Choose folder…',
    exported: (n: number) => (n === 1 ? 'Exported 1 file' : `Exported ${n} files`),
    revealInFinder: 'Reveal in Finder',
    openIn: (app: string) => `Open in ${app}`,
    noWorkspace: 'No workspace open',
    warnings: {
      sourceRequestMissing: (step: string) =>
        `"${step}" skipped: its source request no longer exists.`,
      noCaptureName: (step: string) => `"${step}" skipped: it has no capture name.`,
      noVariableName: (step: string) => `"${step}" skipped: it has no variable name.`,
      routineMissing: (step: string) => `"${step}" skipped: its routine no longer exists.`,
      circularReference: (step: string) => `"${step}" skipped: circular routine reference.`,
      noSourceHere: (name: string, ref: string) =>
        `"${name}": {{${ref}}} has no source here and stays literal.`,
      unresolved: (ref: string) => `{{${ref}}} can't be resolved here and stays literal.`,
    },
  },
  gating: {
    analyzing: 'Analyzing…',
    typesInferred: 'Types inferred from run data',
    missingSteps: (n: number) =>
      n === 1
        ? '1 step without run data exports as unknown'
        : `${n} steps without run data export as unknown`,
    runMissingSteps: 'Run missing steps',
    sendRequestOnce: 'Send the request once to infer types.',
  },
  env: {
    includeSecrets: 'Include secret values in .env',
    includeSecretsCaption: 'writes real values from the keychain',
    confirmTitle: 'Write real secret values?',
    confirmMessage: (vault: string, variant: string) =>
      `The exported .env will hold plaintext secrets from ${vault} · ${variant}.`,
    confirmLabel: 'Include secrets',
    vaultFallback: 'the vault',
  },
};
