#!/usr/bin/env node
// Renders what the Pixoo shows into one PNG (no device needed):
//   node scripts/preview-pixoo.js [out.png]
// Per animal one row: asleep, working, one session waiting (?), three waiting (!, ✓, ✗); all frames.
const fs = require('fs');
const png = require('./png');
const Animals = require('../src/animals');
const Pixoo = require('../src/pixoo');

const SCALE = 10; // screen px per LED
const GAP = 1; // LEDs between frames
const CASES = [[], ['working'], ['question'], ['attention', 'done', 'error']];
const out = process.argv[2] || 'pixoo-preview.png';

const rows = Object.keys(Animals.ANIMALS).map((id) => CASES.flatMap((list) => Pixoo.scene(id, Pixoo.plan(list.map((state) => ({ state })))).map((f) => f.img)));

const cell = Pixoo.SIZE + GAP;
const cols = Math.max(...rows.map((r) => r.length));
const W = cols * cell * SCALE;
const H = rows.length * cell * SCALE;
const img = { w: W, h: H, data: new Uint8ClampedArray(W * H * 4).fill(255) };
rows.forEach((row, r) =>
  row.forEach((f, c) => {
    for (let y = 0; y < f.h; y++) {
      for (let x = 0; x < f.w; x++) {
        const color = f.data.subarray((y * f.w + x) * 4, (y * f.w + x) * 4 + 4);
        // round LEDs with a dark gap, like on the device
        for (let dy = 1; dy < SCALE - 1; dy++) {
          for (let dx = 1; dx < SCALE - 1; dx++) {
            const o = (((r * cell + y) * SCALE + dy) * W + (c * cell + x) * SCALE + dx) * 4;
            img.data.set(color, o);
          }
        }
        for (const d of [0, SCALE - 1]) {
          for (let k = 0; k < SCALE; k++) {
            for (const [px, py] of [[d, k], [k, d]]) {
              img.data.set([20, 20, 20, 255], (((r * cell + y) * SCALE + py) * W + (c * cell + x) * SCALE + px) * 4);
            }
          }
        }
      }
    }
  }),
);
fs.writeFileSync(out, png.encode(img));
console.log(`${out}: ${rows.length} animals`);
