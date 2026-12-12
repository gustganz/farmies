// Divoom Pixoo (16x16, Bluetooth): the farmie as a 16x16 animation, and the device's serial protocol.
// Pure functions, used by the main process, the preview script and the tests.
//
// Protocol (Bluetooth SPP), as used by open-source Pixoo clients:
//   packet = 0x01, length (LE16, = args + 3), command, args…, checksum (LE16), 0x02
//   checksum = sum of all bytes from length to the last arg
//   frame = 0xAA, size (LE16), time (LE16), 0x00, colour count, palette (RGB…), pixel indices
//           (row by row, each index ceil(log2(colours)) bits, least significant bits first)
//   time: how long the frame is shown (ms)
//   animation: all frames concatenated, sent in chunks of 200 bytes with command 0x49, args total
//   size (LE16), chunk index, chunk
//   brightness: command 0x74, args 0–100 · clock (the device's own display): command 0x45, args 00 00 00
const Bubbles = require('./bubbles');

const SIZE = 16;
const CHUNK = 200;
const BLACK = [0, 0, 0, 255]; // LEDs off

// --- protocol --------------------------------------------------------------------------------

function packet(cmd, args) {
  const len = args.length + 3;
  const body = [len & 0xff, len >> 8, cmd, ...args];
  const sum = body.reduce((a, b) => a + b, 0) & 0xffff;
  return Uint8Array.from([0x01, ...body, sum & 0xff, sum >> 8, 0x02]);
}

const bitsFor = (colours) => Math.max(1, Math.ceil(Math.log2(colours)));

/** One 16x16 RGBA image → frame bytes (alpha is ignored: transparent pixels must be painted). */
function encodeFrame(img, time = 0) {
  const palette = [];
  const index = new Map();
  const pixels = [];
  for (let i = 0; i < SIZE * SIZE; i++) {
    const key = (img.data[i * 4] << 16) | (img.data[i * 4 + 1] << 8) | img.data[i * 4 + 2];
    if (!index.has(key)) {
      index.set(key, palette.length / 3);
      palette.push(img.data[i * 4], img.data[i * 4 + 1], img.data[i * 4 + 2]);
    }
    pixels.push(index.get(key));
  }
  const colours = palette.length / 3;
  if (colours > 255) throw new Error('too many colours for the Pixoo');
  const bits = bitsFor(colours);
  const data = [];
  let acc = 0;
  let n = 0;
  for (const p of pixels) {
    acc |= p << n;
    n += bits;
    while (n >= 8) {
      data.push(acc & 0xff);
      acc >>= 8;
      n -= 8;
    }
  }
  if (n > 0) data.push(acc & 0xff);
  const size = 7 + palette.length + data.length;
  return [0xaa, size & 0xff, size >> 8, time & 0xff, (time >> 8) & 0xff, 0, colours, ...palette, ...data];
}

/** frames: [{ img, ms }] → packets */
function animation(frames) {
  const all = frames.flatMap((f) => encodeFrame(f.img, f.ms));
  const packets = [];
  for (let i = 0; i * CHUNK < all.length; i++) {
    packets.push(packet(0x49, [all.length & 0xff, all.length >> 8, i, ...all.slice(i * CHUNK, (i + 1) * CHUNK)]));
  }
  return packets;
}

const brightness = (percent) => packet(0x74, [Math.max(0, Math.min(100, Math.round(percent)))]);
const clock = () => packet(0x45, [0, 0, 0]);

// --- scenes ----------------------------------------------------------------------------------

const canvas = () => {
  const f = { w: SIZE, h: SIZE, data: new Uint8ClampedArray(SIZE * SIZE * 4) };
  for (let i = 0; i < SIZE * SIZE; i++) f.data.set(BLACK, i * 4);
  return f;
};
const put = (f, x, y, c) => x >= 0 && y >= 0 && x < f.w && y < f.h && f.data.set(c, (y * f.w + x) * 4);
const hex = (h) => [parseInt(h.slice(1, 3), 16), parseInt(h.slice(3, 5), 16), parseInt(h.slice(5, 7), 16), 255];

function drawRows(f, rows, left, top, color) {
  rows.forEach((line, y) => [...line].forEach((ch, x) => ch === '#' && put(f, left + x, top + y, color)));
}

