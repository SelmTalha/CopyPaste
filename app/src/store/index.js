'use strict';
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { EventEmitter } = require('events');
const { blobOid, atomicWrite, readOrNull, names, moveFile, removeAll, dirBytes } = require('./files');
const { migrateFromGit } = require('./migrate');

const fsp = fs.promises;
const ID = /^[0-9]{8}T[0-9]{9}-[0-9a-f]{6}$/;
const TYPES = ['text', 'link', 'image', 'video', 'file'];
const LABEL = { text: 'metin', link: 'bağlantı', image: 'görsel', video: 'video', file: 'dosya' };
const SOURCE = ['app', 'url', 'pageTitle', 'mediaUrl', 'via'];

const sha256 = (data) => crypto.createHash('sha256').update(data).digest('hex');
// I, ı, İ ve i aramada birbiriyle eşleşir.
const fold = (s) => s.toLocaleLowerCase('tr').replace(/ı/g, 'i');
const safeExt = (ext) => {
  const e = String(ext ?? '').toLowerCase().replace(/^\./, '');
  return /^[a-z0-9]{1,8}$/.test(e) ? e : 'bin';
};
const pickSource = (source) =>
  Object.fromEntries(SOURCE.filter((k) => source?.[k]).map((k) => [k, String(source[k])]));

const folder = (id) => `items/${id.slice(0, 4)}-${id.slice(4, 6)}`;
const idOf = (rel) => rel.slice(rel.lastIndexOf('/') + 1).split('.')[0];
const metaRel = (id) => `${folder(id)}/${id}.json`;
const htmlRel = (id) => `${folder(id)}/${id}.html`;
const contentRel = ({ id, ext }) => {
  const e = safeExt(ext);
  return `${folder(id)}/${id}.${e === 'json' || e === 'html' ? 'content.' : ''}${e}`;
};
const metaBytes = (item) => Buffer.from(`${JSON.stringify(item, null, 2)}\n`);
const tally = () => ({ items: 0, bytes: 0 });
const count = (into, bytes) => { into.items++; into.bytes += bytes; };

function parseMeta(data, id) {
  try {
    const item = JSON.parse(data.toString('utf8'));
    return item && item.id === id && TYPES.includes(item.type) ? item : null;
  } catch {
    return null;
  }
}

// Öğenin içerik dosyaları: [canlı yol, çöpteki yol, özet]
const trashRel = (rel) => rel.replace(/^items/, 'trash');
const parts = (item) => [[contentRel(item), item.contentOid], [htmlRel(item.id), item.htmlOid]]
  .filter(([, oid]) => oid).map(([rel, oid]) => [rel, trashRel(rel), oid]);

class Store extends EventEmitter {
  constructor(dir, { maxItemBytes = 200 * 1024 * 1024 } = {}) {
    super();
    this.dir = path.resolve(dir);
    this.maxItemBytes = maxItemBytes;
    this.items = new Map();
    this.haystacks = new WeakMap();
    this.tail = Promise.resolve();
    this.clock = 0;
    this.version = 0; // disk her değiştiğinde artar; boyut önbelleğini geçersizler
    this.sizes = null;
    this.closed = false;
  }

  _abs(rel) { return path.join(this.dir, ...rel.split('/')); }

  _queue(job) {
    if (this.closed) return Promise.reject(new Error('Depo kapatıldı'));
    const run = this.tail.then(job);
    this.tail = run.catch(() => {});
    return run;
  }

  _require(id) {
    const item = ID.test(id) && this.items.get(id);
    if (!item) throw new Error('Öğe bulunamadı');
    return item;
  }

  _now() {
    this.clock = Math.max(Date.now(), this.clock + 1);
    return this.clock;
  }

  _changed(reason, id) {
    try { this.emit('change', { reason, id }); } catch (err) { process.emitWarning(err); }
  }

