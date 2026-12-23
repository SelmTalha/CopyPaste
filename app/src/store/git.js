'use strict';
const fs = require('fs');
const path = require('path');
const zlib = require('zlib');
const crypto = require('crypto');
const { promisify } = require('util');
const git = require('isomorphic-git');

const fsp = fs.promises;
const deflate = promisify(zlib.deflate);
const AUTHOR = { name: 'CopyPaste', email: 'local@copypaste' };
const MAIN = 'refs/heads/main';
const KEEP = 'refs/copypaste/keep';

const blobOid = (data) =>
  crypto.createHash('sha1').update(`blob ${data.length}\0`).update(data).digest('hex');

async function atomicWrite(file, data) {
  await fsp.mkdir(path.dirname(file), { recursive: true });
  const tmp = `${file}.tmp-${crypto.randomBytes(4).toString('hex')}`;
  try {
    await fsp.writeFile(tmp, data);
    await fsp.rename(tmp, file);
  } catch (err) {
    await fsp.rm(tmp, { force: true });
    throw err;
  }
}

const readOrNull = (file) => fsp.readFile(file).catch((err) => {
  if (err.code === 'ENOENT') return null;
  throw err;
});

const names = (dir) => fsp.readdir(dir).catch((err) => {
  if (err.code === 'ENOENT' || err.code === 'ENOTDIR') return [];
  throw err;
});

async function removeAll(files) {
  for (let i = 0; i < files.length; i += 64) {
    await Promise.all(files.slice(i, i + 64).map((f) => fsp.rm(f, { force: true })));
  }
}

