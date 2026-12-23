import { hostOf, isHttpUrl } from './lib.js';
import { allItems, deleteItem, clearItems } from './db.js';

const APP = 'http://127.0.0.1:47615';
const local = chrome.storage.local;
const $ = (id) => document.getElementById(id);
const TYPE_NAMES = { text: 'Metin', link: 'Bağlantı', image: 'Görsel', video: 'Video' };
const STATUS_NAMES = { pending: 'Bekliyor', failed: 'Gönderilemedi', local: 'Yalnızca eklentide' };
let items = [];
let type = '';
let urls = [];
let appUp = null;
let host = '';

const rtf = new Intl.RelativeTimeFormat('tr', { numeric: 'auto' });
function ago(t) {
  const s = (t - Date.now()) / 1000;
  if (s > -60) return 'az önce';
  if (s > -3600) return rtf.format(Math.round(s / 60), 'minute');
  if (s > -86400) return rtf.format(Math.round(s / 3600), 'hour');
  return rtf.format(Math.round(s / 86400), 'day');
}

async function showState() {
  const { token, notice } = await local.get(['token', 'notice']);
  const [label, cls] = appUp === null ? ['Denetleniyor…', '']
    : !appUp ? ['Uygulama kapalı', 'warn'] : token ? ['Bağlı', 'ok'] : ['Bağlı değil', 'warn'];
  $('status').textContent = label;
  $('status').className = cls;
  $('pair').hidden = !(appUp && !token);
  $('notice').hidden = !notice;
  $('notice').firstElementChild.textContent = notice || '';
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

function render() {
  urls.forEach(URL.revokeObjectURL);
  urls = [];
  const q = $('search').value.trim().toLocaleLowerCase('tr');
  const shown = items.filter((i) => (!type || i.type === type) && (!q ||
    [i.text, i.fileName, i.source?.url, i.source?.pageTitle].some((s) => s?.toLocaleLowerCase('tr').includes(q))));
  $('list').replaceChildren(...shown.map(card));
  $('empty').hidden = shown.length > 0;
  $('empty').textContent = items.length ? 'Eşleşen öğe yok.' : 'Henüz kopyalanan bir şey yok.';
}

async function load() {
  items = (await allItems()).sort((a, b) => b.createdAt - a.createdAt);
  render();
}

$('search').addEventListener('input', render);
$('tabs').addEventListener('click', (e) => {
  const b = e.target.closest('button');
  if (!b) return;
  type = b.dataset.type;
  for (const x of $('tabs').children) x.setAttribute('aria-pressed', String(x === b));
  render();
});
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
  if (changes.rev) load();
  if (changes.token || changes.notice || changes.conn) showState();
});

async function init() {
  const { capture = true, excluded = [] } = await local.get(['capture', 'excluded']);
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  host = isHttpUrl(tab?.url) ? hostOf(tab.url) : '';
  $('capture').checked = capture;
  $('site').disabled = !host;
  $('site').checked = Boolean(host) && !excluded.includes(host);
  showState();
  await load();
  appUp = await fetch(`${APP}/v1/ping`, { signal: AbortSignal.timeout(2000) })
    .then(async (r) => r.ok && (await r.json()).app === 'CopyPaste').catch(() => false);
  await showState();
  chrome.runtime.sendMessage({ kind: 'flush' });
}
init();