  // Önce içerik, en son meta yazılır: metası olmayan dosya yarım kalmış eklemedir.
  async _save(item, files = []) {
    this.version++;
    try {
      for (const [rel, data] of files) await atomicWrite(this._abs(rel), data);
      await atomicWrite(this._abs(metaRel(item.id)), metaBytes(item));
    } catch (err) {
      await removeAll(files.map(([rel]) => this._abs(rel))).catch((undo) => process.emitWarning(undo));
      throw err;
    }
    this.items.set(item.id, item);
  }

  // Dosyaları çöp klasörüne ya da geri taşır; meta yazılamazsa yerlerine koyar.
  async _move(item) {
    const moved = [];
    this.version++;
    try {
      for (const [live, trashed] of parts(item)) {
        const [from, to] = (item.deletedAt ? [live, trashed] : [trashed, live]).map((rel) => this._abs(rel));
        if (!fs.existsSync(from)) continue;
        await moveFile(from, to);
        moved.push([to, from]);
      }
      await this._save(item);
    } catch (err) {
      for (const [from, to] of moved) await moveFile(from, to).catch((undo) => process.emitWarning(undo));
      throw err;
    }
  }

  async _open() {
    await fsp.mkdir(this._abs('items'), { recursive: true });
    await migrateFromGit(this.dir, {
      validId: (id) => ID.test(id), idOf, parseMeta, parts, isMeta: (rel) => rel === metaRel(idOf(rel)),
    }).catch((err) => process.emitWarning(err)); // eski depo yerinde kalır, sonraki açılışta yeniden denenir
    await this._recover();
    return this;
  }

  async _recover() {
    const onDisk = new Map(); // id -> [göreli yol]
    for (const top of ['items', 'trash']) {
      for (const month of await names(this._abs(top))) {
        for (const name of await names(this._abs(`${top}/${month}`))) {
          const rel = `${top}/${month}/${name}`;
          if (/\.tmp-[0-9a-f]{8}$/.test(name)) { await fsp.rm(this._abs(rel), { force: true }); continue; }
          const id = idOf(name);
          if (!ID.test(id) || folder(id) !== `items/${month}`) continue;
          if (!onDisk.has(id)) onDisk.set(id, []);
          onDisk.get(id).push(rel);
        }
      }
    }
    for (const [id, files] of onDisk) {
      const data = await readOrNull(this._abs(metaRel(id)));
      if (!data) { // yarım kalmış ekleme ya da silme
        await removeAll(files.map((rel) => this._abs(rel)));
        continue;
      }
      const item = parseMeta(data, id);
      if (!item) continue;
      this.items.set(id, item);
      this.clock = Math.max(this.clock, item.lastUsedAt || 0);
      for (const [live, trashed] of parts(item)) { // yarım kalmış taşıma
        const [from, to] = item.deletedAt ? [live, trashed] : [trashed, live];
        if (!files.includes(from)) continue;
        if (files.includes(to)) await fsp.rm(this._abs(from), { force: true });
        else await moveFile(this._abs(from), this._abs(to));
      }
    }
  }

  add(input) { return this._queue(() => this._add(input)); }

