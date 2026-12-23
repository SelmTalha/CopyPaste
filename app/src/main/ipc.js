'use strict';
const fs = require('node:fs');
const path = require('node:path');
const { app, ipcMain, dialog, shell } = require('electron');
const { ID_RE } = require('./protocol');
const { copyItem, originalOf, missing } = require('./copy-item');
const { saveExtension } = require('./extension-copy');

const TYPES = ['text', 'link', 'image', 'video', 'file'];
const READ_TEXT_CAP = 5 * 1024 * 1024;
const int = (v, min, max, def) => (Number.isInteger(v) ? Math.min(max, Math.max(min, v)) : def);

function safeName(name, ext) {
  let base = String(name || '').replace(/[\x00-\x1f<>:"/\\|?*]+/g, ' ').trim().slice(0, 80).replace(/[. ]+$/, '');
  if (!base || /^(con|prn|aux|nul|com\d|lpt\d)(\.|$)/i.test(base)) base = `copypaste ${base}`.trim();
  const e = /^[a-z0-9]{1,10}$/i.test(ext || '') ? `.${ext}` : '';
  return base.toLowerCase().endsWith(e.toLowerCase()) ? base : base + e;
}

function registerIpc({ updater, extensionSource, extensionCopy, store, gallery, settings, clipboard, cleanup, pageUrl, getWindow, getSettings, setSettings, revokeExtension }) {
  const handle = (name, fn) => ipcMain.handle(`api:${name}`, (event, ...args) => {
    const frame = event.senderFrame;
    if (!frame || frame !== getWindow()?.webContents.mainFrame || frame.url.split(/[?#]/)[0] !== pageUrl) {
      throw new Error('Yetkisiz istek');
    }
    return fn(...args);
  });
  const checkId = (id) => {
    if (typeof id !== 'string' || !ID_RE.test(id)) throw new Error('Geçersiz öğe');
    return id;
  };
  const checkDays = (d) => {
    if (!Number.isInteger(d) || d < 0 || d > 365) throw new Error('Geçersiz gün sayısı');
    return d;
  };
  const getItem = (id) => {
    const item = store.get(checkId(id));
    if (!item) throw new Error('Öğe bulunamadı');
    return item;
  };

  handle('list', (o) => {
    const opts = {
      trash: o?.trash === true,
      limit: int(o?.limit, 1, 1000, 100),
      offset: int(o?.offset, 0, Number.MAX_SAFE_INTEGER, 0),
    };
    if (TYPES.includes(o?.type)) opts.type = o.type;
    if (typeof o?.query === 'string') opts.query = o.query.slice(0, 500);
    if (typeof o?.pinned === 'boolean') opts.pinned = o.pinned;
    return store.list(opts);
  });
  handle('get', (id) => store.get(checkId(id)) ?? null);
  handle('readText', async (id) => {
    const item = getItem(id);
    if (item.type !== 'text' && item.type !== 'link') throw new Error('Metin öğesi değil');
    if (item.contentMissing) return item.text || '';
    return (await store.readContent(id)).subarray(0, READ_TEXT_CAP).toString('utf8');
  });
  handle('counts', () => ({ ...store.counts(), gallery: gallery.count() }));
  handle('stats', () => store.stats());

  handle('copy', async (id) => {
    const item = getItem(id);
    await copyItem({ store, clipboard }, item);
    return true;
  });
  handle('pin', async (id, pinned) => { getItem(id); await store.setPinned(id, pinned === true); });
  handle('trash', async (id) => { getItem(id); await store.trash(id); });
  handle('restore', async (id) => { getItem(id); await store.restore(id); });
  handle('purge', async (ids) => {
    if (ids !== 'trash') {
      if (!Array.isArray(ids)) throw new Error('Geçersiz istek');
      ids.forEach(checkId);
    }
    await store.purge(ids);
  });

  handle('saveAs', async (id) => {
    const item = getItem(id);
    const source = item.contentMissing ? originalOf(item) : null;
    if (item.contentMissing && !source) throw missing();
    const { canceled, filePath } = await dialog.showSaveDialog(getWindow(), {
      defaultPath: path.join(app.getPath('downloads'), safeName(item.fileName || item.title, item.ext)),
    });
    if (canceled || !filePath) return false;
    if (source) await fs.promises.copyFile(source, filePath);
    else await fs.promises.writeFile(filePath, await store.readContent(id));
    return true;
  });
  handle('reveal', (id) => {
    const item = getItem(id);
    const target = originalOf(item) || store.contentPath(id);
    if (!target || !fs.existsSync(target)) return false;
    shell.showItemInFolder(path.normalize(target));
    return true;
  });
  handle('openUrl', async (url) => {
    const u = new URL(String(url));
    if (u.protocol !== 'http:' && u.protocol !== 'https:') throw new Error('Yalnızca http/https açılabilir');
    await shell.openExternal(u.href);
  });

  // Site Galerisi
  const pageFile = (id) => {
    const file = gallery.pagePath(checkId(id));
    if (!file) throw new Error('Sayfanın dosyası bulunamadı');
    return file;
  };
  const openPath = async (target) => { if (await shell.openPath(target)) throw new Error('Açılamadı'); };
  handle('pages', (o) => gallery.list({ query: typeof o?.query === 'string' ? o.query.slice(0, 500) : '' }));
  handle('openPage', (id) => openPath(pageFile(id))); // varsayılan tarayıcı, internet adresi değil dosyanın kendisi
  handle('revealPage', (id) => { shell.showItemInFolder(pageFile(id)); });
  handle('removePage', (id) => gallery.remove(checkId(id), (file) => shell.trashItem(file)));
  handle('openGalleryFolder', () => openPath(gallery.dir));

  handle('storage', async () => {
    const [stats, galleryBytes] = await Promise.all([store.stats(), gallery.bytes()]);
    const { storageWarnMB, lastCleanupAt, retentionDays } = settings.get();
    const limitBytes = storageWarnMB * 1024 * 1024;
    return {
      ...stats, gallery: { items: gallery.count(), bytes: galleryBytes }, limitBytes, over: stats.totalBytes >= limitBytes,
      nextCleanupAt: cleanup.nextCleanupAt(), lastCleanupAt, retentionDays,
    };
  });
  handle('cleanupPreview', (days) => cleanup.preview(checkDays(days)));
  handle('runCleanup', (days) => cleanup.runNow(checkDays(days)));

  handle('getSettings', getSettings);
  handle('setSettings', setSettings);
  handle('revokeExtension', (origin) => {
    if (typeof origin !== 'string') throw new Error('Geçersiz istek');
    return revokeExtension(origin);
  });
  const extensionDir = () => extensionCopy() || extensionSource();
  handle('saveExtension', async () => {
    const { canceled, filePaths } = await dialog.showOpenDialog(getWindow(), {
      title: 'Eklenti nereye kaydedilsin?', buttonLabel: 'Buraya kaydet',
      defaultPath: app.getPath('downloads'), properties: ['openDirectory', 'createDirectory'],
    });
    if (canceled || !filePaths[0]) return null;
    const dir = await saveExtension(extensionSource(), filePaths[0]);
    settings.setExtensionCopy(dir);
    shell.showItemInFolder(dir);
    return dir;
  });
  handle('copyExtensionPath', () => clipboard.write({ item: { type: 'text', text: extensionDir() } })); // geçmişe eklenmez
  handle('updateState', () => updater.state());
  handle('updateCheck', () => updater.check());
  handle('updateDownload', () => updater.download());
  handle('updateInstall', () => updater.install());
  handle('openExtensionFolder', async () => {
    const error = await shell.openPath(extensionDir());
    if (error) throw new Error('Eklenti klasörü açılamadı');
  });
  handle('hideWindow', () => getWindow()?.hide());
}

module.exports = { registerIpc };
