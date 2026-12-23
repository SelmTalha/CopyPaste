'use strict';
// Her test süreci kendi geçici klasörünü kullanır; paralel çalışmalar birbirinin dosyasını silmesin.
process.env.TEMP = process.env.TMP = process.env.TMPDIR = require('node:fs').mkdtempSync(require('node:path').join(require('node:os').tmpdir(), 'cp-test-'));
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const p = require('../src/clipboard/parse');
const { createClipboard } = require('../src/clipboard');

const cfHtml = (frag, url) => {
  const body = p.buildCfHtml(frag).toString('utf8');
  if (!url) return Buffer.from(body);
  const line = `SourceURL:${url}\r\n`;
  const shifted = body.replace(/(StartHTML|EndHTML|StartFragment|EndFragment):(\d+)/g,
    (_, k, n) => `${k}:${String(+n + Buffer.byteLength(line)).padStart(10, '0')}`);
  return Buffer.from(shifted.replace('<html>', line + '<html>'));
};

test('CF_HTML: byte offsets with UTF-8, SourceURL, img src', () => {
  const frag = 'çğü ışık <img alt="a>b" src="https://x.test/a.png?a=1&amp;b=2">';
  const r = p.parseCfHtml(cfHtml(frag, 'https://x.test/sayfa'));
  assert.strictEqual(r.fragment, frag);
  assert.ok(r.html.startsWith('<html>') && r.html.endsWith('</html>'));
  assert.strictEqual(r.sourceUrl, 'https://x.test/sayfa');
  assert.strictEqual(p.parseCfHtml(cfHtml('<img src="https://x.test/a.png?a=1&amp;b=2">')).mediaUrl, 'https://x.test/a.png?a=1&b=2');
  const bad = p.parseCfHtml(cfHtml('<img src="data:image/png;base64,AA">', 'file:///c:/a'));
  assert.strictEqual(bad.mediaUrl, undefined);
  assert.strictEqual(bad.sourceUrl, undefined);
});

test('classification helpers', () => {
  assert.strictEqual(p.textType(' https://a.test/x \n'), 'link');
  assert.strictEqual(p.textType('bak https://a.test'), 'text');
  assert.strictEqual(p.textType('ftp://a.test'), 'text');
  assert.strictEqual(p.fileInfo('C:\\a\\B.MP4').type, 'video');
  assert.strictEqual(p.fileInfo('C:\\a\\b.jpg').type, 'image');
  assert.strictEqual(p.fileInfo('C:\\a\\b').type, 'file');
  assert.ok(p.isImageOnlyHtml('<!--x--><p><img src="a">&nbsp;</p>'));
  assert.ok(!p.isImageOnlyHtml('<table><tr><td>1</td></tr></table><img src="a">'));
  assert.strictEqual(p.safeFileName('..\\..\\CON.txt'), '_CON.txt');
  assert.strictEqual(p.safeFileName('..', 'f.bin'), 'f.bin');
  assert.strictEqual(p.safeFileName('a:b?.txt. '), 'a_b_.txt');
  const drop = p.buildDropFiles(['C:\\a', 'C:\\b']);
  assert.strictEqual(drop.readUInt32LE(0), 20);
  assert.strictEqual(drop.toString('utf16le', 20), 'C:\\a\0C:\\b\0\0');
});

function setup(t) {
  const fake = {
    seq: 1, snap: null, written: [], reads: 0,
    sequence() { return this.seq; },
    snapshot() { this.reads++; return this.snap; },
    writeText(...a) { this.written.push(a); this.seq++; return true; },
    writeFiles(files) { this.written.push(files); this.seq++; return true; },
  };
  const image = { isEmpty: () => false, toPNG: () => Buffer.from('png'), getSize: () => ({ width: 2, height: 3 }) };
  const electron = {
    nativeImage: { createFromBuffer: () => image },
    clipboard: { read: async () => [{ types: ['image/png'], getType: async () => new Blob(['x']) }] },
  };
  const cb = createClipboard({ electron, pollMs: 5, debounceMs: 5, native: fake });
  const copies = [], errors = [];
  cb.on('copy', (c) => copies.push(c));
  cb.on('error', (e) => errors.push(e));
  t.after(() => cb.stop());
  const set = (snap) => { fake.snap = snap && { excluded: false, files: [], text: null, html: null, hasImage: false, ...snap }; fake.seq++; };
  return { cb, fake, copies, errors, set, wait: () => new Promise((r) => setTimeout(r, 80)) };
}

test('captures changes only, honors privacy and pause', async (t) => {
  const { cb, fake, copies, set, wait } = setup(t);
  set({ text: 'eski' });
  cb.start();
  await wait();
  assert.strictEqual(fake.reads, 0);
  set({ text: 'https://a.test', app: 'chrome.exe' }); await wait();
  assert.strictEqual(copies[0].type, 'link');
  assert.deepStrictEqual(copies[0].source, { via: 'desktop', app: 'chrome.exe' });
  set({ excluded: true }); await wait();
  set({ text: '  \n ' }); await wait();
  cb.setPaused(true);
  set({ text: 'gizli' }); await wait();
  set({ text: 'gizli2' }); cb.setPaused(false); await wait();
  assert.strictEqual(copies.length, 1);
});

test('retries a busy clipboard, then gives up with an error', async (t) => {
  const { cb, fake, copies, errors, set, wait } = setup(t);
  cb.start();
  set(null); await wait();
  fake.snap = { files: [], text: 'sonra', html: null };
  await wait();
  assert.strictEqual(copies[0].text, 'sonra');
  set(null);
  await new Promise((r) => setTimeout(r, 700));
  assert.strictEqual(errors.length, 1);
});

test('image vs text priority, files', async (t) => {
  const { cb, copies, set, wait } = setup(t);
  cb.start();
  set({ hasImage: true, text: 'hücre', html: cfHtml('<table><td>hücre</td></table>') }); await wait();
  set({ hasImage: true, text: 'alt', html: cfHtml('<img src="https://a.test/i.png">') }); await wait();
  set({ files: [__filename, __dirname], hasImage: true }); await wait();
  assert.deepStrictEqual(copies.map((c) => c.type), ['text', 'image', 'file']);
  assert.strictEqual(copies[1].source.mediaUrl, 'https://a.test/i.png');
  assert.strictEqual(copies[1].width, 2);
  assert.strictEqual(copies[2].fileName, path.basename(__filename));
});

test('write: own writes are not re-captured, files keep their name', async (t) => {
  const { cb, fake, copies, wait } = setup(t);
  cb.start();
  fake.snap = { files: [], text: 'x' };
  await cb.write({ item: { type: 'text' }, content: Buffer.from('merhaba'), html: '<b>m</b>' });
  const id = 'test-' + process.pid;
  t.after(() => fs.rmSync(path.join(os.tmpdir(), 'copypaste-export', id), { recursive: true, force: true }));
  await cb.write({ item: { id, type: 'file', fileName: '..\\rapor.txt' }, filePath: __filename });
  await wait();
  assert.strictEqual(copies.length, 0);
  assert.deepStrictEqual(fake.written[0], ['merhaba', '<b>m</b>']);
  assert.strictEqual(path.basename(fake.written[1][0]), 'rapor.txt');
  assert.ok(fs.existsSync(fake.written[1][0]));
});

test('koffi bindings load (read-only)', { skip: process.platform !== 'win32' }, () => {
  const native = require('../src/clipboard/win32').createNative();
  assert.ok(Number.isInteger(native.sequence()));
});
