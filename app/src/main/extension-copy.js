'use strict';
// Eklenti klasörünü kullanıcının seçtiği yere kaydeder ve uygulama güncellenince o kopyayı da yeniler.
const fs = require('node:fs');
const path = require('node:path');

const FOLDER = 'CopyPaste-Eklentisi';
const SKIP = new Set(['test', 'scripts', 'package.json']); // yalnızca geliştirme dosyaları

function manifestOf(dir) {
  try { return JSON.parse(fs.readFileSync(path.join(dir, 'manifest.json'), 'utf8')); } catch { return null; }
}
const isOurs = (dir) => manifestOf(dir)?.name === 'CopyPaste';

const copy = (source, target) => fs.promises.cp(source, target, {
  recursive: true, force: true, filter: (from) => !SKIP.has(path.relative(source, from)),
});

async function saveExtension(source, parent) {
  const target = path.join(parent, FOLDER);
  // Aynı adlı başka bir klasörün üzerine yazma
  if (fs.existsSync(target) && !isOurs(target) && (!fs.statSync(target).isDirectory() || fs.readdirSync(target).length)) {
    throw new Error(`Burada "${FOLDER}" adında başka bir klasör var. Farklı bir yer seçin.`);
  }
  await copy(source, target);
  return target;
}

async function refreshExtension(source, target) {
  if (!target || !isOurs(target) || manifestOf(target).version === manifestOf(source)?.version) return false;
  await copy(source, target);
  return true;
}

module.exports = { saveExtension, refreshExtension, isOurs, FOLDER };
