const { app, BrowserWindow, Menu, Tray, dialog, ipcMain, nativeImage, net, screen, shell } = require('electron');
const fs = require('fs');
const path = require('path');
const { Sessions, NEEDS_USER_STATES, clearedBySeeing } = require('./sessions');
const Animals = require('./animals');
const { trayIcon } = require('./tray-icon');
const { focusSession, learnTab, EDITORS } = require('./focus');
const { SeenByFocus } = require('./seen-by-focus');
const { focusedTerminalPids } = require('./editor-focus');
const autostart = require('./autostart');
const { uninstall } = require('./uninstall');
const { ensureHooks, recheckEditorExtension, sessionHome } = require('./hooks');
const { WtTabs } = require('./wt-tabs');
const problems = require('./problems');
const { Updater } = require('./updater');
const Pixoo = require('./pixoo');
const { PixooDevice, supported: pixooSupported } = require('./pixoo-device');

// The hen lives in a small transparent window that the renderer moves around (also across
// displays); it is big enough for the bubble and the hover panel above the hen.
const WIN_W = 360;
const WIN_H = 560; // room for the hover panel above the animal

// Walk sheets of the farm animals ("LPC style farm animals" by Daniel Eddeland, see assets/CREDITS.md)
const ANIMAL_DIR = path.join(__dirname, '..', 'assets', 'lpc');

let win = null;
let tray = null;
let sheets = null; // animal id → PNG bytes
let hookStatus = null; // result of ensureHooks() at start
const sessions = new Sessions();
const wtTabs = new WtTabs();
const seenByFocus = new SeenByFocus();
const updater = new Updater({ app, net, quit: () => app.quit() });
const pixoo = new PixooDevice();
const settings = {};

const settingsFile = () => path.join(app.getPath('userData'), 'settings.json');

function loadSettings() {
  try {
    Object.assign(settings, JSON.parse(fs.readFileSync(settingsFile(), 'utf8')));
  } catch {
    // first start or unreadable file: keep defaults
  }
}

function saveSettings() {
  try {
    fs.writeFileSync(settingsFile(), JSON.stringify(settings, null, 2));
  } catch {
    // not critical
  }
}

// Set FARMIES_DEBUG=1 to log window moves and errors to <userData>/debug.log (the start test,
// scripts/smoke.js, fails on lines starting with "error").
function debugLog(...args) {
  if (!process.env.FARMIES_DEBUG) return;
  fs.appendFileSync(path.join(app.getPath('userData'), 'debug.log'), `${args.join(' ')}\n`);
}
if (process.env.FARMIES_DEBUG) process.on('uncaughtException', (e) => debugLog('error main', e.stack || e));

function sendDisplays() {
  const displays = screen.getAllDisplays().map((d) => ({ id: d.id, bounds: d.bounds, workArea: d.workArea }));
  debugLog('displays', JSON.stringify(displays));
  // position: where the animal was before the last quit (update, restart), used once at start
  win?.webContents.send('displays', {
    displays,
    primary: screen.getPrimaryDisplay().id,
    win: [WIN_W, WIN_H],
    position: settings.position,
  });
}

function moveWindow(x, y) {
  if (!win) return;
  // setBounds keeps the size stable when moving between displays with different scaling
  win.setBounds({ x: Math.round(x), y: Math.round(y), width: WIN_W, height: WIN_H });
  debugLog('move', Math.round(x), Math.round(y), JSON.stringify(win.getBounds()));
}

function keepOnTop() {
  if (!win) return;
  win.setAlwaysOnTop(true, 'screen-saver');
}

function createWindow() {
  win = new BrowserWindow({
    show: false,
    transparent: true,
    frame: false,
    resizable: false,
    movable: false,
    minimizable: false,
    maximizable: false,
    fullscreenable: false,
    skipTaskbar: true,
    hasShadow: false,
    alwaysOnTop: true,
    backgroundColor: '#00000000',
    webPreferences: { preload: path.join(__dirname, 'preload.js') },
  });
  const { workArea } = screen.getPrimaryDisplay();
  moveWindow(workArea.x + workArea.width / 2 - WIN_W / 2, workArea.y + workArea.height - WIN_H);
  keepOnTop();
  applyScreenshotVisibility();
  // once only: without skipTransformProcessType every call hides the window and dock for a moment
  // (the app is a UI element already: LSUIElement, dock.hide)
  if (process.platform === 'darwin') {
    win.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true, skipTransformProcessType: true });
  }
  // Click-through everywhere except where the renderer reports the buddy/bubble/panel.
  win.setIgnoreMouseEvents(true, { forward: true });
  if (process.env.FARMIES_DEBUG) {
    win.webContents.on('console-message', (e, level, message) => {
      // Electron passes the details as event properties (older versions as arguments)
      if ((e.level ?? level) === 'error' || level === 3) debugLog('error renderer', e.message ?? message);
    });
    win.webContents.on('render-process-gone', (_e, d) => debugLog('error renderer gone', d.reason));
    win.webContents.on('preload-error', (_e, file, err) => debugLog('error preload', file, err.stack || err));
  }
  win.loadFile(path.join(__dirname, 'renderer', 'index.html'));
  win.once('ready-to-show', () => !settings.hidden && win.showInactive());
}

