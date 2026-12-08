# Farbregeln – Erweiterung für den Trimble Connect 3D-Viewer

Die Erweiterung färbt Bauteile im 3D-Viewer anhand von Attributen aus der Property-Set-Bibliothek ein. Grundlage sind Property Sets, die über den Property Set Service vergeben werden.

- **Regelsätze** bestehen aus mehreren Regeln. Jede Regel hat eine Bedingung („Attribut vorhanden“, „Wert =“ oder „Wert enthält“) sowie eine Farbe und eine Transparenz. Die Reihenfolge der Regeln bestimmt die Priorität.
- **Fest eingebaute Regel „WPK-Status“:** Steht im Eigenschaftssatz `WPK` bei der Eigenschaft `Status` der Wert `i.O.`, wird das Bauteil **grün**; bei `n.i.O.` wird es **rot**.
- **Gemeinsamer Speicher:** Die Regelsätze liegen als JSON-Datei im Projekt. Damit gelten sie für alle Projektmitglieder und auf allen Geräten (PC und iPad).
- **Verknüpfung mit gespeicherten Ansichten:** Wird eine verknüpfte Ansicht geöffnet, wird ihr Regelsatz neu ausgewertet.
- **Automatische Aktualisierung:** Die Einfärbung zieht nach, wenn sich Attribute ändern oder Modelle geladen werden.
- **Mehrere Modelle** können gleichzeitig geladen sein. Die Farben werden gebündelt gesetzt, ein Viewer-Aufruf je Farbe.

## Voraussetzungen

- Node.js 20 oder neuer
- Zum Einbinden in Trimble Connect: die Rolle **Projektadministrator**

## Build und lokaler Test

```bash
npm install
npm run dev      # Dev-Server: https://localhost:5173 (selbstsigniertes Zertifikat)
npm run build    # statische Dateien in dist/
npm run preview  # dist/ lokal ausliefern: https://localhost:4173
```

**Demo-Modus:** Wird `https://localhost:5173` direkt im Browser geöffnet (also nicht in Trimble Connect), startet das Panel mit einem simulierten Viewer und Testdaten. Darin lassen sich die Oberfläche, die WPK-Regel, eigene Regelsätze, Ansichten, Ein/Aus und „Farben zurücksetzen“ ohne Connect ausprobieren. Mit „WPK-Status der Auswahl ändern“ simuliert man eine Attributänderung.

**Dev-Server in Connect testen (nur am PC):**
1. Einmal `https://localhost:5173` im Browser öffnen und das selbstsignierte Zertifikat akzeptieren.
2. In Connect als Manifest-URL `https://localhost:5173/manifest.json` eintragen (siehe „Einbindung“).

Auf dem iPad funktioniert das nicht. Dort muss eine gehostete Version verwendet werden.

## Ausgabe und Manifest

`npm run build` erzeugt in `dist/` eine rein statische Seite mit relativen Pfaden: `index.html`, `assets/*.js`, `assets/*.css`, `icon.svg` und `manifest.json`.

Ob Trimble Connect relative URLs in `manifest.json` akzeptiert, ist nicht dokumentiert. Sicherer ist es, beim Build die öffentliche Adresse mitzugeben. Dann enthält das Manifest absolute URLs:

```bash
PUBLIC_URL=https://firma.github.io/farbregeln/ npm run build
```

## Hosting-Varianten (beliebiges statisches HTTPS-Hosting)

| Variante | Kurz |
|---|---|
| **GitHub Pages** | Inhalt von `dist/` in einen Branch (z. B. `gh-pages`) oder per GitHub Action veröffentlichen. Adresse: `https://<org>.github.io/<repo>/`. Kostenlos. Bei privaten Repos ist ein bezahlter Plan nötig. |
| **Azure Static Web Apps** | App anlegen, App-Ordner `/`, Build-Befehl `npm run build`, Output `dist`. Passt gut, wenn die Firma ohnehin Azure/Entra nutzt. Der Free-Tarif reicht. |
| **Cloudflare Pages** | Repo verbinden, Build-Befehl `npm run build`, Ausgabeordner `dist`. Alternativ `npx wrangler pages deploy dist`. |
| Eigener Webserver | Inhalt von `dist/` per HTTPS ausliefern. `manifest.json` muss von `connect.trimble.com` abrufbar sein (CORS: `Access-Control-Allow-Origin: *`). |

Die Seite enthält keine Geheimnisse oder Schlüssel. Angemeldet wird ausschließlich über das Zugriffstoken, das die Erweiterung bei Trimble Connect anfordert.

