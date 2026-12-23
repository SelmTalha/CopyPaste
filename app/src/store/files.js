'use strict';
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const fsp = fs.promises;

// Git'in blob özetiyle aynıdır; 1.5 öncesi kayıtlardaki contentOid değerleri geçerli kalır.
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

async function moveFile(from, to) {
  await fsp.mkdir(path.dirname(to), { recursive: true });
  await fsp.rename(from, to);
}

async function removeAll(files) {
  for (let i = 0; i < files.length; i += 64) {
    await Promise.all(files.slice(i, i + 64).map((f) => fsp.rm(f, { force: true })));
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

module.exports = { blobOid, atomicWrite, readOrNull, names, moveFile, removeAll, dirBytes };
