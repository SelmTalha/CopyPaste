'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const zlib = require('zlib');
const crypto = require('crypto');
const { execFileSync } = require('child_process');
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
const contains = (dir, needle) => files(dir).some((f) => {
  const data = fs.readFileSync(f);
  return (/objects[\\/][0-9a-f]{2}[\\/]/.test(f) ? zlib.inflateSync(data) : data).includes(needle);
});
const hasGit = (() => { try { execFileSync('git', ['--version']); return true; } catch { return false; } })();
const gitCli = (dir, ...args) => execFileSync('git', ['-C', dir, ...args], { encoding: 'utf8' });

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
  assert.ok((await next.log()).every((c) => !c.message.includes('IŞIK')));
  if (hasGit) assert.doesNotMatch(gitCli(dir, 'status', '--porcelain'), /^[ MADRC]{2} /m);
  await next.close();
});

test('çöp, geri yükleme, onarım', async (t) => {
  const { store } = await setup(t);
  const { item } = await store.add(text('saklanan içerik', { html: '<i>s</i>' }));
  const file = store.contentPath(item.id);
  fs.writeFileSync(file, 'bozuldu');
  assert.equal((await store.readContent(item.id)).toString(), 'saklanan içerik');
  assert.equal(fs.readFileSync(file, 'utf8'), 'saklanan içerik');
  fs.rmSync(file);
  assert.equal((await store.readContent(item.id)).toString(), 'saklanan içerik');
  assert.ok(fs.existsSync(file));

  await store.trash(item.id);
  assert.equal(fs.existsSync(file), false);
  assert.equal(store.contentPath(item.id), null);
  assert.equal(store.counts().trash, 1);
  assert.equal(store.counts().all, 0);
  assert.equal(store.list({ trash: true }).total, 1);
  assert.equal((await store.readContent(item.id)).toString(), 'saklanan içerik');
  await store.restore(item.id);
  assert.equal(fs.readFileSync(file, 'utf8'), 'saklanan içerik');
  assert.equal(await store.readHtml(item.id), '<i>s</i>');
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
  assert.equal((await store.log()).length, 1);
  if (hasGit) {
    gitCli(dir, 'fsck', '--full');
    gitCli(dir, 'gc', '--prune=now', '--quiet');
    await check(store);
  }
  // gc sonrası paketlenmiş depoda da kalıcı silme çalışmalı
  const extra = (await store.add(text('GIZLI-IKINCI-789'))).item;
  if (hasGit) gitCli(dir, 'gc', '--prune=now', '--quiet');
  await store.purge(extra.id);
  assert.equal(files(dir).some((f) => f.endsWith('.pack')), false);
  assert.equal(contains(dir, 'GIZLI-IKINCI-789'), false);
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

test('yarıda kesilen silme açılışta tamamlanır', async (t) => {
  for (const stage of ['marker', 'rewrite']) {
    const { store, dir } = await setup(t);
    const a = (await store.add(text('silinecek-yarım'))).item;
    const b = (await store.add(text('kalan'))).item;
    if (stage === 'rewrite') {
      store.repo.rewrite = async () => { throw new Error('kesildi'); };
      await assert.rejects(store.purge([a.id]), /kesildi/);
    }
    await store.close();
    if (stage === 'marker') fs.writeFileSync(path.join(dir, '.git', 'purge.json'), JSON.stringify([a.id]));
    const next = await openStore(dir);
    assert.equal(next.get(a.id), null, stage);
    assert.equal(contains(dir, 'silinecek-yarım'), false, stage);
    assert.equal(fs.existsSync(path.join(dir, '.git', 'purge.json')), false);
    assert.equal((await next.readContent(b.id)).toString(), 'kalan');
    await next.close();
  }
});

test('commit edilmemiş değişiklik açılışta commit edilir', async (t) => {
  const { store, dir } = await setup(t);
  const b = (await store.add(text('kalan'))).item;
  await store.close();
  const meta = path.join(dir, 'items', `${b.id.slice(0, 4)}-${b.id.slice(4, 6)}`, `${b.id}.json`);
  fs.writeFileSync(meta, JSON.stringify({ ...b, pinned: true }));
  const next = await openStore(dir);
  assert.equal(next.get(b.id).pinned, true);
  assert.match((await next.log())[0].message, /^kurtarma/);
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
  assert.ok(before.totalBytes > before.gitBytes && before.gitBytes > 0);

  const head = (await store.log())[0].oid;
  assert.equal(await store.purge([]), 0);
  assert.equal((await store.log())[0].oid, head);

  const blob = path.join(dir, '.git', 'objects', pinned.contentOid.slice(0, 2), pinned.contentOid.slice(2));
  const mtime = fs.statSync(blob).mtimeMs;
  assert.equal(await store.purge(ids), 11);
  assert.equal((await store.log()).length, 1);
  assert.equal(fs.statSync(blob).mtimeMs, mtime);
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

  // commit başarısız olursa yarım kayıt kalmaz
  const ref = path.join(dir, '.git', 'refs', 'heads', 'main');
  const head = fs.readFileSync(ref);
  const before = files(path.join(dir, 'items')).length;
  fs.rmSync(ref);
  fs.mkdirSync(path.join(ref, 'engel'), { recursive: true });
  await assert.rejects(store.add(text('olmayacak')));
  assert.equal(files(path.join(dir, 'items')).length, before);
  assert.equal(store.counts().all, 26);
  fs.rmSync(ref, { recursive: true });
  fs.writeFileSync(ref, head);
  await store.add(text('yine olur'));
  assert.equal(store.counts().all, 27);
});
