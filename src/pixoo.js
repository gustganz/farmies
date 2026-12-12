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

// The animals' heads drawn for 16x16, after the window's sprites (whole animals are not
// recognisable at that size). '.' off, other letters: palette; 'E' are the eyes.
const HEADS = {
  chicken: {
    palette: { W: [240, 237, 232], L: [196, 192, 190], R: [215, 40, 30], Y: [245, 160, 40], E: [30, 25, 25] },
    rows: [
      '......R..R......',
      '.....RRRRRR.....',
      '......RRRR......',
      '....WWWWWWWW....',
      '...WWWWWWWWWW...',
      '..WWWWWWWWWWWW..',
      '..WWEEWWWWEEWW..',
      '..WWEEWWWWEEWW..',
      '..WWWWWYYWWWWW..',
      '..WWWWYYYYWWWW..',
      '..WWWWWYYWWWWW..',
      '...WWWWRRWWWW...',
      '...LWWWRRWWWL...',
      '....LWWRRWWL....',
      '.....LWWWWL.....',
      '......LLLL......',
    ],
  },
  cow: {
    palette: { W: [238, 236, 230], K: [85, 80, 88], H: [230, 210, 165], P: [240, 150, 125], N: [150, 70, 60], E: [25, 25, 25] },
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
      '...WWWWWWWWWW...',
      '..PPPPPPPPPPPP..',
      '..PPNPPPPPPNPP..',
      '..PPPPPPPPPPPP..',
      '...PPPPPPPPPP...',
      '................',
    ],
  },
  pig: {
    palette: { W: [245, 200, 172], L: [215, 160, 140], S: [235, 145, 135], N: [150, 70, 70], E: [40, 25, 25] },
    rows: [
      '................',
      '..LL........LL..',
      '..LWL......LWL..',
      '..LWWWWWWWWWWL..',
      '..WWWWWWWWWWWW..',
      '.WWWWWWWWWWWWWW.',
      '.WWWEWWWWWWEWWW.',
      '.WWWWWWWWWWWWWW.',
      '.WWWWSSSSSSWWWW.',
      '.WWWSSSSSSSSWWW.',
      '.WWWSSNSSNSSWWW.',
      '.WWWSSSSSSSSWWW.',
      '.WWWWSSSSSSWWWW.',
      '..WWWWWWWWWWWW..',
      '...LWWWWWWWWL...',
      '....LLLLLLLL....',
    ],
  },
  sheep: {
    palette: { W: [240, 238, 235], L: [195, 193, 190], F: [225, 215, 200], G: [150, 145, 140], D: [80, 70, 70], E: [25, 25, 25] },
    rows: [
      '................',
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
      '....FFFFFFFF....',
      '.....FFDDFF.....',
      '.....FFFFFF.....',
      '......FDDF......',
      '................',
    ],
  },
  llama: {
    palette: { W: [242, 240, 236], L: [195, 192, 188], M: [110, 100, 95], E: [25, 25, 25] },
    rows: [
      '..WW........WW..',
      '..WL........LW..',
      '..WL........LW..',
      '..WWL......LWW..',
      '...WWLWLWLWWW...',
      '...WWWWWWWWWW...',
      '..WWWWWWWWWWWW..',
      '..WEWWWWWWWWEW..',
      '..WWWWWWWWWWWW..',
      '...WWWWWWWWWW...',
      '....WWWWWWWW....',
      '....WWWWWWWW....',
      '....WWMWWMWW....',
      '....LWWWWWWL....',
      '.....LWMMWL.....',
      '......LLLL......',
    ],
  },
};

// --- frames ----------------------------------------------------------------------------------

const EYELID = [110, 100, 100, 255];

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
      let color = [...def.palette[ch], 255];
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

// Speech bubble in the middle with the window's glyph, hiding the head. `small`: popping up.
function bubble(glyph, background, small) {
  const img = canvas();
  for (let i = 0; i < SIZE * SIZE; i++) img.data.set(background, i * 4);
  const gw = Math.max(...glyph.rows.map((r) => r.length));
  const gh = glyph.rows.length;
  const w = small ? 8 : 14;
  const h = small ? 6 : 11;
  const left = (SIZE - w) / 2;
  const top = small ? 4 : 1;
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) if (!((x === 0 || x === w - 1) && (y === 0 || y === h - 1))) put(img, left + x, top + y, PAPER);
  }
  // tail, down-left
  for (const [x, y] of small ? [[2, h]] : [[3, h], [4, h], [3, h + 1], [2, h + 2]]) put(img, left + x, top + y, PAPER);
  if (!small) drawRows(img, glyph.rows, left + Math.floor((w - gw) / 2), top + Math.floor((h - gh) / 2), hex(glyph.color));
  return img;
}

// urgency order as in the window (renderer.js)
const URGENCY = ['error', 'attention', 'question', 'done'];

/** Overall state of all sessions: the most urgent waiting one, else working, else asleep. */
function overall(sessions) {
  for (const s of URGENCY) if (sessions.some((x) => x.state === s)) return s;
  return sessions.some((x) => x.state === 'working') ? 'working' : 'sleep';
}

/**
 * The 16x16 animation for a state of an animal (id as in animals.js) → [{ img, ms }].
 *   working: the head nods, blinks now and then · sleep: eyes shut, breathing, a "z" rising
 *   error/attention/question/done: the head bounces on a background pulsing in the state's
 *   colour, then a speech bubble with the window's glyph pops up in the middle
 */
function scene(id, state) {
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
  const glyph = Bubbles.GLYPHS[state];
  const color = hex(glyph.color);
  const bg = (i) => shade(color, i % 2 ? 0.35 : 0.15);
  return [
    ...[0, 1, 2, 1, 0, 1, 2, 1].map((down, i) => ({ img: head(id, { down, background: bg(i >> 1) }), ms: 140 })),
    { img: bubble(glyph, bg(0), true), ms: 120 },
    { img: bubble(glyph, bg(0), false), ms: 1500 },
  ];
}

module.exports = { SIZE, packet, encodeFrame, animation, brightness, clock, overall, scene };
