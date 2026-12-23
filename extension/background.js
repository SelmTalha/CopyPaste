import { MAX_MEDIA, detectType, hostOf, isHttpUrl, statusToState, pairError } from './lib.js';
import { capturePage } from './page.js';
import { addItem, pendingItems, pendingCount, updateItem, prune } from './db.js';

const APP = 'http://127.0.0.1:47615';
const MENU = 'copypaste-save';
const PAGE_MENU = 'copypaste-page';
const local = chrome.storage.local;
const enc = new TextEncoder();

chrome.runtime.onInstalled.addListener(() => {
  chrome.contextMenus.removeAll(() => {
    const documentUrlPatterns = ['http://*/*', 'https://*/*'];
    chrome.contextMenus.create({ id: MENU, title: "CopyPaste'e kaydet", contexts: ['image', 'video', 'link', 'selection'], documentUrlPatterns });
    chrome.contextMenus.create({ id: PAGE_MENU, title: 'Sayfayı Site Galerisi’ne kaydet', contexts: ['page'], documentUrlPatterns });
  });
  attachOpenTabs().catch(console.error);
  flush();
});
chrome.runtime.onStartup.addListener(() => { prune().catch(console.error); flush(); });
chrome.alarms.onAlarm.addListener(() => flush());
chrome.contextMenus.onClicked.addListener((info, tab) => {
  if (info.menuItemId === MENU) saveFromMenu(info, tab).catch(console.error);
  else if (info.menuItemId === PAGE_MENU && tab) savePage(tab.id);
});

chrome.runtime.onMessage.addListener((msg, sender, reply) => {
  if (sender.id !== chrome.runtime.id || !msg) return false;
  const fromPopup = sender.url?.startsWith(chrome.runtime.getURL('popup.html'));
  let job;
  if (msg.kind === 'capture' && sender.tab) job = capture(msg.data, sender);
  else if (msg.kind === 'flush' && fromPopup) job = flush();
  else if (msg.kind === 'pair' && fromPopup) job = pair();
  else if (msg.kind === 'page' && fromPopup && Number.isInteger(msg.tabId)) job = savePage(msg.tabId);
  else return false;
  job.then(() => reply({ ok: true }), (e) => reply({ ok: false, error: String(e) }));
  return true;
});

// Eklenti kurulmadan önce açılmış sekmeler yenilenmeden de yakalansın.
async function attachOpenTabs() {
  const tabs = await chrome.tabs.query({ url: ['http://*/*', 'https://*/*'] });
  await Promise.allSettled(tabs.filter((t) => !t.discarded).map((t) =>
    chrome.scripting.executeScript({ target: { tabId: t.id, allFrames: true }, files: ['content.js'] })));
}

