'use strict';
const path = require('path');

const IMAGE_EXT = new Set('png jpg jpeg gif webp bmp svg ico tif tiff avif heic'.split(' '));
const VIDEO_EXT = new Set('mp4 webm mkv mov avi wmv flv m4v mpg mpeg 3gp ts'.split(' '));
const MIME = {
  png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif', webp: 'image/webp', bmp: 'image/bmp',
  svg: 'image/svg+xml', ico: 'image/x-icon', tif: 'image/tiff', tiff: 'image/tiff', avif: 'image/avif', heic: 'image/heic',
  mp4: 'video/mp4', webm: 'video/webm', mkv: 'video/x-matroska', mov: 'video/quicktime', avi: 'video/x-msvideo',
  wmv: 'video/x-ms-wmv', flv: 'video/x-flv', m4v: 'video/x-m4v', mpg: 'video/mpeg', mpeg: 'video/mpeg',
  '3gp': 'video/3gpp', ts: 'video/mp2t', pdf: 'application/pdf', zip: 'application/zip', txt: 'text/plain',
  json: 'application/json', html: 'text/html', csv: 'text/csv', mp3: 'audio/mpeg', wav: 'audio/wav',
  doc: 'application/msword', docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
};

function fileInfo(filePath) {
  const fileName = path.win32.basename(filePath);
  const ext = path.win32.extname(fileName).slice(1).toLowerCase();
  const type = IMAGE_EXT.has(ext) ? 'image' : VIDEO_EXT.has(ext) ? 'video' : 'file';
  return { type, fileName, ext, mime: MIME[ext] || 'application/octet-stream' };
}

function textType(text) {
  const t = text.trim();
  if (!/^https?:\/\/\S+$/i.test(t)) return 'text';
  return httpUrl(t) ? 'link' : 'text';
}

function httpUrl(value) {
  try {
    const u = new URL(value);
    return u.protocol === 'http:' || u.protocol === 'https:' ? value : undefined;
  } catch { return undefined; }
}

const unescapeAttr = (s) => s.replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&lt;/g, '<')
  .replace(/&gt;/g, '>').replace(/&amp;/g, '&');

/** CF_HTML bytes -> { html, fragment, sourceUrl, mediaUrl }. Header offsets are byte offsets. */
function parseCfHtml(buf) {
  if (!buf || !buf.length) return null;
  const nul = buf.indexOf(0);
  if (nul >= 0) buf = buf.subarray(0, nul);
  const lt = buf.indexOf('<');
  const header = buf.subarray(0, lt < 0 ? buf.length : lt).toString('utf8');
  const field = (name) => new RegExp(`^${name}:(.*)$`, 'mi').exec(header)?.[1].trim();
  const slice = (a, b) => {
    const s = parseInt(field(a), 10), e = parseInt(field(b), 10);
    return s >= 0 && e > s && s < buf.length ? buf.subarray(s, e).toString('utf8') : undefined;
  };
  const fragment = slice('StartFragment', 'EndFragment');
  const html = slice('StartHTML', 'EndHTML') || fragment || (lt < 0 ? '' : buf.subarray(lt).toString('utf8'));
  const body = fragment ?? html;
  const src = /<img\b[^>]*?\ssrc\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'>]+))/i.exec(body);
  return {
    html,
    fragment: body,
    sourceUrl: httpUrl(field('SourceURL') || ''),
    mediaUrl: src ? httpUrl(unescapeAttr(src[1] ?? src[2] ?? src[3])) : undefined,
  };
}

function isImageOnlyHtml(fragment) {
  if (!/<img\b/i.test(fragment || '')) return false;
  return !fragment
    .replace(/<(style|script|head|title)\b[\s\S]*?<\/\1>/gi, '')
    .replace(/<!--[\s\S]*?-->/g, '')
    .replace(/<(?:[^>"']|"[^"]*"|'[^']*')*>/g, '')
    .replace(/&nbsp;/gi, '')
    .trim();
}

function buildCfHtml(html) {
  const pre = '<html><body>\r\n<!--StartFragment-->';
  const post = '<!--EndFragment-->\r\n</body></html>';
  const header = (a, b, c, d) => ['Version:0.9', `StartHTML:${a}`, `EndHTML:${b}`, `StartFragment:${c}`, `EndFragment:${d}`]
    .join('\r\n').replace(/:(\d+)/g, (_, n) => ':' + n.padStart(10, '0')) + '\r\n';
  const start = header(0, 0, 0, 0).length;
  const fragStart = start + Buffer.byteLength(pre);
  const fragEnd = fragStart + Buffer.byteLength(html);
  const end = fragEnd + Buffer.byteLength(post);
  return Buffer.from(header(start, end, fragStart, fragEnd) + pre + html + post + '\0', 'utf8');
}

/** DROPFILES struct followed by a double-NUL terminated UTF-16 path list. */
function buildDropFiles(paths) {
  const head = Buffer.alloc(20);
  head.writeUInt32LE(20, 0); // pFiles
  head.writeUInt32LE(1, 16); // fWide
  return Buffer.concat([head, Buffer.from(paths.map((p) => p + '\0').join('') + '\0', 'utf16le')]);
}

/** A safe single path segment for Windows. */
function safeFileName(name, fallback = 'file') {
  let n = String(name || '').split(/[\\/]/).pop()
    .replace(/[<>:"|?*\x00-\x1f]/g, '_').replace(/[. ]+$/, '');
  if (!n) n = fallback;
  if (/^(con|prn|aux|nul|com[0-9¹²³]|lpt[0-9¹²³]|conin\$|conout\$)\s*(\.|$)/i.test(n)) n = '_' + n;
  if (n.length > 200) {
    const ext = path.win32.extname(n).slice(0, 20);
    n = n.slice(0, 200 - ext.length) + ext;
  }
  return n;
}

module.exports = { fileInfo, textType, httpUrl, parseCfHtml, isImageOnlyHtml, buildCfHtml, buildDropFiles, safeFileName };