// Depo: items/<ay>/<ad> ağacı bellekte tutulur, commit'ler git index'i kullanmadan yazılır.
function createRepo(dir) {
  const gitdir = path.join(dir, '.git');
  const base = { fs, gitdir };
  const months = new Map(); // ay -> { files: Map(ad -> oid), oid: ağaç | null }

  const objectFile = (oid) => path.join(gitdir, 'objects', oid.slice(0, 2), oid.slice(2));

  async function writeLoose(oid, type, data) {
    if (fs.existsSync(objectFile(oid))) return;
    const raw = Buffer.concat([Buffer.from(`${type} ${data.length}\0`), data]);
    await atomicWrite(objectFile(oid), await deflate(raw));
  }

  async function writeBlob(data) {
    const oid = blobOid(data);
    await writeLoose(oid, 'blob', data);
    return oid;
  }

  const readBlob = async (oid) => Buffer.from((await git.readBlob({ ...base, oid })).blob);

  const head = () => git.resolveRef({ ...base, ref: MAIN }).catch((err) => {
    if (err.code === 'NotFoundError') return null;
    throw err;
  });

  function get(rel) {
    const [, month, name] = rel.split('/');
    return months.get(month)?.files.get(name) ?? null;
  }

  function set(rel, oid) {
    const [, month, name] = rel.split('/');
    let m = months.get(month);
    if (!m) months.set(month, (m = { files: new Map(), oid: null }));
    if (oid) m.files.set(name, oid);
    else m.files.delete(name);
    m.oid = null;
    if (!m.files.size) months.delete(month);
  }

  const entries = () => [...months].flatMap(([month, m]) =>
    [...m.files].map(([name, oid]) => [`items/${month}/${name}`, oid]));

  const tree = (list) => git.writeTree({ ...base, tree: list });
  const blobEntry = ([name, oid]) => ({ mode: '100644', path: name, oid, type: 'blob' });
  const dirEntry = (name, oid) => ({ mode: '040000', path: name, oid, type: 'tree' });

  async function writeTrees() {
    const subs = [];
    for (const [month, m] of months) {
      m.oid ??= await tree([...m.files].map(blobEntry));
      subs.push(dirEntry(month, m.oid));
    }
    const items = subs.length ? await tree(subs) : null;
    const root = await tree(items ? [dirEntry('items', items)] : []);
    return { root, all: [root, items, ...[...months.values()].map((m) => m.oid)].filter(Boolean) };
  }

  async function commit(message, { orphan = false } = {}) {
    const { root, all } = await writeTrees();
    const parent = orphan ? null : await head();
    const who = { ...AUTHOR, timestamp: Math.floor(Date.now() / 1000), timezoneOffset: new Date().getTimezoneOffset() };
    const oid = await git.writeCommit({
      ...base,
      commit: { tree: root, parent: parent ? [parent] : [], author: who, committer: who, message: `${message}\n` },
    });
    await atomicWrite(path.join(gitdir, MAIN), `${oid}\n`);
    return { oid, trees: all };
  }

  async function open() {
    if (!fs.existsSync(path.join(gitdir, 'HEAD'))) await git.init({ fs, dir, defaultBranch: 'main' });
    await git.setConfig({ ...base, path: 'core.autocrlf', value: false });
    await atomicWrite(path.join(gitdir, 'info', 'attributes'), '* -text\n');
    const oid = await head();
    if (!oid) return;
    const read = async (treeOid) => (await git.readTree({ ...base, oid: treeOid })).tree;
    const { commit: c } = await git.readCommit({ ...base, oid });
    const items = (await read(c.tree)).find((e) => e.path === 'items');
    for (const month of items ? await read(items.oid) : []) {
      for (const file of await read(month.oid)) set(`items/${month.path}/${file.path}`, file.oid);
    }
  }

  // Gerçek git'in `status` çıktısı temiz görünsün diye index (v2) ağaçtan üretilir.
  async function writeIndex() {
    const list = entries().sort(([a], [b]) => (a < b ? -1 : 1));
    const header = Buffer.alloc(12);
    header.write('DIRC');
    header.writeUInt32BE(2, 4);
    header.writeUInt32BE(list.length, 8);
    const body = Buffer.concat([header, ...list.map(([rel, oid]) => {
      const e = Buffer.alloc((62 + rel.length + 8) & ~7);
      e.writeUInt32BE(0o100644, 24);
      e.write(oid, 40, 'hex');
      e.writeUInt16BE(rel.length, 60);
      e.write(rel, 62);
      return e;
    })]);
    await atomicWrite(path.join(gitdir, 'index'), Buffer.concat([body, crypto.createHash('sha1').update(body).digest()]));
  }

  // Geçmişi tek kök commit'e indirger; `keep` blob'ları dışında ulaşılamayan her nesneyi siler.
  async function rewrite(message, keep) {
    const { oid, trees } = await commit(message, { orphan: true });
    const tracked = new Set(entries().map(([, o]) => o));
    const packDir = path.join(gitdir, 'objects', 'pack');
    const packed = await names(packDir);
    // Kullanıcı `git gc` çalıştırdıysa bazı bloblar yalnızca pakettedir.
    const extra = [...new Set(keep)].filter((o) => !tracked.has(o) && (packed.length || fs.existsSync(objectFile(o))));
    const keepTree = extra.length ? await tree(extra.map((o) => blobEntry([o, o]))) : null;
    const reachable = new Set([oid, ...trees, ...tracked, ...extra, keepTree].filter(Boolean));

    if (packed.length) {
      for (const o of reachable) {
        const { type, object } = await git.readObject({ ...base, oid: o, format: 'content' });
        await writeLoose(o, type, Buffer.from(object));
      }
    }
    for (const name of await names(gitdir)) {
      if (!['HEAD', 'config', 'objects', 'refs', 'info', 'hooks', 'description', 'purge.json'].includes(name)) {
        await fsp.rm(path.join(gitdir, name), { recursive: true, force: true });
      }
    }
    await fsp.rm(path.join(gitdir, 'refs'), { recursive: true, force: true });
    await atomicWrite(path.join(gitdir, MAIN), `${oid}\n`);
    await fsp.mkdir(path.join(gitdir, 'refs', 'tags'), { recursive: true });
    if (keepTree) await atomicWrite(path.join(gitdir, KEEP), `${keepTree}\n`);

    const objects = path.join(gitdir, 'objects');
    for (const sub of await names(objects)) {
      const subDir = path.join(objects, sub);
      if (!/^[0-9a-f]{2}$/.test(sub)) {
        await fsp.rm(subDir, { recursive: true, force: true });
        continue;
      }
      await removeAll((await names(subDir)).filter((name) => !reachable.has(sub + name))
        .map((name) => path.join(subDir, name)));
    }
    await writeIndex();
  }

  const log = async (depth) => (await head()
    ? (await git.log({ ...base, ref: MAIN, depth })).map(({ oid, commit: c }) =>
      ({ oid, message: c.message.trim(), timestamp: c.committer.timestamp * 1000 }))
    : []);

  return { gitdir, open, get, set, entries, writeBlob, readBlob, commit, rewrite, writeIndex, log };
}

module.exports = { createRepo, atomicWrite, readOrNull, names, removeAll, blobOid };
