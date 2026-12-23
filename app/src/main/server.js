'use strict';
const http = require('node:http');
const crypto = require('node:crypto');

const TEXT_LIMIT = 10 * 1024 * 1024;
const PREVIEW_LIMIT = 20 * 1024 * 1024;
const PAGE_LIMIT = 150 * 1024 * 1024;
const PAGE_RE = /^\/v1\/pages\/([0-9]{8}T[0-9]{9}-[0-9a-f]{6})\/preview$/;
const ITEM_RE = /^\/v1\/items\/([0-9]{8}T[0-9]{9}-[0-9a-f]{6})\/(content|copy|trash)$/;
const TYPES = ['text', 'link', 'image', 'video', 'file'];
const COOLDOWN_MS = 30_000;
const ORIGIN_RE = /^chrome-extension:\/\/[a-z0-9_-]{1,64}$/i;
const EXT = {
  'image/png': 'png', 'image/jpeg': 'jpg', 'image/gif': 'gif', 'image/webp': 'webp', 'image/bmp': 'bmp',
  'image/svg+xml': 'svg', 'image/avif': 'avif', 'image/x-icon': 'ico', 'image/vnd.microsoft.icon': 'ico',
  'image/tiff': 'tif', 'video/mp4': 'mp4', 'video/webm': 'webm', 'video/ogg': 'ogv',
  'video/quicktime': 'mov', 'video/x-matroska': 'mkv', 'video/x-msvideo': 'avi', 'video/mpeg': 'mpg',
};

class HttpError extends Error {
  constructor(status, message) { super(message); this.status = status; }
}

const str = (v, max) => (typeof v === 'string' && v ? v.slice(0, max) : undefined);
function webUrl(v) {
  if (typeof v !== 'string' || v.length > 4096) return undefined;
  try {
    const u = new URL(v);
    return u.protocol === 'http:' || u.protocol === 'https:' ? u.href : undefined;
  } catch { return undefined; }
}
function cleanSource(s) {
  const out = { via: 'extension', app: 'chrome.exe' };
  const url = webUrl(s?.url);
  const mediaUrl = webUrl(s?.mediaUrl);
  const pageTitle = str(s?.pageTitle, 500);
  if (url) out.url = url;
  if (mediaUrl) out.mediaUrl = mediaUrl;
  if (pageTitle) out.pageTitle = pageTitle;
  return out;
}

function readBody(req, limit) {
  return new Promise((resolve, reject) => {
    const tooBig = () => new HttpError(413, 'İçerik boyut sınırını aşıyor');
    let chunks = [];
    let size = 0;
    let over = Number(req.headers['content-length']) > limit;
    req.on('data', (c) => {
      size += c.length;
      if (size > limit) { over = true; chunks = []; }
      // 413 yanıtı ulaşabilsin diye bir süre okuyup atarız, sonsuza dek değil
      if (size > limit * 2 + TEXT_LIMIT) req.destroy();
      else if (!over) chunks.push(c);
    });
    req.on('end', () => (over ? reject(tooBig()) : resolve(Buffer.concat(chunks))));
    req.on('error', reject);
    req.on('close', () => { if (!req.complete) reject(over ? tooBig() : new HttpError(400, 'İstek yarıda kesildi')); });
  });
}

function parseJson(text) {
  try {
    const v = JSON.parse(text);
    if (v && typeof v === 'object' && !Array.isArray(v)) return v;
  } catch {}
  throw new HttpError(400, 'Geçersiz JSON');
}

function textInput(body) {
  if (typeof body.text !== 'string' || !body.text) throw new HttpError(400, 'text gerekli');
  if (body.type !== 'text' && body.type !== 'link') throw new HttpError(400, 'Geçersiz type');
  if (body.html !== undefined && body.html !== null && typeof body.html !== 'string') throw new HttpError(400, 'Geçersiz html');
  return {
    type: body.type, content: Buffer.from(body.text, 'utf8'), text: body.text,
    html: body.html || undefined, mime: 'text/plain', ext: 'txt', source: cleanSource(body.source),
  };
}