  async _add(input) {
    const { type, filePath, html, mime } = input;
    if (!TYPES.includes(type)) throw new Error('Geçersiz tür');
    let content = input.content ?? null;
    let missing = Boolean(input.contentMissing);
    let size = 0;
    let hash;
    if (!content && !missing && filePath) {
      const stat = await fsp.stat(filePath);
      if (!stat.isFile()) throw new Error('Dosya değil');
      size = stat.size;
      if (size > this.maxItemBytes) {
        missing = true;
        hash = sha256(`path\0${path.resolve(filePath)}\0${size}\0${stat.mtimeMs}`);
      } else {
        content = await fsp.readFile(filePath);
      }
    }
    if (!content && !missing && typeof input.text === 'string') content = Buffer.from(input.text, 'utf8');
    if (content) {
      size = content.length;
      if (missing || size > this.maxItemBytes) {
        missing = true;
        hash = sha256(content);
        content = null;
      }
    }
    if (!content && !missing) throw new Error('İçerik yok');

    const source = pickSource(input.source);
    const originalPath = input.originalPath ?? (missing ? filePath : undefined);
    const fileName = input.fileName ?? (filePath ? path.basename(filePath) : undefined);
    hash ??= content ? sha256(content)
      : sha256(`missing\0${source.mediaUrl ?? originalPath ?? fileName ?? source.url ?? crypto.randomUUID()}`);

    const now = this._now();
    const same = [...this.items.values()].find((i) => !i.deletedAt && i.hash === hash);
    if (same) {
      const item = { ...same, lastUsedAt: now, source: { ...source, ...pickSource(same.source) } };
      await this._save(item);
      this._changed('add', item.id);
      return { item: structuredClone(item), duplicate: true };
    }

    const stamp = new Date(now).toISOString().replace(/[-:.Z]/g, '');
    let id;
    do id = `${stamp}-${crypto.randomBytes(3).toString('hex')}`; while (this.items.has(id));
    const textual = type === 'text' || type === 'link';
    const text = textual ? (content ? content.subarray(0, 8000).toString('utf8') : input.text)?.slice(0, 2000) : undefined;
    const title = String(input.title || text?.trim().replace(/\s+/g, ' ') || fileName || LABEL[type]).slice(0, 120);
    const htmlData = html ? Buffer.from(html, 'utf8') : null;
    const item = JSON.parse(JSON.stringify({
      id, type, createdAt: now, lastUsedAt: now, hash, size, mime, ext: safeExt(input.ext), title, text,
      html: htmlData ? true : undefined,
      width: input.width, height: input.height, fileName, originalPath,
      contentMissing: missing || undefined,
      contentOid: content ? blobOid(content) : undefined,
      htmlOid: htmlData ? blobOid(htmlData) : undefined,
      source, pinned: false, deletedAt: null,
    }));
    const files = [];
    if (content) files.push([contentRel(item), content]);
    if (htmlData) files.push([htmlRel(id), htmlData]);
    await this._save(item, files);
    this._changed('add', id);
    return { item: structuredClone(item), duplicate: false };
  }

  list({ type, query, trash = false, pinned, limit = 100, offset = 0 } = {}) {
    const needle = query ? fold(String(query)) : '';
    const found = [...this.items.values()].filter((i) =>
      Boolean(i.deletedAt) === Boolean(trash)
      && (!type || i.type === type)
      && (pinned === undefined || Boolean(i.pinned) === Boolean(pinned))
      && (!needle || this._haystack(i).includes(needle)));
    found.sort((a, b) => b.lastUsedAt - a.lastUsedAt || (a.id < b.id ? 1 : -1));
    return { items: structuredClone(found.slice(offset, offset + limit)), total: found.length };
  }

  _haystack(item) {
    let text = this.haystacks.get(item);
    if (text === undefined) {
      text = fold([item.title, item.text, item.fileName, item.source?.url, item.source?.pageTitle].filter(Boolean).join('\n'));
      this.haystacks.set(item, text);
    }
    return text;
  }

  get(id) {
    const item = this.items.get(id);
    return item ? structuredClone(item) : null;
  }

  counts() {
    const c = { all: 0, text: 0, link: 0, image: 0, video: 0, file: 0, pinned: 0, trash: 0 };
    for (const item of this.items.values()) {
      if (item.deletedAt) { c.trash++; continue; }
      c.all++;
      c[item.type]++;
      if (item.pinned) c.pinned++;
    }
    return c;
  }

  expired({ before }) {
    const ids = [];
    let bytes = 0;
    for (const item of this.items.values()) {
      const old = item.deletedAt ? item.deletedAt < before : !item.pinned && item.lastUsedAt < before;
      if (!old) continue;
      ids.push(item.id);
      if (item.contentOid) bytes += item.size;
    }
    return { ids, bytes };
  }

  contentPath(id) {
    const item = this.items.get(id);
    if (!item || item.deletedAt || !item.contentOid) return null;
    const file = this._abs(contentRel(item));
    return fs.existsSync(file) ? file : null;
  }

  readContent(id) {
    return this._read(id, 'contentOid', contentRel);
  }

  async readHtml(id) {
    const data = await this._read(id, 'htmlOid', (item) => htmlRel(item.id));
    return data ? data.toString('utf8') : null;
  }

