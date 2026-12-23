'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createCleanup } = require('../src/main/cleanup');
const { openSettings } = require('../src/main/settings');

const DAY = 86400000;
const at = (day, h, m = 0) => new Date(2026, 5, day, h, m).getTime();

function setup(t, start = at(10, 12)) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cp-clean-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const env = { time: start, purged: [], before: [], warned: 0, total: 0, fail: false, ticks: 0, dir };
  env.store = {
    expired: ({ before }) => { env.before.push(before); return { ids: ['a'], bytes: 5 }; },
    purge: async (ids) => { if (env.fail) throw new Error('x'); env.purged.push(ids); },
    stats: async () => ({ totalBytes: env.total }),
  };
  env.open = () => {
    env.settings = openSettings(dir);
    env.cleanup = createCleanup({
      store: env.store, settings: env.settings, now: () => env.time, onWarning: () => env.warned++,
      timers: { setInterval: () => ++env.ticks, clearInterval: () => {} },
    });
    return env.cleanup;
  };
  env.open();
  env.go = async (time) => { env.time = time; await env.cleanup.check(); };
  return env;
}

test('first install deletes nothing, then runs at the scheduled time once', async (t) => {
  const e = setup(t);
  await e.cleanup.start();
  assert.equal(e.settings.get().lastCleanupAt, at(10, 12));
  assert.equal(e.cleanup.nextCleanupAt(), at(11, 3));
  await e.go(at(11, 2, 59));
  assert.equal(e.purged.length, 0);
  await e.go(at(11, 3));
  assert.equal(e.purged.length, 1);
  assert.equal(e.before.at(-1), at(11, 3) - 3 * DAY);
  assert.equal(e.settings.get().lastCleanupAt, at(11, 3));
  await e.go(at(11, 3, 1));
  await e.go(at(11, 23));
  assert.equal(e.purged.length, 1);
});

test('a missed run happens once at startup', async (t) => {
  const e = setup(t);
  await e.cleanup.start();
  await e.cleanup.stop();
  e.time = at(20, 9);
  await e.open().start();
  await e.go(at(20, 9, 1));
  assert.equal(e.purged.length, 1);
});

test('retentionDays 0 never deletes automatically; manual 0 deletes all unpinned', async (t) => {
  const e = setup(t);
  e.settings.set({ retentionDays: 0 }, e.time);
  await e.cleanup.start();
  await e.go(at(20, 9));
  assert.equal(e.purged.length, 0);
  assert.equal(e.cleanup.nextCleanupAt(), null);
  assert.deepEqual(await e.cleanup.runNow(0), { count: 1, bytes: 5 });
  assert.equal(e.before.at(-1), at(20, 9) + 1);
});

test('changing settings does not delete immediately', async (t) => {
  const e = setup(t);
  await e.cleanup.start();
  e.settings.set({ cleanupTime: '11:00', retentionDays: 1 }, e.time);
  await e.go(at(10, 12, 1));
  assert.equal(e.purged.length, 0);
  await e.go(at(11, 11));
  assert.equal(e.purged.length, 1);
});

test('failure keeps lastCleanupAt and retries after 10 minutes', async (t) => {
  const e = setup(t);
  await e.cleanup.start();
  e.fail = true;
  await e.go(at(11, 3));
  assert.equal(e.settings.get().lastCleanupAt, at(10, 12));
  e.fail = false;
  await e.go(at(11, 3, 9));
  assert.equal(e.purged.length, 0);
  await e.go(at(11, 3, 10));
  assert.equal(e.purged.length, 1);
});

test('storage warning at most once a day, also across restarts', async (t) => {
  const e = setup(t);
  e.total = 3000 * 1024 * 1024;
  await e.cleanup.start();
  await e.go(at(10, 13));
  await e.open().start();
  assert.equal(e.warned, 1);
  await e.go(at(11, 12, 30));
  assert.equal(e.warned, 2);
});

test('read-only stamps cannot be patched', (t) => {
  const e = setup(t);
  assert.throws(() => e.settings.set({ lastCleanupAt: 1 }));
  assert.throws(() => e.settings.set({ cleanupTime: '24:00' }));
});
