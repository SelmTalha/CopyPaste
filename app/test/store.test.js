'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const zlib = require('zlib');
const crypto = require('crypto');
const { openStore } = require('../src/store');

async function setup(t, options) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cp-store-'));
  const store = await openStore(dir, options);
  t.after(async () => { await store.close(); fs.rmSync(dir, { recursive: true, force: true }); });
  return { dir, store };
}
const text = (s, extra) => ({ type: 'text', content: Buffer.from(s), mime: 'text/plain', ext: 'txt', source: { via: 'desktop' }, ...extra });
const files = (dir) => fs.readdirSync(dir, { recursive: true, withFileTypes: true })
  .filter((e) => e.isFile()).map((e) => path.join(e.parentPath, e.name));
const contains = (dir, needle) => files(dir).some((f) => fs.readFileSync(f).includes(needle));

test('bayt bayt geri okuma, yan dosya çakışması, ext temizliği', async (t) => {
  const { store } = await setup(t);
  const bytes = Buffer.concat([Buffer.from('a\r\nb\n\0'), crypto.randomBytes(5000)]);
  for (const [ext, expected] of [['json', 'json'], ['html', 'html'], ['../x', 'bin'], ['PNG', 'png']]) {
    const content = Buffer.concat([bytes, Buffer.from(ext)]);
    const { item } = await store.add({ type: 'file', content, html: '<b>x</b>', mime: 'x/y', ext, source: { via: 'desktop' } });
    assert.match(item.id, /^[0-9]{8}T[0-9]{9}-[0-9a-f]{6}$/);
    assert.equal(item.ext, expected);
    assert.deepEqual(await store.readContent(item.id), content);
    assert.deepEqual(fs.readFileSync(store.contentPath(item.id)), content);
    assert.equal(await store.readHtml(item.id), '<b>x</b>');
  }
});

test('yineleme, kaynak birleştirme, sayımlar, arama, yeniden açma', async (t) => {
  const { store, dir } = await setup(t);
  const a = await store.add(text('IŞIK İstanbul', { source: { via: 'desktop', app: 'chrome.exe' } }));
  await store.add(text('ikinci', { source: { via: 'extension', pageTitle: 'Sayfa Başlığı' } }));
  const again = await store.add(text('IŞIK İstanbul', { source: { via: 'extension', url: 'https://ornek.test/x' } }));
  assert.equal(again.duplicate, true);
  assert.equal(again.item.id, a.item.id);
  assert.deepEqual(again.item.source, { via: 'desktop', app: 'chrome.exe', url: 'https://ornek.test/x' });
  assert.equal(store.list().items[0].id, a.item.id);
  for (const q of ['ışık', 'istanbul', 'ISTANBUL', 'ornek.test']) assert.equal(store.list({ query: q }).total, 1, q);
  assert.equal(store.list({ query: 'başlığı' }).total, 1);
  await store.setPinned(a.item.id, true);
  assert.deepEqual(store.counts(), { all: 2, text: 2, link: 0, image: 0, video: 0, file: 0, pinned: 1, trash: 0 });

  const month = path.dirname(store.contentPath(a.item.id));
  fs.writeFileSync(path.join(month, '20200101T000000000-abcdef.json'), '{bozuk');
  fs.writeFileSync(path.join(month, 'x.tmp-0123abcd'), 'x');
  await store.close();
  const next = await openStore(dir);
  assert.equal(next.list().total, 2);
  assert.equal(next.get(a.item.id).pinned, true);
  assert.equal(fs.existsSync(path.join(month, 'x.tmp-0123abcd')), false);
  assert.equal(fs.existsSync(path.join(dir, '.git')), false);
  await next.close();
});

