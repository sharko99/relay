/** Routines: canvas, inspector, step kinds, conditions, run, settings,
 *  find & replace, response viewer, run prompts, extraction, ⌘-click peek. */
import type { Messages } from '../messages';

export const routines: Messages['routines'] = {
  closeEsc: 'Schließen  esc',
  copiedRef: (ref: string) => `${ref} kopiert`,
  copyRefTitle: (path: string) => `{{${path}}} kopieren`,

  /** Step-kind display names (kind ids stay data; these are the labels). */
  steps: {
    request: 'Anfrage',
    subroutine: 'Routine',
    extract: 'Extrahieren',
    delay: 'Warten',
    select: 'Auswählen',
    prompt: 'Fragen',
    condition: 'Wenn',
    assert: 'Assertion',
  },

  canvas: {
    routineTag: 'Routine',
    saving: 'Wird gesichert…',
    saved: 'Gesichert',
    run: 'Ausführen',
    stop: 'Stoppen',
    runRoutine: 'Routine ausführen',
    stopRunTitle: 'Ausführung stoppen (esc)',
    findReplace: 'Suchen und Ersetzen',
    pasteStep: 'Schritt einsetzen',
    pasteRequest: 'Anfrage einsetzen',
    addStep: 'Schritt hinzufügen',
    insertStep: 'Schritt einfügen',
    addRequest: 'Anfrage hinzufügen',
    reference: 'Referenz',
    referenceHint: 'bleibt mit dem Original synchron',
    copySnapshotHint: 'eigenständige Kopie',
    runThisStep: 'Diesen Schritt ausführen',
    runToHere: 'Bis hierher ausführen',
    viewLastResponse: 'Letzte Antwort anzeigen',
    freezeResponse: 'Antwort einfrieren',
    unfreezeResponse: 'Antwort freigeben',
    openFullEditor: 'Vollständigen Editor öffnen',
    extractToSidebar: 'In die Seitenleiste extrahieren',
    move: 'Verschieben',
    before: 'Davor',
    after: 'Danach',
    copyStep: 'Schritt kopieren',
    pasteAfter: 'Danach einsetzen',
    deleteStep: 'Schritt löschen',
    missing: 'Fehlt',
    invalidReference: 'Ungültige Referenz',
    sourceDeleted: 'Quelle gelöscht; diesen Schritt entfernen',
    frozenBadge: 'Eingefroren, liefert die letzte Antwort',
    /** Shown pulsating in place of the name while the model thinks. */
    namingVerbs: [
      'Benennung',
      'Überlegung',
      'Grübelei',
      'Träumerei',
      'Gärung',
      'Beschwörung',
      'Wahrsagung',
      'Taufe',
      'Perkolation',
      'Improvisation',
    ],
  },

  /** Node-footer summaries of a step's content. */
  meta: {
    noUrl: 'noch keine URL',
    noCaptures: 'noch keine Erfassungen',
    noCondition: 'noch keine Bedingung',
    rules: (n: number, combinator: string) => `${n} Regeln · ${combinator}`,
    pickFrom: (source: string) => `Auswahl aus ${source}`,
    askOperator: 'fragt den Anwender',
    noSource: 'noch keine Quelle',
    noVariable: 'noch keine Variable',
    runsThisRoutine: 'führt diese Routine aus',
  },

  /** Node-footer last-run summaries and the hover tooltip. */
  result: {
    failed: 'fehlgeschlagen',
    skipped: (detail: string) => `übersprungen: ${detail}`,
    passed: 'bestanden',
    noVars: 'keine Variablen',
    waited: (ms: number) => `${ms} ms gewartet`,
    thenBranch: 'Dann',
    elseBranch: 'Sonst',
    justNow: 'gerade eben',
    secondsAgo: (n: number) => `vor ${n} Sek.`,
    minutesAgo: (n: number) => `vor ${n} Min.`,
    hoursAgo: (n: number) => `vor ${n} Std.`,
    daysAgo: (n: number) => `vor ${n} Tg.`,
    lastRun: (when: string) => `Letzte Ausführung: ${when}`,
    failedDetail: (detail: string | null) =>
      detail ? `Fehlgeschlagen: ${detail}` : 'Fehlgeschlagen',
    skippedDetail: (detail: string | null) => (detail ? `Übersprungen: ${detail}` : 'Übersprungen'),
    branchTaken: (thenBranch: boolean) => `→ ${thenBranch ? 'Dann' : 'Sonst'}-Zweig`,
    assertPassed: 'Bestanden',
    assertFailed: 'Fehlgeschlagen',
    varsCaptured: (n: number) => `${n} Variable${n === 1 ? '' : 'n'} erfasst`,
  },

  /** Progress strip and the missing-run-data confirmation. */
  run: {
    queued: 'Ausstehend',
    running: 'Läuft…',
    succeeded: 'Erfolgreich',
    failed: 'Fehlgeschlagen',
    skipped: 'Übersprungen',
    stepFallback: 'Schritt',
    missingDataTitle: 'Fehlende Ausführungsdaten',
    missingDataBody:
      'liest Daten aus Schritten, die noch nicht ausgeführt wurden. Sie werden zuerst ausgeführt, in dieser Reihenfolge:',
    runNSteps: (n: number) => `${n} Schritte ausführen`,
  },

  /** The inputs node, overlay, and declared-inputs editor. */
  inputs: {
    title: 'Eingaben',
    count: (n: number) => `${n} Eingabe${n === 1 ? '' : 'n'}`,
    none: 'Keine Eingaben',
    declare: '{{inputs.…}} deklarieren',
    editTitle: 'Routinen-Eingaben bearbeiten',
    overlayTitle: 'Routinen-Eingaben',
    description:
      'Deklarierte Werte, die diese Routine entgegennimmt. Als {{inputs.name}} referenzieren.',
    namePlaceholder: 'name',
    defaultPlaceholder: 'Standardwert',
    remove: 'Eingabe entfernen',
    add: '+ Eingabe hinzufügen',
  },

  inspector: {
    title: (kind: string) => `Schritt: ${kind}`,
    linkedTo: 'Verknüpft mit',
    followsOriginal: 'Name, Methode, URL und Body folgen der Originalanfrage.',
    detachAsCopy: 'Als Kopie lösen',
    runs: 'Führt aus:',
    exposesAs: 'Führt die Routine aus und stellt ihre Variablen und finale Antwort bereit als',
    missingRef: (isRoutine: boolean) =>
      `Die referenzierte ${isRoutine ? 'Routine' : 'Anfrage'} existiert nicht mehr.`,
    skippedWhenRun: 'Dieser Schritt wird bei der Ausführung der Routine übersprungen.',
    copyReference: 'Referenz kopieren',
    bindInputsHint:
      'Jede Eingabe an einen Wert oder eine {{Referenz}} binden; leere Felder nutzen den Standard der Routine.',
    noDeclaredInputs: 'Die referenzierte Routine deklariert keine Eingaben.',
    defaultHint: (value: string) => `Standard: ${value}`,
    valueOrRef: 'Wert oder {{ref}}',
    method: 'Methode',
    url: 'URL',
    urlPlaceholder: 'https://… oder curl-Befehl einsetzen',
    waitMs: 'Wartezeit (ms)',
    captures: 'Erfassungen',
    addCapture: '+ Erfassung hinzufügen',
    sourceList: 'Quellliste',
    itemLabel: 'Element-Beschriftung',
    storePickAs: 'Auswahl speichern als',
    pickedPlaceholder: 'auswahl',
    question: 'Frage',
    questionPlaceholder: 'Welches Element?',
    storeAs: 'Speichern als',
    answerPlaceholder: 'antwort',
    defaultLabel: 'Standard',
    optionalPlaceholder: 'optional',
    lastRun: 'Letzte Ausführung',
    exploreResponse: 'Vollständige Antwort erkunden',
    state: (state: string) => {
      const states: Record<string, string> = {
        succeeded: 'erfolgreich',
        failed: 'fehlgeschlagen',
        skipped: 'übersprungen',
        running: 'läuft',
      };
      return states[state] ?? state;
    },
    tookBranch: 'Genommener Zweig:',
    tookBranchSuffix: '',
    clickToCopy: 'Wert anklicken, um ihn als Referenz zu kopieren.',
    showFullValue: 'Vollständigen Wert anzeigen',
    hideFullValue: 'Vollständigen Wert ausblenden',
    copyRawValue: 'Rohwert kopieren',
    binaryResponse: 'binäre Antwort',
  },

  conditions: {
    passWhen: 'Besteht, wenn',
    combinatorHints: {
      and: 'alle Regeln bestehen müssen',
      or: 'mindestens eine Regel besteht',
      xor: 'genau eine Regel besteht',
    },
    /** Operator display labels (operator tokens stay data). */
    ops: {
      eq: '==',
      ne: '!=',
      gt: '>',
      gte: '>=',
      lt: '<',
      lte: '<=',
      contains: 'enthält',
      exists: 'existiert',
      notExists: 'existiert nicht',
    },
    noValueNeeded: 'kein Wert erforderlich',
    noRules: 'Noch keine Regeln. Der Dann-Zweig wird immer ausgeführt.',
    addRule: '+ Regel hinzufügen',
    removeRule: 'Regel entfernen',
    leftPlaceholder: 'z. B. login.status',
    rightPlaceholder: 'Wert oder Literal',
    legacyPathHint:
      'veralteter Pfad: liest den Body der vorherigen Anfrage; slug.body.… bevorzugen',
    runOnceHint: 'Den Ablauf einmal ausführen, um echte Antwortfelder vorzuschlagen',
    valueKind: { path: 'Pfad', number: 'Zahl', text: 'Text', const: 'const' },
  },

  settings: {
    title: 'Routinen-Einstellungen',
    delayBetween: 'Verzögerung zwischen Anfragen',
    delayHint: 'Vor jeder Anfrage nach der ersten. 0 deaktiviert.',
    maxDuration: 'Maximale Ausführungsdauer',
    maxDurationHint: 'Hartes Limit für die gesamte Ausführung. 0 = unbegrenzt.',
    onFailure: 'Bei fehlgeschlagenem Schritt',
    continueHint: 'Die Ausführung läuft weiter; der Bericht markiert Fehler trotzdem.',
    stopHint: 'Die Ausführung stoppt beim ersten fehlgeschlagenen Schritt.',
    stopRun: 'Ausführung stoppen',
    continue: 'Fortfahren',
    retry: 'Fehlgeschlagene Sendevorgänge wiederholen',
    retryHint:
      'Nur Netzwerkfehler. HTTP-Statuscodes sind Antworten; mit einem Wenn darauf verzweigen.',
    retryOff: 'aus',
    waiting: 'wartet',
    betweenAttempts: 'zwischen Versuchen',
    inputsHint: (name: string) => `Überall in der Routine als {{inputs.${name}}} referenzieren.`,
    defaultHeaders: 'Standard-Header',
    defaultHeadersHint:
      'In jeden Anfrageschritt injiziert; ein gleichnamiger Header des Schritts hat Vorrang.',
    headerPlaceholder: 'Header',
  },

  findReplace: {
    findPlaceholder: 'In Routine suchen…',
    matchCase: 'Groß-/Kleinschreibung beachten',
    matches: (n: number) => `${n} Treffer`,
    tabToUse: (ref: string) => `⇥ übernimmt ${ref}`,
    replacePlaceholder: 'Ersetzen durch…',
    replaceSelected: 'Auswahl ersetzen (⌘↵)',
    replace: 'Ersetzen',
    replaceN: (n: number) => `${n} ersetzen`,
    emptyHint:
      'Durchsucht Schrittnamen, URLs, Header, Bodys, Regeln und Einstellungen. Verknüpfte Schritte durchsuchen ihre Anfrage in der Seitenleiste.',
    noMatches: 'Keine Treffer',
    stepFallback: 'Schritt',
    requestFallback: 'Anfrage',
    sidebarPill: 'Seitenleiste',
    includeInReplace: 'In Ersetzung einbeziehen',
    selectOnCanvas: 'Auf der Arbeitsfläche auswählen',
    status: (replaced: number, stale: number) =>
      `${replaced} ersetzt${
        stale
          ? ` · ${stale} Feld${stale === 1 ? '' : 'er'} auf der Festplatte geändert; erneut suchen`
          : ''
      }`,
  },

  viewer: {
    tabBody: 'Body',
    tabHeaders: 'Header',
    filterPlaceholder: 'Schlüssel und Werte filtern…',
    expandAll: 'Alle ausklappen',
    collapse: 'Einklappen',
    raw: 'Roh',
    noMatch: (query: string) => `Keine Treffer für „${query}“.`,
    emptyBody: 'Leerer Antwort-Body.',
    binaryBody: 'Binärer Antwort-Body.',
    clickToCopy: 'Wert oder Header anklicken, um ihn als Referenz zu kopieren.',
  },

  tree: {
    more: (n: number) => `… ${n} weitere`,
  },

  /** Overlays raised by paused select/prompt steps. */
  prompts: {
    pickOne: 'Zum Fortfahren eine Option wählen',
    enterValue: 'Wert eingeben',
    empty: '(leer)',
    toConfirm: 'zum Bestätigen',
    toCancelRun: 'zum Abbrechen der Ausführung',
  },

  /** Full-width step request editor. */
  editor: {
    refsHint: '{{…}}-Referenzen werden zur Laufzeit aufgelöst',
    urlPlaceholder: 'https://… oder {{baseUrl}}/… oder curl-Befehl einsetzen',
  },

  /** ⌘-click reference peek notes. */
  peek: {
    noRequestRun: 'Noch keine Anfrage ausgeführt',
    fromLastRun: 'aus der letzten Ausführung',
    extractedLastRun: 'in der letzten Ausführung extrahiert',
    inputDefaults: 'Eingabe-Standardwerte',
    inputDefault: 'Eingabe-Standardwert',
    vault: 'Tresor',
    vaultVariant: (variant: string) => `Tresor · ${variant}`,
    hasntRun: (name: string) => `„${name}“ wurde noch nicht ausgeführt`,
  },

  /** Extract-to-sidebar unresolved-references warning. */
  extract: {
    title: 'Nicht aufgelöste Referenzen',
    bodyBefore: 'Diese Referenzen in',
    bodyAfter:
      'haben keine Ausführungsdaten; sie werden als reiner Text extrahiert. Für die aktuellen Werte zuerst die Knoten ausführen:',
    dontShowAgain: 'Nicht mehr anzeigen',
    extractAsText: 'Als Text extrahieren',
  },
};