  _read(id, key, relOf) {
    return this._queue(async () => {
      const item = this.items.get(id);
      if (!item?.[key]) return null;
      const rel = relOf(item);
      const data = await readOrNull(this._abs(item.deletedAt ? trashRel(rel) : rel));
      if (!data) throw new Error('Öğenin dosyası bulunamadı');
      return data;
    });
  }

  _update(id, reason, patch) {
    return this._queue(async () => {
      const item = { ...this._require(id), ...patch() };
      await this._save(item);
      this._changed(reason, id);
      return structuredClone(item);
    });
  }

  setPinned(id, pinned) {
    return this._update(id, 'pin', () => ({ pinned: Boolean(pinned) }));
  }

  touch(id) {
    return this._update(id, 'touch', () => ({ lastUsedAt: this._now() }));
  }

  trash(id) {
    return this._queue(async () => {
      const old = this._require(id);
      if (old.deletedAt) return structuredClone(old);
      const item = { ...old, deletedAt: Date.now() };
      await this._move(item);
      this._changed('trash', id);
      return structuredClone(item);
    });
  }

  restore(id) {
    return this._queue(async () => {
      const old = this._require(id);
      if (!old.deletedAt) return structuredClone(old);
      const item = { ...old, deletedAt: null };
      await this._move(item);
      this._changed('restore', id);
      return structuredClone(item);
    });
  }

  purge(ids) {
    return this._queue(async () => {
      const wanted = ids === 'trash'
        ? [...this.items.values()].filter((i) => i.deletedAt).map((i) => i.id)
        : [...new Set([ids].flat())].filter((id) => this.items.has(id));
      if (!wanted.length) return 0;
      await this._purge(wanted);
      this._changed('purge', wanted.length === 1 ? wanted[0] : null);
      return wanted.length;
    });
  }

  // Önce metalar silinir: yarıda kalırsa sahipsiz kalan dosyaları sonraki açılış temizler.
  async _purge(ids) {
    this.version++;
    const gone = new Set(ids);
    const legacy = this._abs('.git'); // geçiş tamamlanamadıysa silinenler oradan geri gelmesin
    if (fs.existsSync(legacy)) {
      const list = path.join(legacy, 'purge.json');
      let old = [];
      try { old = JSON.parse(await readOrNull(list) || '[]'); } catch { /* bozuk liste */ }
      await atomicWrite(list, JSON.stringify([...new Set([...old, ...gone])]));
    }
    await removeAll(ids.map((id) => this._abs(metaRel(id))));
    for (const id of gone) this.items.delete(id);
    for (const dir of new Set(ids.map(folder))) {
      for (const at of [dir, trashRel(dir)]) {
        const doomed = (await names(this._abs(at))).filter((name) => gone.has(idOf(name)));
        await removeAll(doomed.map((name) => this._abs(`${at}/${name}`)));
      }
    }
    this.version++;
  }

  // Kuyruğu bekletmez; disk boyutu bir sonraki yazmaya kadar önbellekten gelir.
  async stats() {
    await this.tail;
    const { version } = this;
    if (this.sizes?.version !== version) {
      const sizes = await Promise.all(['items', 'trash'].map((name) => dirBytes(this._abs(name))));
      this.sizes = { version, totalBytes: sizes[0] + sizes[1] };
    }
    const { totalBytes } = this.sizes;
    const live = tally();
    const trash = tally();
    const pinned = tally();
    const byType = Object.fromEntries(TYPES.map((t) => [t, tally()]));
    for (const item of this.items.values()) {
      const bytes = item.contentOid ? item.size : 0;
      if (item.deletedAt) { count(trash, bytes); continue; }
      count(live, bytes);
      count(byType[item.type], bytes);
      if (item.pinned) count(pinned, bytes);
    }
    return { ...live, totalBytes, byType, trash, pinned };
  }

  close() {
    this.closed = true;
    return this.tail;
  }
}

const openStore = (dir, options) => new Store(dir, options)._open();

module.exports = openStore;
module.exports.openStore = openStore;