test('çöp ve geri yükleme', async (t) => {
  const { store, dir } = await setup(t);
  const { item } = await store.add(text('saklanan içerik', { html: '<i>s</i>' }));
  const file = store.contentPath(item.id);

  await store.trash(item.id);
  assert.equal(fs.existsSync(file), false);
  assert.equal(files(dir).length, 3); // meta, içerik ve html: her biri diskte bir kez
  assert.equal(await store.readHtml(item.id), '<i>s</i>');
  assert.equal(store.contentPath(item.id), null);
  assert.equal(store.counts().trash, 1);
  assert.equal(store.counts().all, 0);
  assert.equal(store.list({ trash: true }).total, 1);
  assert.equal((await store.readContent(item.id)).toString(), 'saklanan içerik');
  await store.restore(item.id);
  assert.equal(fs.readFileSync(file, 'utf8'), 'saklanan içerik');
  assert.equal(await store.readHtml(item.id), '<i>s</i>');
  assert.equal(files(dir).length, 3);
  fs.rmSync(file);
  await assert.rejects(store.readContent(item.id), /bulunamadı/);
});

test('kalıcı silme geri döndürülemez, çöpteki diğer öğe korunur', async (t) => {
  const { store, dir } = await setup(t);
  const gone = (await store.add(text('GIZLI-PAROLA-123', { html: '<p>GIZLI-HTML-456</p>' }))).item;
  const other = (await store.add(text('cöpteki diğer', { html: '<p>diger</p>' }))).item;
  const live = (await store.add(text('yaşayan'))).item;
  await store.trash(other.id);
  await store.trash(gone.id);
  assert.ok(contains(dir, 'GIZLI-PAROLA-123'));
  await store.purge([gone.id]);

  const check = async (s) => {
    for (const needle of ['GIZLI-PAROLA-123', 'GIZLI-HTML-456', gone.hash, gone.contentOid]) {
      assert.equal(contains(dir, needle), false, needle);
    }
    assert.equal(s.get(gone.id), null);
    assert.equal((await s.readContent(other.id)).toString(), 'cöpteki diğer');
    assert.equal((await s.readContent(live.id)).toString(), 'yaşayan');
  };
  await check(store);
  await store.close();

  const next = await openStore(dir);
  await check(next);
  await next.restore(other.id);
  assert.equal(await next.readHtml(other.id), '<p>diger</p>');
  await next.trash(other.id);
  await next.purge('trash');
  assert.equal(next.counts().trash, 0);
  assert.equal(contains(dir, 'cöpteki diğer'), false);
  await next.close();
});

test('yarıda kesilen işlemler açılışta toparlanır', async (t) => {
  const { store, dir } = await setup(t);
  const add = async (s) => (await store.add(text(s))).item;
  const [purged, trashed, live] = [await add('silinecek-yarım'), await add('çöpe giden'), await add('kalan')];
  const paths = Object.fromEntries([purged, trashed, live].map((i) => [i.id, store.contentPath(i.id)]));
  const month = path.dirname(paths[live.id]);
  const inTrash = (id) => path.join(dir, 'trash', path.basename(month), path.basename(paths[id]));
  await store.close();
  fs.rmSync(path.join(month, `${purged.id}.json`)); // silme: meta gitti, içerik kaldı
  fs.writeFileSync(path.join(month, `${trashed.id}.json`), JSON.stringify({ ...trashed, deletedAt: 5 })); // çöpe atma: taşınmadı
  fs.mkdirSync(path.dirname(inTrash(live.id)), { recursive: true });
  fs.renameSync(paths[live.id], inTrash(live.id)); // geri yükleme ya da çöpe atma: meta yazılmadı

  const next = await openStore(dir);
  assert.equal(contains(dir, 'silinecek-yarım'), false);
  assert.equal(fs.existsSync(inTrash(trashed.id)), true);
  assert.equal((await next.readContent(trashed.id)).toString(), 'çöpe giden');
  assert.equal(fs.readFileSync(paths[live.id], 'utf8'), 'kalan');
  await next.close();
});

