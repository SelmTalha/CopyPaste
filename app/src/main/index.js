'use strict';
const fs = require('node:fs');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const electron = require('electron');
const { app, BrowserWindow, Menu, Tray, Notification, nativeImage, globalShortcut, dialog, session, nativeTheme } = electron;
const { openStore } = require('../store');
const { openGallery } = require('../gallery');
const { createClipboard, clearExports } = require('../clipboard');
const { createServer } = require('./server');
const { createCleanup } = require('./cleanup');
const { openSettings, validatePatch } = require('./settings');
const { registerScheme, handleClip } = require('./protocol');
const { createUpdater } = require('./updater');
const { refreshExtension, isOurs } = require('./extension-copy');
const { copyItem } = require('./copy-item');
const { registerIpc } = require('./ipc');

if (process.env.COPYPASTE_DATA_DIR) {
  const dir = path.resolve(process.env.COPYPASTE_DATA_DIR);
  fs.mkdirSync(dir, { recursive: true });
  app.setPath('userData', dir);
}
const PORT = Number(process.env.COPYPASTE_PORT) || 47615;
const PAGE = path.join(__dirname, '..', 'renderer', 'index.html');
const asset = (name) => path.join(__dirname, 'assets', name);
const logError = (what, err) => console.error(what, err?.name || 'Error', err?.code || ''); // pano içeriği loglanmaz

let win = null;
let tray = null;
let store = null;
let gallery = null;
let clipboard = null;
let server = null;
let settings = null;
let cleanup = null;
let updater = null;
let notification = null; // tıklama olayı için referans tutulur
let quitting = false;
let cleaned = false;
const warnings = [];

const BACKGROUNDS = { neon: '#060907', yilbasi: '#0d1f1a', sonbahar: '#100906' };
function applyTheme(theme) {
  nativeTheme.themeSource = theme in BACKGROUNDS ? 'dark' : theme; // başlık çubuğu da uyar
  win?.setBackgroundColor(background(theme));
}
const background = (theme) => BACKGROUNDS[theme] || (nativeTheme.shouldUseDarkColors ? '#17161c' : '#f7f7f9');

function showWindow() {
  if (!win) return;
  if (win.isMinimized()) win.restore();
  win.show();
  win.focus();
}

function openSection(section) {
  if (!win) return;
  showWindow();
  const send = () => win.webContents.send('navigate', section);
  if (win.webContents.isLoading()) win.webContents.once('did-finish-load', send);
  else send();
}

const notify = (change) => win?.webContents.send('change', change);
const extensionSource = () => (app.isPackaged ? path.join(process.resourcesPath, 'extension') : path.join(app.getAppPath(), '..', 'extension'));
// Kullanıcı kopyayı silmişse arayüz ve düğmeler uygulamayla gelen klasöre döner.
const extensionCopy = () => { const dir = settings.get().extensionCopy; return dir && isOurs(dir) ? dir : null; };
const getSettings = () => ({ ...settings.public(), extensionCopy: extensionCopy(), warnings: [...warnings] });

