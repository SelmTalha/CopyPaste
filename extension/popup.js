import { hostOf, isHttpUrl } from './lib.js';
import { allItems, deleteItem, clearItems } from './db.js';

const APP = 'http://127.0.0.1:47615';
const local = chrome.storage.local;
const $ = (id) => document.getElementById(id);
const TYPE_NAMES = { text: 'Metin', link: 'Bağlantı', image: 'Görsel', video: 'Video', file: 'Dosya' };
const STATUS_NAMES = { pending: 'Bekliyor', failed: 'Gönderilemedi', local: 'Yalnızca eklentide' };
const PAGE = 60;
const PREVIEW_LIMIT = 20 * 1024 * 1024;
let items = [];      // eklentinin kendi kayıtları
let remote = null;   // uygulamanın geçmişi: { items, total, counts, rev }; bağlı değilken null
let limit = PAGE;
let type = '';
let urls = [];
const previews = new Map(); // uygulama öğesi -> önizleme adresi
let appUp = null;
let outdated = false;
let host = '';
let tabId = null;

const rtf = new Intl.RelativeTimeFormat('tr', { numeric: 'auto' });
function ago(t) {
  const s = (t - Date.now()) / 1000;
  if (s > -60) return 'az önce';
  if (s > -3600) return rtf.format(Math.round(s / 60), 'minute');
  if (s > -86400) return rtf.format(Math.round(s / 3600), 'hour');
  return rtf.format(Math.round(s / 86400), 'day');
}

async function showState() {
  const { token, notice, page } = await local.get(['token', 'notice', 'page']);
  showPage(token, page);
  const [label, cls] = appUp === null ? ['Denetleniyor…', '']
    : !appUp ? ['Uygulama kapalı', 'warn'] : !token ? ['Bağlı değil', 'warn'] : outdated ? ['Uygulamayı güncelleyin', 'warn'] : remote ? ['Bağlı', 'ok'] : ['Bağlanıyor…', ''];
  $('status').textContent = label;
  $('status').className = cls;
  $('pair').hidden = !(appUp && !token);
  $('clear').hidden = Boolean(remote) || !$('confirm').hidden; // bağlıyken liste uygulamanındır
  $('notice').hidden = !notice;
  $('notice').firstElementChild.textContent = notice || '';
}

// Site Galerisi düğmesi: kayıt arka planda sürer, sonucu buraya yazılır.
function showPage(token, page) {
  const age = Date.now() - (page?.at || 0);
  const busy = page?.state === 'busy' && age < 180000;
  const done = page?.state === 'ok' && age < 4000;
  $('page').disabled = busy || done || !host || !appUp || !token;
  $('page').className = done ? 'primary ok' : 'primary';
  $('page').firstElementChild.textContent = busy || done ? page.text : host ? 'Bu sayfayı galeriye kaydet' : 'Bu sayfa kaydedilemez';
  if (done) setTimeout(showState, 4100 - age);
}

function el(tag, className, text) {
  const n = document.createElement(tag);
  if (className) n.className = className;
  if (text) n.textContent = text;
  return n;
}

function action(icon, label, run) {
  const b = el('button', 'icon');
  b.title = label;
  b.setAttribute('aria-label', label);
  b.append($(`i-${icon}`).content.cloneNode(true));
  b.addEventListener('click', async () => {
    try { await run(); } catch (e) { await local.set({ notice: `İşlem başarısız: ${e.message}` }); }
  });
  return b;
}

function objectUrl(blob) {
  const u = URL.createObjectURL(blob);
  urls.push(u);
  return u;
}

async function toPng(blob) {
  const src = URL.createObjectURL(blob);
  try {
    const img = new Image();
    img.src = src;
    await img.decode();
    const c = el('canvas');
    c.width = img.naturalWidth || 512;
    c.height = img.naturalHeight || 512;
    c.getContext('2d').drawImage(img, 0, 0, c.width, c.height);
    return await new Promise((res, rej) => c.toBlob((b) => (b ? res(b) : rej(new Error('Görsel dönüştürülemedi'))), 'image/png'));
  } finally { URL.revokeObjectURL(src); }
}

async function copy(item) {
  if (item.type === 'image' && item.blob) {
    await navigator.clipboard.write([new ClipboardItem({ 'image/png': await toPng(item.blob) })]);
  } else if (item.html) {
    await navigator.clipboard.write([new ClipboardItem({
      'text/plain': new Blob([item.text], { type: 'text/plain' }),
      'text/html': new Blob([item.html], { type: 'text/html' }),
    })]);
  } else await navigator.clipboard.writeText(item.text);
}

function download(item) {
  const a = el('a');
  a.href = URL.createObjectURL(item.blob);
  a.download = item.fileName || 'video';
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 30000);
}

