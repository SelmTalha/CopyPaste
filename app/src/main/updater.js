'use strict';
// Uygulama içi güncelleme. Yeni sürüm otomatik denetlenir; indirme ve kurma kullanıcının onayıyla olur.
// autoUpdater dışarıdan verilir ki electron olmadan sınanabilsin.
const FIRST_CHECK_MS = 30 * 1000;
const INTERVAL_MS = 6 * 3600 * 1000;

function explain(err) {
  const text = `${err?.code || ''} ${err?.message || ''}`;
  if (/ENOTFOUND|ECONN|ETIMEDOUT|EAI_AGAIN|net::|ERR_INTERNET/i.test(text)) return 'Güncelleme sunucusuna ulaşılamadı. İnternet bağlantınızı denetleyin.';
  if (/sha512|checksum/i.test(text)) return 'İndirilen dosya doğrulanamadı ve kurulmadı. Yeniden deneyin.';
  return 'Güncelleme tamamlanamadı. Daha sonra yeniden deneyin.';
}

function createUpdater({ autoUpdater, supported, version, isEnabled, onChange = () => {}, onAvailable = () => {}, log = () => {}, timers = globalThis }) {
  let state = { status: supported ? 'idle' : 'unsupported', current: version, version: null, notes: '', percent: 0, error: '', checkedAt: null };
  let first = null;
  let interval = null;
  let announced = null;
  const set = (patch) => { state = { ...state, ...patch }; onChange(); };
  const busy = () => ['checking', 'downloading', 'ready'].includes(state.status);
  const notesOf = (info) => (Array.isArray(info.releaseNotes) ? info.releaseNotes.map((n) => n.note).join('\n') : info.releaseNotes || '');

  if (supported) {
    autoUpdater.autoDownload = false;
    autoUpdater.autoInstallOnAppQuit = true;
    autoUpdater.allowDowngrade = false;
    autoUpdater.on('update-available', (info) => {
      set({ status: 'available', version: info.version, notes: String(notesOf(info)).slice(0, 20000), checkedAt: Date.now() });
      if (announced !== info.version) { announced = info.version; onAvailable(info.version); }
    });
    autoUpdater.on('update-not-available', () => set({ status: 'none', version: null, notes: '', checkedAt: Date.now() }));
    let shown = -1;
    autoUpdater.on('download-progress', (p) => {
      const percent = Math.floor(p.percent);
      if (percent !== shown) { shown = percent; set({ status: 'downloading', percent }); }
    });
    autoUpdater.on('update-downloaded', () => set({ status: 'ready', percent: 100 }));
    autoUpdater.on('error', (err) => { log('güncelleme hatası', err); set({ status: 'error', error: explain(err) }); });
  }

  const updater = {
    state: () => ({ ...state }),
    async check() {
      if (!supported || busy()) return updater.state();
      set({ status: 'checking', error: '' });
      try { await autoUpdater.checkForUpdates(); } catch (err) { set({ status: 'error', error: explain(err) }); }
      return updater.state();
    },
    async download() {
      if (state.status !== 'available' && !(state.status === 'error' && state.version)) return updater.state();
      set({ status: 'downloading', percent: 0, error: '' });
      try { await autoUpdater.downloadUpdate(); } catch (err) { set({ status: 'error', error: explain(err) }); }
      return updater.state();
    },
    install() {
      if (state.status !== 'ready') throw new Error('Kurulacak güncelleme hazır değil');
      autoUpdater.quitAndInstall(true, true); // sessiz kur, sonra uygulamayı aç
    },
    start() {
      if (!supported || interval) return;
      const auto = () => { if (isEnabled()) updater.check(); };
      first = timers.setTimeout(auto, FIRST_CHECK_MS);
      interval = timers.setInterval(auto, INTERVAL_MS);
    },
    stop() { timers.clearTimeout(first); timers.clearInterval(interval); interval = null; },
  };
  return updater;
}

module.exports = { createUpdater };
