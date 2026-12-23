// Saf yardımcılar (chrome API'si yok; node --test ile sınanır).
export const MAX_ITEMS = 500;
export const MAX_BYTES = 500 * 1024 * 1024;
export const MAX_AGE = 3 * 24 * 3600 * 1000; // uygulamaya ulaşmış öğeler burada en çok 3 gün durur
export const MAX_MEDIA = 200 * 1024 * 1024;

export function isHttpUrl(s) {
  try { return /^https?:$/.test(new URL(s).protocol); } catch { return false; }
}

export function detectType(text) {
  const t = String(text).trim();
  return /^https?:\/\/\S+$/i.test(t) && isHttpUrl(t) ? 'link' : 'text';
}

export function hostOf(url) {
  try { return new URL(url).hostname; } catch { return ''; }
}

// Silinecek kimlikler: önce bekleyen olmayanlar (en eski), sonra mecbursa bekleyenler.
export function pickEvictions(items, maxCount = MAX_ITEMS, maxBytes = MAX_BYTES) {
  let count = items.length;
  let bytes = items.reduce((n, i) => n + (i.size || 0), 0);
  const order = [...items].sort((a, b) =>
    (a.status === 'pending') - (b.status === 'pending') || a.createdAt - b.createdAt);
  const out = [];
  for (const i of order) {
    if (count <= maxCount && bytes <= maxBytes) break;
    out.push(i.id);
    count--;
    bytes -= i.size || 0;
  }
  return out;
}

export const pickExpired = (items, now = Date.now()) =>
  items.filter((i) => i.status !== 'pending' && now - i.createdAt > MAX_AGE).map((i) => i.id);

// HTTP durumundan öğe durumu ve bağlantı durumu.
export function statusToState(status) {
  if (status >= 200 && status < 300) return { item: 'synced', conn: 'ok' };
  if (status === 401) return { item: 'pending', conn: 'unpaired' };
  if (status === 413 || status === 400) return { item: 'failed', conn: 'ok' };
  if (status === 423) return { item: 'local', conn: 'ok' };
  return { item: 'pending', conn: 'ok' };
}

export function pairError(status) {
  if (status === 403) return 'Bağlantı isteği uygulamada reddedildi.';
  if (status === 409) return 'Uygulamada bekleyen bir onay penceresi var. Onu yanıtlayıp yeniden deneyin.';
  return `Bağlanılamadı (hata ${status}).`;
}