function card(item) {
  const li = el('li');
  if (item.blob && item.type === 'image') {
    const img = el('img');
    img.src = objectUrl(item.blob);
    img.alt = item.fileName || 'Kopyalanan görsel';
    li.append(img);
  } else if (item.blob) {
    const v = el('video');
    v.muted = true;
    v.preload = 'metadata';
    v.src = objectUrl(item.blob);
    v.setAttribute('aria-label', item.fileName || 'Video');
    li.append(v);
  }
  li.append(el('p', 'preview', item.blob ? item.fileName : item.text.slice(0, 300)));

  const src = item.source?.url;
  const meta = [TYPE_NAMES[item.type], hostOf(src), ago(item.createdAt), STATUS_NAMES[item.status]].filter(Boolean).join(' · ');
  const m = el('span', 'meta', meta);
  m.title = item.error || meta;
  const row = el('div', 'row');
  row.append(m, item.type === 'video' && item.blob
    ? action('download', 'İndir', () => download(item))
    : action('copy', 'Kopyala', async () => { await copy(item); m.textContent = 'Kopyalandı'; }));
  if (isHttpUrl(src)) row.append(action('open', 'Kaynağı aç', () => chrome.tabs.create({ url: src })));
  row.append(action('delete', 'Sil', async () => {
    await deleteItem(item.id);
    await local.set({ rev: Date.now() + Math.random() });
    chrome.runtime.sendMessage({ kind: 'flush' }); // rozeti günceller
  }));
  li.append(row);
  return li;
}

// ---------- uygulamanın geçmişi ----------

async function api(path, options = {}) {
  const { token } = await local.get('token');
  if (!token) throw Object.assign(new Error('Bağlı değil'), { status: 401 });
  const res = await fetch(APP + path, { ...options, headers: { Authorization: `Bearer ${token}` } });
  if (res.ok) return res;
  const error = (await res.json().catch(() => null))?.error || `HTTP ${res.status}`;
  if (res.status === 401 && (await local.get('token')).token === token) {
    await local.remove('token'); // uygulamada erişim kaldırılmış
    await local.set({ conn: 'unpaired' });
  }
  throw Object.assign(new Error(error), { status: res.status });
}

const observer = new IntersectionObserver((entries) => {
  for (const { isIntersecting, target } of entries) {
    if (!isIntersecting) continue;
    observer.unobserve(target);
    preview(target);
  }
}, { rootMargin: '200px' });

async function preview(node) {
  const { id } = node.dataset;
  try {
    if (!previews.has(id)) previews.set(id, URL.createObjectURL(await (await api(`/v1/items/${id}/content`)).blob()));
    node.src = previews.get(id);
  } catch { node.remove(); }
}

function appCard(item) {
  const li = el('li');
  if ((item.type === 'image' || item.type === 'video') && !item.contentMissing && item.size <= PREVIEW_LIMIT) {
    const media = el(item.type === 'image' ? 'img' : 'video');
    media.dataset.id = item.id;
    if (item.type === 'image') media.alt = item.fileName || 'Kopyalanan görsel';
    else { media.muted = true; media.preload = 'metadata'; media.setAttribute('aria-label', item.fileName || 'Video'); }
    if (previews.has(item.id)) media.src = previews.get(item.id); else observer.observe(media);
    li.append(media);
  }
  li.append(el('p', 'preview', (item.text || item.fileName || item.title || '').slice(0, 300)));
  const src = item.source?.url;
  const meta = [TYPE_NAMES[item.type], hostOf(src) || item.source?.app?.replace(/\.exe$/i, ''), ago(item.lastUsedAt)].filter(Boolean).join(' · ');
  const m = el('span', 'meta', meta);
  m.title = meta;
  const row = el('div', 'row');
  row.append(m, action('copy', 'Kopyala', async () => {
    await api(`/v1/items/${item.id}/copy`, { method: 'POST' }); // panoya uygulama yazar: her tür özgün haliyle gelir
    await load();
    $('copied').textContent = 'Kopyalandı';
    setTimeout(() => { $('copied').textContent = ''; }, 2000);
  }));
  if (isHttpUrl(src)) row.append(action('open', 'Kaynağı aç', () => chrome.tabs.create({ url: src })));
  row.append(action('delete', 'Çöpe at', async () => {
    await api(`/v1/items/${item.id}/trash`, { method: 'POST' });
    for (const i of items) if (i.hash === item.hash) await deleteItem(i.id);
    await load();
  }));
  for (const b of row.querySelectorAll('button')) b.dataset.key = `${item.id} ${b.title}`;
  li.append(row);
  return li;
}

// ---------- liste ----------