## Einbindung in Trimble Connect

1. Trimble Connect for Browser öffnen und das Projekt wählen.
2. **Projekt-Einstellungen → Erweiterungen** öffnen. Dafür ist die Rolle Projektadministrator nötig.
3. **Erweiterung hinzufügen** wählen und die Manifest-URL eintragen, z. B. `https://firma.github.io/farbregeln/manifest.json`.
4. Die Erweiterung aktivieren und das Modell im 3D-Viewer öffnen. Das Panel „Farbregeln“ erscheint in der Seitenleiste.
5. Beim ersten Start fragt Connect, ob die Erweiterung auf die Daten zugreifen darf. Dem muss man zustimmen, sonst kann die Erweiterung keine Property Sets lesen.

## Bedienung

**Leiste oben**
- **Farbregel an/aus:** Schaltet die Einfärbung ein oder aus. Beim Ausschalten werden die Farben zurückgesetzt.
- **↻ Neu:** Wertet alles vollständig neu aus.
- **Farben zurücksetzen:** Setzt alle Farben im Viewer zurück und schaltet die Regel aus.

**Reiter „Regeln“**
- **Aktiver Regelsatz:** Die Auswahl gilt pro Gerät und Nutzer.
- **+ Neu / Kopieren / Bearbeiten:** Im Editor gibt man Name und Verhalten der übrigen Objekte an (unverändert, grau oder transparent). Die Regeln lassen sich mit ▲▼ sortieren. Die oberste zutreffende Regel bestimmt die Farbe.
- **Regel bearbeiten:** Bibliothek, Eigenschaftssatz und Eigenschaft werden aus den im Projekt gefundenen Definitionen gewählt, nicht frei getippt. Dazu kommen Bedingung, Wert, Farbe und Transparenz.
- **Vergleich:** Groß- und Kleinschreibung sowie Leerzeichen am Rand werden ignoriert.
- **Fester Regelsatz:** „WPK-Status (fest eingebaut)“ ist nicht änderbar. Zum Anpassen „Kopieren“ wählen.
- **Speichern:** Gespeicherte Regelsätze sind sofort für alle Projektmitglieder verfügbar.

**Reiter „Ansichten“**
- Eine gespeicherte Ansicht lässt sich mit einem Regelsatz verknüpfen. Öffnet man die Ansicht in Connect, wird der Regelsatz automatisch angewendet, sofern das Panel geladen ist.
- Ein Tipp auf einen Eintrag in der Liste lädt die Ansicht und wendet den Regelsatz an. Das ist zugleich der Fallback, falls das automatische Erkennen nicht greift.

**Reiter „Einstellungen“**
- **Automatische Prüfung alle … Sekunden:** Polling-Intervall. Standard ist 60, 0 schaltet es aus, das Minimum ist 10.
- **Bibliotheks-IDs:** optional, siehe „Bibliotheken“ unten.
- **Bibliotheken suchen:** startet die Suche erneut.
- **Diagnose:** Protokoll für die Fehlersuche.

## Wie die automatische Aktualisierung funktioniert

Für geänderte Property-Set-Attribute gibt es weder in der Workspace API noch im Property Set Service ein dokumentiertes Ereignis. Die Erweiterung nutzt deshalb drei Mechanismen:

1. **Polling:** In einstellbarem Intervall werden alle Instanzen der verwendeten Eigenschaftssätze geladen, 500 je Anfrage. Ein dokumentierter Filter „geändert seit“ existiert nicht. Die Erweiterung vergleicht die Versionsnummer je Objekt und färbt nur geänderte Objekte neu ein.
2. **Schnellpfad:** Nach einer Auswahländerung werden die ausgewählten Objekte (höchstens 200) gezielt abgefragt. Das passiert sofort und erneut nach 2, 8, 20 und 45 Sekunden. Weist man einem ausgewählten Objekt ein Attribut zu, zieht die Farbe so in wenigen Sekunden nach.
3. **Ereignisse:** Beim Laden oder Entladen von Modellen und Modellversionen (`viewer.onModelStateChanged`), beim Zurücksetzen des Viewers und beim Öffnen einer Ansicht (`view.onViewAction`) wird alles neu ausgewertet.

**Wichtig:** Das alles funktioniert nur, solange die Erweiterung im 3D-Viewer geladen ist. Eine Erweiterung läuft nicht im Hintergrund.

