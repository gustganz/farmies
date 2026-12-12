const test = require('node:test');
const assert = require('node:assert');
const Animals = require('../src/animals');
const Pixoo = require('../src/pixoo');
const Bubbles = require('../src/bubbles');

const image = (colorAt) => {
  const img = { w: 16, h: 16, data: new Uint8ClampedArray(16 * 16 * 4) };
  for (let i = 0; i < 256; i++) img.data.set([...colorAt(i % 16, Math.floor(i / 16)), 255], i * 4);
  return img;
};

// reads a frame back the way the device does
function decode(frame) {
  const colours = frame[6];
  const palette = Array.from({ length: colours }, (_, i) => frame.slice(7 + i * 3, 10 + i * 3));
  const bits = Math.max(1, Math.ceil(Math.log2(colours)));
  const data = frame.slice(7 + colours * 3);
  return Array.from({ length: 256 }, (_, p) => {
    let index = 0;
    for (let b = 0; b < bits; b++) {
      const bit = p * bits + b;
      index |= ((data[bit >> 3] >> (bit & 7)) & 1) << b;
    }
    return palette[index];
  });
}

test('packet: start, length, command, checksum over length..args, end', () => {
  assert.deepStrictEqual([...Pixoo.packet(0x74, [50])], [0x01, 0x04, 0x00, 0x74, 0x32, 0xaa, 0x00, 0x02]);
});

test('frame: palette indices (not palette byte offsets) packed LSB first', () => {
  const colours = [[255, 255, 255], [0, 0, 0], [255, 0, 0], [0, 255, 0], [0, 0, 255], [255, 255, 0]];
  const img = image((x, y) => colours[(x + y * 3) % colours.length]);
  const frame = Pixoo.encodeFrame(img, 300);
  assert.deepStrictEqual(frame.slice(0, 7), [0xaa, frame.length & 0xff, frame.length >> 8, 300 & 0xff, 300 >> 8, 0, 6]);
  const pixels = decode(frame);
  for (let i = 0; i < 256; i++) assert.deepStrictEqual(pixels[i], colours[(i % 16 + Math.floor(i / 16) * 3) % 6], `pixel ${i}`);
});

test('animation: frames concatenated, sent in chunks of 200 bytes with total size and index', () => {
  const frames = [0, 1, 2].map((n) => ({ img: image((x, y) => [(x % 8) * 30 + n, (y % 8) * 30, 0]), ms: 100 }));
  const total = frames.reduce((sum, f) => sum + Pixoo.encodeFrame(f.img, f.ms).length, 0);
  const packets = Pixoo.animation(frames);
  assert.strictEqual(packets.length, Math.ceil(total / 200));
  packets.forEach((p, i) => {
    assert.strictEqual(p[3], 0x49);
    assert.deepStrictEqual([...p.slice(4, 7)], [total & 0xff, total >> 8, i]);
  });
});

test('plan: a bubble per waiting session (most urgent first, at most 3 with "+N"), else working or asleep', () => {
  const states = (list) => Pixoo.plan(list.map((state) => ({ state })));
  const glyph = (s) => ({ rows: Bubbles.GLYPHS[s].rows, color: Bubbles.GLYPHS[s].color });
  assert.deepStrictEqual(states([]), { state: 'sleep', bubbles: [] });
  assert.deepStrictEqual(states(['idle', 'working']), { state: 'working', bubbles: [] });
  assert.deepStrictEqual(states(['done', 'working', 'error']), { state: 'waiting', bubbles: [glyph('error'), glyph('done')] });
  const many = states(['done', 'question', 'done', 'attention', 'done']);
  assert.deepStrictEqual(many.bubbles.slice(0, 2), [glyph('attention'), glyph('question')]);
  assert.deepStrictEqual(many.bubbles[2], { rows: Bubbles.textRows('+3'), color: Bubbles.TEXT });
});

for (const id of Object.keys(Animals.ANIMALS)) {
  test(`${id}: every state has a 16x16 animation the device can take`, () => {
    for (const list of [[], ['working'], ['question'], ['error', 'done', 'attention', 'done']]) {
      const state = list.join();
      const frames = Pixoo.scene(id, Pixoo.plan(list.map((s) => ({ state: s }))));
      assert.ok(frames.length > 1, state);
      for (const f of frames) {
        assert.strictEqual(f.img.w * f.img.h, 256);
        assert.ok(f.ms > 0 && f.ms < 65536);
      }
      Pixoo.animation(frames); // throws on too many colours
    }
  });
}
