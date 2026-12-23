'use strict';
const test = require('node:test');
const assert = require('node:assert');
const { EventEmitter } = require('node:events');
const { createUpdater } = require('../src/main/updater');

function setup(over = {}) {
  const au = new EventEmitter();
  const calls = [];
  au.checkForUpdates = async () => { calls.push('check'); au.emit('update-available', { version: '9.0.0', releaseNotes: '<p>Yeni</p>' }); };
  au.downloadUpdate = async () => { calls.push('download'); au.emit('download-progress', { percent: 41.7 }); au.emit('update-downloaded', {}); };
  au.quitAndInstall = (...a) => calls.push(['install', ...a]);
  const seen = [];
  const u = createUpdater({ autoUpdater: au, supported: true, version: '1.0.0', isEnabled: () => true, onAvailable: (v) => seen.push(v), ...over });
  return { au, calls, seen, u };
}

test('denetle, onayla indir, kur', async () => {
  const { au, calls, seen, u } = setup();
  assert.equal(au.autoDownload, false);
  assert.throws(() => u.install());
  assert.equal((await u.check()).status, 'available');
  assert.deepEqual(calls, ['check']); // kendiliğinden indirmez
  await u.check();
  assert.deepEqual(seen, ['9.0.0']); // aynı sürüm bir kez bildirilir
  assert.equal((await u.download()).status, 'ready');
  assert.equal((await u.check()).status, 'ready');
  u.install();
  assert.deepEqual(calls.at(-1), ['install', true, true]);
});

test('hata okunur bir mesaja çevrilir ve yeniden denenebilir', async () => {
  const { au, u } = setup();
  au.checkForUpdates = async () => { throw new Error('net::ERR_INTERNET_DISCONNECTED'); };
  const s = await u.check();
  assert.equal(s.status, 'error');
  assert.match(s.error, /ulaşılamadı/);
  au.checkForUpdates = async () => au.emit('update-not-available', {});
  assert.equal((await u.check()).status, 'none');
});

test('kapalıyken ve desteklenmeyen kurulumda otomatik denetlemez', async () => {
  const fired = [];
  const timers = { setTimeout: (f) => { fired.push(f); return 1; }, setInterval: (f) => { fired.push(f); return 2; }, clearTimeout() {}, clearInterval() {} };
  const a = setup({ timers, isEnabled: () => false });
  a.u.start(); fired.forEach((f) => f());
  assert.deepEqual(a.calls, []);
  const b = setup({ supported: false });
  assert.equal((await b.u.check()).status, 'unsupported');
  assert.deepEqual(b.calls, []);
});
