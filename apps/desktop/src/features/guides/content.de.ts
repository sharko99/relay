import type { GuideCatalogCopy } from './content';

/** German guide copy, keyed by guide id (structure lives in content.tsx).
 *  Full coverage is enforced by tests/localized.test.ts. */
export const GUIDE_COPY_DE: GuideCatalogCopy = {
  categories: {
    'getting-started': 'Erste Schritte',
    requests: 'Anfragen',
    routines: 'Routinen',
    data: 'Daten und Secrets',
    integrations: 'Integrationen',
    transfer: 'Import und Export',
    preferences: 'Einstellungen',
  },
  guides: {
    welcome: {
      title: 'Willkommen bei Relay',
      summary: 'Was Relay ist und wie es aufgebaut ist.',
      pages: [
        {
          title: 'Ein API-Client für die Tastatur',
          body: 'Relay sendet HTTP-Anfragen, verkettet sie zu Routinen und speichert alles als einfache Dateien, die dir gehören.\n\nDein Arbeitsbereich ist ein Ordner voller YAML auf der Festplatte. Bearbeite ihn hier, in deinem Editor oder in git. Nichts ist in einer Datenbank eingesperrt.',
        },
        {
          title: 'Finde dich zurecht',
          body: 'Die Seitenleiste links enthält Anfragen, Ordner und Routinen. Der Hauptbereich bearbeitet die aktuelle Auswahl.',
          points: [
            'Drücke ⌘K für die Befehlspalette',
            'Drücke ⌘, für die Einstellungen',
            'Ein Rechtsklick auf ein Objekt zeigt seine Aktionen',
          ],
        },
        {
          title: 'Sende deine erste Anfrage',
          body: 'Erstelle eine Anfrage, gib eine URL ein und drücke ⌘Enter. Die Antwort öffnet sich daneben mit Status, Laufzeit, Headern und formatiertem Body.',
        },
      ],
    },
    'command-palette': {
      title: 'Die Befehlspalette',
      summary: 'Führe jeden Befehl aus, ohne die Tastatur zu verlassen.',
      pages: [
        {
          title: 'Ein Kurzbefehl für alles',
          body: 'Drücke ⌘K, um die Palette zu öffnen, und tippe, um jeden Befehl, jede Anfrage und jede Routine nach Namen zu filtern.\n\nMit der Palette lernst du auch die Kurzbefehle: Jeder Befehl zeigt seine Taste gleich daneben.',
        },
      ],
    },
    workspace: {
      title: 'Dein Arbeitsbereich',
      summary: 'Dateien auf der Festplatte, portabel und git-freundlich.',
      pages: [
        {
          title: 'Einfache Dateien, die dir gehören',
          body: 'Jede Anfrage, jeder Ordner und jede Routine ist eine Datei unterhalb deines Arbeitsbereichs. Dateinamen folgen dem, was du eingibst, sodass der Baum dem Ordner entspricht.',
        },
        {
          title: 'Bearbeite, wo du willst',
          body: 'Öffne den Arbeitsbereich in deinem Editor oder committe ihn in git. Relay bemerkt externe Änderungen und bleibt synchron.',
          points: [
            'Zeige jedes Objekt über sein Kontextmenü im Finder',
            'Lade über das Menü „Ablage“ neu von der Festplatte',
            'Gelöschtes landet im Papierkorb des Systems und bleibt wiederherstellbar',
          ],
        },
      ],
    },
    'sending-requests': {
      title: 'Eine Anfrage senden',
      summary: 'Methode, URL, senden.',
      pages: [
        {
          title: 'Baue die Anfrage',
          body: 'Wähle eine Methode, gib die URL ein und sende mit ⌘Enter. Füge einen kompletten curl-Befehl in die URL ein und Relay zerlegt ihn in Methode, Header und Body.',
          points: ['Tippe „GET https://…“ und die Methode stellt sich selbst ein'],
        },
        {
          title: 'Lies die Antwort',
          body: 'Status, Zeit und Größe stehen über dem Body. Der Body ist formatiert und durchsuchbar, Header und Cookies haben eigene Tabs.',
        },
      ],
    },
    'params-headers-body': {
      title: 'Header, Query und Body',
      summary: 'Forme die Anfrage mit Schlüssel/Wert-Editoren.',
      pages: [
        {
          title: 'Schlüssel/Wert-Editoren',
          body: 'Query-Parameter und Header sind einfache Zeilen, die du deaktivieren kannst, ohne sie zu löschen. URL und Query-Editor bleiben beim Tippen synchron.',
        },
        {
          title: 'Der Body der Anfrage',
          body: 'Wähle JSON, Formular oder Rohtext. Der Editor hebt den Body hervor und markiert Syntaxfehler beim Schreiben.',
        },
      ],
    },
    authentication: {
      title: 'Authentifizierung',
      summary: 'Bearer, Basic und API-Key.',
      pages: [
        {
          title: 'Auth einmal festlegen',
          body: 'Füge im Bereich „Auth“ ein Bearer-Token, Basic-Zugangsdaten oder einen API-Key hinzu. Referenziere ein Secret aus dem Tresor, damit der Wert nie in der Anfragedatei liegt.',
        },
      ],
    },
    references: {
      title: 'Die {{reference}}-Grammatik',
      summary: 'Verwende Werte über Anfragen und Schritte hinweg wieder.',
      pages: [
        {
          title: 'Eine Grammatik, überall',
          body: 'Setze einen Pfad in doppelte geschweifte Klammern, um beim Senden einen Wert einzusetzen, zum Beispiel {{base_url}} oder {{login.json.token}}.\n\nReferenzen funktionieren in URLs, Headern, Bodys und Auth.',
        },
        {
          title: 'Woher die Werte kommen',
          body: 'Eine Referenz löst sich gegen den bisherigen Lauf, extrahierte Variablen, deklarierte Eingaben und deine Tresore auf.',
          points: [
            'Ausgabe eines Schritts: {{login.json.token}}',
            'Extrahierte Variable: {{userId}}',
            'Secret aus dem Tresor: {{vault.stripe_key}}',
            'Klicke mit ⌘ auf eine Referenz, um zu sehen, wozu sie sich auflöst',
          ],
        },
      ],
    },
    responses: {
      title: 'Antworten lesen',
      summary: 'Prüfe Status, Body, Header und Cookies.',
      pages: [
        {
          title: 'Alles zur Antwort',
          body: 'Der Antwortbereich zeigt Status und Laufzeit, einen formatierten, durchsuchbaren Body sowie die Header und Cookies der Antwort.',
          points: [
            'Klicke auf einen Wert, um ihn zu kopieren',
            'Durchsuche den Body mit der Suchleiste',
          ],
        },
      ],
    },
    cookies: {
      title: 'Cookies',
      summary: 'Prüfe die Cookies der Sitzung.',
      pages: [
        {
          title: 'Der Sitzungsspeicher',
          body: 'Antworten, die Cookies setzen, füllen einen Sitzungsspeicher, gruppiert nach Domain. Er lebt im Arbeitsspeicher und leert sich beim Beenden.\n\nÖffne ihn über das Menü „Werkzeuge“, um ein Cookie zu prüfen oder zu entfernen.',
        },
      ],
    },
    'routines-intro': {
      title: 'Was Routinen sind',
      summary: 'Verkette Anfragen zu einem wiederholbaren Ablauf.',
      pages: [
        {
          title: 'Anfragen, der Reihe nach',
          body: 'Eine Routine führt eine Folge von Schritten auf einer Arbeitsfläche aus: Anfragen senden, Werte weiterreichen, an Bedingungen verzweigen und bei Bedarf für Eingaben anhalten.',
        },
        {
          title: 'Baue auf der Arbeitsfläche',
          body: 'Füge Schritte hinzu, verbinde sie und drücke „Ausführen“. Eine Fortschrittsleiste zeigt jeden Schritt live, und einen Lauf stoppst du jederzeit mit Escape.',
        },
      ],
    },
    'routine-steps': {
      title: 'Schritte und Abhängigkeiten',
      summary: 'Reiche Werte von einem Schritt zum nächsten weiter.',
      pages: [
        {
          title: 'Extrahieren und wiederverwenden',
          body: 'Ein Schritt kann einen Wert aus seiner Antwort in eine Variable extrahieren, ein späterer Schritt referenziert sie mit {{name}}. Relay verfolgt, welche Schritte voneinander abhängen.',
          points: ['Fehlende Abhängigkeiten werden vor dem Ausführen markiert'],
        },
      ],
    },
    'routine-conditions': {
      title: 'Bedingungen und interaktive Schritte',
      summary: 'Verzweige nach Ergebnissen und halte für Eingaben an.',
      pages: [
        {
          title: 'Entscheide unterwegs',
          body: 'Ein Bedingungsschritt lenkt den Lauf anhand eines Werts aus einer früheren Antwort. Ein Auswahl- oder Frageschritt hält an und erfasst eine einzelne Auswahl oder Eingabe, bevor es weitergeht.',
        },
      ],
    },
    'running-routines': {
      title: 'Eine Routine ausführen',
      summary: 'Ausführen, zusehen und einzelne Schritte erneut ausführen.',
      pages: [
        {
          title: 'Ausführen und zusehen',
          body: 'Drücke „Ausführen“, um die ganze Routine laufen zu lassen, oder führe einen einzelnen Schritt isoliert aus. Die Fortschrittsleiste zeigt jedes Ergebnis, und Escape stoppt den Lauf.',
        },
      ],
    },
    vaults: {
      title: 'Umgebungen und Tresore',
      summary: 'Wechsle Werte je Umgebung.',
      pages: [
        {
          title: 'Benannte Wertegruppen',
          body: 'Ein Tresor ist eine benannte Gruppe von Schlüsseln wie base_url oder api_key. Referenziere sie überall mit {{key}} und wechsle den Tresor, um dieselben Anfragen auf Dev, Staging oder Produktion zu richten.',
        },
        {
          title: 'Klartext oder Secret',
          body: 'Ein Wert ist standardmäßig Klartext. Mache ihn zum Secret und er wandert in den Schlüsselbund des Systems, raus aus den Dateien des Arbeitsbereichs.',
        },
      ],
    },
    secrets: {
      title: 'Secrets und der Schlüsselbund',
      summary: 'Wie Relay Secrets aus Dateien heraushält.',
      pages: [
        {
          title: 'Secrets bleiben im Schlüsselbund',
          body: 'Ein Secret berührt das YAML des Arbeitsbereichs nie. Es löst sich beim Senden auf, erscheint in Berichten als Punkte und zeigt sich beim Blick auf eine Referenz als „Secret“.',
          points: ['Blende einen einzelnen Wert bei Bedarf über seine Referenzkarte ein'],
        },
      ],
    },
    'webhook-listener': {
      title: 'Webhook-Listener',
      summary: 'Fange echte Webhooks mit einer generierten URL.',
      pages: [
        {
          title: 'Eine öffentliche URL für deinen Arbeitsbereich',
          body: 'Relay erzeugt eine Kanal-URL, die du an jeden Dienst geben kannst. Starte den Listener und jede empfangene Anfrage landet im Eingang.',
        },
        {
          title: 'Prüfen und wiederverwenden',
          body: 'Wähle eine erfasste Anfrage, um Methode, Header und Body zu sehen. Sichere sie als Anfrage, um sie erneut zu senden oder darauf aufzubauen.',
          points: [
            'Erzeuge die URL neu, falls sie durchsickert',
            'Der Eingang bleibt mit dem Arbeitsbereich erhalten',
          ],
        },
      ],
    },
    mcp: {
      title: 'MCP-Server',
      summary: 'Öffne deinen Arbeitsbereich für KI-Agenten.',
      pages: [
        {
          title: 'Deine Anfragen als Tools',
          body: 'Relay betreibt einen Model-Context-Protocol-Server, damit ein KI-Agent die Anfragen deines Arbeitsbereichs als Tools auflisten und senden kann, mit deinen Tresoren und deiner Umgebung.',
        },
        {
          title: 'Server verwalten',
          body: 'Füge Server im MCP-Manager hinzu und konfiguriere sie dort. Jeder sieht nur, was du freigibst, nicht mehr.',
        },
      ],
    },
    importing: {
      title: 'Collections importieren',
      summary: 'Übernimm Postman, OpenAPI oder Bruno.',
      pages: [
        {
          title: 'Starte mit dem, was du hast',
          body: 'Importiere eine Postman-Collection, eine OpenAPI-Spezifikation oder eine Bruno-Collection über das Menü „Ablage“. Relay wandelt sie in Anfragen und Ordner im Arbeitsbereich um.',
        },
      ],
    },
    exporting: {
      title: 'Exportieren',
      summary: 'Übergib als Code, Postman oder .env.',
      pages: [
        {
          title: 'Nimm es mit',
          body: 'Exportiere eine Anfrage oder Routine als Code in deiner Sprache, als Postman-Collection oder einen Tresor als .env-Datei. Du findest alles im Menü „Ablage“.',
        },
      ],
    },
    network: {
      title: 'Netzwerk',
      summary: 'Proxy, DNS, Client-Zertifikate und vertrauenswürdige CAs.',
      pages: [
        {
          title: 'Erreiche APIs hinter allem',
          body: 'Der Tab „Netzwerk“ konfiguriert einen HTTP-Proxy, einen eigenen DNS-Server, Client-Zertifikate für Mutual TLS und zusätzliche vertrauenswürdige CA-Zertifikate. Diese Einstellungen gelten nur für diesen Rechner und sind nicht Teil des geteilten Arbeitsbereichs.',
        },
      ],
    },
    'shortcuts-theme': {
      title: 'Kurzbefehle und Design',
      summary: 'Lerne die Tasten und wähle einen Look.',
      pages: [
        {
          title: 'Stelle die Grundlagen ein',
          body: 'Der Tab „Kurzbefehle“ listet jede Taste auf. Der Tab „Allgemein“ wechselt zwischen Hell und Dunkel. Die Befehlspalette bringt dir die Kurzbefehle beim Arbeiten bei.',
        },
      ],
    },
  },
};
