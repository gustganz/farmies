// Connection to a paired Divoom Pixoo (Bluetooth serial port). Windows: through src/pixoo.ps1
// (finds the Pixoo's COM port, writes the packets); macOS: the /dev/cu.*Pixoo* device directly.
// Keeps the last animation and sends it again after a reconnect.
const { spawn } = require('child_process');
const fs = require('fs');
const readline = require('readline');
const { EventEmitter } = require('events');
const { scriptPath } = require('./wt-tabs');
const Pixoo = require('./pixoo');

const RETRY_MS = 30 * 1000;
const PACKET_GAP_MS = 30; // the device needs a moment between packets (Windows: in pixoo.ps1)
const POWERSHELL = ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File'];

const supported = () => process.platform === 'win32' || process.platform === 'darwin';

// --- Windows -------------------------------------------------------------------------------------

function findWindows() {
  return new Promise((resolve) => {
    const proc = spawn('powershell.exe', [...POWERSHELL, scriptPath('pixoo.ps1')], { windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'] });
    let out = '';
    proc.stdout.on('data', (d) => (out += d));
    proc.on('error', () => resolve([]));
    proc.on('exit', () => {
      try {
        resolve([].concat(JSON.parse(out)).filter((d) => d.port).map((d) => ({ name: d.name, port: d.port })));
      } catch {
        resolve([]);
      }
    });
  });
}

/** → Promise of { write(packet), close() }, emits 'closed' (with a reason) on its `events`. */
function openWindows(port) {
  return new Promise((resolve, reject) => {
    const proc = spawn('powershell.exe', [...POWERSHELL, scriptPath('pixoo.ps1'), '-Port', port], {
      windowsHide: true,
      stdio: ['pipe', 'pipe', 'ignore'],
    });
    const events = new EventEmitter();
    let open = false;
    let lastError = '';
    proc.stdin.on('error', () => {});
    proc.on('error', (e) => (open ? events.emit('closed', e.message) : reject(e)));
    proc.on('exit', () => (open ? events.emit('closed', lastError || 'Verbindung beendet') : reject(new Error(lastError || 'Port nicht geöffnet'))));
    readline.createInterface({ input: proc.stdout }).on('line', (line) => {
      let msg;
      try {
        msg = JSON.parse(line);
      } catch {
        return;
      }
      if (msg.error) lastError = msg.error;
      if (msg.open && !open) {
        open = true;
        resolve({
          events,
          write: (p) => proc.stdin.write(`${Buffer.from(p).toString('hex')}\n`),
          close: () => proc.stdin.end(), // the script writes what is queued, then exits
        });
      }
    });
  });
}

// --- macOS ---------------------------------------------------------------------------------------

function findMac() {
  try {
    return fs
      .readdirSync('/dev')
      .filter((n) => /^cu\..*pixoo/i.test(n))
      .map((n) => ({ name: n.slice(3).replace(/-SerialPort$/i, ''), port: `/dev/${n}` }));
  } catch {
    return [];
  }
}

async function openMac(port) {
  const handle = await fs.promises.open(port, 'r+');
  const events = new EventEmitter();
  let queue = Promise.resolve();
  let closed = false;
  const fail = (e) => {
    if (closed) return;
    closed = true;
    handle.close().catch(() => {});
    events.emit('closed', e.message);
  };
  return {
    events,
    write: (p) => {
      queue = queue
        .then(() => !closed && handle.write(Buffer.from(p)))
        .then(() => new Promise((r) => setTimeout(r, PACKET_GAP_MS)))
        .catch(fail);
    },
    close: () => {
      queue = queue.then(() => {
        closed = true;
        return handle.close();
      }).catch(() => {});
    },
  };
}

// --- device --------------------------------------------------------------------------------------

class PixooDevice extends EventEmitter {
  constructor() {
    super();
    this.enabled = false;
    this.brightness = 50;
    this.status = 'off'; // off · searching · connected · notfound · error
    this.detail = ''; // port, or the error
    this.link = null;
    this.packets = null; // current animation
    this.retry = null;
    this.busy = false;
  }

  setStatus(status, detail = '') {
    this.status = status;
    this.detail = detail;
    this.emit('change');
  }

  setEnabled(on) {
    this.enabled = on;
    if (on) this.connect();
    else this.disconnect();
  }

  /** (Re)connects: looks for the paired Pixoo and opens its serial port. */
  async connect() {
    if (!supported() || this.busy) return;
    clearTimeout(this.retry);
    this.busy = true;
    this.closeLink();
    this.setStatus('searching');
    try {
      const [device] = process.platform === 'win32' ? await findWindows() : findMac();
      if (!this.enabled) return;
      if (!device) {
        this.setStatus('notfound');
        this.scheduleRetry();
        return;
      }
      const link = await (process.platform === 'win32' ? openWindows(device.port) : openMac(device.port));
      if (!this.enabled) {
        link.close();
        return;
      }
      this.link = link;
      link.events.on('closed', (reason) => {
        if (this.link !== link) return;
        this.link = null;
        this.setStatus('error', reason);
        this.scheduleRetry();
      });
      this.setStatus('connected', `${device.name}, ${device.port}`);
      link.write(Pixoo.brightness(this.brightness));
      this.sendCurrent();
    } catch (e) {
      if (!this.enabled) return;
      this.setStatus('error', e.message);
      this.scheduleRetry();
    } finally {
      this.busy = false;
    }
  }

  scheduleRetry() {
    clearTimeout(this.retry);
    if (this.enabled) this.retry = setTimeout(() => this.connect(), RETRY_MS);
  }

  closeLink() {
    const link = this.link;
    this.link = null;
    link?.close();
    return link;
  }

  /** Disconnects; the device goes back to its clock. */
  disconnect() {
    clearTimeout(this.retry);
    this.link?.write(Pixoo.clock());
    this.closeLink();
    this.setStatus('off');
  }

  /** frames: [{ img, ms }] (Pixoo.scene) */
  show(frames) {
    this.packets = Pixoo.animation(frames);
    this.sendCurrent();
  }

  sendCurrent() {
    if (this.link && this.packets) for (const p of this.packets) this.link.write(p);
  }

  setBrightness(percent) {
    this.brightness = percent;
    this.link?.write(Pixoo.brightness(percent));
  }
}

module.exports = { PixooDevice, supported };
