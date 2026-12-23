'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const http = require('node:http');
const { createServer } = require('../src/main/server');
const { openSettings } = require('../src/main/settings');

const PAGE_ID = '20261223T000000000-abcdef';
const ORIGIN = 'chrome-extension://abcdefghijklmnop';

async function setup(t, { allow = async () => true, max = 1000 } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cp-srv-'));
  const settings = openSettings(dir);
  const added = [];
  const store = { add: async (input) => { added.push(input); return { item: { id: `id${added.length}` }, duplicate: false }; } };
  const pages = [];
  const gallery = {
    add: async (p) => { pages.push(p); return { id: PAGE_ID }; },
    pagePath: (id) => (id === PAGE_ID ? 'x' : null), setPreview: async (id, data) => { pages.push(data); },
  };
  const server = createServer({ store, gallery, settings, version: '9.9', port: 0, getMaxBytes: () => max, confirmPair: (o) => allow(o) });
  const port = await server.start();
  t.after(async () => { await server.stop(); fs.rmSync(dir, { recursive: true, force: true }); });

  const req = (method, url, { headers = {}, body, chunked, origin = ORIGIN, token } = {}) => new Promise((resolve, reject) => {
    const h = { ...headers };
    if (origin) h.origin = origin;
    if (token) h.authorization = `Bearer ${token}`;
    if (body && !chunked) h['content-length'] = Buffer.byteLength(body);
    const r = http.request({ host: '127.0.0.1', port, method, path: url, headers: h, agent: false }, (res) => {
      let data = '';
      res.on('data', (c) => { data += c; });
      res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, body: data && JSON.parse(data) }));
    });
    r.on('error', reject);
    if (chunked) { for (const part of body) r.write(part); r.end(); } else r.end(body);
  });
  const pair = async () => (await req('POST', '/v1/pair')).body.token;
  const postText = (token, extra = {}, opts = {}) =>
    req('POST', '/v1/items/text', { token, body: JSON.stringify({ text: 'merhaba', type: 'text', ...extra }), ...opts });
  return { req, pair, postText, added, settings, pages };
}

const media = (meta) => `/v1/items/media?meta=${encodeURIComponent(JSON.stringify(meta))}`;

test('host, origin and token checks', async (t) => {
  const { req, pair, postText, added } = await setup(t);
  assert.equal((await req('GET', '/v1/ping', { headers: { host: 'evil.example' } })).status, 403);
  assert.equal((await req('GET', '/v1/ping', { origin: 'https://evil.example' })).status, 403);
  assert.deepEqual((await req('GET', '/v1/ping', { origin: null })).body, { app: 'CopyPaste', version: '9.9' });
  const pre = await req('OPTIONS', '/v1/items/text');
  assert.equal(pre.status, 204);
  assert.equal(pre.headers['access-control-allow-origin'], ORIGIN);
  assert.equal(pre.headers['access-control-allow-private-network'], 'true');
  assert.equal((await postText(undefined)).status, 401);
  assert.equal((await postText('0'.repeat(64))).status, 401);
  const token = await pair();
  assert.equal((await postText(token, {}, { origin: 'chrome-extension://other' })).status, 401);
  assert.equal((await postText(token, {}, { origin: null })).status, 401);
  assert.equal(added.length, 0);
});

test('pairing stores an origin-bound token; one dialog at a time', async (t) => {
  let release;
  const { req, settings } = await setup(t, { allow: () => new Promise((r) => { release = r; }) });
  assert.equal((await req('POST', '/v1/pair', { origin: null })).status, 403);
  const first = req('POST', '/v1/pair');
  while (!release) await new Promise((r) => setTimeout(r, 5));
  assert.equal((await req('POST', '/v1/pair')).status, 409);
  release(true);
  const { body } = await first;
  assert.match(body.token, /^[0-9a-f]{64}$/);
  assert.equal(settings.get().tokens[0].origin, ORIGIN);
  assert.ok(!JSON.stringify(settings.public()).includes(body.token));
});

test('denial starts a cooldown for that origin', async (t) => {
  let asked = 0;
  const { req } = await setup(t, { allow: async () => { asked++; return false; } });
  assert.equal((await req('POST', '/v1/pair')).status, 403);
  assert.equal((await req('POST', '/v1/pair')).status, 429);
  assert.equal(asked, 1);
});

test('text and media posts are validated and normalised', async (t) => {
  const { req, pair, postText, added } = await setup(t);
  const token = await pair();
  const res = await postText(token, { source: { url: 'javascript:alert(1)', pageTitle: 'x'.repeat(900) } });
  assert.deepEqual(res.body, { id: 'id1', duplicate: false });
  assert.equal(added[0].source.url, undefined);
  assert.equal(added[0].source.pageTitle.length, 500);
  assert.equal(added[0].source.via, 'extension');
  assert.equal((await postText(token, { type: 'file' })).status, 400);

  const meta = { type: 'image', mime: 'image/png', fileName: '../a.png', source: { mediaUrl: 'https://x.test/a.png' } };
  assert.equal((await req('POST', media(meta), { token, body: Buffer.from([1, 2, 3]) })).status, 200);
  assert.equal(added[1].ext, 'png');
  assert.equal(added[1].fileName, '.._a.png');
  assert.equal(added[1].content.length, 3);
  assert.equal(added[1].source.app, 'chrome.exe');
  assert.equal((await req('POST', media({ type: 'image', mime: 'text/html' }), { token, body: 'x' })).status, 415);
});