function mediaInput(meta) {
  const mime = str(meta.mime, 100)?.split(';')[0].trim().toLowerCase();
  if (meta.type !== 'image' && meta.type !== 'video') throw new HttpError(400, 'Geçersiz type');
  if (!mime || !mime.startsWith(`${meta.type}/`) || !Object.hasOwn(EXT, mime)) throw new HttpError(415, 'Desteklenmeyen mime');
  const fileName = str(meta.fileName, 200)?.replace(/[\x00-\x1f<>:"/\\|?*]/g, '_');
  return { type: meta.type, mime, ext: EXT[mime], fileName, source: cleanSource(meta.source) };
}

// Eklentiye yalnızca gösterim için gerekenler gider; dosya yolları gitmez.
const publicItem = ({ id, type, lastUsedAt, size, hash, title, text, fileName, pinned, contentMissing, source }) => ({
  id, type, lastUsedAt, size, hash, title, text, fileName, pinned, contentMissing,
  source: { url: source?.url, pageTitle: source?.pageTitle, app: source?.app },
});
const int = (v, max, def) => (/^\d{1,9}$/.test(v || '') ? Math.min(max, Number(v)) : def);

function createServer({ store, gallery, settings, version, port, getMaxBytes, confirmPair, copyItem }) {
  let rev = Date.now(); // geçmiş her değiştiğinde artar; eklenti listesini buna bakarak yeniler
  store.on?.('change', () => { rev++; });
  let server = null;
  let boundPort = port;
  let pairing = false;
  const denied = new Map(); // origin -> reddedilme zamanı

  function authorized(req, origin) {
    const given = Buffer.from(/^Bearer (\S{1,200})$/.exec(req.headers.authorization || '')?.[1] || '');
    if (!given.length) return false;
    // Origin yalnızca GET isteklerinde eksik olabilir
    if (!origin && req.method !== 'GET') return false;
    return settings.get().tokens.some((t) => {
      const want = Buffer.from(t.token);
      return want.length === given.length && crypto.timingSafeEqual(want, given) && (!origin || t.origin === origin);
    });
  }

  async function pair(origin) {
    if (!origin) throw new HttpError(403, 'Origin gerekli');
    if (pairing) throw new HttpError(409, 'Bekleyen bir onay var');
    if (Date.now() - (denied.get(origin) ?? -Infinity) < COOLDOWN_MS) throw new HttpError(429, 'Reddedildi, biraz sonra tekrar deneyin');
    pairing = true;
    try {
      if ((await confirmPair(origin)) !== true) {
        denied.set(origin, Date.now());
        throw new HttpError(403, 'Bağlantı reddedildi');
      }
      const token = crypto.randomBytes(32).toString('hex');
      settings.addToken({ token, origin, createdAt: Date.now() });
      return { token };
    } finally {
      pairing = false;
    }
  }

  function listItems(params) {
    const type = params.get('type');
    const { items, total } = store.list({
      type: TYPES.includes(type) ? type : undefined, query: (params.get('q') || '').slice(0, 500),
      limit: int(params.get('limit'), 5000, 60), offset: int(params.get('offset'), 1e9, 0),
    });
    return { items: items.map(publicItem), total, counts: store.counts(), rev };
  }

  async function itemAction(res, id, verb) {
    const item = store.get(id);
    if (!item || item.deletedAt) throw new HttpError(404, 'Öğe bulunamadı');
    if (verb === 'trash') await store.trash(id);
    else if (verb === 'copy') {
      try { await copyItem(item); } catch (err) { throw new HttpError(409, err.message || 'Kopyalanamadı'); }
    } else {
      if ((item.type !== 'image' && item.type !== 'video') || item.contentMissing) throw new HttpError(404, 'Önizleme yok');
      if (item.size > PREVIEW_LIMIT) throw new HttpError(413, 'Önizleme için çok büyük');
      const data = await store.readContent(id);
      if (!data) throw new HttpError(404, 'Önizleme yok');
      res.writeHead(200, {
        'Content-Type': item.mime || 'application/octet-stream', 'Content-Length': data.length,
        'X-Content-Type-Options': 'nosniff', 'Content-Security-Policy': 'sandbox', 'Cache-Control': 'no-store',
      });
      return res.end(data);
    }
    return send(res, 200, { ok: true });
  }

  // Site Galerisi: kullanıcı açıkça istediği için kayıt duraklatılmışken de çalışır.
  async function savePage(req, params) {
    const meta = parseJson(params.get('meta'));
    const url = webUrl(meta.url);
    if (!url) throw new HttpError(400, 'Geçersiz adres');
    const html = (await readBody(req, PAGE_LIMIT)).toString('utf8');
    if (!/<head[\s>]/i.test(html)) throw new HttpError(400, 'Geçersiz sayfa');
    return { id: (await gallery.add({ url, title: str(meta.title, 300), html })).id };
  }

  async function savePreview(req, id) {
    const data = await readBody(req, 2 * 1024 * 1024);
    if (data.subarray(0, 3).toString('hex') !== 'ffd8ff') throw new HttpError(415, 'JPEG bekleniyor');
    if (!gallery.pagePath(id)) throw new HttpError(404, 'Sayfa bulunamadı');
    await gallery.setPreview(id, data);
    return { ok: true };
  }

  async function route(req, res) {
    if (req.headers.host !== `127.0.0.1:${boundPort}`) throw new HttpError(403, 'Geçersiz Host');
    const origin = req.headers.origin;
    if (origin !== undefined) {
      if (!ORIGIN_RE.test(origin)) throw new HttpError(403, 'Geçersiz Origin');
      res.setHeader('Access-Control-Allow-Origin', origin);
      res.setHeader('Vary', 'Origin');
    }
    if (req.method === 'OPTIONS') {
      if (!origin) throw new HttpError(403, 'Origin gerekli');
      res.writeHead(204, {
        'Access-Control-Allow-Methods': 'GET, POST',
        'Access-Control-Allow-Headers': 'Authorization, Content-Type',
        'Access-Control-Allow-Private-Network': 'true',
        'Access-Control-Max-Age': '600',
      });
      return res.end();
    }
    const url = new URL(req.url, 'http://127.0.0.1');
    const at = `${req.method} ${url.pathname}`;
    if (at === 'GET /v1/ping') return send(res, 200, { app: 'CopyPaste', version });
    if (at === 'POST /v1/pair') return send(res, 200, await pair(origin));
    if (!authorized(req, origin)) throw new HttpError(401, 'Yetkisiz');
    if (at === 'GET /v1/rev') return send(res, 200, { rev });
    if (at === 'GET /v1/items') return send(res, 200, listItems(url.searchParams));
    const [, id, verb] = ITEM_RE.exec(url.pathname) || [];
    if (id && req.method === (verb === 'content' ? 'GET' : 'POST')) return itemAction(res, id, verb);
    if (at === 'POST /v1/pages') return send(res, 200, await savePage(req, url.searchParams));
    const pageId = req.method === 'POST' && PAGE_RE.exec(url.pathname)?.[1];
    if (pageId) return send(res, 200, await savePreview(req, pageId));
    if (at !== 'POST /v1/items/text' && at !== 'POST /v1/items/media') throw new HttpError(404, 'Bulunamadı');
    if (settings.get().paused) throw new HttpError(423, 'Yakalama duraklatıldı');

    let input;
    if (url.pathname === '/v1/items/text') {
      input = textInput(parseJson((await readBody(req, TEXT_LIMIT)).toString('utf8')));
    } else {
      input = mediaInput(parseJson(url.searchParams.get('meta')));
      input.content = await readBody(req, getMaxBytes());
      if (!input.content.length) throw new HttpError(400, 'Boş içerik');
    }
    const { item, duplicate } = await store.add(input);
    send(res, 200, { id: item.id, duplicate });
  }

  function send(res, status, body) {
    if (res.headersSent || res.destroyed) return;
    res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'X-Content-Type-Options': 'nosniff' });
    res.end(JSON.stringify(body));
  }

  return {
    start() {
      server = http.createServer((req, res) => {
        route(req, res).catch((err) => {
          if (!(err instanceof HttpError)) console.error('sunucu hatası:', err.name, err.code || '');
          send(res, err.status || 500, { error: err.status ? err.message : 'Sunucu hatası' });
          req.resume();
        });
      });
      return new Promise((resolve, reject) => {
        server.once('error', reject);
        server.listen(port, '127.0.0.1', () => {
          server.off('error', reject);
          boundPort = server.address().port;
          resolve(boundPort);
        });
      });
    },
    stop() {
      return new Promise((resolve) => {
        if (!server?.listening) return resolve();
        server.close(() => resolve());
        server.closeAllConnections();
      });
    },
  };
}

module.exports = { createServer };
