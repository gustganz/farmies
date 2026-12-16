# Farmies entwickeln

## Aufbau

- `hook/farmies-hook.sh` läuft als Claude-Code-Hook (WSL/macOS) und schreibt pro Session eine
  Statusdatei nach `~/.farmies/sessions/` (unter WSL ins Windows-Home). Für die Wiese im Hover-Panel
  speichert er kurze Auszüge (letzter Prompt, letzter Tool-Aufruf, letzte Antwort, je max. 300 Zeichen);
  nichts davon verlässt den Rechner.
- `hook/farmies-hook.ps1` macht dasselbe für Claude Code direkt unter Windows (in PowerShell, cmd,
  Windows Terminal oder einem Editor gestartet, ohne WSL). Die App trägt ihn zusätzlich in
  `%USERPROFILE%\.claude\settings.json` ein. Der Befehl dort muss in Git Bash und in PowerShell laufen
  (Claude nimmt PowerShell, wenn Git Bash fehlt), deshalb ohne `|| true`; das Skript endet selbst
  immer mit 0. Ein Klick auf so eine Session hängt sich an Claudes Konsole (`src/focus-console.ps1`):
  klassisches Konsolenfenster direkt, in Windows Terminal setzt es kurz den Konsolentitel als Marker
  und sucht den Tab per UI Automation. Beendete Sessions findet `src/alive.js` per `Get-Process`
  (PID + Startzeit). Getestet wird das echt auf Windows in CI (`test/hook-ps.test.js`).
- `src/` ist die Electron-App: liest die Statusdateien und zeigt das Tier in einem kleinen transparenten,
  immer obenliegenden Fenster, das mit ihm über die Bildschirme wandert.
- `src/animals.js` erzeugt alle Posen aus den Lauf-Animationen der Vorlage; `src/bubbles.js` die
  Sprechblasen und ihren Bogen; `src/meadow.js` die Wiese, die jeden Monat anders aussieht.
- `src/pixoo.js` zeichnet die 16×16-Köpfe für den Divoom Pixoo und spricht sein Protokoll;
  `src/pixoo-device.js` hält die Bluetooth-Verbindung (Windows über `src/pixoo.ps1` und den COM-Port des
  gekoppelten Pixoo, macOS über `/dev/cu.*Pixoo*`).
- Klick auf eine Blase holt die Session nach vorne: Windows Terminal (richtiger Tab), Windows-Konsole
  (PowerShell/cmd ohne WSL), Cursor, VS Code,
  Windsurf (Begleit-Erweiterung in `extension/`, wird automatisch installiert), JetBrains (Fenster),
  macOS (Terminal.app und iTerm über das TTY, sonst die App). Editor-Fenster werden über die
  Shell-PIDs ihrer Terminals gefunden, die die Erweiterung meldet, nicht über den Ordner der Session:
  Claude kann in einem anderen Ordner laufen als dem Workspace des Fensters. Findet ein Klick das
  Fenster nicht, öffnet Farmies kein neues, sondern zeigt einen Hinweis (alte Erweiterung: Fenster neu
  laden) oder einen Fehler mit vorausgefülltem GitHub-Issue (`src/problems.js`). Die Erweiterung wird
  beim Start und alle 5 Minuten geprüft; scheitert die Installation zweimal, kommt ebenfalls ein Fehler
  mit Issue-Link. In WSL installiert `hook/install-extension.sh` (über die CLI des Editor-Servers);
  meldet der Server „Please restart … before reinstalling“ (er führt noch eine alte Kopie, die er nicht
  entfernen kann), löscht das Skript alle Spuren der Erweiterung (Ordner, `extensions.json`, `.obsolete`)
  und versucht es einmal neu.
- Eine Blase gilt als gesehen, wenn der User im Tab/Terminal der Session bleibt (`src/seen-by-focus.js`):
  5 s, auch wenn der Fokus schon vor der Blase dort war. Windows
  Terminal: `wt-watch.ps1` meldet den ausgewählten Tab des Vordergrundfensters; VS Code-Familie: die
  Erweiterung schreibt `~/.farmies/editor-focus/<pid>.json` (Shell-PID des aktiven Terminals, alle
  Terminal-Shells, Workspace-Name und -Ordner).
  Gilt nur für Fertig und Fehler: Frage und Freigabe (`question`/`attention`) sind offene Dialoge in
  Claude und bleiben, bis sich das Transkript danach ändert (beantwortet oder abgebrochen); auch ein
  Klick auf die Blase räumt sie nicht weg, nur „Alle als gesehen markieren“ (`UNTIL_ANSWERED` in
  `src/sessions.js`).
- Sessions, die ohne SessionEnd-Hook enden (Tab hart geschlossen, WSL heruntergefahren, Neustart),
  hinterlassen ihre Statusdatei. Der Hook merkt sich PID und Startzeit des Claude-Prozesses
  (`cpid`/`cstart`); die App fragt alle 30 s per `ps` (unter Windows über `wsl.exe`, eine nicht
  laufende Distro wird dafür nicht gestartet) nach und löscht die Dateien verschwundener Sessions
  (`src/alive.js`). Ältere Statusdateien ohne `cpid`: die ersten beiden Vorfahren-PIDs.
  Startzeit unter Linux/WSL: Clock-Ticks seit dem Boot aus `/proc/<pid>/stat`, nicht `ps lstart`.
  `lstart` wird aus der Uhrzeit zurückgerechnet und verschiebt sich, wenn WSL nach dem Standby die
  Uhr stellt; in v0.1.23 galten dadurch laufende Sessions als beendet. macOS: `lstart`.
