'use strict';
// node scripts/make-icons.js  -> src/main/assets/icon-{16,32,256}.png
const fs = require('node:fs');
const path = require('node:path');
const zlib = require('node:zlib');

const VIOLET = [0x6d, 0x5d, 0xfc];
const WHITE = [255, 255, 255];
const LILAC = [0xc6, 0xc0, 0xfe];

// birim kare içinde yuvarlatılmış dikdörtgen
function inside(x, y, [l, t, r, b], rad) {
  if (x < l || x > r || y < t || y > b) return false;
  const dx = Math.max(l + rad - x, 0, x - (r - rad));
  const dy = Math.max(t + rad - y, 0, y - (b - rad));
  return dx * dx + dy * dy <= rad * rad;
}

function colorAt(x, y) {
  if (!inside(x, y, [0, 0, 1, 1], 0.22)) return null;
  if (inside(x, y, [0.39, 0.33, 0.79, 0.83], 0.07)) return WHITE;       // ön sayfa
  if (inside(x, y, [0.33, 0.27, 0.85, 0.89], 0.11)) return VIOLET;      // ayırıcı boşluk
  if (inside(x, y, [0.21, 0.17, 0.61, 0.67], 0.07)) return LILAC;       // arka sayfa
  return VIOLET;
}

function chunk(type, data) {
  const head = Buffer.alloc(4);
  head.writeUInt32BE(data.length);
  const body = Buffer.concat([Buffer.from(type), data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(zlib.crc32(body));
  return Buffer.concat([head, body, crc]);
}

function png(size, S = 4) {
  const raw = Buffer.alloc(size * (size * 4 + 1));
  for (let py = 0; py < size; py++) {
    for (let px = 0; px < size; px++) {
      const sum = [0, 0, 0];
      let hits = 0;
      for (let i = 0; i < S * S; i++) {
        const c = colorAt((px + ((i % S) + 0.5) / S) / size, (py + (Math.floor(i / S) + 0.5) / S) / size);
        if (c) { hits++; c.forEach((v, k) => { sum[k] += v; }); }
      }
      const at = py * (size * 4 + 1) + 1 + px * 4;
      if (hits) sum.forEach((v, k) => { raw[at + k] = Math.round(v / hits); });
      raw[at + 3] = Math.round((hits / (S * S)) * 255);
    }
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(size, 0);
  ihdr.writeUInt32BE(size, 4);
  ihdr.set([8, 6, 0, 0, 0], 8);
  return Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    chunk('IHDR', ihdr), chunk('IDAT', zlib.deflateSync(raw)), chunk('IEND', Buffer.alloc(0)),
  ]);
}

const out = path.join(__dirname, '..', 'src', 'main', 'assets');
fs.mkdirSync(out, { recursive: true });
for (const size of [16, 32, 256]) fs.writeFileSync(path.join(out, `icon-${size}.png`), png(size));