// The animals' heads with a hint of the body below, drawn for 16x16 after the window's sprites
// (whole animals are not recognisable at that size). '.' off, other letters: palette; 'E': eyes;
// lower case: the colour dimmed (the body, in the background).
const HEADS = {
  chicken: {
    palette: { W: [240, 237, 232], L: [196, 192, 190], G: [140, 135, 135], R: [215, 40, 30], Y: [245, 160, 40], E: [30, 25, 25] },
    rows: [
      '......R..R......',
      '.....RRRRRR.....',
      '......RRRR......',
      '.....WWWWWW.....',
      '....WWWWWWWW....',
      '...WWEEWWEEWW...',
      '...WWEEWWEEWW...',
      '...WWWWYYWWWW...',
      '...WWWYYYYWWW...',
      '...LWWWYYWWWL...',
      '..gLWWWRRWWWLg..',
      '.glwLWWRRWWLwlg.',
      'glglwLWRRWLwlglg',
      'glglwwLWWLwwlglg',
      'lglwwwwLLwwwwlgl',
      'lglwwwwwwwwwwlgl',
    ],
  },
  cow: {
    palette: { W: [238, 236, 230], L: [190, 188, 185], K: [85, 80, 88], H: [230, 210, 165], P: [240, 150, 125], N: [150, 70, 60], E: [25, 25, 25] },
    rows: [
      '.H............H.',
      '.HH..........HH.',
      '..HHKKKWWWWWHH..',
      '...KKKKWWWWWW...',
      'KKKKKKWWWWWWWKKK',
      '.KKKKKWWWWWWWKK.',
      '...KKWWWWWWWW...',
      '...WEWWWWWWEW...',
      '...WWWWWWKKWW...',
      '...WWWWWKKKWW...',
      '...LWWWWWWWWL...',
      '.wwPPPPPPPPPPkk.',
      'wwPPNPPPPPPNPPkk',
      'wkPPPPPPPPPPPPww',
      'kkwPPPPPPPPPPwww',
      'kkwwwPPPPPPwwwkw',
    ],
  },
  pig: {
    palette: { W: [245, 200, 172], L: [215, 160, 140], D: [190, 135, 118], S: [235, 145, 135], N: [150, 70, 70], E: [40, 25, 25] },
    rows: [
      '..LL........LL..',
      '..LWL......LWL..',
      '..LWWWWWWWWWWL..',
      '..WWWWWWWWWWWW..',
      '.WWWWWWWWWWWWWW.',
      '.WWWEWWWWWWEWWW.',
      '.WWWWWWWWWWWWWW.',
      '.WWWWSSSSSSWWWW.',
      '.WWWSSNSSNSSWWW.',
      '.WWWWSSSSSSWWWW.',
      '..LWWWWWWWWWWL..',
      '.ddLLWWWWWWLLdd.',
      'dwwddLLLLLLddwwd',
      'wwwwwddddddwwwww',
      'wwwwwwwwwwwwwwww',
      'wwwwwwwwwwwwwwww',
    ],
  },
  sheep: {
    palette: { W: [240, 238, 235], L: [195, 193, 190], F: [225, 215, 200], G: [150, 145, 140], D: [80, 70, 70], E: [25, 25, 25] },
    rows: [
      '....LWLWLWLW....',
      '...LWWWWWWWWL...',
      '..LWWWWWWWWWWL..',
      '..WWWWWWWWWWWW..',
      'GGGWFFFFFFFFWGGG',
      '.GGFFFFFFFFFFGG.',
      '...FFEFFFFEFF...',
      '...FFFFFFFFFF...',
      '...FFFFFFFFFF...',
      '....FFFFFFFF....',
      '..l.FFFDDFFF.l..',
      '.lwlFFFFFFFFlwl.',
      'lwwwlFFDDFFlwwwl',
      'wwlwwlFFFFlwwlww',
      'wlwwlwllllwlwwlw',
      'wwwlwwwwwwwwlwww',
    ],
  },
  llama: {
    palette: { W: [242, 240, 236], L: [195, 192, 188], M: [110, 100, 95], E: [25, 25, 25] },
    rows: [
      '...WW......WW...',
      '...WL......LW...',
      '...WWL....LWW...',
      '....WWLWLWWW....',
      '....WWWWWWWW....',
      '...WWWWWWWWWW...',
      '...WEWWWWWWEW...',
      '...WWWWWWWWWW...',
      '....WWWWWWWW....',
      '....WWMWWMWW....',
      '....LWWWWWWL....',
      '.....LWMMWL.....',
      '.....LWWWWL.....',
      '....lLWWWWLl....',
      '..lwwLWWWWLwwl..',
      '.lwwlwLWWLwlwwl.',
    ],
  },
};

// --- frames ----------------------------------------------------------------------------------

const EYELID = [110, 100, 100, 255];
const BODY_DIM = 0.62;

