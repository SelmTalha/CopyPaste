// icons/{16,32,48,128}.png üretir: mor yuvarlak kare üzerinde iki beyaz sayfa.
import { writeFileSync, mkdirSync } from 'node:fs';
import { deflateSync, crc32 } from 'node:zlib';

const VIOLET = [0x6d, 0x5d, 0xfc];
const WHITE = [255, 255, 255];
const inRect = (x, y, x0, y0, w, h, r) => {
  const dx = Math.max(x0 + r - x, 0, x - (x0 + w - r));
  const dy = Math.max(y0 + r - y, 0, y - (y0 + h - r));
  return x >= x0 && x <= x0 + w && y >= y0 && y <= y0 + h && dx * dx + dy * dy <= r * r;
};

function colorAt(x, y) { // 0..1 koordinatlar
  if (!inRect(x, y, 0, 0, 1, 1, 0.22)) return null;
  if (inRect(x, y, 0.38, 0.36, 0.40, 0.46, 0.06)) return WHITE;
  if (inRect(x, y, 0.33, 0.31, 0.50, 0.56, 0.09)) return VIOLET; // iki sayfa arasındaki boşluk
  return inRect(x, y, 0.22, 0.18, 0.40, 0.46, 0.06) ? WHITE : VIOLET;
}

function chunk(type, data) {
  const body = Buffer.concat([Buffer.from(type), data]);
  const out = Buffer.alloc(body.length + 8);
  out.writeUInt32BE(data.length, 0);
  body.copy(out, 4);
  out.writeUInt32BE(crc32(body), body.length + 4);
  return out;
}

function png(n) {
  const S = 4;
  const raw = Buffer.alloc(n * (n * 4 + 1));
  for (let y = 0; y < n; y++) {
    for (let x = 0; x < n; x++) {
      const sum = [0, 0, 0];
      let hit = 0;
      for (let i = 0; i < S * S; i++) {
        const c = colorAt((x + ((i % S) + 0.5) / S) / n, (y + (Math.floor(i / S) + 0.5) / S) / n);
        if (c) { hit++; c.forEach((v, k) => { sum[k] += v; }); }
      }
      const o = y * (n * 4 + 1) + 1 + x * 4;
      if (hit) raw.set([...sum.map((v) => Math.round(v / hit)), Math.round((hit * 255) / (S * S))], o);
    }
  }
  const head = Buffer.alloc(13);
  head.writeUInt32BE(n, 0);
  head.writeUInt32BE(n, 4);
  head.set([8, 6, 0, 0, 0], 8);
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    chunk('IHDR', head), chunk('IDAT', deflateSync(raw)), chunk('IEND', Buffer.alloc(0))]);
}

const dir = new URL('../icons/', import.meta.url);
mkdirSync(dir, { recursive: true });
for (const n of [16, 32, 48, 128]) writeFileSync(new URL(`${n}.png`, dir), png(n));
