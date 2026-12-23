// Açık sayfayı tek bir .html dosyasına dönüştürür: görseller, stiller ve yazı tipleri içine gömülür.
const MAX_RESOURCE = 25 * 1024 * 1024;
const MAX_TOTAL = 90 * 1024 * 1024;
const BLANK = 'data:,';

export function base64(bytes) {
  let out = '';
  for (let i = 0; i < bytes.length; i += 0x8000) out += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(out);
}

const noHash = (url) => url.split('#')[0];

// Chrome'un sayfa kaydındaki (MHTML) görseller: yeniden indirmeden, sayfanın kullandığı haliyle. url -> { mime, data(base64) }
export function readMhtml(text) {
  const out = new Map();
  const mark = /boundary="([^"]+)"/.exec(text.slice(0, 4000))?.[1];
  if (!mark) return out;
  for (const part of text.split(`--${mark}`).slice(1)) {
    const at = part.indexOf('\r\n\r\n');
    if (at < 0) continue;
    const head = part.slice(0, at).replace(/\r\n[ \t]+/g, ' ');
    const get = (name) => new RegExp(`^${name}:\\s*(.+)$`, 'im').exec(head)?.[1].trim() || '';
    const mime = get('Content-Type').split(';')[0].toLowerCase();
    const url = get('Content-Location');
    if (!url || !/^(image|font)\//.test(mime)) continue;
    const body = part.slice(at + 4);
    const coding = get('Content-Transfer-Encoding').toLowerCase();
    if (coding === 'base64') out.set(noHash(url), { mime, data: body.replace(/\s+/g, '') });
    else if (coding === 'quoted-printable') {
      const raw = body.replace(/=\r\n/g, '').replace(/=([0-9A-F]{2})/gi, (_, h) => String.fromCharCode(parseInt(h, 16)));
      out.set(noHash(url), { mime, data: btoa(raw.trimEnd()) });
    }
  }
  return out;
}

const escAttr = (s) => s.replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
const URL_RE = /url\(\s*(?:"((?:[^"\\]|\\.)*)"|'((?:[^'\\]|\\.)*)'|([^"')\s]*))\s*\)/gi;
const IMPORT_RE = /@import\s+(?:url\(\s*)?(?:"([^"]*)"|'([^']*)'|([^"')\s;]+))\s*\)?([^;]*);/gi;

async function replaceAsync(text, re, fn) {
  const jobs = [];
  text.replace(re, (...m) => { jobs.push(fn(...m)); return ''; });
  const done = await Promise.all(jobs);
  return text.replace(re, () => done.shift());
}

