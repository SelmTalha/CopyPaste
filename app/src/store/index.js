'use strict';
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { EventEmitter } = require('events');
const { createRepo, atomicWrite, readOrNull, names, removeAll, blobOid } = require('./git');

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

async function dirBytes(dir) {
  const list = await fsp.readdir(dir, { withFileTypes: true }).catch(() => []);
  const sizes = await Promise.all(list.map((e) => {
    const full = path.join(dir, e.name);
    if (e.isDirectory()) return dirBytes(full);
    return fsp.lstat(full).then((s) => s.size, () => 0);
  }));
  return sizes.reduce((a, b) => a + b, 0);
}

class Store extends EventEmitter {
  constructor(dir, { maxItemBytes = 200 * 1024 * 1024 } = {}) {
    super();
    this.dir = path.resolve(dir);
    this.maxItemBytes = maxItemBytes;
    this.repo = createRepo(this.dir);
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

  // changes: [göreli yol, Buffer | null (sil)]. Hata olursa ağaç ve dosyalar eski haline döner.
  async _apply(changes, message) {
    const { repo } = this;
    const done = [];
    this.version++;
    try {
      for (const [rel, data] of changes) {
        const oid = data && await repo.writeBlob(data);
        done.push([rel, repo.get(rel)]);
        if (data) await atomicWrite(this._abs(rel), data);
        else await fsp.rm(this._abs(rel), { force: true });
        repo.set(rel, oid);
      }
      await repo.commit(message);
    } catch (err) {
      for (const [rel, oid] of done.reverse()) {
        repo.set(rel, oid);
        try {
          if (oid) await atomicWrite(this._abs(rel), await repo.readBlob(oid));
          else await fsp.rm(this._abs(rel), { force: true });
        } catch (undo) { process.emitWarning(undo); }
      }
      throw err;
    }
  }

  async _save(item, verb, extra = []) {
    await this._apply([...extra, [metaRel(item.id), metaBytes(item)]], `${verb}: ${LABEL[item.type]} ${item.id}`);
    this.items.set(item.id, item);
  }

  async _open() {
    await fsp.mkdir(this._abs('items'), { recursive: true });
    await this.repo.open();
    await this._sweepTemp();
    const pending = await this._pendingPurge();
    await this._recover(new Set(pending));
    if (pending.length) await this._purge(pending).catch((err) => process.emitWarning(err));
    await this.repo.writeIndex();
    return this;
  }

  async _pendingPurge() {
    const data = await readOrNull(path.join(this.repo.gitdir, 'purge.json'));
    try {
      return data ? JSON.parse(data).filter((id) => ID.test(id)) : [];
    } catch {
      return [];
    }
  }

  async _sweepTemp() {
    const { gitdir } = this.repo;
    for (const root of [this._abs('items'), path.join(gitdir, 'objects'), path.join(gitdir, 'refs', 'heads')]) {
      for (const name of await fsp.readdir(root, { recursive: true }).catch(() => [])) {
        if (/\.tmp-[0-9a-f]{8}$/.test(name)) await fsp.rm(path.join(root, name), { force: true });
      }
    }
  }

  async _recover(purging) {
    const { repo } = this;
    let dirty = false;
    const track = (rel, oid) => {
      if (repo.get(rel) !== oid) { repo.set(rel, oid); dirty = true; }
    };
    const onDisk = new Map(); // id -> [göreli yol]
    const ids = new Set();
    for (const month of await names(this._abs('items'))) {
      for (const name of await names(this._abs(`items/${month}`))) {
        const id = idOf(name);
        if (!ID.test(id) || folder(id) !== `items/${month}`) continue;
        if (!onDisk.has(id)) onDisk.set(id, []);
        onDisk.get(id).push(`items/${month}/${name}`);
        ids.add(id);
      }
    }
    for (const [rel] of repo.entries()) if (ID.test(idOf(rel))) ids.add(idOf(rel));

    for (const id of ids) {
      if (purging.has(id)) continue;
      const rel = metaRel(id);
      let data = await readOrNull(this._abs(rel));
      let item = data && parseMeta(data, id);
      if (!item && repo.get(rel)) {
        data = await repo.readBlob(repo.get(rel));
        item = parseMeta(data, id);
        if (item) await atomicWrite(this._abs(rel), data);
      }
      if (!item) {
        // Metası hiç yazılamamış yarım ekleme: sahipsiz dosyalar silinir.
        if (!data) for (const file of onDisk.get(id) ?? []) await fsp.rm(this._abs(file), { force: true });
        continue;
      }
      if (repo.get(rel) !== blobOid(data)) track(rel, await repo.writeBlob(data));
      this.items.set(id, item);
      this.clock = Math.max(this.clock, item.lastUsedAt || 0);

      for (const [file, oid] of [[contentRel(item), item.contentOid], [htmlRel(id), item.htmlOid]]) {
        if (item.deletedAt) {
          await fsp.rm(this._abs(file), { force: true });
          track(file, null);
        } else if (oid && repo.get(file) !== oid) {
          const bytes = await readOrNull(this._abs(file));
          if (bytes && blobOid(bytes) === oid) track(file, await repo.writeBlob(bytes));
        }
      }
    }
    if (dirty) await repo.commit('kurtarma: yarım kalan değişiklikler');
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
      await this._save(item, 'yinele');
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
    await this._save(item, 'ekle', files);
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
      const oid = item?.[key];
      if (!oid) return null;
      if (item.deletedAt) return this.repo.readBlob(oid);
      const file = this._abs(relOf(item));
      const data = await readOrNull(file);
      if (data && blobOid(data) === oid) return data;
      const original = await this.repo.readBlob(oid);
      await atomicWrite(file, original);
      return original;
    });
  }

  _update(id, verb, reason, patch) {
    return this._queue(async () => {
      const item = { ...this._require(id), ...patch() };
      await this._save(item, verb);
      this._changed(reason, id);
      return structuredClone(item);
    });
  }

  setPinned(id, pinned) {
    return this._update(id, pinned ? 'sabitle' : 'sabitlemeyi kaldır', 'pin', () => ({ pinned: Boolean(pinned) }));
  }

  touch(id) {
    return this._update(id, 'kullan', 'touch', () => ({ lastUsedAt: this._now() }));
  }

  trash(id) {
    return this._queue(async () => {
      const old = this._require(id);
      if (old.deletedAt) return structuredClone(old);
      const item = { ...old, deletedAt: Date.now() };
      // Meta önce yazılır: yarıda kalırsa açılışta silme tamamlanır.
      await this._apply([
        [metaRel(id), metaBytes(item)],
        [contentRel(item), null],
        [htmlRel(id), null],
      ], `çöpe at: ${LABEL[item.type]} ${id}`);
      this.items.set(id, item);
      this._changed('trash', id);
      return structuredClone(item);
    });
  }

  restore(id) {
    return this._queue(async () => {
      const old = this._require(id);
      if (!old.deletedAt) return structuredClone(old);
      const item = { ...old, deletedAt: null };
      const files = [];
      if (item.contentOid) files.push([contentRel(item), await this.repo.readBlob(item.contentOid)]);
      if (item.htmlOid) files.push([htmlRel(id), await this.repo.readBlob(item.htmlOid)]);
      await this._save(item, 'geri yükle', files);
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
      // Silmeden önce yazılır; yarıda kalan bir önceki silmenin kimlikleri de korunur.
      const marked = [...new Set([...await this._pendingPurge(), ...wanted])];
      await atomicWrite(path.join(this.repo.gitdir, 'purge.json'), JSON.stringify(marked));
      await this._purge(marked);
      this._changed('purge', wanted.length === 1 ? wanted[0] : null);
      return wanted.length;
    });
  }

  // Tek commit, tek temizlik. Tekrar çalıştırılabilir: yarıda kalırsa açılışta purge.json'dan tamamlanır.
  async _purge(ids) {
    this.version++;
    const gone = new Set(ids);
    for (const dir of new Set(ids.map(folder))) {
      const doomed = (await names(this._abs(dir))).filter((name) => gone.has(idOf(name)));
      await removeAll(doomed.map((name) => this._abs(`${dir}/${name}`)));
    }
    for (const id of gone) this.items.delete(id);
    for (const [rel] of this.repo.entries()) if (gone.has(idOf(rel))) this.repo.set(rel, null);
    const keep = [...this.items.values()].filter((i) => i.deletedAt)
      .flatMap((i) => [i.contentOid, i.htmlOid]).filter(Boolean);
    await this.repo.rewrite(`kalıcı sil: ${gone.size} öğe`, keep);
    await fsp.rm(path.join(this.repo.gitdir, 'purge.json'), { force: true });
    this.version++;
  }

  log({ limit = 100 } = {}) {
    return this._queue(() => this.repo.log(limit));
  }

  // Kuyruğu bekletmez; disk boyutu bir sonraki yazmaya kadar önbellekten gelir.
  async stats() {
    await this.tail;
    const { version } = this;
    if (this.sizes?.version !== version) {
      const [gitBytes, itemBytes] = await Promise.all([dirBytes(this.repo.gitdir), dirBytes(this._abs('items'))]);
      this.sizes = { version, gitBytes, totalBytes: gitBytes + itemBytes };
    }
    const { gitBytes, totalBytes } = this.sizes;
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
    return { ...live, gitBytes, totalBytes, byType, trash, pinned };
  }

  close() {
    if (this.closed) return this.tail;
    const done = this._queue(() => this.repo.writeIndex());
    this.closed = true;
    return done;
  }
}

const openStore = (dir, options) => new Store(dir, options)._open();

module.exports = openStore;
module.exports.openStore = openStore;