async function sha256(data) {
  const buf = await crypto.subtle.digest('SHA-256', data);
  return [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

const touch = () => local.set({ rev: Date.now() + Math.random() });

async function store(item) {
  await addItem({
    id: crypto.randomUUID(), text: '', html: null, blob: null, mime: 'text/plain', fileName: null,
    createdAt: Date.now(), status: 'pending', attempts: 0, error: null, ...item,
  });
  await touch();
  await updateBadge();
  flush();
}

async function storeText(text, html, source, type = detectType(text)) {
  const bytes = enc.encode(text);
  await store({
    type, text, html: html || null, source,
    size: bytes.length + (html?.length || 0), hash: await sha256(bytes),
  });
}

async function capture(data, sender) {
  const { capture: on = true, excluded = [] } = await local.get(['capture', 'excluded']);
  if (!on || [sender.url, sender.tab.url].some((u) => u && excluded.includes(hostOf(u)))) return;
  if (typeof data?.text !== 'string' || !data.text.trim()) return;
  await storeText(data.text, typeof data.html === 'string' ? data.html : '',
    { url: String(data.url || ''), pageTitle: String(data.title || '') });
}

async function saveFromMenu(info, tab) {
  const source = { url: info.frameUrl || info.pageUrl, pageTitle: tab?.title || '' };
  if ((info.mediaType === 'image' || info.mediaType === 'video') && info.srcUrl) return saveMedia(info, source);
  if (info.selectionText?.trim()) return storeText(info.selectionText, '', source);
  if (info.linkUrl) return storeText(info.linkUrl, '', source, isHttpUrl(info.linkUrl) ? 'link' : 'text');
  if (info.mediaType) await notice('Medyanın adresi alınamadı.');
}

async function download(url) {
  if (!/^(https?|data):/i.test(url)) throw new Error('Bu adres indirilemez');
  const res = await fetch(url, { credentials: 'include' });
  const mime = (res.headers.get('content-type') || '').split(';')[0].trim().toLowerCase();
  const fail = async (m) => { await res.body?.cancel(); throw new Error(m); };
  if (!res.ok) await fail(`Sunucu ${res.status} döndürdü`);
  if (!/^(image|video)\//.test(mime)) await fail('İçerik görsel ya da video değil');
  if (Number(res.headers.get('content-length')) > MAX_MEDIA) await fail("Dosya 200 MB'tan büyük");
  const chunks = [];
  let size = 0;
  const reader = res.body.getReader();
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.length;
    if (size > MAX_MEDIA) { await reader.cancel(); throw new Error("Dosya 200 MB'tan büyük"); }
    chunks.push(value);
  }
  if (!size) throw new Error('Dosya boş');
  return new Blob(chunks, { type: mime });
}

function fileNameFor(url, mime) {
  let name = '';
  if (isHttpUrl(url)) {
    name = new URL(url).pathname.split('/').pop();
    try { name = decodeURIComponent(name); } catch { /* olduğu gibi */ }
  }
  name = name.replace(/[\\/:*?"<>|\u0000-\u001f]/g, '_').slice(-120);
  if (/\.[a-z0-9]{2,5}$/i.test(name)) return name;
  const ext = mime.split('/')[1].replace('jpeg', 'jpg').replace('svg+xml', 'svg').replace('quicktime', 'mov');
  return `${name || mime.split('/')[0]}.${ext}`;
}

async function saveMedia(info, source) {
  const url = info.srcUrl;
  const mediaUrl = url.startsWith('data:') ? undefined : url;
  try {
    const blob = await download(url);
    await store({
      type: blob.type.startsWith('video/') ? 'video' : 'image', blob, mime: blob.type, size: blob.size,
      fileName: fileNameFor(url, blob.type), source: { ...source, mediaUrl },
      hash: await sha256(await blob.arrayBuffer()),
    });
  } catch (e) {
    const link = isHttpUrl(url) ? url : source.url;
    if (!isHttpUrl(link)) return notice(`Medya kaydedilemedi: ${e.message}.`);
    await storeText(link, '', { ...source, mediaUrl }, 'link');
    await notice(`Medya indirilemedi (${e.message}). Bağlantı olarak kaydedildi.`);
  }
}

async function notice(text) {
  await local.set({ notice: text });
  await chrome.action.setBadgeBackgroundColor({ color: '#b45309' });
  await chrome.action.setBadgeText({ text: 'i' });
  setTimeout(updateBadge, 5000);
}

async function updateBadge() {
  const { token, conn } = await local.get(['token', 'conn']);
  const n = await pendingCount();
  const needsPair = !token && (conn === 'unpaired' || n > 0);
  await chrome.action.setBadgeBackgroundColor({ color: needsPair ? '#b45309' : '#6d5dfc' });
  await chrome.action.setBadgeText({ text: needsPair ? '!' : n ? String(n) : '' });
  if (!n) await chrome.alarms.clear('flush');
  else if (!await chrome.alarms.get('flush')) await chrome.alarms.create('flush', { periodInMinutes: 1 });
}

function post(item, token) {
  const headers = { Authorization: `Bearer ${token}` };
  const { url, pageTitle, mediaUrl } = item.source;
  if (item.blob) {
    const meta = { type: item.type, mime: item.mime, fileName: item.fileName, source: { url, pageTitle, mediaUrl } };
    return fetch(`${APP}/v1/items/media?meta=${encodeURIComponent(JSON.stringify(meta))}`,
      { method: 'POST', headers: { ...headers, 'Content-Type': item.mime }, body: item.blob });
  }
  return fetch(`${APP}/v1/items/text`, {
    method: 'POST',
    headers: { ...headers, 'Content-Type': 'application/json' },
    body: JSON.stringify({ text: item.text, html: item.html || undefined, type: item.type, source: { url, pageTitle } }),
  });
}

const ping = () => fetch(`${APP}/v1/ping`).then((r) => r.ok, () => false);

let flushing = null;
let again = false;
function flush() {
  if (flushing) { again = true; return flushing; }
  flushing = (async () => {
    do { again = false; await drain(); } while (again);
  })().catch(console.error).finally(() => { flushing = null; });
  return flushing;
}

async function drain() {
  const items = (await pendingItems()).sort((a, b) => a.createdAt - b.createdAt);
  for (const item of items) {
    const { token } = await local.get('token');
    if (!token) break;
    let res;
    try { res = await post(item, token); } catch {
      if (!await ping()) { await local.set({ conn: 'offline' }); break; }
      // Uygulama açık ama bu öğe gönderilemiyor: kuyruğu tıkamasın.
      const attempts = item.attempts + 1;
      await updateItem(item.id, { attempts, error: 'Gönderilemedi', status: attempts >= 5 ? 'failed' : 'pending' });
      continue;
    }
    const state = statusToState(res.status);
    if (state.conn === 'unpaired') {
      if ((await local.get('token')).token === token) await local.remove('token');
      await local.set({ conn: 'unpaired' });
      break;
    }
    const error = res.ok ? null : (await res.json().catch(() => null))?.error || `HTTP ${res.status}`;
    await updateItem(item.id, { status: state.item, error, attempts: item.attempts + (res.ok ? 0 : 1) });
    await local.set({ conn: state.conn });
  }
  await touch();
  await updateBadge();
}

// ---------- Site Galerisi ----------

let saving = false;
async function savePage(tabId) {
  if (saving) return;
  saving = true;
  const report = (state, text) => local.set({ page: { state, text, at: Date.now() } });
  const keep = setInterval(() => chrome.runtime.getPlatformInfo(), 20000);
  try {
    await report('busy', 'Kaydediliyor…');
    await chrome.action.setBadgeBackgroundColor({ color: '#6d5dfc' });
    await chrome.action.setBadgeText({ text: '…' });
    const { token } = await local.get('token');
    if (!token) throw new Error('Önce eklentiyi CopyPaste uygulamasına bağlayın');
    if (!await ping()) throw new Error('CopyPaste uygulaması kapalı');
    const headers = { Authorization: `Bearer ${token}` };
    const { html, title, url, preview } = await capturePage(tabId);
    const res = await fetch(`${APP}/v1/pages?meta=${encodeURIComponent(JSON.stringify({ url: url.slice(0, 4096), title: title.slice(0, 300) }))}`,
      { method: 'POST', headers: { ...headers, 'Content-Type': 'text/html' }, body: new Blob([html]) });
    const body = await res.json().catch(() => null);
    if (res.status === 404) throw new Error('CopyPaste uygulamasını güncelleyin');
    if (!res.ok) throw new Error(body?.error || `HTTP ${res.status}`);
    if (preview) await fetch(`${APP}/v1/pages/${body.id}/preview`, { method: 'POST', headers: { ...headers, 'Content-Type': 'image/jpeg' }, body: preview }).catch(() => {});
    await report('ok', 'Galeriye kaydedildi');
    await chrome.action.setBadgeBackgroundColor({ color: '#15703a' });
    await chrome.action.setBadgeText({ text: '✓' });
    setTimeout(updateBadge, 5000);
  } catch (e) {
    const text = /Cannot access|cannot be scripted|No tab|Missing host/i.test(e.message) ? 'Bu sayfaya erişilemiyor' : e.message;
    await report('error', text);
    await notice(`Sayfa kaydedilemedi: ${text}.`);
  } finally {
    clearInterval(keep);
    saving = false;
  }
}

let pairing = null;
function pair() {
  return pairing ??= (async () => {
    await local.set({ notice: 'CopyPaste uygulamasındaki onay penceresini yanıtlayın.' });
    // Onay beklerken servis çalışanı uyumasın.
    const keep = setInterval(() => chrome.runtime.getPlatformInfo(), 20000);
    try {
      const res = await fetch(`${APP}/v1/pair`, { method: 'POST' });
      const body = await res.json().catch(() => ({}));
      if (res.ok && body.token) {
        await local.set({ token: body.token, conn: 'ok', notice: '' });
        flush();
      } else await local.set({ notice: pairError(res.status) });
    } catch {
      await local.set({ notice: 'Uygulamaya ulaşılamadı. CopyPaste açık mı?' });
    } finally {
      clearInterval(keep);
      await updateBadge();
    }
  })().finally(() => { pairing = null; });
}

flush();
