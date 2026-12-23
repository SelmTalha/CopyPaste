'use strict';
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { EventEmitter } = require('node:events');
const { atomicWrite, readOrNull, names, dirBytes } = require('../store/files');

const fsp = fs.promises;
const ID = /^[0-9]{8}T[0-9]{9}-[0-9a-f]{6}$/;
const INFO = '.bilgi'; // başlık, adres ve önizlemeler; sayfaların kendisi ay klasörlerindedir
const MONTHS = ['Ocak', 'Şubat', 'Mart', 'Nisan', 'Mayıs', 'Haziran', 'Temmuz', 'Ağustos', 'Eylül', 'Ekim', 'Kasım', 'Aralık'];
// Kayıtlı sayfa betik çalıştıramaz, internete çıkamaz, form gönderemez.
const PAGE_CSP = "default-src 'none'; img-src data:; media-src data:; font-src data:; style-src 'unsafe-inline' data:; form-action 'none'; base-uri 'none'";

const two = (n) => String(n).padStart(2, '0');
const fold = (s) => s.toLocaleLowerCase('tr').replace(/ı/g, 'i');
const monthFolder = (d) => `${d.getFullYear()}-${two(d.getMonth() + 1)} ${MONTHS[d.getMonth()]}`;

function fileTitle(title) {
  const base = String(title || '').replace(/[\x00-\x1f<>:"/\\|?*]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 80).replace(/[. ]+$/, '');
  return !base || /^(con|prn|aux|nul|com\d|lpt\d)(\.|$)/i.test(base) ? `Sayfa ${base}`.trim() : base;
}

function seal(html, url, at) {
  const note = `<!-- CopyPaste ile kaydedildi: ${at.toISOString()} | ${url.replace(/--/g, '%2D%2D').replace(/[<>]/g, '')} -->`;
  let found = false;
  const out = html.replace(/<head(?:\s[^>]*)?>/i, (head) => {
    found = true;
    return `${head}<meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="${PAGE_CSP}">${note}`;
  });
  if (!found) throw new Error('Geçersiz sayfa');
  return out;
}

class Gallery extends EventEmitter {
  constructor(dir) {
    super();
    this.dir = path.resolve(dir);
    this.pages = new Map();
    this.tail = Promise.resolve();
  }

  _info(name) { return path.join(this.dir, INFO, name); }

  _queue(job) {
    const run = this.tail.then(job);
    this.tail = run.catch(() => {});
    return run;
  }

  async _open() {
    await fsp.mkdir(this._info(''), { recursive: true });
    for (const name of await names(this._info(''))) {
      const id = name.slice(0, -5);
      if (!name.endsWith('.json') || !ID.test(id)) continue;
      try {
        const page = JSON.parse(await readOrNull(this._info(name)));
        if (page.id === id && this._path(page)) this.pages.set(id, page);
      } catch { /* bozuk kayıt: .html dosyası klasörde durur */ }
    }
    return this;
  }

  // Bilgi dosyası elle değiştirilse de galeri klasörünün dışına çıkılmaz.
  _path(page) {
    if (typeof page.file !== 'string') return null;
    const full = path.resolve(this.dir, page.file);
    return full.startsWith(this.dir + path.sep) && full.endsWith('.html') ? full : null;
  }

  add({ url, title, html }) {
    return this._queue(async () => {
      const at = new Date();
      const data = Buffer.from(seal(html, url, at), 'utf8');
      const id = `${at.toISOString().replace(/[-:.Z]/g, '')}-${crypto.randomBytes(3).toString('hex')}`;
      const month = monthFolder(at);
      const base = fileTitle(title || new URL(url).hostname);
      let name = `${base}.html`;
      for (let n = 2; fs.existsSync(path.join(this.dir, month, name)); n++) name = `${base} (${n}).html`;
      const page = { id, url, title: String(title || new URL(url).hostname).slice(0, 300), savedAt: at.getTime(), size: data.length, file: `${month}/${name}`, preview: false };
      await atomicWrite(path.join(this.dir, month, name), data);
      try {
        await atomicWrite(this._info(`${id}.json`), JSON.stringify(page, null, 2));
      } catch (err) {
        await fsp.rm(this._path(page), { force: true });
        throw err;
      }
      this.pages.set(id, page);
      this.emit('change', { reason: 'gallery', id });
      return { ...page };
    });
  }

  setPreview(id, jpeg) {
    return this._queue(async () => {
      const page = this.pages.get(id);
      if (!page) throw new Error('Sayfa bulunamadı');
      await atomicWrite(this._info(`${id}.jpg`), jpeg);
      const next = { ...page, preview: true };
      await atomicWrite(this._info(`${id}.json`), JSON.stringify(next, null, 2));
      this.pages.set(id, next);
      this.emit('change', { reason: 'gallery', id });
    });
  }

  // Klasörden elle silinen sayfalar listede görünmez.
  list({ query } = {}) {
    const needle = query ? fold(String(query)) : '';
    return [...this.pages.values()]
      .filter((p) => (!needle || fold(`${p.title}\n${p.url}`).includes(needle)) && fs.existsSync(this._path(p)))
      .sort((a, b) => b.savedAt - a.savedAt).map((p) => ({ ...p }));
  }

  count() { return this.list().length; }
  bytes() { return dirBytes(this.dir); }

  pagePath(id) {
    const page = this.pages.get(id);
    const file = page && this._path(page);
    return file && fs.existsSync(file) ? file : null;
  }

  previewPath(id) {
    return this.pages.get(id)?.preview ? this._info(`${id}.jpg`) : null;
  }

  // discard: dosyayı Geri Dönüşüm Kutusu'na taşıyan işlev
  remove(id, discard) {
    return this._queue(async () => {
      if (!this.pages.has(id)) throw new Error('Sayfa bulunamadı');
      const file = this.pagePath(id);
      if (file) await discard(file);
      await fsp.rm(this._info(`${id}.json`), { force: true });
      await fsp.rm(this._info(`${id}.jpg`), { force: true });
      this.pages.delete(id);
      this.emit('change', { reason: 'gallery', id });
    });
  }

  close() { return this.tail; }
}

const openGallery = (dir) => new Gallery(dir)._open();

module.exports = { openGallery, PAGE_CSP };
