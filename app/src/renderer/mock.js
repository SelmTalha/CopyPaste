// Yalnızca tarayıcıda önizleme için: window.api yoksa bellekte sahte bir API kurar.
(function () {
  'use strict';
  if (window.api) return;

  const now = Date.now();
  const MIN = 60000, HOUR = 60 * MIN, DAY = 24 * HOUR;
  const MB = 1024 * 1024;
  const listeners = new Set();
  const svg = (a, b) => 'data:image/svg+xml,' + encodeURIComponent(
    `<svg xmlns="http://www.w3.org/2000/svg" width="640" height="400"><rect width="640" height="400" fill="${a}"/>` +
    `<circle cx="470" cy="110" r="55" fill="#fff" opacity=".8"/><path d="M0 400L210 180L360 330L450 250L640 400Z" fill="${b}"/></svg>`);

  let seq = 0;
  function item(type, age, extra) {
    seq += 1;
    const at = now - age;
    const text = extra.text;
    return Object.assign({
      id: new Date(at).toISOString().replace(/[-:.Z]/g, '') + '-' + (0xa1b200 + seq).toString(16),
      type, createdAt: at, lastUsedAt: at, hash: 'mock' + seq,
      size: text ? new TextEncoder().encode(text).length : 1024,
      mime: 'text/plain', ext: 'txt',
      title: (text || extra.fileName || '').slice(0, 120),
      source: { app: 'chrome.exe', via: 'desktop' }, pinned: false, deletedAt: null
    }, extra);
  }
  const web = (url, pageTitle, mediaUrl) => ({ app: 'chrome.exe', url, pageTitle, mediaUrl, via: 'extension' });
  const app = (name) => ({ app: name, via: 'desktop' });

  let items = [
    item('text', 3 * MIN, { text: 'Toplantı notları:\n- Sürüm planı cuma günü netleşecek\n- Arayüz testleri pazartesi başlıyor\n- Geri bildirimleri tek dosyada topla', source: app('notepad.exe') }),
    item('link', 12 * MIN, { text: 'https://developer.mozilla.org/tr/docs/Web/CSS', title: 'CSS: Basamaklı Stil Şablonları', source: web('https://developer.mozilla.org/tr/docs/Web/CSS', 'MDN Web Docs') }),
    item('image', 40 * MIN, { mockUrl: svg('#8fb8de', '#35586c'), fileName: 'dag-manzarasi.png', title: 'dag-manzarasi.png', mime: 'image/png', ext: 'png', width: 640, height: 400, size: 482133, pinned: true, source: web('https://ornek.com/galeri', 'Fotoğraf galerisi', 'https://ornek.com/dag.png') }),
    item('text', 2 * HOUR, { text: 'npm run build -- --watch', source: app('WindowsTerminal.exe'), pinned: true }),
    item('video', 3 * HOUR, { fileName: 'tanitim.mp4', title: 'tanitim.mp4', mime: 'video/mp4', ext: 'mp4', size: 190 * MB, source: web('https://ornek.com/video', 'Tanıtım videosu', 'https://ornek.com/tanitim.mp4') }),
    item('file', 5 * HOUR, { fileName: 'butce-2026.xlsx', title: 'butce-2026.xlsx', originalPath: 'C:\\Belgeler\\butce-2026.xlsx', ext: 'xlsx', mime: 'application/octet-stream', size: 84213, source: app('explorer.exe') }),
    item('text', 26 * HOUR, { text: 'Merhaba Ayşe,\n\nRaporun son halini ekte gönderiyorum. Uygun olduğunda göz atabilir misin?\n\nTeşekkürler.', source: app('outlook.exe') }),
    item('image', 28 * HOUR, { mockUrl: svg('#f2c9a0', '#a0522d'), title: 'Ekran görüntüsü', mime: 'image/png', ext: 'png', width: 1920, height: 1080, size: 1240000, source: app('SnippingTool.exe') }),
    item('link', 30 * HOUR, { text: 'https://github.com/electron/electron', title: 'electron deposu', source: web('https://github.com/electron/electron', 'GitHub') }),
    item('video', 4 * DAY, { fileName: 'toplanti-kaydi.mkv', title: 'toplanti-kaydi.mkv', originalPath: 'D:\\Kayitlar\\toplanti-kaydi.mkv', mime: 'video/x-matroska', ext: 'mkv', size: 734 * MB, contentMissing: true, source: app('explorer.exe') }),
    item('text', 4 * DAY + HOUR, { text: 'const toplam = dizi.reduce((a, b) => a + b, 0);', source: app('Code.exe') }),
    item('video', 5 * DAY, { fileName: 'ekran-kaydi.mp4', title: 'ekran-kaydi.mp4', mime: 'video/mp4', ext: 'mp4', size: 1400 * MB, source: app('explorer.exe') }),
    item('file', 6 * DAY, { fileName: 'sozlesme-taslagi.pdf', title: 'sozlesme-taslagi.pdf', ext: 'pdf', mime: 'application/pdf', size: 23 * MB, source: app('explorer.exe') }),
    item('image', 9 * DAY, { mockUrl: svg('#b9d8b0', '#3f6b3a'), title: 'orman.jpg', fileName: 'orman.jpg', mime: 'image/jpeg', ext: 'jpg', width: 1280, height: 800, size: 356000, source: web('https://ornek.org/doga', 'Doğa yazıları') }),
    item('text', 10 * DAY, { text: 'Eski adres: Lale Sokak No: 5, Kadıköy', deletedAt: now - DAY })
  ];

  const update = { status: 'available', current: '1.3.0', version: '1.5.0', notes: '<ul><li>Örnek yenilik</li><li>Örnek düzeltme</li></ul>', percent: 0, error: '', checkedAt: now, installedAt: now - 3600e3, currentReleasedAt: now - 7200e3, releasedAt: now - 600e3 };
  const settings = { corners: new URLSearchParams(location.search).get('corners') || 'theme', autoUpdateCheck: true, theme: new URLSearchParams(location.search).get('theme') || 'system', paused: false, launchAtLogin: false, hardwareAcceleration: false, shortcut: 'CommandOrControl+Shift+V', maxItemMB: 200,
    retentionDays: 3, cleanupTime: '03:00', storageWarnMB: 2048, lastCleanupAt: null,
    connectedExtensions: [{ origin: 'chrome-extension://ornekeklentikimligi', createdAt: now - 6 * DAY }], warnings: [] };

  const sheet = (a, b) => 'data:image/svg+xml,' + encodeURIComponent(`<svg xmlns="http://www.w3.org/2000/svg" width="640" height="400"><rect width="640" height="400" fill="#fbfaf7"/><rect width="640" height="34" fill="${b}"/><circle cx="26" cy="17" r="8" fill="${a}"/>` +
    `<rect x="60" y="62" width="380" height="22" rx="3" fill="#2a2a2e"/><rect x="60" y="94" width="150" height="9" rx="3" fill="#a9a6a0"/><rect x="60" y="122" width="520" height="130" fill="${a}"/><path d="M60 252L200 160L310 232L390 190L580 252Z" fill="${b}"/>` +
    [274, 294, 314, 334, 354, 374].map((y, i) => `<rect x="60" y="${y}" width="${[520, 500, 512, 430, 518, 480][i]}" height="8" rx="3" fill="#c9c6bf"/>`).join('') + '</svg>');
  const page = (n, title, url, age, a, b) => ({ id: '20261201T00000000' + n + '-abcdef', title, url, savedAt: now - age, size: 1.4 * MB + n * 210000, preview: true, mockUrl: sheet(a, b), mockPage: 'about:blank' });
  let pages = [
    page(1, 'Yavaş okuma: neden ve nasıl?', 'https://ornekblog.com/yavas-okuma', 2 * HOUR, '#d9cbb3', '#6b5636'),
    page(2, 'Küçük ekiplerde araştırma notu tutmak', 'https://notdefteri.org/arastirma', DAY, '#b9d8b0', '#3f6b3a'),
    page(3, 'Eski haritalar arşivi', 'https://haritalar.net/arsiv', 5 * DAY, '#8fb8de', '#35586c'),
    page(4, 'Kahvenin kısa tarihi', 'https://mutfakyazilari.com/kahve', 34 * DAY, '#e0b48c', '#5b3416'),
    page(5, 'Gece gökyüzü rehberi', 'https://gokyuzu.org/rehber', 40 * DAY, '#2d3561', '#0f1430')
  ];

  function atCleanupTime(offsetDays) {
    const [h, m] = settings.cleanupTime.split(':').map(Number);
    const date = new Date();
    date.setDate(date.getDate() + offsetDays);
    date.setHours(h, m, 0, 0);
    return date.getTime();
  }
  settings.lastCleanupAt = atCleanupTime(atCleanupTime(0) <= now ? 0 : -1);

  const clone = (v) => JSON.parse(JSON.stringify(v));
  const find = (id) => items.find((i) => i.id === id);
  const emit = (reason, id) => listeners.forEach((cb) => cb({ reason, id }));
  const need = (id) => { const it = find(id); if (!it) throw new Error('Öğe bulunamadı'); return it; };
  const bytesOf = (list) => list.reduce((s, i) => s + (i.contentMissing ? 0 : i.size), 0);
  const group = (list) => ({ items: list.length, bytes: bytesOf(list) });

  function expired(days) {
    const before = Date.now() - days * DAY + (days ? 0 : 1);
    return items.filter((i) => i.deletedAt ? i.deletedAt < before : !i.pinned && i.lastUsedAt < before);
  }
  function stats() {
    const live = items.filter((i) => !i.deletedAt);
    const bytes = bytesOf(live);
    const byType = {};
    for (const type of ['text', 'link', 'image', 'video', 'file']) byType[type] = group(live.filter((i) => i.type === type));
    return { items: live.length, bytes, totalBytes: bytesOf(items), byType,
      trash: group(items.filter((i) => i.deletedAt)), pinned: group(live.filter((i) => i.pinned)) };
  }

  window.api = {
    async list({ type, query, trash = false, pinned, limit = 100, offset = 0 } = {}) {
      const q = (query || '').toLocaleLowerCase('tr');
      const all = items.filter((i) => !!i.deletedAt === trash && (!type || i.type === type) &&
        (pinned === undefined || i.pinned === pinned) &&
        (!q || [i.title, i.text, i.fileName, i.source.url, i.source.pageTitle].join(' ').toLocaleLowerCase('tr').includes(q)))
        .sort((a, b) => b.lastUsedAt - a.lastUsedAt);
      return { items: clone(all.slice(offset, offset + limit)), total: all.length };
    },
    async get(id) { const it = find(id); return it ? clone(it) : null; },
    async readText(id) { return need(id).text || ''; },
    async counts() {
      const live = items.filter((i) => !i.deletedAt);
      const c = { all: live.length, text: 0, link: 0, image: 0, video: 0, file: 0, pinned: 0, trash: items.length - live.length };
      c.gallery = pages.length;
      live.forEach((i) => { c[i.type] += 1; if (i.pinned) c.pinned += 1; });
      return c;
    },
    async stats() { return stats(); },
    async copy(id) { need(id).lastUsedAt = Date.now(); emit('touch', id); },
    async pin(id, value) { need(id).pinned = value; emit('pin', id); },
    async trash(id) { need(id).deletedAt = Date.now(); emit('trash', id); },
    async restore(id) { need(id).deletedAt = null; emit('restore', id); },
    async purge(ids) { items = items.filter((i) => ids === 'trash' ? !i.deletedAt : !ids.includes(i.id)); emit('purge'); },
    async saveAs() {},
    async reveal() {},
    async openUrl(url) { window.open(url, '_blank', 'noopener'); },
    async getSettings() { return clone(settings); },
    async setSettings(patch) { Object.assign(settings, patch); emit('settings'); return clone(settings); },
    async revokeExtension(origin) { settings.connectedExtensions = settings.connectedExtensions.filter((e) => e.origin !== origin); },
    async pages({ query } = {}) { return clone(pages.filter((p) => !query || (p.title + p.url).toLocaleLowerCase('tr').includes(query.toLocaleLowerCase('tr')))); },
    async openPage() {}, async revealPage() {}, async openGalleryFolder() {},
    async removePage(id) { pages = pages.filter((p) => p.id !== id); emit('gallery'); },
    async storage() {
      const s = stats();
      const limitBytes = settings.storageWarnMB * MB;
      return Object.assign(s, { gallery: { items: pages.length, bytes: pages.reduce((n, p) => n + p.size, 0) }, limitBytes, over: s.totalBytes >= limitBytes,
        nextCleanupAt: settings.retentionDays ? atCleanupTime(atCleanupTime(0) > Date.now() ? 0 : 1) : null,
        lastCleanupAt: settings.lastCleanupAt, retentionDays: settings.retentionDays });
    },
    async cleanupPreview(days) { const list = expired(days); return { count: list.length, bytes: bytesOf(list) }; },
    async runCleanup(days) {
      const list = expired(days);
      const gone = new Set(list.map((i) => i.id));
      items = items.filter((i) => !gone.has(i.id));
      settings.lastCleanupAt = Date.now();
      emit('purge');
      return { count: list.length, bytes: bytesOf(list) };
    },
    async hideWindow() {},
    async openExtensionFolder() {},
    async copyExtensionPath() {},
    async saveExtension() { settings.extensionCopy = 'C:\\Users\\Ornek\\Downloads\\CopyPaste-Eklentisi'; return settings.extensionCopy; },
    async updateState() { return clone(update); },
    async updateCheck() {},
    async updateDownload() { Object.assign(update, { status: 'ready', percent: 100 }); emit('update'); },
    async updateInstall() {},
    onChange(cb) { listeners.add(cb); return () => listeners.delete(cb); },
    onNavigate() { return () => {}; }
  };
}());