function render() {
  urls.forEach(URL.revokeObjectURL);
  urls = [];
  observer.disconnect();
  const q = $('search').value.trim().toLocaleLowerCase('tr');
  const known = new Set(remote?.items.map((i) => i.hash));
  // Bağlıyken yalnızca uygulamaya henüz ulaşmamış kayıtlar eklenir.
  const own = remote ? items.filter((i) => i.status !== 'synced' && !known.has(i.hash)) : items;
  const shown = own.filter((i) => (!type || i.type === type) && (!q ||
    [i.text, i.fileName, i.source?.url, i.source?.pageTitle].some((s) => s?.toLocaleLowerCase('tr').includes(q))));
  const cards = [...shown.map(card), ...(remote?.items.map(appCard) || [])];
  const scroll = document.querySelector('main');
  const top = scroll.scrollTop;
  const focus = document.activeElement?.dataset?.key;
  $('list').replaceChildren(...cards);
  scroll.scrollTop = top;
  if (focus) [...$('list').querySelectorAll('button')].find((b) => b.dataset.key === focus)?.focus({ preventScroll: true });
  for (const b of $('tabs').children) {
    const key = b.dataset.type;
    b.firstElementChild.textContent = (remote ? remote.counts[key || 'all'] : 0) + own.filter((i) => !key || i.type === key).length;
  }
  $('more').hidden = !remote || remote.items.length >= remote.total;
  $('empty').hidden = cards.length > 0;
  $('empty').textContent = q || type ? 'Eşleşen öğe yok.' : 'Henüz kopyalanan bir şey yok.';
}

let turn = 0;
async function load() {
  const mine = ++turn;
  const own = (await allItems()).sort((a, b) => b.createdAt - a.createdAt);
  let next = null;
  let old = false;
  try {
    const query = new URLSearchParams({ q: $('search').value.trim(), limit });
    if (type) query.set('type', type);
    next = await (await api(`/v1/items?${query}`)).json();
    appUp = true;
  } catch (e) {
    old = e.status === 404; // 1.3'ten eski uygulama geçmişi paylaşmaz
    if (!e.status) appUp = false;
  }
  if (mine !== turn) return;
  [items, remote, outdated] = [own, next, old];
  render();
  await showState();
}

async function checkApp() {
  appUp = await fetch(`${APP}/v1/ping`, { signal: AbortSignal.timeout(2000) })
    .then(async (r) => r.ok && (await r.json()).app === 'CopyPaste').catch(() => false);
}

// Pencere açıkken masaüstünde kopyalananlar da hemen görünsün.
async function watch() {
  try {
    if (remote) {
      const { rev } = await (await api('/v1/rev')).json();
      if (rev !== remote?.rev) await load();
    } else if (!outdated) {
      const before = appUp;
      await checkApp();
      if (appUp && (await local.get('token')).token) await load();
      else if (before !== appUp) await showState();
    }
  } catch { await load(); }
  setTimeout(watch, 1000);
}

let typing;
$('search').addEventListener('input', () => {
  limit = PAGE;
  clearTimeout(typing);
  typing = setTimeout(load, 150);
});
$('more').addEventListener('click', () => { limit += PAGE; load(); });
$('tabs').addEventListener('click', (e) => {
  const b = e.target.closest('button');
  if (!b) return;
  type = b.dataset.type;
  for (const x of $('tabs').children) x.setAttribute('aria-pressed', String(x === b));
  limit = PAGE;
  document.querySelector('main').scrollTop = 0;
  load();
});
$('page').addEventListener('click', () => chrome.runtime.sendMessage({ kind: 'page', tabId }));
$('pair').addEventListener('click', () => chrome.runtime.sendMessage({ kind: 'pair' }));
$('dismiss').addEventListener('click', () => local.set({ notice: '' }));
$('capture').addEventListener('change', (e) => local.set({ capture: e.target.checked }));
$('site').addEventListener('change', async (e) => {
  const { excluded = [] } = await local.get('excluded');
  const rest = excluded.filter((h) => h !== host);
  await local.set({ excluded: e.target.checked ? rest : [...rest, host] });
});
const confirming = (on) => {
  $('confirm').hidden = !on;
  $('clear').hidden = on;
  $(on ? 'no' : 'clear').focus();
};
$('clear').addEventListener('click', () => confirming(true));
$('no').addEventListener('click', () => confirming(false));
$('yes').addEventListener('click', async () => {
  await clearItems();
  confirming(false);
  await local.set({ rev: Date.now() + Math.random() });
  chrome.runtime.sendMessage({ kind: 'flush' });
});

chrome.storage.onChanged.addListener((changes) => {
  if (changes.rev || changes.token) load();
  if (changes.token || changes.notice || changes.conn || changes.page) showState();
});

async function init() {
  const { capture = true, excluded = [] } = await local.get(['capture', 'excluded']);
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  tabId = tab?.id;
  host = isHttpUrl(tab?.url) ? hostOf(tab.url) : '';
  $('capture').checked = capture;
  $('site').disabled = !host;
  $('site').checked = Boolean(host) && !excluded.includes(host);
  showState();
  await checkApp();
  await load();
  chrome.runtime.sendMessage({ kind: 'flush' });
  setTimeout(watch, 1000);
}
init();
