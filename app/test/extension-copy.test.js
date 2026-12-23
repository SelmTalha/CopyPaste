'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { saveExtension, refreshExtension, FOLDER } = require('../src/main/extension-copy');
const { openSettings } = require('../src/main/settings');

const SOURCE = path.join(__dirname, '..', '..', 'extension');
function temp(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cp-ext-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

test('eklenti seçilen yere eksiksiz kaydedilir', async (t) => {
  const dir = await saveExtension(SOURCE, temp(t));
  const m = JSON.parse(fs.readFileSync(path.join(dir, 'manifest.json'), 'utf8'));
  for (const f of [m.background.service_worker, m.action.default_popup, ...m.content_scripts[0].js, ...Object.values(m.icons)]) {
    assert.ok(fs.existsSync(path.join(dir, f)), f);
  }
  assert.ok(!fs.existsSync(path.join(dir, 'test')));
  await saveExtension(SOURCE, path.dirname(dir)); // yeniden indirmek sorun çıkarmaz
});

test('aynı adlı yabancı klasöre dokunmaz', async (t) => {
  const parent = temp(t);
  const dir = path.join(parent, FOLDER);
  fs.mkdirSync(dir);
  fs.writeFileSync(path.join(dir, 'notlar.txt'), 'x');
  await assert.rejects(saveExtension(SOURCE, parent), /başka bir klasör/);
  assert.deepEqual(fs.readdirSync(dir), ['notlar.txt']);
  assert.equal(await refreshExtension(SOURCE, dir), false);
});

test('eski kopya yenilenir, silinmiş kopya geri gelmez', async (t) => {
  const dir = await saveExtension(SOURCE, temp(t));
  assert.equal(await refreshExtension(SOURCE, dir), false);
  const file = path.join(dir, 'manifest.json');
  const m = JSON.parse(fs.readFileSync(file, 'utf8'));
  fs.writeFileSync(file, JSON.stringify({ ...m, version: '0.0.1' }));
  assert.equal(await refreshExtension(SOURCE, dir), true);
  assert.equal(JSON.parse(fs.readFileSync(file, 'utf8')).version, m.version);
  fs.rmSync(dir, { recursive: true });
  assert.equal(await refreshExtension(SOURCE, dir), false);
  assert.ok(!fs.existsSync(dir));
});

test('indirilen yer ayarlarda kalır, arayüzden değiştirilemez', (t) => {
  const dir = temp(t);
  const s = openSettings(dir);
  s.setExtensionCopy('C:\\x');
  assert.equal(openSettings(dir).get().extensionCopy, 'C:\\x');
  assert.throws(() => s.set({ extensionCopy: 'C:\\y' }));
});
