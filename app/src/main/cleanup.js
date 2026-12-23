'use strict';
// Saklama süresi temizliği ve depolama uyarısı. Electron'a bağımlı değildir.

const DAY = 24 * 3600 * 1000;
const TICK_MS = 60 * 1000;
const MEASURE_MS = 10 * 60 * 1000;
const RETRY_MS = 10 * 60 * 1000;

// `at` anına göre `offset` gün ötedeki yerel HH:MM (yaz saati Date alanlarıyla çözülür)
function atTime(at, time, offset) {
  const [h, m] = time.split(':').map(Number);
  const d = new Date(at);
  return new Date(d.getFullYear(), d.getMonth(), d.getDate() + offset, h, m).getTime();
}
const previousRun = (at, time) => (atTime(at, time, 0) <= at ? atTime(at, time, 0) : atTime(at, time, -1));
const nextRun = (at, time) => (atTime(at, time, 0) > at ? atTime(at, time, 0) : atTime(at, time, 1));

function createCleanup({
  store, settings, now = Date.now, onDone = () => {}, onWarning = () => {},
  timers = { setInterval, clearInterval }, log = () => {},
}) {
  let timer = null;
  let chain = Promise.resolve(); // aynı anda tek temizlik
  let checking = null;
  let retryAt = 0;
  let measuredAt = -Infinity;

  const cutoff = (days) => (days === 0 ? now() + 1 : now() - days * DAY);

  function due() {
    const { retentionDays, cleanupTime, lastCleanupAt, scheduleChangedAt } = settings.get();
    if (!retentionDays || lastCleanupAt === null) return false;
    return Math.max(lastCleanupAt, scheduleChangedAt || 0) < previousRun(now(), cleanupTime);
  }

  function preview(days) {
    const { ids, bytes } = store.expired({ before: cutoff(days) });
    return { count: ids.length, bytes };
  }

  async function measure() {
    measuredAt = now();
    const stats = await store.stats();
    const { storageWarnMB, lastWarnAt } = settings.get();
    if (stats.totalBytes >= storageWarnMB * 1024 * 1024 && (lastWarnAt === null || now() - lastWarnAt >= DAY)) {
      settings.stamp('lastWarnAt', now());
      onWarning(stats);
    }
  }

  function purge(days) {
    const job = chain.then(async () => {
      const { ids, bytes } = store.expired({ before: cutoff(days) });
      if (ids.length) await store.purge(ids);
      const result = { count: ids.length, bytes };
      onDone(result);
      await measure().catch((err) => log('depolama ölçülemedi', err));
      return result;
    });
    chain = job.catch(() => {});
    return job;
  }

  async function runCheck() {
    if (due() && now() >= retryAt) {
      const started = now();
      try {
        await purge(settings.get().retentionDays);
        settings.stamp('lastCleanupAt', started);
        retryAt = 0;
      } catch (err) {
        retryAt = now() + RETRY_MS;
        log('temizlik başarısız', err);
      }
    }
    if (now() - measuredAt >= MEASURE_MS) await measure().catch((err) => log('depolama ölçülemedi', err));
  }

  function check() {
    checking ||= runCheck().catch((err) => log('temizlik denetimi başarısız', err)).finally(() => { checking = null; });
    return checking;
  }

  return {
    check,
    preview,
    async runNow(days = settings.get().retentionDays || undefined) {
      return days === undefined ? { count: 0, bytes: 0 } : purge(days);
    },
    nextCleanupAt() {
      const { retentionDays, cleanupTime } = settings.get();
      if (!retentionDays) return null;
      return due() ? Math.max(now(), retryAt) : nextRun(now(), cleanupTime);
    },
    start() {
      if (timer) return Promise.resolve();
      if (settings.get().lastCleanupAt === null) settings.stamp('lastCleanupAt', now());
      timer = timers.setInterval(check, TICK_MS);
      return check();
    },
    async stop() {
      if (timer) timers.clearInterval(timer);
      timer = null;
      await checking;
      await chain;
    },
  };
}

module.exports = { createCleanup, previousRun, nextRun };