/**
 * A head as an image. `down`: rows lower (nodding, bouncing; it may leave the bottom), `closed`:
 * eyes shut (an eye's lower row becomes the lid, the rest skin as left of the eye), `background`.
 */
function head(id, { down = 0, closed = false, background = BLACK } = {}) {
  const def = HEADS[id] || HEADS.chicken;
  const img = canvas();
  for (let i = 0; i < SIZE * SIZE; i++) img.data.set(background, i * 4);
  def.rows.forEach((line, y) =>
    [...line].forEach((ch, x) => {
      if (ch === '.') return;
      let color = ch === ch.toLowerCase() ? shade(def.palette[ch.toUpperCase()], BODY_DIM) : [...def.palette[ch], 255];
      if (ch === 'E' && closed) {
        if (def.rows[y + 1]?.[x] === 'E') {
          const skin = [...line.slice(0, x)].reverse().find((c) => c !== 'E' && c !== '.');
          color = [...def.palette[skin || 'W'], 255];
        } else color = EYELID;
      }
      put(img, x, y + down, color);
    }),
  );
  return img;
}

// asleep: a small "z" rising
const ZZZ = [
  ['###', '..#', '.#.', '#..', '###'],
  ['##', '.#', '#.', '##'],
];
const Z_COLOR = [120, 150, 220, 255];

const PAPER = hex(Bubbles.PAPER);
const shade = (c, k) => [Math.round(c[0] * k), Math.round(c[1] * k), Math.round(c[2] * k), 255];

const BUBBLE_W = 14;
const BUBBLE_H = 11;

// A speech bubble with a glyph (rows of '#') into `img`, its body's top left at `left`, `top`; the
// tail ('down', 'left': down-left, 'right': down-right) points at the head.
function drawBubble(img, { rows, color }, left, top, tail) {
  const gw = Math.max(...rows.map((r) => r.length));
  const w = BUBBLE_W;
  const h = BUBBLE_H;
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) if (!((x === 0 || x === w - 1) && (y === 0 || y === h - 1))) put(img, left + x, top + y, PAPER);
  }
  const TAIL = {
    down: [[6, 0], [7, 0], [6, 1], [7, 1], [7, 2]],
    left: [[2, 0], [3, 0], [1, 1], [2, 1], [0, 2]],
    right: [[w - 4, 0], [w - 3, 0], [w - 3, 1], [w - 2, 1], [w - 1, 2]],
  };
  for (const [x, y] of TAIL[tail]) put(img, left + x, top + h + y, PAPER);
  drawRows(img, rows, left + Math.floor((w - gw) / 2), top + Math.floor((h - rows.length) / 2), hex(color));
}

// urgency order as in the window (renderer.js)
const URGENCY = ['error', 'attention', 'question', 'overdue', 'done'];
// more would make the animation too long for the device
const MAX_BUBBLES = 3;

/**
 * What the Pixoo shows for the sessions → { state: 'waiting' | 'working' | 'sleep', bubbles }:
 * one bubble ({ rows, color }) per waiting session, most urgent first, the last one "+N" if more
 * wait than fit.
 */
function plan(sessions) {
  const waiting = sessions
    .filter((s) => URGENCY.includes(s.state))
    .sort((a, b) => URGENCY.indexOf(a.state) - URGENCY.indexOf(b.state));
  if (!waiting.length) return { state: sessions.some((s) => s.state === 'working') ? 'working' : 'sleep', bubbles: [] };
  const shown = waiting.length > MAX_BUBBLES ? waiting.slice(0, MAX_BUBBLES - 1) : waiting;
  const bubbles = shown.map((s) => ({ rows: Bubbles.GLYPHS[s.state].rows, color: Bubbles.GLYPHS[s.state].color }));
  const extra = waiting.length - shown.length;
  if (extra) bubbles.push({ rows: Bubbles.textRows(`+${Math.min(extra, 9)}`), color: Bubbles.TEXT });
  return { state: 'waiting', bubbles };
}

// The camera's round trip, as an angle t (degrees) on an ellipse through the head (t = 0), the left
// bubble (90), the middle one (180) and the right one (270): its view's offset from the head's.
const ORBIT_X = 16;
const ORBIT_Y = 10;
const orbit = (t) => {
  const r = (t * Math.PI) / 180;
  return { x: Math.round(-ORBIT_X * Math.sin(r)), y: Math.round(-ORBIT_Y * (1 - Math.cos(r))) };
};
// bubbles as in the window: the most urgent in the middle, then right, then left
const SPOTS = [
  { t: 180, tail: 'down' },
  { t: 270, tail: 'left' },
  { t: 90, tail: 'right' },
];