- Updates: die App schaut kurz nach dem Start und dann stündlich nach einem neuen GitHub-Release
  (`src/updater.js`). Autostart: Windows `HKCU\Software\Microsoft\Windows\CurrentVersion\Run`
  (`com.gustganz.farmies`), macOS `~/Library/LaunchAgents/com.gustganz.farmies.plist`.

## Zustände einer Session

Der Hook schreibt das letzte Ereignis, `src/sessions.js` macht daraus den Zustand:

| Ereignis (Hook) | Zustand | Endet durch |
| --- | --- | --- |
| `UserPromptSubmit`, `PostToolUse` | arbeitet | nächstes Ereignis; Esc (kein Hook) erkennt die App am Eintrag `[Request interrupted by user…]` im Transcript; sonst nach 12 Min. ruhig (ein Shell-Befehl darf 10 Min. laufen) |
| `PreToolUse` (nur AskUserQuestion) | Frage | Transcript ändert sich (beantwortet oder abgebrochen) |
| `PermissionRequest`, `Notification` (Freigabe, Agent braucht Eingabe) | Freigabe | Transcript ändert sich |
| `Stop` | fertig | neue Nachricht im Transcript, gesehen (5 s im Tab) oder Klick |
| `StopFailure` | Fehler | wie fertig |
| `Stop` mit `background_tasks` → `Background` | arbeitet, nach 5 Min. „Schon fertig?“ | Claude wird von der fertigen Arbeit geweckt (`UserPromptSubmit` mit Task-Notification) |
| `SessionStart` | ruhig | |

Hintergrund-Aufgaben beim `Stop` (`background_tasks`, laut Claude Code nur laufende):
- Endet Claudes letzte Nachricht mit einer Frage, ist die Session fertig, egal was noch läuft.
- Nur Shells, die von selbst nie enden (Server, Watcher, `tail -f`): fertig, im Panel „Shell läuft“.
- Live-Updates eines Artefakts und Claude Codes eigene Aufgaben (Auto-Mode-Scan, Memory) zählen nicht.
- Subagents: Claude Code führt fertige Agents manchmal dauerhaft als laufend. Der Hook merkt sich ihre
  IDs (`agents`) und Claudes Antwort (`reply`); die App schaut auf ihre Transcripts
  (`<session>/subagents/…/agent-<id>.jsonl`; keine ID gefunden: alle Agent-Transcripts der Session).
  Seit 5 Min. unverändert: zählt nicht, bleibt nichts
  übrig, ist die Session fertig. Arbeitet einer, gibt es kein „Schon fertig?“.
- Tool-Aufrufe eines Subagents (Hook-Eingabe mit `agent_id`) beenden ein Warten auf den User nicht.

## Starten und testen

- **Windows (aus WSL)**: `sh scripts/run-windows.sh` kopiert die App nach `%LOCALAPPDATA%\farmies\app`,
  installiert Electron und startet sie. Erneut ausführen = Neustart mit neuem Code.
- **macOS**: `npm install && npm start`
- Hooks ohne App einrichten (optional): `sh scripts/install-hook.sh`
- Tests (ohne Windows/Mac/Display): `npm test`
- Vorschau ohne Display: `node scripts/preview-animals.js` (alle Posen),
  `node scripts/preview-bubbles.js <anzahl>` (Tiere mit Blasen), `node scripts/preview-pixoo.js`
  (Pixoo-Animationen)
- Bilder fürs README: `node scripts/readme-shots.js` (braucht Playwright mit Chromium und ffmpeg).
  Nur erfundene Session-Namen verwenden, keine echten Projekte.
- Debug: mit `FARMIES_DEBUG=1` schreibt die App Fensterbewegungen und den Hook-Status nach
  `<userData>/debug.log` und eine Aufnahme der Oberfläche nach `<userData>/capture.png`.

Bei jedem Push laufen auf GitHub (`.github/workflows/ci.yml`) die Tests und ein Starttest der gebauten
App auf macOS und Windows (`scripts/smoke.js`); ein Bildschirmfoto hängt am Lauf.

## Release

1. `version` in `package.json` erhöhen, committen
2. nach `main` pushen

Gibt es zur Version noch kein Release, legt `.github/workflows/release.yml` es samt Tag `v<version>` an,
lässt die Tests laufen und hängt `Farmies-<version>-portable.exe` und
`Farmies-<version>-mac-{arm64,x64}.zip` an. Installierte Apps finden es von selbst.

Pakete lokal bauen (`dist/`):

- **Windows**: `npm install && npm run dist:win`
- **macOS**: `npm install && npm run dist:mac` (ad-hoc-signiert)
- **macOS unsigniert** (Linux/WSL): `npm run dist:mac-unsigned` (braucht `npm run icon` und `zip`)

## Noch offen

Nicht von Hand getestet: macOS außer dem Starttest (Klick-Fokussieren, Autostart, Update) und das
Claude-Plugin in Cursor/VS Code (Blasen sollten kommen, ein Klick holt aber nur das Fenster).