// doc: snapshot.js sonucu; frames: başka sitelerin çerçeveleri (url -> doc); archive: readMhtml sonucu
export async function buildPage(doc, { frames = new Map(), archive = new Map(), fetcher = fetch } = {}) {
  let total = 0;
  const cache = new Map();

  async function download(url, want) {
    const res = await fetcher(url, { credentials: 'include', cache: 'force-cache', signal: AbortSignal.timeout(12000) });
    const mime = (res.headers.get('content-type') || '').split(';')[0].trim().toLowerCase();
    if (!res.ok || !want.test(mime) || Number(res.headers.get('content-length')) > MAX_RESOURCE) { res.body?.cancel().catch(() => {}); return null; }
    return { mime, bytes: new Uint8Array(await res.arrayBuffer()) };
  }

  function dataUri(url, font = false) {
    if (/^data:/i.test(url)) return Promise.resolve(/^data:(image|font|application)\//i.test(url) ? url.replace(/["\s<>&]/g, (c) => encodeURIComponent(c)) : BLANK);
    if (!/^(https?|blob):/i.test(url)) return Promise.resolve(BLANK);
    const [key, hash] = url.split('#');
    if (!cache.has(key)) {
      cache.set(key, (async () => {
        try {
          const saved = archive.get(key);
          const got = saved || await download(key, font ? /^(font\/|application\/(x-)?font|application\/(octet-stream|vnd\.ms-fontobject))|^$/ : /^image\//);
          if (!got) return BLANK;
          const data = got.data ?? (got.bytes.length <= MAX_RESOURCE ? base64(got.bytes) : '');
          if (!data || total + data.length > MAX_TOTAL) return BLANK;
          total += data.length;
          return `data:${got.mime || 'font/woff2'};base64,${data}`;
        } catch { return BLANK; }
      })());
    }
    return cache.get(key).then((uri) => (hash && uri !== BLANK ? `${uri}#${encodeURIComponent(decodeURIComponent(hash))}` : uri));
  }

  async function css(text, base, page, depth = 0) {
    const abs = (u) => { try { return new URL(u.replace(/\\(.)/g, '$1'), base).href; } catch { return ''; } };
    const loaded = new Set(page.loaded.map(noHash));
    const full = page.loaded.length >= 250; // tarayıcının listesi taşmış olabilir
    let out = text.replace(/@charset\s+["'][^"']*["'];?/gi, '');
    out = await replaceAsync(out, IMPORT_RE, async (_m, a, b, c, rest) => {
      const url = abs(a ?? b ?? c);
      if (depth > 4 || !/^https?:/.test(url)) return '';
      const inner = await stylesheet(url, '', page, depth + 1);
      const layer = /\blayer(?:\(([^)]*)\))?/i.exec(rest);
      const media = rest.replace(/\blayer(?:\([^)]*\))?/i, '').trim();
      const body = layer ? `@layer ${layer[1] || ''} {${inner}}` : inner;
      return /^supports\(/i.test(media) ? `@supports ${media.slice(8)} {${body}}` : media ? `@media ${media} {${body}}` : body;
    });
    out = await replaceAsync(out, /@font-face\s*\{[^}]*\}/gi, async (block) => {
      const family = /font-family\s*:\s*["']?([^"';}]+)/i.exec(block)?.[1].trim().toLowerCase();
      let kept = false;
      const done = await replaceAsync(block, URL_RE, async (_m, a, b, c) => {
        const raw = a ?? b ?? c;
        const url = abs(raw);
        const used = /^data:/i.test(raw) || loaded.has(noHash(url)) || (full && page.fonts.includes(family) && /\.woff2/i.test(url));
        const uri = used ? await dataUri(url, true) : BLANK;
        if (uri !== BLANK) kept = true;
        return `url("${uri}")`;
      });
      return kept || !/url\(/i.test(block) ? done : '';
    });
    out = await replaceAsync(out, URL_RE, async (m, a, b, c) => {
      const raw = a ?? b ?? c;
      if (/^(data:|#)/i.test(raw)) return m;
      const url = abs(raw);
      return `url("${loaded.has(noHash(url)) || archive.has(noHash(url)) || full ? await dataUri(url) : BLANK}")`;
    });
    return out.replace(/<\/(style)/gi, '<\\/$1');
  }

  async function stylesheet(url, fallback, page, depth = 0) {
    let text = fallback;
    try {
      const got = await download(url, /^text\/css$|^$/);
      if (got) text = new TextDecoder().decode(got.bytes);
    } catch { /* sayfadan okunan kurallar kullanılır */ }
    return css(text, url, page, depth);
  }

  async function render(page, depth = 0) {
    const values = await Promise.all(page.res.map(async (r) => {
      if (r.kind === 'img') return dataUri(r.url);
      if (r.kind === 'css') return stylesheet(r.url, r.text, page);
      if (r.kind === 'style') return css(r.text, r.base, page);
      if (r.kind === 'attr') return escAttr(await css(r.text, r.base, page));
      const inner = r.doc || frames.get(r.url);
      return inner && depth < 4 ? escAttr(await render(inner, depth + 1)) : '';
    }));
    return page.html.replace(/\0(\d+)\0/g, (_, i) => values[i]);
  }
  return render(doc);
}

// ---------- sekmede çalışanlar ----------

// Kaydırdıkça yüklenen görseller gelsin diye sayfa bir kez sonuna kadar gezilir.
async function settle() {
  if (!/^(text\/html|application\/xhtml\+xml)$/.test(document.contentType)) return null;
  const wait = (ms) => new Promise((r) => setTimeout(r, ms));
  const root = document.scrollingElement || document.documentElement;
  const top = root.scrollTop;
  const go = (y) => root.scrollTo({ top: y, behavior: 'instant' });
  performance.setResourceTimingBufferSize(5000);
  for (const img of document.querySelectorAll('img[loading="lazy"]')) img.loading = 'eager';
  const end = Math.min(root.scrollHeight, innerHeight * 60); // sonsuz akışlarda bir yerde dururuz
  const step = Math.max(300, innerHeight * 0.9);
  for (let y = 0; y < end; y += step) { go(y); await wait(90); }
  const until = Date.now() + 4000;
  while (Date.now() < until && [...document.images].some((i) => !i.complete)) await wait(100);
  go(0);
  await wait(250);
  return top;
}

async function shrink(dataUrl) {
  const bitmap = await createImageBitmap(await (await fetch(dataUrl)).blob());
  const width = 640;
  const height = 400;
  const scale = Math.max(width / bitmap.width, height / bitmap.height);
  const canvas = new OffscreenCanvas(width, height);
  const ctx = canvas.getContext('2d');
  ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(bitmap, (width - bitmap.width * scale) / 2, 0, bitmap.width * scale, bitmap.height * scale);
  bitmap.close();
  return canvas.convertToBlob({ type: 'image/jpeg', quality: 0.82 });
}

// Chrome'un geçici dosyası bazen okunmadan silinir; ikinci deneme de olmazsa görseller indirilir.
async function readArchive(tabId) {
  for (let i = 0; i < 2; i++) {
    try {
      const mhtml = await chrome.pageCapture.saveAsMHTML({ tabId });
      return readMhtml(new TextDecoder('latin1').decode(await mhtml.arrayBuffer()));
    } catch (e) { console.warn('sayfa kaydı okunamadı', e.message); }
  }
  return new Map();
}

// -> { html, title, url, preview: Blob | null }
export async function capturePage(tabId) {
  const run = async (options) => (await chrome.scripting.executeScript({ target: { tabId }, ...options }))[0]?.result;
  const top = await run({ func: settle });
  if (typeof top !== 'number') throw new Error('Yalnızca web sayfaları kaydedilebilir');
  try {
    let preview = null;
    const active = async () => { const t = await chrome.tabs.get(tabId); return t.active ? t : null; };
    const tab = await active();
    if (tab) {
      const shot = await chrome.tabs.captureVisibleTab(tab.windowId, { format: 'jpeg', quality: 90 }).catch(() => null);
      if (shot && await active()) preview = await shrink(shot).catch(() => null); // sekme değiştiyse başka sayfanın görüntüsüdür
    }
    const archive = await readArchive(tabId);
    const shots = await chrome.scripting.executeScript({ target: { tabId, allFrames: true }, files: ['snapshot.js'] });
    const main = shots.find((s) => s.frameId === 0)?.result;
    if (!main) throw new Error('Sayfa okunamadı');
    const frames = new Map(shots.filter((s) => s.frameId && s.result).map((s) => [s.result.url, s.result]));
    const { title, url } = await chrome.tabs.get(tabId);
    return { html: await buildPage(main, { frames, archive }), title, url, preview };
  } finally {
    await run({ func: (y) => (document.scrollingElement || document.documentElement).scrollTo({ top: y, behavior: 'instant' }), args: [top] }).catch(() => {});
  }
}