// Hidden from screenshots and screen sharing unless the user turns it on. Windows 10 2004+:
// WDA_EXCLUDEFROMCAPTURE (older Windows would show a black box instead). macOS: sharingType none,
// which ScreenCaptureKit-based capture on macOS 15+ may ignore. webContents.capturePage still works.
const showOnScreenshots = () => settings.showOnScreenshots === true;
function applyScreenshotVisibility() {
  win?.setContentProtection(!showOnScreenshots());
}

const currentAnimal = () => (Animals.ANIMALS[settings.animal] ? settings.animal : Animals.DEFAULT_ANIMAL);

// Size setting: screen pixels per sprite pixel
const SIZES = [
  [2, 'Klein'],
  [2.5, 'Mittel'],
  [3, 'Groß'],
  [4, 'Riesig'],
];
const DEFAULT_SCALE = 2.5;
const currentScale = () => (SIZES.some(([s]) => s === settings.scale) ? settings.scale : DEFAULT_SCALE);

function setAnimal(id) {
  settings.animal = id;
  saveSettings();
  win?.webContents.send('animal', id);
  updatePixoo();
  updateTray();
}

// --- Pixoo (Divoom pixel frame, Bluetooth) ---

const PIXOO_BRIGHTNESS = [25, 50, 75, 100];
let pixooScene = ''; // animal and plan currently on the Pixoo

function updatePixoo() {
  if (!pixoo.enabled) return;
  const id = currentAnimal();
  const plan = Pixoo.plan(sessions.list);
  const key = `${id}:${JSON.stringify(plan)}`;
  if (pixooScene === key) return;
  pixooScene = key;
  pixoo.show(Pixoo.scene(id, plan));
}

function setPixoo(changes) {
  settings.pixoo = { ...settings.pixoo, ...changes };
  saveSettings();
  if ('brightness' in changes) pixoo.setBrightness(changes.brightness);
  if ('enabled' in changes) {
    pixooScene = '';
    updatePixoo(); // before connecting: sent as soon as the connection is up
    pixoo.setEnabled(changes.enabled);
  }
  updateTray();
}

function pixooStatus() {
  switch (pixoo.status) {
    case 'searching':
      return 'Verbinde …';
    case 'connected':
      return `Verbunden: ${pixoo.detail}`;
    case 'notfound':
      return 'Kein gekoppelter Pixoo gefunden';
    case 'error':
      return `Nicht verbunden: ${pixoo.detail}`.slice(0, 70);
    default:
      return 'Aus';
  }
}

function openBluetoothSettings() {
  shell.openExternal(process.platform === 'win32' ? 'ms-settings:bluetooth' : 'x-apple.systempreferences:com.apple.BluetoothSettings');
}

function pixooMenu() {
  if (!pixooSupported()) return [];
  const brightness = settings.pixoo?.brightness ?? pixoo.brightness;
  return [
    {
      label: 'Pixoo',
      submenu: [
        { label: pixooStatus(), enabled: false },
        yesNoMenu('Auf Pixoo anzeigen', pixoo.enabled, (on) => setPixoo({ enabled: on })),
        ...(pixoo.enabled ? [{ label: 'Neu verbinden', enabled: pixoo.status !== 'searching', click: () => pixoo.connect() }] : []),
        {
          label: 'Helligkeit',
          submenu: PIXOO_BRIGHTNESS.map((value) => ({
            label: `${value} %`,
            type: 'radio',
            checked: brightness === value,
            click: () => setPixoo({ brightness: value }),
          })),
        },
        { type: 'separator' },
        { label: 'Bluetooth-Einstellungen öffnen (Pixoo koppeln)', click: openBluetoothSettings },
      ],
    },
  ];
}

