'use strict';
// 1.5 öncesinde her öğenin bir kopyası da vault/.git içindeydi ve çöpteki içerik yalnızca orada duruyordu.
// Bu modül o içeriği düz dosyalara çıkarır; hepsi özetiyle doğrulanmadan .git silinmez.
const fs = require('fs');
const path = require('path');
const zlib = require('zlib');
const { promisify } = require('util');
const { execFile } = require('child_process');
const { blobOid, atomicWrite, readOrNull, names } = require('./files');

const fsp = fs.promises;
const inflate = promisify(zlib.inflate);
const run = promisify(execFile);
const OID = /^[0-9a-f]{40}$/;

async function removeTree(dir) {
  const drop = () => fsp.rm(dir, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 });
  await drop().catch(async () => {
    // `git gc` çıktısı salt okunurdur.
    for (const name of await fsp.readdir(dir, { recursive: true })) await fsp.chmod(path.join(dir, name), 0o666).catch(() => {});
    await drop();
  });
}

function openGit(gitdir) {
  // Nesne yoksa null; okunamıyorsa hata.
  async function object(oid) {
    const loose = await readOrNull(path.join(gitdir, 'objects', oid.slice(0, 2), oid.slice(2)));
    if (loose) {
      const raw = await inflate(loose);
      const zero = raw.indexOf(0);
      return raw.subarray(zero + 1);
    }
    const packed = (await names(path.join(gitdir, 'objects', 'pack'))).some((n) => n.endsWith('.pack'));
    if (!packed) return null;
    // Paketi ancak kullanıcının kendi çalıştırdığı git oluşturmuş olabilir; onunla okunur.
    const git = async (...args) => (await run('git', [`--git-dir=${gitdir}`, 'cat-file', ...args],
      { encoding: 'buffer', maxBuffer: 2 ** 31 - 1, windowsHide: true })).stdout;
    const type = (await git('--batch-check', '--batch-all-objects')).toString().split('\n')
      .find((line) => line.startsWith(oid))?.split(' ')[1];
    return type ? git(type, oid) : null;
  }

  async function tree(oid) {
    const data = await object(oid);
    const out = [];
    for (let at = 0; data && at < data.length;) {
      const space = data.indexOf(32, at);
      const zero = data.indexOf(0, space);
      out.push({ name: data.toString('utf8', space + 1, zero), oid: data.toString('hex', zero + 1, zero + 21) });
      at = zero + 21;
    }
    return out;
  }

  // items/<ay>/<ad> -> oid
  async function files() {
    const found = new Map();
    const loose = await readOrNull(path.join(gitdir, 'refs', 'heads', 'main'));
    const packed = await readOrNull(path.join(gitdir, 'packed-refs'));
    const head = loose ? loose.toString().trim() : /^([0-9a-f]{40}) refs\/heads\/main$/m.exec(packed?.toString() || '')?.[1];
    if (!OID.test(head || '')) return found;
    const root = /^tree ([0-9a-f]{40})/.exec((await object(head))?.toString() || '')?.[1];
    const items = root && (await tree(root)).find((e) => e.name === 'items');
    for (const month of items ? await tree(items.oid) : []) {
      for (const file of await tree(month.oid)) found.set(`items/${month.name}/${file.name}`, file.oid);
    }
    return found;
  }

  return { object, files };
}

// layout: { idOf, metaRel, parseMeta, parts(item) -> [[canlı yol, çöp yolu, oid]] }
async function migrateFromGit(dir, { validId, idOf, isMeta, parseMeta, parts }) {
  const gitdir = path.join(dir, '.git');
  const done = path.join(dir, '.git-tasindi');
  const abs = (rel) => path.join(dir, ...rel.split('/'));
  await removeTree(done);
  if (!fs.existsSync(gitdir)) return;

  const git = openGit(gitdir);
  let purging = [];
  try { purging = JSON.parse(await readOrNull(path.join(gitdir, 'purge.json')) || '[]').filter(validId); } catch { /* bozuk liste */ }
  const gone = new Set(purging);
  for (const top of ['items', 'trash']) {
    for (const month of await names(abs(top))) {
      for (const name of await names(abs(`${top}/${month}`))) {
        if (gone.has(idOf(name))) await fsp.rm(abs(`${top}/${month}/${name}`), { force: true });
      }
    }
  }

  // Diskte eksik ya da bozuk olan kayıt bilgileri
  for (const [rel, oid] of await git.files()) {
    const id = idOf(rel);
    if (!validId(id) || gone.has(id) || !isMeta(rel)) continue;
    const now = await readOrNull(abs(rel));
    if (now && parseMeta(now, id)) continue;
    const data = await git.object(oid);
    if (data && parseMeta(data, id)) await atomicWrite(abs(rel), data);
  }

  for (const month of await names(abs('items'))) {
    for (const name of await names(abs(`items/${month}`))) {
      const rel = `items/${month}/${name}`;
      if (!validId(idOf(name)) || !isMeta(rel)) continue;
      const item = parseMeta(await fsp.readFile(abs(rel)), idOf(name));
      for (const [live, trashed, oid] of item ? parts(item) : []) {
        const target = abs(item.deletedAt ? trashed : live);
        const now = await readOrNull(target);
        if (now && blobOid(now) === oid) continue;
        const data = await git.object(oid);
        if (!data) continue; // git'te de yok: silmek bir şey kaybettirmez
        if (blobOid(data) !== oid) throw new Error('git nesnesi bozuk');
        await atomicWrite(target, data);
        if (blobOid(await fsp.readFile(target)) !== oid) throw new Error('taşınan dosya doğrulanamadı');
      }
    }
  }
  // Yeniden adlandırma tek adımdır: yarım silinmiş bir .git'i yeniden taşımaya kalkmayız.
  await fsp.rename(gitdir, done);
  await removeTree(done);
}

module.exports = { migrateFromGit };
