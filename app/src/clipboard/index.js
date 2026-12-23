'use strict';
const { EventEmitter } = require('events');
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const { createNative } = require('./win32');
const { fileInfo, textType, parseCfHtml, isImageOnlyHtml, safeFileName } = require('./parse');

const DEBOUNCE_MS = 100;
const MAX_ATTEMPTS = 20;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const FILE_ONLY_IMAGES = new Set(['svg', 'webp', 'gif']); // would be lost or flattened as a bitmap

const EXPORT_ROOT = path.join(os.tmpdir(), 'copypaste-export');
const clearExports = () => fs.promises.rm(EXPORT_ROOT, { recursive: true, force: true }).catch(() => {});

function createClipboard({ electron, pollMs = 250, debounceMs = DEBOUNCE_MS, native } = {}) {
  const cb = new EventEmitter();
  let timer = null, running = false, paused = false, writing = 0;
  let lastSeq, pendingSeq, attempts = 0;

  const report = (err) => { if (cb.listenerCount('error')) cb.emit('error', err); };
  const load = () => native || (native = createNative());

  async function readPng() {
    for (const item of await electron.clipboard.read()) {
      if (!item.types.includes('image/png')) continue;
      const blob = await item.getType('image/png');
      const image = electron.nativeImage.createFromBuffer(Buffer.from(await blob.arrayBuffer()));
      if (!image.isEmpty()) return { content: image.toPNG(), ...image.getSize() };
    }
    return null;
  }

  async function payloads(snap) {
    const html = snap.html ? parseCfHtml(snap.html) : null;
    const source = { via: 'desktop' };
    if (snap.app) source.app = snap.app;
    if (html?.sourceUrl) source.url = html.sourceUrl;

    if (snap.files.length) {
      const out = [];
      for (const filePath of snap.files) {
        try { if (!(await fs.promises.stat(filePath)).isFile()) continue; } catch { continue; }
        out.push({ ...fileInfo(filePath), content: null, filePath, originalPath: filePath, source: { ...source } });
      }
      return out;
    }

    const text = snap.text && snap.text.trim() ? snap.text : null;
    if (snap.hasImage && (!text || isImageOnlyHtml(html?.fragment))) {
      const png = await readPng();
      if (png) {
        const src = html?.mediaUrl ? { ...source, mediaUrl: html.mediaUrl } : source;
        return [{ type: 'image', ...png, mime: 'image/png', ext: 'png', source: src }];
      }
    }
    if (!text) return [];
    const payload = { type: textType(text), content: Buffer.from(text, 'utf8'), text, mime: 'text/plain', ext: 'txt', source };
    if (html?.html) payload.html = html.html;
    return [payload];
  }

  async function tick() {
    const seq = native.sequence();
    if (writing || seq === lastSeq) return pollMs;
    if (paused) { lastSeq = seq; return pollMs; }
    if (seq !== pendingSeq) { pendingSeq = seq; attempts = 0; return debounceMs; }

    let events, failure;
    try {
      const snap = native.snapshot();
      if (snap) events = snap.excluded ? [] : await payloads(snap);
    } catch (err) { failure = err; }
    // Changed (or written by us) while reading: what we have may mix two copies, so drop it.
    if (!running || writing || paused || native.sequence() !== seq) return debounceMs;
    if (!events) {
      if (++attempts < MAX_ATTEMPTS) return debounceMs;
      lastSeq = seq;
      report(failure || new Error('Pano başka bir uygulama tarafından kilitli'));
      return pollMs;
    }
    lastSeq = seq;
    for (const payload of events) cb.emit('copy', payload);
    return pollMs;
  }

  function schedule(ms) {
    timer = setTimeout(async () => {
      let next = pollMs;
      try { next = await tick(); } catch (err) { report(err); }
      if (running && timer === current) schedule(next);
    }, ms);
    const current = timer;
  }

  cb.start = () => {
    if (running) return;
    try {
      load();
      lastSeq = native.sequence(); // never capture what was already there
    } catch (err) {
      process.nextTick(report, err);
      return;
    }
    running = true;
    schedule(pollMs);
  };
  cb.stop = () => { running = false; clearTimeout(timer); timer = null; };
  cb.setPaused = (value) => {
    if (paused && !value && running) lastSeq = native.sequence();
    paused = !!value;
  };
  cb.isPaused = () => paused;

  /** Path whose basename is item.fileName, copying or materializing into a temp folder when needed. */
  async function exportPath({ item, content, filePath }) {
    let source = filePath;
    if (!source && !content && item.originalPath && fs.existsSync(item.originalPath)) source = item.originalPath;
    if (!source && !content) throw new Error('İçerik bulunamadı');
    const fallback = 'kopya.' + (item.ext || 'bin');
    const name = safeFileName(item.fileName || (source ? path.basename(source) : fallback), fallback);
    if (source && path.basename(source) === name) return path.resolve(source);
    const id = /^[\w-]+$/.test(item.id || '') ? item.id : crypto.randomBytes(6).toString('hex');
    await clearExports(); // panodaki önceki dosyanın kopyasına artık gerek yok
    const dir = path.join(EXPORT_ROOT, id);
    await fs.promises.mkdir(dir, { recursive: true });
    const target = path.join(dir, name);
    if (source) await fs.promises.copyFile(source, target);
    else await fs.promises.writeFile(target, content);
    return target;
  }

  async function retry(attempt) {
    for (let i = 0; i < MAX_ATTEMPTS; i++) {
      if (attempt()) return;
      await sleep(50);
    }
    throw new Error('Panoya yazılamadı: pano meşgul');
  }

  cb.write = async ({ item, content = null, html = null, filePath = null }) => {
    load();
    writing++;
    try {
      if (item.type === 'text' || item.type === 'link') {
        const text = content ? content.toString('utf8') : item.text;
        if (text == null) throw new Error('İçerik bulunamadı');
        await retry(() => native.writeText(text, html));
        return;
      }
      if (item.type === 'image' && !FILE_ONLY_IMAGES.has(String(item.ext).toLowerCase())) {
        const bytes = content || (filePath ? await fs.promises.readFile(filePath) : null);
        const image = bytes && electron.nativeImage.createFromBuffer(bytes);
        if (image && !image.isEmpty()) {
          const Item = electron.ClipboardItem || require('electron').ClipboardItem;
          await electron.clipboard.write([new Item({ 'image/png': new Blob([image.toPNG()], { type: 'image/png' }) })]);
          return;
        }
      }
      const file = await exportPath({ item, content, filePath });
      await retry(() => native.writeFiles([file]));
    } finally {
      // Also after a failure: the clipboard may have been emptied by us.
      lastSeq = native.sequence();
      writing--;
    }
  };

  return cb;
}

module.exports = { clearExports, createClipboard };