function setScale(value) {
  settings.scale = value;
  saveSettings();
  win?.webContents.send('scale', value);
  updateTray();
}

// macOS: the app never becomes active by itself (menu bar app), so its dialogs would open behind
// other windows
function showMessageBox(options) {
  if (process.platform === 'darwin') app.focus({ steal: true });
  return dialog.showMessageBox(options);
}

/** A problem the user should know about (see problems.js), with a button to report it on GitHub. */
async function showProblem(problem) {
  const buttons = problem.issue ? ['Auf GitHub melden …', 'Schließen'] : ['OK'];
  const { response } = await showMessageBox({ type: 'warning', title: 'Farmies', message: problem.message, detail: problem.detail, buttons, defaultId: 0, cancelId: buttons.length - 1, noLink: true });
  if (problem.issue && response === 0) shell.openExternal(problems.issueUrl(problem.issue.title, problem.issue.body));
}

// The companion extension: installed at start and checked again every few minutes. Still failing
// on the second try (the first may just meet WSL starting up): tell the user, once per run.
let extensionFailures = 0;
let extensionReported = false;
async function checkEditorExtension() {
  const { failed } = await recheckEditorExtension();
  debugLog('extension', JSON.stringify(failed));
  extensionFailures = failed.length ? extensionFailures + 1 : 0;
  if (extensionFailures >= 2 && !extensionReported) {
    extensionReported = true;
    showProblem(problems.extensionInstallFailed(failed, app.getVersion()));
  }
}

function showAbout() {
  showMessageBox({
    type: 'info',
    title: 'Über Farmies',
    message: `Farmies ${app.getVersion()}`,
    detail:
      'Zeigt dir, wenn eine Claude-Code-Session dich braucht.\n\n' +
      'Tiere: „LPC style farm animals“ von Daniel Eddeland, CC-BY 3.0\n' +
      'https://opengameart.org/content/lpc-style-farm-animals\n\n' +
      'Schriften: Pixelify Sans und Silkscreen, SIL Open Font License',
  });
}

function updateTray() {
  const pending = pendingCount();
  const hookInfo = hookStatus && !hookStatus.ok ? ` · Hooks: ${hookStatus.reason}` : '';
  tray.setToolTip((pending ? `Farmies – ${pending} wartet auf dich` : 'Farmies') + hookInfo);
  tray.setContextMenu(buildMenu(pending));
}

/** The menu of the tray icon, also shown on a right click on the animal. */
function buildMenu(pending) {
  const update = updater.update;
  // Items are left out rather than hidden: Windows still draws hidden items as empty space.
  const updateItems = update
    ? [
        {
          label:
            update.status === 'downloading'
              ? `Update auf ${update.version} wird geladen … ${update.progress} %`
              : `Update auf ${update.version} installieren`,
          enabled: update.status !== 'downloading',
          click: () => updater.install(),
        },
      ]
    : [];
  return Menu.buildFromTemplate([
    { label: 'Über Farmies…', click: showAbout },
    { label: 'Nach Updates suchen…', click: checkForUpdates },
    ...updateItems,
    { type: 'separator' },
    {
      label: 'Tier',
      submenu: Object.entries(Animals.ANIMALS).map(([id, a]) => ({
        label: a.label,
        type: 'radio',
        checked: currentAnimal() === id,
        click: () => setAnimal(id),
      })),
    },
    {
      label: 'Größe',
      submenu: SIZES.map(([value, label]) => ({
        label,
        type: 'radio',
        checked: currentScale() === value,
        click: () => setScale(value),
      })),
    },
    ...pixooMenu(),
    yesNoMenu('Ausblenden', !win?.isVisible(), (hide) => {
      // remembered, so the animal can live on the Pixoo only
      settings.hidden = hide;
      saveSettings();
      if (hide) win.hide();
      else win.showInactive();
    }),
    yesNoMenu('Auf Screenshots zeigen', showOnScreenshots(), (on) => {
      settings.showOnScreenshots = on;
      saveSettings();
      applyScreenshotVisibility();
    }),
    ...(autostart.supported()
      ? [
          yesNoMenu('Beim Login starten', autostart.isEnabled(), (on) => {
            settings.autostart = on;
            saveSettings();
            autostart.setEnabled(on);
          }),
        ]
      : []),
    { type: 'separator' },
    { label: 'Alle als gesehen markieren', enabled: pending > 0, click: () => sessions.dismissAll() },
    { label: 'Deinstallieren…', click: confirmUninstall },
    { label: 'Beenden', click: () => app.quit() },
  ]);
}

