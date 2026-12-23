'use strict';
const http = require('node:http');
const crypto = require('node:crypto');

const TEXT_LIMIT = 10 * 1024 * 1024;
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

function createServer({ store, settings, version, port, getMaxBytes, confirmPair }) {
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
