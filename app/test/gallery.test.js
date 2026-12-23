'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { openGallery } = require('../src/gallery');

const html = (body) => `<!DOCTYPE html><html><head><title>x</title></head><body>${body}</body></html>`;
async function setup(t) {
  const dir = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'cp-gal-')), 'Site Galerisi');
  t.after(() => fs.rmSync(path.dirname(dir), { recursive: true, force: true }));
  return { dir, gallery: await openGallery(dir) };
}

test('sayfa ay klasörüne okunur adla yazılır, yeniden açılınca bulunur', async (t) => {
  const { dir, gallery } = await setup(t);
  const url = 'https://ornek.com/yazi--1';
  const a = await gallery.add({ url, title: 'Işık: neden/nasıl?', html: html('bir') });
  const b = await gallery.add({ url, title: 'Işık: neden/nasıl?', html: html('iki') });
  assert.match(a.file, /^\d{4}-\d{2} \p{L}+\/Işık neden nasıl\.html$/u);
  assert.match(b.file, /Işık neden nasıl \(2\)\.html$/);
  const saved = fs.readFileSync(gallery.pagePath(a.id), 'utf8');
  assert.match(saved, /<head><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="default-src 'none'/);
  assert.equal(saved.match(/<!--.*?-->/)[0].includes('yazi%2D%2D1'), true);
  await gallery.setPreview(a.id, Buffer.from([0xff, 0xd8, 0xff]));

  const next = await openGallery(dir);
  assert.equal(next.list().length, 2);
  assert.equal(next.list({ query: 'ışık' }).length, 2);
  assert.equal(next.list({ query: 'yok' }).length, 0);
  assert.ok(fs.existsSync(next.previewPath(a.id)));
  assert.equal(next.previewPath(b.id), null);
});

test('silme dosyayı çöpe verir; elle silinen sayfa listeden düşer', async (t) => {
  const { gallery } = await setup(t);
  const add = (title) => gallery.add({ url: 'https://ornek.com/', title, html: html(title) });
  const [a, b, c] = [await add('a'), await add('b'), await add('con')];
  assert.match(c.file, /Sayfa con\.html$/);
  await assert.rejects(gallery.remove(a.id, async () => { throw new Error('kilitli'); }), /kilitli/);
  assert.equal(gallery.count(), 3); // çöpe taşınamadıysa kayıt durur
  const discarded = [];
  await gallery.remove(a.id, async (file) => { discarded.push(path.basename(file)); fs.rmSync(file); });
  assert.deepEqual(discarded, ['a.html']);
  fs.rmSync(gallery.pagePath(b.id));
  assert.deepEqual(gallery.list().map((p) => p.id), [c.id]);
});

test('galeri dışına çıkan ya da bozuk kayıt okunmaz, head içermeyen sayfa alınmaz', async (t) => {
  const { dir, gallery } = await setup(t);
  const { id } = await gallery.add({ url: 'https://ornek.com/', title: 'x', html: html('x') });
  const info = path.join(dir, '.bilgi', `${id}.json`);
  fs.writeFileSync(path.join(path.dirname(dir), 'disari.html'), 'gizli');
  fs.writeFileSync(info, JSON.stringify({ ...JSON.parse(fs.readFileSync(info)), file: '../disari.html' }));
  fs.writeFileSync(path.join(dir, '.bilgi', '20260101T000000000-abcdef.json'), '{bozuk');
  const next = await openGallery(dir);
  assert.equal(next.pagePath(id), null);
  assert.equal(next.count(), 0);
  await assert.rejects(gallery.add({ url: 'https://ornek.com/', title: 'y', html: '<p>başsız</p>' }), /Geçersiz/);
});
