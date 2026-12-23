'use strict';
const fs = require('node:fs');
const { Readable } = require('node:stream');
const { protocol } = require('electron');
const { PAGE_CSP } = require('../gallery');

const ID_RE = /^[0-9]{8}T[0-9]{9}-[0-9a-f]{6}$/;

function registerScheme() {
  protocol.registerSchemesAsPrivileged([
    { scheme: 'clip', privileges: { standard: true, secure: true, supportFetchAPI: true, stream: true } },
  ]);
}

const fileSize = (p) => {
  try { const s = fs.statSync(p); return s.isFile() ? s.size : null; } catch { return null; }
};

// "bytes=a-b" -> [start, end]; yoksa null; karşılanamıyorsa false
function parseRange(header, size) {
  const m = /^bytes=(\d*)-(\d*)$/.exec(header || '');
  if (!m || (!m[1] && !m[2])) return null;
  const start = m[1] ? Number(m[1]) : Math.max(0, size - Number(m[2]));
  const end = m[1] && m[2] ? Math.min(Number(m[2]), size - 1) : size - 1;
  return start <= end && start < size ? [start, end] : false;
}

// clip://page/<id>: kayıtlı sayfa, clip://preview/<id>: önizleme görseli
function galleryResponse(gallery, host, id) {
  const file = !ID_RE.test(id) ? null : host === 'page' ? gallery.pagePath(id) : gallery.previewPath(id);
  if (!file || fileSize(file) === null) return new Response(null, { status: 404 });
  return new Response(Readable.toWeb(fs.createReadStream(file)), {
    headers: {
      'Content-Type': host === 'page' ? 'text/html; charset=utf-8' : 'image/jpeg',
      'X-Content-Type-Options': 'nosniff', 'Cache-Control': 'no-store',
      'Content-Security-Policy': host === 'page' ? `sandbox allow-popups; ${PAGE_CSP}` : 'sandbox',
    },
  });
}

function handleClip(store, gallery) {
  protocol.handle('clip', async (request) => {
    try {
      const url = new URL(request.url);
      const id = url.pathname.slice(1);
      if (url.host === 'page' || url.host === 'preview') return galleryResponse(gallery, url.host, id);
      const item = url.host === 'content' && ID_RE.test(id) ? store.get(id) : null;
      if (!item) return new Response(null, { status: 404 });
      let file = item.contentMissing ? item.originalPath : store.contentPath(id);
      let size = file ? fileSize(file) : null;
      let buffer = null;
      if (size === null) { // çöpteki öğe
        file = null;
        buffer = await store.readContent(id);
        size = buffer.length;
      }
      const headers = {
        'Content-Type': item.type === 'file' ? 'application/octet-stream' : item.mime,
        'X-Content-Type-Options': 'nosniff',
        'Content-Security-Policy': 'sandbox',
        'Accept-Ranges': 'bytes',
      };
      const range = parseRange(request.headers.get('range'), size);
      if (range === false) return new Response(null, { status: 416, headers: { ...headers, 'Content-Range': `bytes */${size}` } });
      const [start, end] = range || [0, size - 1];
      if (range) headers['Content-Range'] = `bytes ${start}-${end}/${size}`;
      headers['Content-Length'] = String(end - start + 1);
      let body = null;
      if (size > 0) body = buffer ? buffer.subarray(start, end + 1) : Readable.toWeb(fs.createReadStream(file, { start, end }));
      return new Response(body, { status: range ? 206 : 200, headers });
    } catch {
      return new Response(null, { status: 404 });
    }
  });
}

module.exports = { registerScheme, handleClip, ID_RE };