// 1.5 öncesi depo: çöpteki içerik yalnızca .git içindedir.
function oldVault(dir, items) {
  const gitdir = path.join(dir, '.git');
  const object = (type, data) => {
    const raw = Buffer.concat([Buffer.from(`${type} ${data.length}\0`), data]);
    const oid = crypto.createHash('sha1').update(raw).digest('hex');
    fs.mkdirSync(path.join(gitdir, 'objects', oid.slice(0, 2)), { recursive: true });
    fs.writeFileSync(path.join(gitdir, 'objects', oid.slice(0, 2), oid.slice(2)), zlib.deflateSync(raw));
    return oid;
  };
  const tree = (list) => object('tree', Buffer.concat(list.map(([mode, name, oid]) => Buffer.concat([Buffer.from(`${mode} ${name}\0`), Buffer.from(oid, 'hex')]))));
  const month = path.join(dir, 'items', '2026-12');
  fs.mkdirSync(month, { recursive: true });
  const metas = items.map(({ body, onDisk, disk = body, meta = true, ...item }) => {
    const contentOid = object('blob', Buffer.from(body));
    const full = JSON.stringify({ type: 'text', createdAt: 1, lastUsedAt: 1, hash: item.id, size: body.length, ext: 'txt', title: body, text: body, source: {}, pinned: false, deletedAt: null, contentOid, ...item });
    if (meta) fs.writeFileSync(path.join(month, `${item.id}.json`), full);
    if (onDisk) fs.writeFileSync(path.join(month, `${item.id}.txt`), disk);
    return ['100644', `${item.id}.json`, object('blob', Buffer.from(full))];
  });
  const root = tree([['40000', 'items', tree([['40000', '2026-12', tree(metas)]])]]);
  const commit = object('commit', Buffer.from(`tree ${root}\n\nilk\n`));
  fs.mkdirSync(path.join(gitdir, 'refs', 'heads'), { recursive: true });
  fs.writeFileSync(path.join(gitdir, 'refs', 'heads', 'main'), `${commit}\n`);
  return gitdir;
}
const oldId = (n) => `20261201T00000000${n}-abcdef`;

test('eski git deposu kayıpsız taşınır ve sonra silinir', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cp-old-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const gitdir = oldVault(dir, [
    { id: oldId(1), body: 'yaşayan', onDisk: true },
    { id: oldId(2), body: 'çöpteki', deletedAt: 5 },
    { id: oldId(3), body: 'bozulan', onDisk: true, disk: 'bozuk' },
    { id: oldId(4), body: 'metası kayıp', onDisk: true, meta: false },
    { id: oldId(5), body: 'silinmesi yarım', onDisk: true },
  ]);
  fs.writeFileSync(path.join(gitdir, 'purge.json'), JSON.stringify([oldId(5)]));
  const store = await openStore(dir);
  for (const [n, body] of [[1, 'yaşayan'], [2, 'çöpteki'], [3, 'bozulan'], [4, 'metası kayıp']]) {
    assert.equal((await store.readContent(oldId(n))).toString(), body);
  }
  assert.equal(store.get(oldId(5)), null);
  assert.equal(store.counts().trash, 1);
  assert.equal(contains(dir, 'silinmesi yarım'), false);
  assert.deepEqual(fs.readdirSync(dir).sort(), ['items', 'trash']);
  await store.restore(oldId(2));
  assert.equal(fs.readFileSync(store.contentPath(oldId(2)), 'utf8'), 'çöpteki');
  await store.close();
});

test('taşıma başarısızsa eski depo silinmez, uygulama yine açılır', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cp-old-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const gitdir = oldVault(dir, [{ id: oldId(1), body: 'yaşayan', onDisk: true }, { id: oldId(2), body: 'çöpteki', deletedAt: 5 }]);
  fs.writeFileSync(path.join(dir, 'trash'), 'engel'); // çöp klasörü oluşturulamaz
  const warned = new Promise((resolve) => { process.once('warning', resolve); });
  const store = await openStore(dir);
  await warned;
  assert.equal((await store.readContent(oldId(1))).toString(), 'yaşayan');
  assert.equal(fs.existsSync(gitdir), true);
  await store.purge(oldId(1));
  await store.close();
  fs.rmSync(path.join(dir, 'trash'));
  const next = await openStore(dir);
  assert.equal((await next.readContent(oldId(2))).toString(), 'çöpteki');
  assert.equal(next.get(oldId(1)), null); // bu arada silinen geri gelmez
  assert.equal(fs.existsSync(gitdir), false);
  await next.close();
});