// A setting as a submenu "Ja"/"Nein" instead of a checkbox: keeps the menu narrow
function yesNoMenu(label, value, set) {
  return {
    label,
    submenu: [
      { label: 'Ja', type: 'radio', checked: value, click: () => value || set(true) },
      { label: 'Nein', type: 'radio', checked: !value, click: () => value && set(false) },
    ],
  };
}

// A bubble counts as seen once the user stayed in the session's tab or editor terminal for a while
// (see src/seen-by-focus.js). Not questions and permission requests: they stay until answered.
function markSeenByFocus() {
  const pending = sessions.list.filter(clearedBySeeing);
  // per home: WSL and Windows pids are different worlds
  const editorPids = new Map();
  const focused = (s) => {
    if (EDITORS[s.term]) {
      const home = sessionHome(s);
      if (!editorPids.has(home)) editorPids.set(home, focusedTerminalPids(home));
      return s.pids.some((pid) => editorPids.get(home).has(pid));
    }
    return process.platform === 'win32' && wtTabs.isFocused(s.id);
  };
  for (const id of seenByFocus.update(pending, focused)) {
    debugLog('seen by focus', id);
    sessions.dismiss(id);
  }
}

const pendingCount = () => sessions.list.filter((s) => NEEDS_USER_STATES.includes(s.state)).length;

// "Nach Updates suchen" in the menu: like the regular check, but always with an answer
async function checkForUpdates() {
  let update;
  try {
    update = await updater.check();
  } catch (e) {
    showMessageBox({ type: 'warning', title: 'Farmies', message: 'Update-Prüfung fehlgeschlagen', detail: e.message });
    return;
  }
  if (!update) {
    showMessageBox({ type: 'info', title: 'Farmies', message: `Farmies ${app.getVersion()} ist aktuell.` });
    return;
  }
  const { response } = await showMessageBox({
    type: 'info',
    title: 'Farmies',
    message: `Farmies ${update.version} ist da (du hast ${app.getVersion()}).`,
    detail: update.installable
      ? 'Installieren lädt das Update, tauscht die App aus und startet sie neu.'
      : 'Öffnet die Download-Seite.',
    buttons: ['Installieren', 'Später'],
    defaultId: 0,
    cancelId: 1,
  });
  if (response === 0) updater.install();
}

async function confirmUninstall() {
  const { response } = await showMessageBox({
    type: 'question',
    title: 'Farmies deinstallieren',
    message: 'Farmies deinstallieren?',
    detail:
      'Entfernt den Autostart, die Farmies-Hooks aus ~/.claude/settings.json (Backup wird angelegt) ' +
      'und ~/.farmies (Hook-Skript, Statusdateien). Die App selbst bleibt erhalten. ' +
      'Danach wird die App beendet. Startest du sie wieder, richtet sie Hooks und Autostart neu ein.',
    buttons: ['Deinstallieren', 'Abbrechen'],
    defaultId: 1,
    cancelId: 1,
  });
  if (response !== 0) return;

  const problems = [];
  try {
    if (autostart.supported()) autostart.setEnabled(false);
  } catch (e) {
    problems.push(`Autostart: ${e.message}`);
  }
  let result = null;
  try {
    result = uninstall();
  } catch (e) {
    problems.push(`Hooks: ${e.message}`);
  }

  const lines = [];
  if (result) lines.push(`${result.removedHooks} Hook(s) entfernt aus ${result.settingsFile}.`);
  lines.push(...problems);
  lines.push('Laufende Claude-Code-Sessions neu starten, damit die Hooks nicht mehr geladen sind.');
  await showMessageBox({
    type: problems.length ? 'warning' : 'info',
    title: 'Farmies',
    message: problems.length ? 'Deinstallation mit Problemen' : 'Farmies wurde deinstalliert',
    detail: lines.join('\n'),
  });
  app.quit();
}

// Stable app id, used e.g. as the name of the Windows autostart registry entry.
app.setAppUserModelId('com.gustganz.farmies');

// The newest start wins: a running instance exits when another one starts (so updated code is
// picked up), and the new instance waits until the old one has released the lock.
app.on('second-instance', () => app.exit(0));

