'use strict';
const fs = require('node:fs');

const originalOf = (item) => (item.originalPath && fs.existsSync(item.originalPath) ? item.originalPath : null);
const missing = () => new Error('İçerik saklanmadı ve orijinal dosya artık yok');

// Öğeyi özgün haliyle panoya koyar. Hem pencere hem Chrome eklentisi kullanır.
async function copyItem({ store, clipboard }, item) {
  let content = null;
  let html = null;
  let filePath = null;
  if (item.contentMissing) {
    filePath = originalOf(item);
    if (!filePath) throw missing();
  } else {
    content = await store.readContent(item.id);
    if (item.html) html = await store.readHtml(item.id);
  }
  await clipboard.write({ item, content, html, filePath });
  await store.touch(item.id);
}

module.exports = { copyItem, originalOf, missing };