/**
 * Waiting: the head bounces on a background pulsing in the most urgent bubble's colour, then the
 * camera swings up to the bubbles around the head (stopping at each) and back down to it.
 */
function waiting(id, bubbles) {
  const color = hex(bubbles[0].color);
  const steady = shade(color, 0.25);
  // world: the head's screen at (ox, oy), room for the orbit around it
  const ox = ORBIT_X;
  const oy = ORBIT_Y * 2;
  const world = { w: SIZE + ORBIT_X * 2, h: SIZE + ORBIT_Y * 2 };
  world.data = new Uint8ClampedArray(world.w * world.h * 4);
  for (let i = 0; i < world.w * world.h; i++) world.data.set(steady, i * 4);
  const headImg = head(id, { background: steady });
  for (let y = 0; y < SIZE; y++) world.data.set(headImg.data.subarray(y * SIZE * 4, (y + 1) * SIZE * 4), ((oy + y) * world.w + ox) * 4);
  const stops = bubbles.map((b, i) => {
    const { t, tail } = SPOTS[i];
    const at = orbit(t);
    drawBubble(world, b, ox + at.x + (SIZE - BUBBLE_W) / 2, oy + at.y + 1, tail);
    return t;
  });
  const view = ({ x, y }) => {
    const img = canvas();
    for (let row = 0; row < SIZE; row++) {
      const from = ((oy + y + row) * world.w + ox + x) * 4;
      img.data.set(world.data.subarray(from, from + SIZE * 4), row * SIZE * 4);
    }
    return img;
  };

  const frames = [0, 1, 2, 1, 0, 1, 2, 1].map((down, i) => ({
    img: head(id, { down, background: shade(color, (i >> 1) % 2 ? 0.35 : 0.15) }),
    ms: 140,
  }));
  const add = (pos, ms) => {
    const last = frames[frames.length - 1];
    if (last.pos && last.pos.x === pos.x && last.pos.y === pos.y) last.ms += ms;
    else frames.push({ img: view(pos), ms, pos });
  };
  add(orbit(0), 300);
  // one bubble: straight up and down · two: along the orbit to the right one, on to the middle,
  // straight down · three: the full circle (left, middle, right)
  const ease = (s, steps) => (1 - Math.cos((Math.PI * s) / steps)) / 2;
  const arc = (from, to) => {
    const steps = Math.max(6, Math.round(Math.abs(to - from) / 8));
    for (let s = 1; s <= steps; s++) add(orbit(from + (to - from) * ease(s, steps)), 90);
  };
  const line = (from, to) => {
    for (let s = 1; s <= 12; s++) {
      const k = ease(s, 12);
      add({ x: Math.round(from.x + (to.x - from.x) * k), y: Math.round(from.y + (to.y - from.y) * k) }, 90);
    }
  };
  const hold = (t) => add(orbit(t), 1400);
  if (stops.length === 1) {
    line(orbit(0), orbit(180));
    hold(180);
    line(orbit(180), orbit(0));
  } else if (stops.length === 2) {
    arc(360, 270);
    hold(270);
    arc(270, 180);
    hold(180);
    line(orbit(180), orbit(0));
  } else {
    for (const [from, to] of [[0, 90], [90, 180], [180, 270]]) {
      arc(from, to);
      hold(to);
    }
    arc(270, 360);
  }
  return frames.map(({ img, ms }) => ({ img, ms }));
}

/**
 * The 16x16 animation for an animal (id as in animals.js) and a plan (see plan()) → [{ img, ms }].
 *   working: the head nods, blinks now and then · sleep: eyes shut, breathing, a "z" rising
 *   waiting: see waiting()
 */
function scene(id, { state, bubbles }) {
  if (state === 'working') {
    return [
      { img: head(id), ms: 300 },
      { img: head(id, { down: 1 }), ms: 300 },
      { img: head(id), ms: 300 },
      { img: head(id, { down: 1 }), ms: 300 },
      { img: head(id, { closed: true }), ms: 150 },
      { img: head(id), ms: 300 },
      { img: head(id, { down: 1 }), ms: 300 },
    ];
  }
  if (state === 'sleep') {
    return [0, 1].map((i) => {
      const img = head(id, { closed: true, down: i });
      drawRows(img, ZZZ[i], SIZE - 4 + i, i ? 0 : 1, Z_COLOR);
      return { img, ms: 1200 };
    });
  }
  return waiting(id, bubbles);
}

module.exports = { SIZE, packet, encodeFrame, animation, brightness, clock, plan, scene };
