import { pickEvictions, pickExpired } from './lib.js';

let opening;
function open() {
  return opening ??= new Promise((resolve, reject) => {
    const r = indexedDB.open('copypaste', 1);
    r.onupgradeneeded = () => {
      const s = r.result.createObjectStore('items', { keyPath: 'id' });
      s.createIndex('hash', 'hash');
      s.createIndex('status', 'status');
    };
    r.onsuccess = () => resolve(r.result);
    r.onerror = () => { opening = undefined; reject(r.error); };
  });
}

// fn(store, done) aynı işlem içinde çalışır; sonuç işlem tamamlanınca döner.
async function tx(mode, fn) {
  const db = await open();
  return new Promise((resolve, reject) => {
    const t = db.transaction('items', mode);
    let out;
    fn(t.objectStore('items'), (v) => { out = v; });
    t.oncomplete = () => resolve(out);
    t.onabort = t.onerror = () => reject(t.error);
  });
}

const request = (make) => tx('readonly', (s, done) => {
  const r = make(s);
  r.onsuccess = () => done(r.result);
});

export const getItem = (id) => request((s) => s.get(id));
export const allItems = () => request((s) => s.getAll());
export const pendingItems = () => request((s) => s.index('status').getAll('pending'));
export const pendingCount = () => request((s) => s.index('status').count('pending'));
export const deleteItem = (id) => tx('readwrite', (s) => { s.delete(id); });
export const clearItems = () => tx('readwrite', (s) => { s.clear(); });

export const updateItem = (id, patch) => tx('readwrite', (s) => {
  s.get(id).onsuccess = (e) => { if (e.target.result) s.put({ ...e.target.result, ...patch }); };
});

// Aynı içerik varsa yeni kayıt açmaz; tarihini yeniler ve tekrar kuyruğa alır.
export async function addItem(item) {
  await tx('readwrite', (s) => {
    s.index('hash').get(item.hash).onsuccess = (e) => {
      const old = e.target.result;
      s.put(old ? {
        ...old, createdAt: item.createdAt, html: item.html ?? old.html,
        source: { ...old.source, ...item.source }, status: item.status, attempts: 0, error: null,
      } : item);
    };
  });
  await prune();
}

export async function prune() {
  const items = await allItems();
  const drop = [...new Set([...pickExpired(items), ...pickEvictions(items)])];
  if (drop.length) await tx('readwrite', (s) => { drop.forEach((id) => s.delete(id)); });
}