test('oversize body gives 413, declared or chunked', async (t) => {
  const { req, pair, added } = await setup(t, { max: 100 });
  const token = await pair();
  const url = media({ type: 'video', mime: 'video/mp4' });
  assert.equal((await req('POST', url, { token, body: Buffer.alloc(101) })).status, 413);
  const parts = Array.from({ length: 5 }, () => Buffer.alloc(60));
  assert.equal((await req('POST', url, { token, body: parts, chunked: true })).status, 413);
  assert.equal(added.length, 0);
});

test('paused returns 423', async (t) => {
  const { pair, postText, settings, added } = await setup(t);
  const token = await pair();
  settings.set({ paused: true });
  const res = await postText(token);
  assert.equal(res.status, 423);
  assert.ok(res.body.error);
  assert.equal(added.length, 0);
});

test('eşleşen eklenti geçmişi okur, kopyalar ve çöpe atar; eşleşmeyen hiçbir şey göremez', async (t) => {
  const { openStore } = require('../src/store');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cp-read-'));
  const store = await openStore(path.join(dir, 'vault'));
  const settings = openSettings(dir);
  const token = 'a'.repeat(64);
  settings.addToken({ token, origin: ORIGIN, createdAt: 1 });
  const copied = [];
  const pages = [];
  const gallery = {
    add: async (p) => { pages.push(p); return { id: PAGE_ID }; },
    pagePath: (id) => (id === PAGE_ID ? 'x' : null), setPreview: async (id, data) => { pages.push(data); },
  };
  const server = createServer({ store, gallery, settings, version: '1', port: 0, getMaxBytes: () => 1000, confirmPair: async () => false, copyItem: async (i) => { copied.push(i.id); } });
  const base = `http://127.0.0.1:${await server.start()}`;
  t.after(async () => { await server.stop(); await store.close(); fs.rmSync(dir, { recursive: true, force: true }); });
  const call = (url, method = 'GET', auth = token) => fetch(base + url, { method, headers: { origin: ORIGIN, authorization: `Bearer ${auth}` } });

  const { item: text } = await store.add({ type: 'text', text: 'masaüstünde kopyalandı', source: { app: 'notepad.exe' } });
  const { item: image } = await store.add({ type: 'image', content: Buffer.from('png'), mime: 'image/png', ext: 'png', originalPath: 'C:\\gizli\\a.png' });
  for (const [url, method] of [['/v1/items', 'GET'], ['/v1/rev', 'GET'], [`/v1/items/${text.id}/copy`, 'POST'], [`/v1/items/${text.id}/trash`, 'POST'], [`/v1/items/${image.id}/content`, 'GET']]) {
    assert.equal((await call(url, method, 'b'.repeat(64))).status, 401, url);
  }
  const raw = await (await call('/v1/items')).text();
  const all = JSON.parse(raw);
  assert.equal(all.total, 2);
  assert.equal(all.counts.text, 1);
  assert.ok(!raw.includes('gizli')); // dosya yolu sızmaz
  assert.deepEqual((await (await call('/v1/items?type=text&q=MASAÜSTÜ')).json()).items.map((i) => i.id), [text.id]);
  assert.equal(await (await call(`/v1/items/${image.id}/content`)).text(), 'png');
  assert.equal((await call(`/v1/items/${text.id}/content`)).status, 404);
  assert.equal((await call(`/v1/items/${text.id}/trash`)).status, 404); // GET değiştirmez
  settings.set({ paused: true }); // duraklatma yalnızca yakalamayı durdurur
  assert.equal((await call(`/v1/items/${text.id}/copy`, 'POST')).status, 200);
  assert.deepEqual(copied, [text.id]);
  assert.equal((await call(`/v1/items/${text.id}/trash`, 'POST')).status, 200);
  assert.equal(store.get(text.id).deletedAt > 0, true);
  assert.notEqual((await (await call('/v1/rev')).json()).rev, all.rev);
});

test('site galerisi: sayfa ve önizleme kabul edilir, denetlenir', async (t) => {
  const { req, pair, pages, settings } = await setup(t);
  const at = (meta) => `/v1/pages?meta=${encodeURIComponent(JSON.stringify(meta))}`;
  const page = { url: 'https://ornek.com/a', title: 'Yazı' };
  const body = '<html><head></head><body>ğüş</body></html>';
  assert.equal((await req('POST', at(page), { body })).status, 401);
  const token = await pair();
  settings.set({ paused: true });
  const ok = await req('POST', at(page), { token, body });
  assert.deepEqual([ok.status, ok.body.id], [200, PAGE_ID]);
  assert.deepEqual(pages[0], { ...page, html: body });
  assert.equal((await req('POST', at({ ...page, url: 'file:///c:/x' }), { token, body })).status, 400);
  assert.equal((await req('POST', at(page), { token, body: 'düz metin' })).status, 400);
  const jpeg = Buffer.from([0xff, 0xd8, 0xff, 1]);
  assert.equal((await req('POST', `/v1/pages/${PAGE_ID}/preview`, { token, body: jpeg })).status, 200);
  assert.equal((await req('POST', `/v1/pages/${PAGE_ID}/preview`, { token, body: 'png' })).status, 415);
  assert.equal((await req('POST', '/v1/pages/20200101T000000000-abcdef/preview', { token, body: jpeg })).status, 404);
  assert.equal(pages.length, 2);
});