function createWindow(hidden) {
  const { theme, corners } = settings.get();
  applyTheme(theme);
  win = new BrowserWindow({
    width: 1100, height: 720, minWidth: 760, minHeight: 480, show: false,
    title: 'CopyPaste', backgroundColor: background(theme), icon: nativeImage.createFromPath(asset('icon-256.png')),
    webPreferences: { preload: path.join(__dirname, 'preload.js'), contextIsolation: true, sandbox: true, nodeIntegration: false },
  });
  // Pencere hiçbir yere gitmez; kayıtlı sayfadaki bağlantılar tarayıcıda açılır.
  const openOutside = (url) => { if (/^https?:\/\//i.test(url)) electron.shell.openExternal(url).catch((err) => logError('bağlantı açılamadı', err)); };
  win.webContents.setWindowOpenHandler(({ url }) => { openOutside(url); return { action: 'deny' }; });
  win.webContents.on('will-frame-navigate', (e) => {
    if (e.frame !== win.webContents.mainFrame && /^(clip:\/\/page\/|about:)/.test(e.url)) return;
    e.preventDefault();
    if (e.frame !== win.webContents.mainFrame) openOutside(e.url);
  });
  win.once('ready-to-show', () => { if (!hidden) win.show(); });
  win.on('close', (e) => {
    if (quitting) return;
    e.preventDefault();
    win.hide();
  });
  win.loadFile(PAGE, { query: { theme, corners } }).catch((err) => logError('arayüz yüklenemedi', err));
}

function updateTray() {
  const { paused } = settings.get();
  tray.setToolTip(paused ? 'CopyPaste (duraklatıldı)' : 'CopyPaste');
  tray.setContextMenu(Menu.buildFromTemplate([
    { label: 'Aç', click: showWindow },
    { label: paused ? 'Yakalamayı sürdür' : 'Yakalamayı duraklat', click: () => trySet({ paused: !paused }) },
    { label: 'Depolama ve temizlik…', click: () => openSection('settings') },
    { label: 'Güncellemeleri denetle…', click: () => { openSection('update'); updater.check(); } },
    { type: 'separator' },
    { label: 'Çıkış', click: () => app.quit() },
  ]));
}

function createTray() {
  const icon = nativeImage.createFromPath(asset('icon-16.png'));
  icon.addRepresentation({ scaleFactor: 2, buffer: fs.readFileSync(asset('icon-32.png')) });
  tray = new Tray(icon);
  tray.on('click', showWindow);
  updateTray();
}

function registerShortcut(accelerator) {
  try {
    return globalShortcut.register(accelerator, () => (win.isVisible() && win.isFocused() ? win.hide() : showWindow()));
  } catch {
    return false;
  }
}

function setSettings(patch) {
  validatePatch(patch);
  const before = { ...settings.get() };
  if (patch.shortcut !== undefined && (patch.shortcut !== before.shortcut || !globalShortcut.isRegistered(before.shortcut))) {
    if (!registerShortcut(patch.shortcut)) throw new Error('Bu kısayol kaydedilemedi; başka bir uygulama kullanıyor olabilir.');
    if (patch.shortcut !== before.shortcut) globalShortcut.unregister(before.shortcut);
    const i = warnings.findIndex((w) => w.startsWith('Kısayol'));
    if (i >= 0) warnings.splice(i, 1);
  }
  settings.set(patch);
  const now = settings.get();
  if (patch.theme !== undefined) applyTheme(now.theme);
  if (patch.paused !== undefined) clipboard.setPaused(now.paused);
  if (patch.maxItemMB !== undefined) store.maxItemBytes = now.maxItemMB * 1024 * 1024;
  if (patch.launchAtLogin !== undefined) {
    app.setLoginItemSettings({
      openAtLogin: now.launchAtLogin,
      args: app.isPackaged ? ['--hidden'] : [`"${app.getAppPath()}"`, '--hidden'],
    });
  }
  updateTray();
  notify({ reason: 'settings' });
  return getSettings();
}

function trySet(patch) {
  try { setSettings(patch); } catch (err) { logError('ayar kaydedilemedi', err); }
}

async function confirmPair(origin) {
  showWindow();
  const { response } = await dialog.showMessageBox(win, {
    type: 'question',
    title: 'CopyPaste',
    message: 'Bir Chrome eklentisi bağlanmak istiyor',
    detail: `${origin}\n\nİzin verirseniz eklenti kopyalama geçmişinizi gösterebilir, kopyalayabilir, çöpe atabilir ve Site Galerisi\u2019ne sayfa kaydedebilir. Bu isteği siz başlatmadıysanız reddedin.`,
    buttons: ['İzin ver', 'Reddet'],
    defaultId: 1,
    cancelId: 1,
    noLink: true,
  });
  if (response !== 0) return false;
  setImmediate(() => notify({ reason: 'settings' }));
  return true;
}

function warnStorage({ totalBytes }) {
  notify({ reason: 'storage' });
  if (!Notification.isSupported()) return;
  notification = new Notification({
    title: 'CopyPaste depolama uyarısı',
    body: `Geçmiş ${Math.round(totalBytes / 1024 / 1024)} MB yer kaplıyor. Temizlemek için tıklayın.`,
    icon: asset('icon-256.png'),
  });
  notification.on('click', () => openSection('settings'));
  notification.show();
}

function announceUpdate(version) {
  if (!Notification.isSupported()) return;
  notification = new Notification({ title: `CopyPaste ${version} hazır`, body: 'Yenilikleri görmek ve güncellemek için tıklayın.', icon: asset('icon-256.png') });
  notification.on('click', () => openSection('update'));
  notification.show();
}

async function start() {
  const userData = app.getPath('userData');
  const { paused, maxItemMB, shortcut } = settings.get();
  store = await openStore(path.join(userData, 'vault'), { maxItemBytes: maxItemMB * 1024 * 1024 });
  store.on('change', notify);
  gallery = await openGallery(path.join(userData, 'Site Galerisi'));
  gallery.on('change', notify);

  clipboard = createClipboard({ electron: { clipboard: electron.clipboard, nativeImage, ClipboardItem: electron.ClipboardItem } });
  clipboard.on('copy', (payload) => { store.add(payload).catch((err) => logError('öğe kaydedilemedi', err)); });
  clipboard.on('error', (err) => logError('pano hatası', err));

  cleanup = createCleanup({
    store, settings, log: logError, onWarning: warnStorage,
    onDone: () => { clearExports(); notify({ reason: 'storage' }); },
  });

  app.setAppUserModelId('com.copypaste.app');
  session.defaultSession.setPermissionRequestHandler((_wc, _permission, callback) => callback(false));
  session.defaultSession.setPermissionCheckHandler(() => false);
  Menu.setApplicationMenu(null);
  handleClip(store, gallery);
  if (settings.get().installed?.version !== app.getVersion()) {
    settings.setInstalled({ version: app.getVersion(), at: Date.now(), releasedAt: null }); // yeni sürümün ilk açılışı
  }
  updater = createUpdater({
    installed: settings.get().installed,
    onReleased: (releasedAt) => settings.setInstalled({ ...settings.get().installed, releasedAt }),
    releaseDate: async (version) => {
      const res = await electron.net.fetch(`https://api.github.com/repos/SelmTalha/CopyPaste/releases/tags/v${version}`, { signal: AbortSignal.timeout(8000) });
      return (res.ok && Date.parse((await res.json()).published_at)) || null;
    },
    // Yalnızca kurulum dosyasıyla kurulan uygulama kendini güncelleyebilir.
    supported: app.isPackaged && fs.existsSync(path.join(path.dirname(app.getPath('exe')), 'Uninstall CopyPaste.exe')),
    autoUpdater: app.isPackaged ? require('electron-updater').autoUpdater : null,
    version: app.getVersion(), isEnabled: () => settings.get().autoUpdateCheck, log: logError,
    onChange: () => notify({ reason: 'update' }), onAvailable: announceUpdate,
  });
  registerIpc({
    updater, extensionSource, extensionCopy, store, gallery, settings, clipboard, cleanup, pageUrl: pathToFileURL(PAGE).href, getWindow: () => win, getSettings, setSettings,
    revokeExtension: (origin) => { settings.revoke(origin); notify({ reason: 'settings' }); return getSettings(); },
  });
  createWindow(process.argv.includes('--hidden'));
  createTray();
  if (!registerShortcut(shortcut)) warnings.push(`Kısayol kaydedilemedi: ${shortcut}`);

  refreshExtension(extensionSource(), extensionCopy()).catch((err) => logError('eklenti kopyası yenilenemedi', err));
  await clearExports();
  clipboard.setPaused(paused);
  clipboard.start();
  cleanup.start();
  updater.start();
  electron.powerMonitor.on('resume', () => cleanup.check());

  server = createServer({
    store, gallery, settings, version: app.getVersion(), port: PORT, confirmPair,
    copyItem: (item) => copyItem({ store, clipboard }, item),
    getMaxBytes: () => settings.get().maxItemMB * 1024 * 1024,
  });
  try {
    await server.start();
  } catch (err) {
    logError('sunucu başlatılamadı', err);
    warnings.push(`${PORT} portu açılamadı; Chrome eklentisi bağlanamaz.`);
    notify({ reason: 'settings' });
  }
}

async function shutdown() {
  globalShortcut.unregisterAll();
  try { clipboard?.stop(); } catch (err) { logError('pano durdurulamadı', err); }
  await server?.stop();
  updater?.stop();
  await cleanup?.stop();
  await gallery?.close();
  await store?.close();
}

registerScheme();
// Hızlandırma yalnızca uygulama hazır olmadan kapatılabilir; bu yüzden ayar erken okunur.
settings = openSettings(app.getPath('userData'));
if (!settings.get().hardwareAcceleration) app.disableHardwareAcceleration();
if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  app.on('second-instance', showWindow);
  app.on('window-all-closed', () => {});
  app.on('before-quit', (e) => {
    quitting = true;
    if (cleaned) return;
    e.preventDefault();
    shutdown()
      .catch((err) => logError('kapanış hatası', err))
      .finally(() => { cleaned = true; app.quit(); });
  });
  app.whenReady().then(start).catch((err) => {
    logError('başlatılamadı', err);
    dialog.showErrorBox('CopyPaste başlatılamadı', String(err?.message || err));
    app.quit();
  });
}