## Speicherort der Regelsätze

Die Datei `Farbregeln/farbregeln.json` liegt im Stammordner des Projekts und wird über die Core API v2.0 geschrieben. Den Ordner legt die Erweiterung beim ersten Speichern selbst an. Klappt das nicht, muss man ihn manuell anlegen.

- **Berechtigungen:** Wer Regelsätze speichern soll, braucht Schreibrechte auf den Ordner. Lesen genügt zum Anwenden.
- **Versionen:** Trimble Connect führt Dateiversionen. Ältere Stände lassen sich also wiederherstellen.
- **Gleichzeitiges Speichern:** Hat jemand anderes die Datei zwischenzeitlich geändert, wird nicht überschrieben. Die Erweiterung lädt neu und bittet darum, die Änderung zu wiederholen.
- **Fallback:** Eine Kopie liegt im Browser-Speicher. Sie wird nur angezeigt, wenn die Datei nicht lesbar ist.

## Bibliotheken

Eine dokumentierte Funktion, die die Property-Set-Bibliotheken eines Projekts auflistet, gibt es nicht. Die Erweiterung sucht sie deshalb über eine Stichprobe von Objekten der geladenen Modelle (`GET psets/{link}` je Objekt). Wird nichts gefunden, etwa weil noch kein Objekt ein Property Set hat, trägt man die Bibliotheks-ID unter „Einstellungen“ ein.

## Technische Grundlagen

| Zweck | Verwendet |
|---|---|
| Verbindung, Token | `trimble-connect-workspace-api` 0.3.40: `connect`, `extension.requestPermission("accesstoken")`, Ereignis `extension.accessToken` |
| Region | Core API `GET https://app.connect.trimble.com/tc/api/2.0/regions` → `tcApi`, `psetApi` passend zu `project.location` |
| Property Sets | `GET libs/{lib}`, `GET libs/{lib}/defs`, `GET libs/{lib}/defs/{def}/psets?top=500`, `GET psets/{link}`, `POST batch-get` (Pfade wie im offiziellen `trimble-connect-sdk`) |
| Objektzuordnung | Link `frn:entity:<IFC-GUID>` → `viewer.convertToObjectRuntimeIds` je geladenem Modell |
| Einfärben | `viewer.setObjectState(selector, { color: {r,g,b,a} })`, Alpha = Transparenz; `"reset"` zum Zurücksetzen |
| Ansichten | `view.getViews`, `view.selectView`, Ereignis `view.onViewAction` (Aktion `set`) |
| Datei | Core API `folders/{id}/items`, `POST folders`, `files/fs/initiate` → PUT → `files/fs/commit`, `files/fs/{id}/downloadurl` |

## Beim ersten Test in Connect prüfen

Diese Punkte sind in der öffentlichen Dokumentation nicht eindeutig beschrieben. Die Erweiterung behandelt sie defensiv, sie sollten aber einmal bestätigt werden. Die Ergebnisse zeigt der Reiter **Einstellungen → Diagnose**.

1. **Link-Format der Property Sets:** Erwartet wird `frn:entity:<GUID>`; beide Kodierungen werden unterstützt.
2. **Ansichten aus Connect:** Kommt `view.onViewAction` mit `set` auch, wenn die Ansicht über Connects eigene Ansichtsliste geöffnet wird?
3. **Neue Dateiversion beim Speichern:** Legt der Upload unter gleichem Namen eine neue Version an oder eine zweite Datei? Bei einer zweiten Datei verwendet die Erweiterung automatisch die neueste.
4. **Ordneranlage:** Funktioniert `POST folders`? Sonst den Ordner `Farbregeln` manuell anlegen.
5. **Schema der Definitionen:** Werden die Eigenschaften eines Eigenschaftssatzes in der Auswahl angezeigt?

## Projektstruktur

```
index.html            Einstiegsseite
vite.config.ts        Build, HTTPS-Dev-Server, Erzeugung manifest.json
public/icon.svg       Symbol
src/main.ts           Start, Verbindung, Ereignisse
src/connect.ts        Workspace API (Token, Viewer-Adapter)
src/rest.ts           Region, Property Set Service, Dateispeicher
src/catalog.ts        Bibliotheken und Definitionen
src/engine.ts         Regelauswertung, gebündelte Einfärbung, Polling, Schnellpfad
src/builtin.ts        Fest eingebaute WPK-Regel
src/app.ts            Panel-Oberfläche
src/demo.ts           Demo-Modus ohne Connect
```