async function acquireLock() {
  for (let i = 0; i < 40; i++) {
    if (app.requestSingleInstanceLock()) return true;
    await new Promise((resolve) => setTimeout(resolve, 250));
  }
  return false;
}

acquireLock().then((locked) => {
  if (!locked) {
    app.quit();
    return;
  }

  app.whenReady().then(() => {
    if (process.platform === 'darwin') app.dock.hide();
    try {
      sheets = Object.fromEntries(
        Object.entries(Animals.ANIMALS).map(([id, a]) => [id, fs.readFileSync(path.join(ANIMAL_DIR, a.sheet))]),
      );
    } catch (e) {
      dialog.showErrorBox('Farmies', `Grafiken fehlen in ${ANIMAL_DIR}:\n${e.message}`);
      app.quit();
      return;
    }

    loadSettings();
    if (autostart.supported()) {
      // On by default; re-applied on every start so a moved app path stays correct.
      if (settings.autostart === undefined) {
        settings.autostart = true;
        saveSettings();
      }
      autostart.setEnabled(settings.autostart);
    }

    createWindow();
    tray = new Tray(trayIcon(nativeImage));
    updateTray();

    sessions.on('change', (list) => {
      win?.webContents.send('sessions', list);
      updatePixoo();
      updateTray();
      // native Windows sessions in Windows Terminal: find their tab once they need the user
      if (process.platform === 'win32') {
        for (const s of list) if (NEEDS_USER_STATES.includes(s.state)) learnTab(s, wtTabs.tabFor(s.id));
      }
    });
    sessions.start();
    wtTabs.start(); // Windows Terminal: which tab belongs to which session
    setInterval(markSeenByFocus, 1000);

    updater.on('change', (u) => {
      win?.webContents.send('update', u);
      updateTray();
    });
    updater.start();

    pixoo.on('change', updateTray);
    if (settings.pixoo?.brightness) pixoo.brightness = settings.pixoo.brightness;
    if (settings.pixoo?.enabled) setPixoo({ enabled: true });

    // set up / repair the Claude Code hooks on every start
    ensureHooks().then((status) => {
      hookStatus = status;
      debugLog('hooks', JSON.stringify(status));
      updateTray();
      checkEditorExtension();
      setInterval(checkEditorExtension, 5 * 60 * 1000);
    });

    ipcMain.on('ready', () => {
      sendDisplays();
      const bytes = Object.fromEntries(Object.entries(sheets).map(([id, b]) => [id, new Uint8Array(b)]));
      win.webContents.send('sprites', { sheets: bytes, animal: currentAnimal(), scale: currentScale() });
      win.webContents.send('sessions', sessions.list);
      win.webContents.send('update', updater.update);
      if (process.env.FARMIES_DEBUG) {
        // snapshot of the rendered page (with the hover panel open) for checking the look
        setTimeout(() => win.webContents.send('debug-panel'), 3000);
        setTimeout(async () => {
          const img = await win.webContents.capturePage();
          fs.writeFileSync(path.join(app.getPath('userData'), 'capture.png'), img.toPNG());
        }, 4000);
      }
    });
    ipcMain.on('interactive', (_e, on) => win.setIgnoreMouseEvents(!on, { forward: true }));
    ipcMain.on('move-window', (_e, x, y) => moveWindow(x, y));
    ipcMain.on('focus-session', (_e, id) => {
      const s = sessions.get(id);
      if (!s) return;
      if (clearedBySeeing(s)) sessions.dismiss(id);
      focusSession(s, wtTabs.tabFor(s.id)).then((result) => {
        if (result && result.windows) showProblem(problems.windowNotFound(s, result.windows, app.getVersion()));
      });
    });
    ipcMain.on('dismiss-all', () => sessions.dismissAll());
    ipcMain.on('install-update', () => updater.install());
    ipcMain.on('show-menu', () => buildMenu(pendingCount()).popup({ window: win }));
    ipcMain.on('position', (_e, position) => {
      settings.position = position;
      saveSettings();
    });

    screen.on('display-metrics-changed', sendDisplays);
    screen.on('display-added', sendDisplays);
    screen.on('display-removed', sendDisplays);
    // Other topmost windows (taskbar, popups) can push us back; reclaim the top regularly.
    setInterval(keepOnTop, 5000);
  });

  app.on('window-all-closed', () => app.quit());
  app.on('will-quit', () => {
    wtTabs.stop();
    pixoo.disconnect(); // back to the Pixoo's clock
  });
});