test('expired, toplu silme ve istatistik', async (t) => {
  const { store, dir } = await setup(t);
  const added = [];
  for (let i = 0; i < 12; i++) added.push((await store.add(text(`toplu-${i}-son`))).item);
  const [pinned, trashedPinned] = added;
  await store.setPinned(pinned.id, true);
  await store.setPinned(trashedPinned.id, true);
  await store.trash(trashedPinned.id);

  assert.deepEqual(store.expired({ before: added[0].createdAt - 1 }), { ids: [], bytes: 0 });
  const { ids, bytes } = store.expired({ before: Date.now() + 1000 });
  assert.equal(ids.length, 11);
  assert.ok(!ids.includes(pinned.id));
  assert.ok(ids.includes(trashedPinned.id));
  assert.equal(bytes, added.slice(1).reduce((n, i) => n + i.size, 0));

  const before = await store.stats();
  assert.equal(before.items, 11);
  assert.deepEqual(before.trash, { items: 1, bytes: trashedPinned.size });
  assert.deepEqual(before.pinned, { items: 1, bytes: pinned.size });
  assert.equal(before.byType.text.items, 11);
  assert.equal(before.byType.image.items, 0);
  assert.ok(before.totalBytes > before.bytes);

  assert.equal(await store.purge([]), 0);
  assert.equal(await store.purge(ids), 11);
  assert.equal(contains(dir, 'toplu-5-son'), false);
  const after = await store.stats();
  assert.equal(after.items, 1);
  assert.ok(after.totalBytes < before.totalBytes);
});

test('boyut sınırı', async (t) => {
  const { store, dir } = await setup(t, { maxItemBytes: 10 });
  const big = `${dir}-big.bin`;
  fs.writeFileSync(big, 'x'.repeat(100));
  t.after(() => fs.rmSync(big, { force: true }));
  const input = { type: 'video', content: null, filePath: big, mime: 'video/mp4', ext: 'mp4', source: { via: 'desktop' } };
  const first = await store.add(input);
  assert.equal(first.item.contentMissing, true);
  assert.equal(first.item.size, 100);
  assert.equal(first.item.originalPath, big);
  assert.equal(store.contentPath(first.item.id), null);
  assert.equal(await store.readContent(first.item.id), null);
  assert.equal((await store.add(input)).duplicate, true);
});

test('eşzamanlı ekleme ve hatalı işlem', async (t) => {
  const { store, dir } = await setup(t);
  const jobs = Array.from({ length: 30 }, (_, i) => store.add(text(`öğe ${i % 25}`)));
  jobs.push(store.add({ type: 'file', filePath: path.join(dir, 'yok'), mime: 'a/b', ext: 'x' }));
  jobs.push(store.add(text('sonraki')));
  const results = await Promise.allSettled(jobs);
  assert.equal(results.filter((r) => r.status === 'rejected').length, 1);
  assert.equal(store.counts().all, 26);

  // meta yazılamazsa yarım kayıt kalmaz
  const before = files(path.join(dir, 'items')).length;
  const { rename } = fs.promises;
  fs.promises.rename = async (from, to) => { if (to.endsWith('.json')) throw new Error('dolu'); return rename(from, to); };
  await assert.rejects(store.add(text('olmayacak')), /dolu/);
  fs.promises.rename = rename;
  assert.equal(files(path.join(dir, 'items')).length, before);
  assert.equal(store.counts().all, 26);
  await store.add(text('yine olur'));
  assert.equal(store.counts().all, 27);
});
