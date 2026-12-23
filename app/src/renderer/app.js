(function () {
  'use strict';

  const api = window.api;
  const PAGE = 60;
  const TEXT_LIMIT = 200000;
  const SECTIONS = [
    { key: 'all', label: 'Tümü', icon: 'all' },
    { key: 'text', label: 'Metin', icon: 'text' },
    { key: 'link', label: 'Bağlantı', icon: 'link' },
    { key: 'image', label: 'Görsel', icon: 'image' },
    { key: 'video', label: 'Video', icon: 'video' },
    { key: 'file', label: 'Dosya', icon: 'file' },
    { key: 'pinned', label: 'Sabitlenen', icon: 'pin' },
    { key: 'gallery', label: 'Site Galerisi', icon: 'gallery' },
    { key: 'trash', label: 'Çöp', icon: 'trash' },
    { key: 'update', label: 'Güncelleme', icon: 'update', bottom: true },
    { key: 'settings', label: 'Ayarlar', icon: 'settings' }
  ];
  const TYPE_NAMES = { text: 'Metin', link: 'Bağlantı', image: 'Görsel', video: 'Video', file: 'Dosya' };
  const RETENTION = [[1, '1 gün'], [3, '3 gün'], [7, '7 gün'], [30, '30 gün'], [0, 'Süresiz']];

  const THEMES = [['system', 'Sistem'], ['light', 'Açık'], ['dark', 'Koyu'], ['neon', 'Neon Yeşil'], ['yilbasi', 'Yılbaşı'], ['sonbahar', 'Sonbahar']];

  const CORNERS = [['theme', 'Temaya göre'], ['round', 'Yuvarlak'], ['square', 'Düz'], ['scoop', 'Kavis'], ['cut', 'Kesik'], ['step', 'Basamak'], ['leaf', 'Yaprak']];
  const themeCorners = (theme) => ({ neon: 'cut', yilbasi: 'round', sonbahar: 'leaf' }[theme] || 'scoop');

  // Açık ve Koyu'yu ana süreç (nativeTheme) uygular; burada yalnızca özel temalar işaretlenir.
  function applyTheme(theme, corners) {
    const root = document.documentElement.dataset;
    if (['neon', 'yilbasi', 'sonbahar'].includes(theme)) root.theme = theme;
    else delete root.theme;
    root.corners = CORNERS.some(([key]) => key === corners) && corners !== 'theme' ? corners : themeCorners(theme);
    window.leaves.set(theme === 'sonbahar');
  }
  const query = new URLSearchParams(location.search);
  applyTheme(query.get('theme'), query.get('corners'));

  const state = {
    section: 'all', query: '', items: [], total: 0,
    selected: null, detailItem: null, detailSig: '',
    loadingMore: false, paused: false,
    storage: null, stripDismissed: false, shortenNote: ''
  };
  let generation = 0;
  let detailGeneration = 0;
  const cards = new Map();

  const $ = (id) => document.getElementById(id);
  const nav = $('nav'), content = $('content'), scroller = $('scroller'), search = $('search');
  const detail = $('detail'), dialog = $('confirm'), cleanupDialog = $('cleanup'), viewer = $('viewer');

  // ---------- yardımcılar ----------

  function el(tag, props, ...children) {
    const node = document.createElement(tag);
    for (const [key, value] of Object.entries(props || {})) {
      if (value === undefined || value === null || value === false) continue;
      if (key === 'class') node.className = value;
      else if (key === 'text') node.textContent = value;
      else if (key.startsWith('on')) node.addEventListener(key.slice(2), value);
      else if (key.startsWith('aria-') || key === 'role' || key === 'scope') node.setAttribute(key, value);
      else node[key] = value;
    }
    node.append(...children.filter((c) => c !== null && c !== undefined && c !== false));
    return node;
  }

  function icon(name) {
    const NS = 'http://www.w3.org/2000/svg';
    const svg = document.createElementNS(NS, 'svg');
    svg.setAttribute('class', 'icon');
    svg.setAttribute('aria-hidden', 'true');
    const use = document.createElementNS(NS, 'use');
    use.setAttribute('href', '#i-' + name);
    svg.append(use);
    return svg;
  }

  function button(label, iconName, onClick, extra) {
    return el('button', Object.assign({ type: 'button', class: 'btn', onclick: onClick }, extra), iconName && icon(iconName), label);
  }

  function iconButton(label, iconName, onClick, extra) {
    return el('button', Object.assign({
      type: 'button', class: 'icon-btn', title: label, 'aria-label': label,
      onclick: (e) => { e.stopPropagation(); onClick(); }
    }, extra), icon(iconName));
  }

  function mediaUrl(item) {
    return item.mockUrl || 'clip://content/' + encodeURIComponent(item.id);
  }

  function hostOf(url) {
    try { return new URL(url).hostname.replace(/^www\./, ''); } catch { return ''; }
  }

  function isWebUrl(url) {
    return typeof url === 'string' && /^https?:\/\/\S+$/i.test(url.trim());
  }

  function sourceLabel(item) {
    const s = item.source || {};
    return hostOf(s.url) || (s.app ? s.app.replace(/\.exe$/i, '') : '') || (s.via === 'extension' ? 'Eklenti' : 'Pano');
  }

  function formatSize(bytes) {
    if (!Number.isFinite(bytes)) return '–';
    const units = ['B', 'KB', 'MB', 'GB'];
    let n = bytes, i = 0;
    while (n >= 1024 && i < units.length - 1) { n /= 1024; i += 1; }
    return n.toLocaleString('tr-TR', { maximumFractionDigits: i ? 1 : 0 }) + ' ' + units[i];
  }

  const formatCount = (n) => n.toLocaleString('tr-TR');

  function formatDate(ms) {
    return new Date(ms).toLocaleString('tr-TR', { dateStyle: 'medium', timeStyle: 'short' });
  }

  // "23.12.2026 | 20.56"
  function stampDate(ms) {
    const d = new Date(ms);
    const two = (n) => String(n).padStart(2, '0');
    return `${two(d.getDate())}.${two(d.getMonth() + 1)}.${d.getFullYear()} | ${two(d.getHours())}.${two(d.getMinutes())}`;
  }

  // "Yarın 03:00", "Dün 03:00", "12 Ocak 03:00"
  function plainTime(ms) {
    const date = new Date(ms);
    const clock = date.toLocaleTimeString('tr-TR', { hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });
    const day = new Date();
    for (const [offset, label] of [[0, 'Bugün'], [1, 'Yarın'], [-1, 'Dün']]) {
      day.setTime(Date.now());
      day.setDate(day.getDate() + offset);
      if (date.toDateString() === day.toDateString()) return label + ' ' + clock;
    }
    return date.toLocaleDateString('tr-TR', { day: 'numeric', month: 'long' }) + ' ' + clock;
  }

  function relativeTime(ms) {
    const diff = Date.now() - ms;
    if (diff < 60000) return 'az önce';
    if (diff < 3600000) return Math.floor(diff / 60000) + ' dk önce';
    if (diff < 86400000) return Math.floor(diff / 3600000) + ' sa önce';
    if (diff < 7 * 86400000) return Math.floor(diff / 86400000) + ' gün önce';
    return new Date(ms).toLocaleDateString('tr-TR', { day: 'numeric', month: 'short' });
  }

  function dayLabel(ms) {
    const date = new Date(ms);
    const today = new Date();
    if (date.toDateString() === today.toDateString()) return 'Bugün';
    today.setDate(today.getDate() - 1);
    if (date.toDateString() === today.toDateString()) return 'Dün';
    return date.toLocaleDateString('tr-TR', { day: 'numeric', month: 'long', year: 'numeric' });
  }

  function toast(message, isError) {
    const node = el('div', { class: isError ? 'toast error' : 'toast', text: message });
    $('toasts').append(node);
    setTimeout(() => node.remove(), isError ? 5000 : 3000);
  }

  function fail(message, err) {
    console.error(err);
    const reason = err && err.message ? ' (' + err.message.replace(/^Error invoking remote method '[^']*': (Error: )?/, '') + ')' : '';
    toast(message + reason, true);
  }

  async function run(action, success, errorMessage) {
    try {
      await action();
      if (success) toast(success);
      scheduleRefresh();
      return true;
    } catch (err) {
      fail(errorMessage, err);
      return false;
    }
  }

  function openDialog(node) {
    if (dialog.open || cleanupDialog.open) return null; // kayıtlı sayfa açıkken onay sorulabilir
    node.returnValue = '';
    node.showModal();
    return new Promise((resolve) => {
      node.addEventListener('close', () => resolve(node.returnValue === 'ok'), { once: true });
    });
  }

  function confirmDanger(title, text, okLabel) {
    if (dialog.open || cleanupDialog.open) return Promise.resolve(false);
    $('confirm-title').textContent = title;
    $('confirm-text').textContent = text;
    $('confirm-ok').textContent = okLabel;
    return openDialog(dialog);
  }

  // ---------- öğe işlemleri ----------

  const copyItem = (item) => run(() => api.copy(item.id), 'Kopyalandı', 'Kopyalanamadı');
  const togglePin = (item) => run(() => api.pin(item.id, !item.pinned), item.pinned ? 'Sabitleme kaldırıldı' : 'Sabitlendi', 'Sabitlenemedi');
  const trashItem = (item) => run(() => api.trash(item.id), 'Çöpe atıldı', 'Çöpe atılamadı');
  const restoreItem = (item) => run(() => api.restore(item.id), 'Geri yüklendi', 'Geri yüklenemedi');

  async function copyAndHide(item) {
    if (!(await copyItem(item))) return;
    setTimeout(() => api.hideWindow(), 350);
  }

  async function purgeItem(item) {
    const ok = await confirmDanger('Kalıcı olarak silinsin mi?',
      'Bu öğe bilgisayarınızdan silinecek. Bu işlem geri alınamaz.', 'Kalıcı sil');
    if (ok) await run(() => api.purge([item.id]), 'Kalıcı olarak silindi', 'Silinemedi');
  }

  async function emptyTrash() {
    const ok = await confirmDanger('Çöp boşaltılsın mı?',
      'Çöpteki tüm öğeler bilgisayarınızdan silinecek. Bu işlem geri alınamaz.', 'Çöpü boşalt');
    if (ok) await run(() => api.purge('trash'), 'Çöp boşaltıldı', 'Çöp boşaltılamadı');
  }

  // ---------- temizlik ve depolama uyarısı ----------

  let previewGeneration = 0;

  async function updatePreview() {
    const mine = ++previewGeneration;
    const summary = $('cleanup-summary');
    const ok = $('cleanup-ok');
    ok.disabled = true;
    summary.textContent = 'Hesaplanıyor…';
    try {
      const { count, bytes } = await api.cleanupPreview(Number($('cleanup-days').value));
      if (mine !== previewGeneration) return;
      summary.textContent = count ? formatCount(count) + ' öğe (' + formatSize(bytes) + ') silinecek.' : 'Silinecek öğe yok.';
      ok.disabled = !count;
    } catch (err) {
      if (mine !== previewGeneration) return;
      summary.textContent = 'Önizleme alınamadı.';
      console.error(err);
    }
  }

  async function cleanNow() {
    if (dialog.open || cleanupDialog.open) return;
    const current = state.storage ? state.storage.retentionDays : 3;
    const choices = [1, 3, 7, 30];
    if (current && !choices.includes(current)) choices.push(current);
    choices.sort((a, b) => a - b);
    const select = $('cleanup-days');
    select.replaceChildren(
      ...choices.map((d) => el('option', { value: String(d), text: d + ' günden eski olanlar' })),
      el('option', { value: '0', text: 'Sabitlenenler dışında her şey' }));
    select.value = String(current || 3);
    updatePreview();
    if (!(await openDialog(cleanupDialog))) return;
    try {
      const { count, bytes } = await api.runCleanup(Number(select.value));
      toast(formatCount(count) + ' öğe silindi (' + formatSize(bytes) + ')');
      state.shortenNote = '';
    } catch (err) {
      fail('Temizlik yapılamadı', err);
    }
    scheduleRefresh();
    if (state.section === 'settings') loadSettings();
  }

  async function setRetention(days) {
    const previous = state.storage ? state.storage.retentionDays : null;
    state.shortenNote = '';
    if (days && previous !== null && (previous === 0 || days < previous)) {
      try {
        const { count, bytes } = await api.cleanupPreview(days);
        state.shortenNote = count
          ? 'Bir sonraki temizlikte en az ' + formatCount(count) + ' öğe (' + formatSize(bytes) + ') kalıcı olarak silinecek. Saklamak istediklerinizi sabitleyin.'
          : 'Şu an silinecek eski öğe yok.';
      } catch (err) { console.error(err); }
    }
    await saveSettings({ retentionDays: days }, state.shortenNote || 'Saklama süresi kaydedildi');
    await refreshStorage();
  }

  async function refreshStorage() {
    try {
      state.storage = await api.storage();
    } catch (err) {
      console.error(err);
      return;
    }
    renderStrip();
  }

  function renderStrip() {
    const strip = $('strip');
    const s = state.storage;
    const show = !!s && s.over && !state.stripDismissed;
    strip.hidden = !show;
    const sig = show ? [s.totalBytes, s.limitBytes, s.retentionDays].join() : '';
    if (strip.dataset.sig === sig) return;
    strip.dataset.sig = sig;
    if (!show) { strip.replaceChildren(); return; }
    strip.replaceChildren(
      icon('warn'),
      el('p', { text: 'Depolama sınırı aşıldı: ' + formatSize(s.totalBytes) + ' / ' + formatSize(s.limitBytes) }),
      ...(s.retentionDays === 1 ? [] : [button('Saklamayı 1 güne düşür', null, () => setRetention(1))]),
      button('Şimdi temizle', null, cleanNow),
      button('Ayarlar', null, openStorageSettings),
      iconButton('Uyarıyı bu oturumda gizle', 'close', () => { state.stripDismissed = true; renderStrip(); }));
  }

  async function openStorageSettings() {
    await setSection('settings');
    const box = $('storage');
    if (box) box.scrollIntoView({ block: 'start' });
  }

  // ---------- kenar çubuğu ----------

  function buildNav() {
    for (const s of SECTIONS) {
      const node = el('button', { type: 'button', class: s.bottom ? 'nav-item nav-bottom' : 'nav-item', onclick: () => setSection(s.key) },
        icon(s.icon), el('span', { text: s.label }), el('span', { class: 'count' }));
      node.dataset.key = s.key;
      nav.append(node);
    }
  }

  async function refreshCounts() {
    try {
      const counts = await api.counts();
      for (const node of nav.children) {
        const value = counts[node.dataset.key];
        if (value === undefined) continue; // Güncelleme ve Ayarlar kendi rozetini gösterir
        node.querySelector('.count').textContent = formatCount(value);
      }
      $('empty-trash').disabled = !counts.trash;
    } catch (err) { fail('Sayılar alınamadı', err); }
  }

  function renderPaused() {
    // Kayıt durdurulduysa unutulmasın: Ayarlar'ın yanında görünür.
    const node = [...nav.children].find((n) => n.dataset.key === 'settings');
    node.querySelector('.count').replaceChildren(...(state.paused ? [el('span', { class: 'pill warn', text: 'Duraklatıldı' })] : []));
  }

  async function refreshPaused() {
    try {
      state.paused = !!(await api.getSettings()).paused;
      renderPaused();
    } catch (err) { fail('Ayarlar okunamadı', err); }
  }

  function setSection(key) {
    state.section = key;
    closeDetail();
    for (const node of nav.children) {
      if (node.dataset.key === key) node.setAttribute('aria-current', 'page');
      else node.removeAttribute('aria-current');
    }
    $('heading').textContent = SECTIONS.find((s) => s.key === key).label;
    $('searchbox').hidden = !isListSection() && key !== 'gallery';
    $('open-gallery').hidden = key !== 'gallery';
    $('empty-trash').hidden = key !== 'trash';
    content.replaceChildren();
    cards.clear();
    state.items = [];
    state.total = 0;
    scroller.scrollTop = 0;
    return loadView();
  }

  function isListSection() {
    return !['gallery', 'settings', 'update'].includes(state.section);
  }

  function loadView() {
    if (state.section === 'gallery') return loadGallery();
    if (state.section === 'settings') return loadSettings();
    if (state.section === 'update') return loadUpdate();
    return loadItems(false);
  }

  // ---------- liste ----------

  function listOptions(limit, offset) {
    const opts = { limit, offset, trash: state.section === 'trash' };
    if (TYPE_NAMES[state.section]) opts.type = state.section;
    if (state.section === 'pinned') opts.pinned = true;
    if (state.query) opts.query = state.query;
    return opts;
  }

  async function loadItems(keep) {
    const mine = ++generation;
    state.loadingMore = false;
    const limit = keep ? Math.max(PAGE, state.items.length) : PAGE;
    try {
      const result = await api.list(listOptions(limit, 0));
      if (mine !== generation) return;
      state.items = result.items;
      state.total = result.total;
      renderItems();
      if (!keep) scroller.scrollTop = 0;
      maybeLoadMore();
    } catch (err) {
      if (mine === generation) fail('Liste alınamadı', err);
    }
  }

  async function maybeLoadMore() {
    if (!isListSection() || state.loadingMore || state.items.length >= state.total) return;
    if (scroller.scrollHeight - scroller.scrollTop - scroller.clientHeight > 400) return;
    const mine = generation;
    state.loadingMore = true;
    let added = 0;
    try {
      const result = await api.list(listOptions(PAGE, state.items.length));
      if (mine !== generation) return;
      const known = new Set(state.items.map((i) => i.id));
      const fresh = result.items.filter((i) => !known.has(i.id));
      added = fresh.length;
      state.items = state.items.concat(fresh);
      state.total = result.total;
      renderItems();
    } catch (err) {
      if (mine === generation) fail('Devamı yüklenemedi', err);
    }
    if (mine !== generation) return;
    state.loadingMore = false;
    if (added) maybeLoadMore();
  }

  function emptyState() {
    let title = 'Henüz bir şey yok';
    let text = 'Bir metin, görsel veya dosya kopyaladığınızda burada görünür.';
    let iconName = SECTIONS.find((s) => s.key === state.section).icon;
    if (state.query) {
      title = 'Sonuç bulunamadı'; text = 'Farklı bir arama deneyin.'; iconName = 'search';
    } else if (state.section === 'trash') {
      title = 'Çöp boş'; text = 'Çöpe attığınız öğeler burada bekler.';
    } else if (state.section === 'pinned') {
      title = 'Sabitlenen öğe yok'; text = 'Sık kullandıklarınızı sabitleyerek burada toplayın.';
    }
    return el('div', { class: 'empty' }, icon(iconName), el('strong', { text: title }), el('p', { text }));
  }

  function renderItems() {
    const focusedId = document.activeElement && document.activeElement.classList.contains('card')
      ? document.activeElement.dataset.id : null;
    const top = scroller.scrollTop;
    const nodes = [];
    const alive = new Set();
    let label = null, grid = null;

    for (const item of state.items) {
      const day = dayLabel(item.lastUsedAt);
      if (day !== label) {
        label = day;
        grid = el('div', { class: 'grid' });
        nodes.push(el('h2', { class: 'day', text: day }), grid);
      }
      const sig = JSON.stringify(item);
      let entry = cards.get(item.id);
      if (!entry || entry.sig !== sig) {
        entry = { sig, node: buildCard(item) };
        cards.set(item.id, entry);
      }
      entry.node.querySelector('time').textContent = relativeTime(item.lastUsedAt);
      entry.node.classList.toggle('selected', item.id === state.selected);
      alive.add(item.id);
      grid.append(entry.node);
    }
    for (const id of cards.keys()) if (!alive.has(id)) cards.delete(id);

    content.replaceChildren(...(nodes.length ? nodes : [emptyState()]));
    scroller.scrollTop = top;
    updateTabStops();
    if (focusedId && cards.has(focusedId)) cards.get(focusedId).node.focus({ preventScroll: true });
  }

  function updateTabStops() {
    const list = cardNodes();
    const current = list.find((n) => n.dataset.id === state.selected) || list[0];
    for (const node of list) node.tabIndex = node === current ? 0 : -1;
  }

  function placeholder(iconName, text) {
    return el('div', { class: 'placeholder' }, icon(iconName), el('span', { text }));
  }

  function withFallback(media, iconName) {
    media.addEventListener('error', () => {
      const parent = media.parentNode;
      if (parent) parent.replaceChildren(placeholder(iconName, 'Önizleme yok'));
    }, { once: true });
    return media;
  }

  function cardBody(item) {
    if (item.type === 'image' || item.type === 'video') {
      const body = el('div', { class: 'card-body media' });
      if (item.contentMissing) {
        body.append(placeholder(item.type, item.fileName || item.title || TYPE_NAMES[item.type]));
      } else if (item.type === 'image') {
        body.append(withFallback(el('img', { loading: 'lazy', alt: item.title || 'Görsel', src: mediaUrl(item), draggable: false }), 'image'));
      } else {
        const video = withFallback(el('video', { preload: 'metadata', muted: true, tabIndex: -1, 'aria-label': item.title || 'Video' }), 'video');
        video.src = mediaUrl(item);
        body.append(video, el('span', { class: 'play' }, icon('play')));
      }
      return body;
    }
    if (item.type === 'link') {
      const url = item.text || item.title || '';
      return el('div', { class: 'card-body' },
        el('div', { class: 'link-title', text: item.source && item.source.pageTitle && item.title === url ? item.source.pageTitle : item.title || url }),
        el('div', { class: 'host', text: hostOf(url) || url }));
    }
    if (item.type === 'file') {
      return el('div', { class: 'card-body' }, el('div', { class: 'file-box' }, icon('file'),
        el('div', null,
          el('div', { class: 'name', text: item.fileName || item.title || 'Dosya' }),
          el('div', { class: 'muted', text: formatSize(item.size) }))));
    }
    return el('div', { class: 'card-body' }, el('div', { class: 'clamp', text: (item.text || item.title || '').slice(0, 600) }));
  }

  function buildCard(item) {
    const trashed = !!item.deletedAt;
    const actions = el('div', { class: 'actions', ondblclick: (e) => e.stopPropagation() }, ...(trashed
      ? [iconButton('Geri yükle', 'restore', () => restoreItem(item)), iconButton('Kalıcı sil', 'trash', () => purgeItem(item))]
      : [iconButton('Kopyala', 'copy', () => copyItem(item)),
        iconButton(item.pinned ? 'Sabitlemeyi kaldır' : 'Sabitle', 'pin', () => togglePin(item), { 'aria-pressed': String(!!item.pinned) }),
        iconButton('Çöpe at', 'trash', () => trashItem(item))]));
    const card = el('div', {
      class: 'card', role: 'group',
      'aria-label': TYPE_NAMES[item.type] + ': ' + (item.title || item.fileName || '') + (item.pinned ? ' (sabitlenmiş)' : ''),
      onclick: () => select(item.id, true),
      ondblclick: () => { if (!trashed) copyItem(item); }
    },
    cardBody(item),
    item.contentMissing && el('span', { class: 'badge', text: 'Yalnızca konum kaydedildi' }),
    el('div', { class: 'card-foot' },
      icon(item.pinned ? 'pin' : item.type),
      el('span', { class: 'src', text: sourceLabel(item) }),
      el('time', { title: formatDate(item.lastUsedAt) })),
    actions);
    card.dataset.id = item.id;
    card.addEventListener('focus', () => {
      if (state.selected !== item.id) select(item.id, !detail.hidden);
    });
    return card;
  }

  function cardNodes() {
    return Array.from(content.querySelectorAll('.card'));
  }

  // ---------- seçim ve ayrıntı ----------

  function select(id, open) {
    state.selected = id;
    for (const node of cardNodes()) node.classList.toggle('selected', node.dataset.id === id);
    updateTabStops();
    const item = state.items.find((i) => i.id === id);
    if (open && item && (detail.hidden || !state.detailItem || state.detailItem.id !== id)) showDetail(item);
    const entry = cards.get(id);
    if (entry && !entry.node.contains(document.activeElement)) entry.node.focus({ preventScroll: true });
  }

  function closeDetail() {
    detailGeneration += 1;
    state.detailItem = null;
    state.detailSig = '';
    const media = detail.querySelector('video');
    if (media) media.pause();
    detail.hidden = true;
    detail.replaceChildren();
  }

  function metaRow(list, term, value) {
    if (value === undefined || value === null || value === '') return;
    list.append(el('dt', { text: term }), el('dd', null, value));
  }

  const openLink = (url) => api.openUrl(url.trim()).catch((err) => fail('Bağlantı açılamadı', err));

  function urlButton(url, label) {
    if (!url) return null;
    if (!isWebUrl(url)) return url;
    return el('button', { type: 'button', class: 'linkish', title: url, text: label || url, onclick: () => openLink(url) });
  }

  function previewNode(item, mine) {
    const box = el('div', { class: 'preview' });
    if (item.contentMissing) {
      const where = item.originalPath || (item.source && item.source.mediaUrl) || '';
      box.append(el('p', { class: 'note', text: 'Boyut sınırı aşıldığı için içerik kaydedilmedi; yalnızca konum saklandı.' + (where ? ' Konum: ' + where : '') }));
    } else if (item.type === 'image') {
      box.append(withFallback(el('img', { alt: item.title || 'Görsel', src: mediaUrl(item) }), 'image'));
    } else if (item.type === 'video') {
      const video = withFallback(el('video', { controls: true, preload: 'metadata' }), 'video');
      video.src = mediaUrl(item);
      box.append(video);
    } else if (item.type === 'file') {
      box.append(placeholder('file', item.fileName || item.title || 'Dosya'));
    } else {
      const pre = el('pre', { tabIndex: 0, text: item.text || item.title || '' });
      box.append(pre);
      api.readText(item.id).then((full) => {
        if (mine !== detailGeneration || typeof full !== 'string') return;
        pre.textContent = full.slice(0, TEXT_LIMIT);
        if (full.length > TEXT_LIMIT) box.append(el('p', { class: 'muted', text: 'Önizleme kısaltıldı; kopyalandığında tamamı alınır.' }));
      }).catch((err) => {
        if (mine === detailGeneration && !item.deletedAt) fail('Metin okunamadı', err);
      });
    }
    return box;
  }

  function showDetail(item) {
    const media = detail.querySelector('video');
    if (media) media.pause();
    const mine = ++detailGeneration;
    state.detailItem = item;
    state.detailSig = detailSignature(item);
    const source = item.source || {};
    const trashed = !!item.deletedAt;

    const meta = el('dl');
    metaRow(meta, 'Tür', TYPE_NAMES[item.type]);
    metaRow(meta, 'Boyut', formatSize(item.size));
    metaRow(meta, 'Ölçüler', item.width && item.height ? item.width + ' × ' + item.height : '');
    metaRow(meta, 'Dosya adı', item.fileName);
    metaRow(meta, 'Konum', item.originalPath);
    metaRow(meta, 'Oluşturma', formatDate(item.createdAt));
    metaRow(meta, 'Son kullanım', formatDate(item.lastUsedAt));
    metaRow(meta, 'Çöpe atılma', trashed ? formatDate(item.deletedAt) : '');
    metaRow(meta, 'Uygulama', source.app);
    metaRow(meta, 'Sayfa', urlButton(source.url, source.pageTitle));
    metaRow(meta, 'Medya adresi', urlButton(source.mediaUrl));

    const actions = el('div', { class: 'action-grid' }, ...(trashed
      ? [button('Geri yükle', 'restore', () => restoreItem(item), { class: 'btn primary' }),
        button('Kalıcı sil', 'trash', () => purgeItem(item), { class: 'btn danger' })]
      : [button('Kopyala', 'copy', () => copyItem(item), { class: 'btn primary wide span' }),
        item.type === 'link' && isWebUrl(item.text) && button('Bağlantıyı aç', 'external', () => openLink(item.text), { class: 'btn span' }),
        button('Farklı kaydet', 'save', () => run(() => api.saveAs(item.id), null, 'Kaydedilemedi'), { disabled: !!item.contentMissing }),
        button('Klasörde göster', 'folder', () => run(() => api.reveal(item.id), null, 'Klasör açılamadı'), { disabled: !!item.contentMissing && !item.originalPath }),
        button(item.pinned ? 'Sabiti kaldır' : 'Sabitle', 'pin', () => togglePin(item)),
        button('Çöpe at', 'trash', () => trashItem(item), { class: 'btn danger' })]));

    detail.replaceChildren(
      el('div', { class: 'detail-head' },
        el('h2', { text: item.title || item.fileName || TYPE_NAMES[item.type] }),
        iconButton('Ayrıntıyı kapat', 'close', () => { closeDetail(); focusSelected(); })),
      previewNode(item, mine), actions, meta);
    detail.hidden = false;
    detail.scrollTop = 0;
  }

  // lastUsedAt hariç: kopyalama sonrası oynayan videoyu baştan yüklememek için.
  function detailSignature(item) {
    return JSON.stringify(Object.assign({}, item, { lastUsedAt: 0 }));
  }

  async function refreshDetail() {
    if (!state.detailItem) return;
    const mine = detailGeneration;
    const id = state.detailItem.id;
    try {
      const item = await api.get(id);
      if (mine !== detailGeneration) return;
      if (!item || !!item.deletedAt !== (state.section === 'trash') || (state.section === 'pinned' && !item.pinned)) closeDetail();
      else if (detailSignature(item) !== state.detailSig) showDetail(item);
      else state.detailItem = item;
    } catch (err) {
      if (mine === detailGeneration) closeDetail();
      console.error(err);
    }
  }

  function focusSelected() {
    const list = cardNodes();
    const node = list.find((n) => n.dataset.id === state.selected) || list[0];
    if (node) node.focus();
  }

  // ---------- güncelleme ----------

  // Sürüm notları HTML gelebilir; belgeye hiç eklemeden yalnızca metnini alırız.
  function plainNotes(notes) {
    const doc = new DOMParser().parseFromString(notes || '', 'text/html');
    for (const li of doc.querySelectorAll('li')) li.prepend('• ');
    for (const block of doc.querySelectorAll('li, p, h1, h2, h3')) block.append('\n');
    return doc.body.textContent.replace(/\n\s*\n+/g, '\n').trim();
  }

  const versionLabel = (v) => v + (/^1\.5\./.test(v) ? ' LTS' : ''); // uzun süre desteklenen, kararlı seri

  async function refreshUpdate() {
    try {
      const u = await api.updateState();
      const node = [...nav.children].find((n) => n.dataset.key === 'update');
      const waiting = u.status === 'available' || u.status === 'ready';
      node.querySelector('.count').replaceChildren(...(waiting ? [el('span', { class: 'pill', text: 'Yeni' })] : []));
      if (state.section === 'update') loadUpdate();
    } catch (err) { fail('Güncelleme durumu alınamadı', err); }
  }

  let datesOpen = false; // ekran yenilenince açık kalsın

  async function loadUpdate() {
    const mine = ++generation;
    try {
      const [u, settings] = await Promise.all([api.updateState(), api.getSettings()]);
      await pointerReleased();
      if (mine !== generation) return;
      const texts = {
        unsupported: ['CopyPaste ' + versionLabel(u.current), 'Otomatik güncelleme yalnızca kurulum dosyasıyla kurulan sürümde çalışır.'],
        idle: ['CopyPaste ' + versionLabel(u.current), 'Yeni sürüm olup olmadığını denetleyebilirsiniz.'],
        checking: ['Denetleniyor…', 'Yeni sürüm aranıyor.'],
        none: ['Güncelsiniz' + (u.currentReleasedAt ? ' · ' + stampDate(u.currentReleasedAt) : ''), 'En son sürümü kullanıyorsunuz: CopyPaste ' + versionLabel(u.current)],
        available: ['CopyPaste ' + versionLabel(u.version) + ' hazır', 'Şu anki sürümünüz ' + u.current + '. Geçmişiniz ve ayarlarınız korunur.'],
        downloading: ['CopyPaste ' + versionLabel(u.version) + ' indiriliyor', '%' + u.percent + ' tamamlandı. Uygulamayı kullanmaya devam edebilirsiniz.'],
        ready: ['CopyPaste ' + versionLabel(u.version) + ' kurulmaya hazır', 'Uygulama kapanır, güncellenir ve yeniden açılır.'],
        error: ['Güncelleme yapılamadı', u.error]
      };
      const [title, text] = texts[u.status];
      const act = (name) => () => run(() => api[name](), null, 'İşlem yapılamadı');
      const main = u.status === 'available' ? button('İndir', 'save', act('updateDownload'), { class: 'btn primary', id: 'update-main' })
        : u.status === 'ready' ? button('Yeniden başlat ve kur', 'update', act('updateInstall'), { class: 'btn primary', id: 'update-main' })
        : u.status === 'error' && u.version ? button('Yeniden indir', 'save', act('updateDownload'), { class: 'btn primary', id: 'update-main' })
        : button('Güncellemeleri denetle', 'update', act('updateCheck'), { id: 'update-main', disabled: ['unsupported', 'checking', 'downloading'].includes(u.status) });
      const focusedId = document.activeElement && document.activeElement.id;
      const notes = plainNotes(u.notes);
      const link = (label, url) => el('button', { type: 'button', class: 'linkish', text: label, onclick: () => openLink(url) });

      content.replaceChildren(el('div', { class: 'panel' },
        el('section', { class: 'box' },
          el('div', { class: 'update-head' }, el('span', { class: 'mark' }, icon(u.status === 'none' ? 'check' : u.status === 'error' ? 'warn' : 'update')),
            el('div', { role: 'status' }, el('h2', { text: title }), el('p', { class: 'muted', text }))),
          u.status === 'downloading' && meter(u.percent, 100, 'İndirme ilerlemesi', ''),
          notes && el('h3', { text: 'Bu sürümdeki yenilikler' }),
          notes && el('p', { class: 'notes', text: notes }),
          el('div', { class: 'row' }, main),
          el('details', { class: 'dates', open: datesOpen, ontoggle: (e) => { datesOpen = e.target.open; } },
            el('summary', { class: 'btn', id: 'update-dates' }, 'Sürüm tarihleri', icon('chevron')),
            el('dl', null, ...[
              [u.version && u.version + ' yayınlandı', u.releasedAt],
              [u.current + ' yayınlandı', u.currentReleasedAt],
              ['Bu bilgisayara kuruldu', u.installedAt],
              ['Son denetim', u.checkedAt]
            ].filter(([label, at]) => label && at).flatMap(([label, at]) => [el('dt', { text: label }), el('dd', { text: stampDate(at) })]))),
          field('Yeni sürümleri otomatik denetle', el('input', { type: 'checkbox', class: 'switch', role: 'switch', id: 'set-autoUpdateCheck', checked: !!settings.autoUpdateCheck,
            onchange: (e) => saveSettings({ autoUpdateCheck: e.target.checked }) }), 'GitHub sürüm sayfasına bakılır; kopyaladıklarınız gönderilmez.')),
        el('section', { class: 'box' },
          el('h2', { text: 'Hakkında' }),
          el('p', { text: 'Geliştiren: Selim Talha Çağlar' }),
          el('p', { class: 'muted', text: 'Bu uygulama, Anthropic\'in yapay zekâ asistanı Claude\'un desteğiyle geliştirildi.' }),
          el('div', { class: 'row' }, link('Tanıtım sayfası', 'https://selmtalha.github.io/copypaste/'), link('GitHub', 'https://github.com/SelmTalha/CopyPaste')))));
      if (focusedId && $(focusedId)) $(focusedId).focus({ preventScroll: true });
    } catch (err) {
      if (mine === generation) fail('Güncelleme durumu alınamadı', err);
    }
  }

  // ---------- Site Galerisi ----------

  const MONTH = new Intl.DateTimeFormat('tr-TR', { month: 'long', year: 'numeric' });

  async function loadGallery() {
    const mine = ++generation;
    try {
      const pages = await api.pages({ query: state.query });
      await pointerReleased();
      if (mine !== generation) return;
      const top = scroller.scrollTop;
      const focused = document.activeElement && document.activeElement.dataset.page;
      const nodes = [];
      let label = null, grid = null;
      for (const page of pages) {
        const month = MONTH.format(page.savedAt);
        if (month !== label) {
          label = month;
          grid = el('div', { class: 'grid pages' });
          nodes.push(el('h2', { class: 'day', text: month }), grid);
        }
        grid.append(pageCard(page));
      }
      const [title, text, iconName] = state.query ? ['Sonuç bulunamadı', 'Farklı bir arama deneyin.', 'search']
        : ['Henüz kayıtlı sayfa yok', 'Chrome\'da sayfaya sağ tıklayıp "Sayfayı Site Galerisi\'ne kaydet" deyin. Kaydettiğiniz sayfa, site kapansa da burada kalır.', 'gallery'];
      content.replaceChildren(...(nodes.length ? nodes : [el('div', { class: 'empty' }, icon(iconName), el('strong', { text: title }), el('p', { text }))]));
      scroller.scrollTop = top;
      if (focused) [...content.querySelectorAll('.page')].find((n) => n.dataset.page === focused)?.focus({ preventScroll: true });
    } catch (err) {
      if (mine === generation) fail('Site Galerisi açılamadı', err);
    }
  }

  function pageCard(page) {
    const node = el('button', { type: 'button', class: 'card page', title: page.title, onclick: () => viewPage(page) },
      el('span', { class: 'card-body media' }, page.preview
        ? el('img', { src: page.mockUrl || 'clip://preview/' + page.id, alt: '', loading: 'lazy' })
        : el('span', { class: 'placeholder' }, icon('gallery'), 'Önizleme yok')),
      el('span', { class: 'page-title', text: page.title }),
      el('span', { class: 'card-foot' }, el('span', { class: 'src', text: hostOf(page.url) }), el('time', { text: stampDate(page.savedAt) })));
    node.dataset.page = page.id;
    return node;
  }

  function viewPage(page) {
    $('viewer-title').textContent = page.title;
    $('viewer-info').textContent = hostOf(page.url) + ' · ' + stampDate(page.savedAt) + ' · ' + formatSize(page.size);
    $('viewer-page').src = page.mockPage || 'clip://page/' + page.id;
    $('viewer-actions').replaceChildren(
      button('Tarayıcıda aç', 'external', () => run(() => api.openPage(page.id), null, 'Sayfa açılamadı'), { class: 'btn primary', title: 'Kayıtlı .html dosyasını açar; site silinmiş olsa da çalışır' }),
      button('Klasöre git', 'folder', () => run(() => api.revealPage(page.id), null, 'Klasör açılamadı')),
      button('Asıl siteye git', 'link', () => openLink(page.url)),
      button('Sil', 'trash', async () => {
        const ok = await confirmDanger('Bu sayfa silinsin mi?', '"' + page.title + '" Site Galerisi\'nden kaldırılıp Geri Dönüşüm Kutusu\'na taşınacak.', 'Sil');
        if (ok && await run(() => api.removePage(page.id), 'Sayfa silindi', 'Silinemedi')) viewer.close();
      }, { class: 'btn danger' }),
      iconButton('Kapat', 'close', () => viewer.close()));
    viewer.showModal();
  }

  // ---------- ayarlar ----------

  const MODIFIER_LABELS = { CommandOrControl: 'Ctrl', Control: 'Ctrl', Super: 'Win' };
  const CODE_KEYS = {
    Space: 'Space', Tab: 'Tab', Enter: 'Enter', Insert: 'Insert', Delete: 'Delete', Backspace: 'Backspace',
    Home: 'Home', End: 'End', PageUp: 'PageUp', PageDown: 'PageDown',
    ArrowUp: 'Up', ArrowDown: 'Down', ArrowLeft: 'Left', ArrowRight: 'Right',
    Minus: '-', Equal: '=', BracketLeft: '[', BracketRight: ']', Backslash: '\\',
    Semicolon: ';', Quote: "'", Comma: ',', Period: '.', Slash: '/', Backquote: '`'
  };

  function shortcutLabel(accelerator) {
    return String(accelerator || '').split('+').map((p) => MODIFIER_LABELS[p] || p).join(' + ') || 'Yok';
  }

  function keyName(e) {
    if (/^[a-z]$/i.test(e.key)) return e.key.toUpperCase();
    const match = /^(?:Key([A-Z])|Digit([0-9])|(F[0-9]{1,2}))$/.exec(e.code);
    if (match) return match[1] || match[2] || match[3];
    if (/^Numpad[0-9]$/.test(e.code)) return 'num' + e.code.slice(6);
    return CODE_KEYS[e.code] || null;
  }

  function shortcutRecorder(current) {
    let recording = false;
    const node = el('button', { type: 'button', class: 'btn', id: 'set-shortcut', text: shortcutLabel(current), 'aria-label': 'Genel kısayol: ' + shortcutLabel(current) + '. Değiştirmek için basın.' });
    const stop = () => {
      recording = false;
      delete node.dataset.recording;
      node.classList.remove('primary');
      node.textContent = shortcutLabel(current);
    };
    node.addEventListener('click', () => {
      recording = true;
      node.dataset.recording = '1';
      node.classList.add('primary');
      node.textContent = 'Tuşlara basın… (Esc: vazgeç)';
    });
    node.addEventListener('blur', stop);
    node.addEventListener('keydown', (e) => {
      if (!recording) return;
      if (e.key === 'Tab' && !e.ctrlKey && !e.altKey) return;
      e.preventDefault();
      e.stopPropagation();
      if (e.key === 'Escape') { stop(); return; }
      const key = keyName(e);
      if (!key) return;
      if (!e.ctrlKey && !e.altKey && !e.metaKey && !/^F\d+$/.test(key)) {
        node.textContent = 'Ctrl, Alt veya Win ekleyin';
        return;
      }
      const accelerator = [e.ctrlKey && 'CommandOrControl', e.altKey && 'Alt', e.shiftKey && 'Shift', e.metaKey && 'Super', key].filter(Boolean).join('+');
      stop();
      saveSettings({ shortcut: accelerator }, 'Kısayol kaydedildi');
    });
    // Boşluk tuşunun bırakılması düğmeye yeniden "tıklamasın".
    node.addEventListener('keyup', (e) => e.preventDefault());
    return node;
  }

  async function saveSettings(patch, message) {
    try {
      await api.setSettings(patch);
      toast(message || 'Ayar kaydedildi');
    } catch (err) {
      fail('Ayar kaydedilemedi', err);
    }
    await refreshPaused();
    if (state.section === 'settings') await loadSettings();
  }

  // Fare basılıyken yeniden çizmek tıklamayı yutar; bırakılmasını bekle.
  let pointerDown = false;
  document.addEventListener('pointerdown', () => { pointerDown = true; }, true);
  for (const type of ['pointerup', 'pointercancel']) document.addEventListener(type, () => { pointerDown = false; }, true);
  function pointerReleased() {
    return new Promise((resolve) => {
      if (!pointerDown) resolve();
      else document.addEventListener('pointerup', () => setTimeout(resolve, 0), { once: true });
    });
  }

  function field(label, control, hint) {
    return el('label', { class: 'field' }, el('span', null, label, hint && el('small', { text: hint })), control);
  }

  // Yazarken kaydetmez: odak çıkınca ya da Enter'a basınca kaydeder.
  function commitInput(props, onCommit) {
    const input = el('input', props);
    let last = input.value;
    const commit = () => {
      if (input.value === last) return;
      last = input.value;
      onCommit(input);
    };
    input.addEventListener('blur', commit);
    input.addEventListener('keydown', (e) => { if (e.key === 'Enter') commit(); });
    return input;
  }

  function meter(value, max, label, extraClass) {
    const ratio = max > 0 ? Math.min(1, value / max) : 0;
    const fill = el('i');
    fill.style.width = (ratio * 100).toFixed(1) + '%';
    return el('div', label
      ? { class: 'meter ' + extraClass, role: 'meter', 'aria-label': label, 'aria-valuemin': '0', 'aria-valuemax': '100', 'aria-valuenow': String(Math.round(ratio * 100)) }
      : { class: 'meter ' + extraClass, 'aria-hidden': 'true' }, fill);
  }

  function breakdown(s) {
    const empty = { items: 0, bytes: 0 };
    const rows = Object.entries(TYPE_NAMES).map(([key, name]) => [name, (s.byType && s.byType[key]) || empty]);
    rows.push(['Çöp', s.trash || empty]);
    const row = (name, count, bytes) => el('tr', null,
      el('th', { scope: 'row', text: name }),
      el('td', { class: 'num', text: count }),
      el('td', { class: 'num', text: formatSize(bytes) }),
      el('td', { class: 'bar' }, meter(bytes, s.totalBytes, '', 'small')));
    return el('table', { 'aria-label': 'Türlere göre depolama' },
      el('thead', null, el('tr', null,
        el('th', { scope: 'col', text: 'Tür' }),
        el('th', { scope: 'col', class: 'num', text: 'Öğe' }),
        el('th', { scope: 'col', class: 'num', text: 'Boyut' }),
        el('th', { scope: 'col', text: 'Toplamdaki pay' }))),
      el('tbody', null,
        ...rows.map(([name, g]) => row(name, formatCount(g.items), g.bytes))));
  }

  function retentionControl(days) {
    const custom = !RETENTION.some(([d]) => d === days);
    const radio = (value, checked, label, onSelect) => el('label', { class: 'choice' },
      el('input', { type: 'radio', name: 'retention', id: 'ret-' + value, checked, onchange: onSelect }), label);
    const number = commitInput({ type: 'number', min: 1, max: 365, step: 1, id: 'ret-days', value: custom ? String(days) : '', placeholder: 'gün', 'aria-label': 'Özel saklama süresi (gün)' },
      (input) => {
        const value = Number(input.value);
        if (Number.isInteger(value) && value >= 1 && value <= 365) setRetention(value);
        else toast('1 ile 365 arasında tam gün sayısı girin', true);
      });
    const extra = el('span', { class: 'custom-days' }, number, ' gün');
    extra.hidden = !custom;
    return el('fieldset', { class: 'choices' },
      el('legend', { text: 'Öğeler ne kadar saklansın?' }),
      ...RETENTION.map(([d, label]) => radio(d, d === days, label, () => setRetention(d))),
      radio('custom', custom, 'Özel', () => { extra.hidden = false; number.focus(); }),
      extra);
  }

  function storageBox(settings, s) {
    const percent = s.limitBytes ? Math.round(s.totalBytes / s.limitBytes * 100) : 0;
    const time = commitInput({ type: 'time', id: 'set-cleanupTime', value: settings.cleanupTime || '03:00', required: true }, (input) => {
      if (/^\d\d:\d\d/.test(input.value)) saveSettings({ cleanupTime: input.value.slice(0, 5) }, 'Temizlik saati kaydedildi').then(refreshStorage);
      else toast('Geçerli bir saat girin', true);
    });
    const currentGb = Math.round(settings.storageWarnMB / 1024 * 100) / 100;
    const limit = commitInput({ type: 'number', min: 0.1, max: 976, step: 'any', id: 'set-storageWarn', value: String(currentGb) }, (input) => {
      const mb = Math.round(Number(input.value) * 1024);
      if (mb >= 100 && mb <= 1000000) {
        state.stripDismissed = false;
        saveSettings({ storageWarnMB: mb }, 'Uyarı sınırı kaydedildi').then(refreshStorage);
      } else toast('0,1 ile 976 GB arasında bir değer girin', true);
    });
    const when = (label, value) => el('div', null, el('span', { text: label }), el('b', { text: value }));
    const pinned = s.pinned || { items: 0, bytes: 0 };

    return el('section', { class: 'box', id: 'storage', 'aria-labelledby': 'storage-title' },
      el('h2', { id: 'storage-title', text: 'Depolama ve temizlik' }),
      el('div', { class: 'usage-head' },
        el('b', { text: formatSize(s.totalBytes) }),
        el('span', { class: 'muted', text: '/ ' + formatSize(s.limitBytes) + ' uyarı sınırı (%' + percent + ')' }),
        s.over && el('span', { class: 'over-label' }, icon('warn'), 'Sınır aşıldı')),
      meter(s.totalBytes, s.limitBytes, 'Depolama kullanımı', s.over ? 'over' : ''),
      breakdown(s),
      el('p', { class: 'muted', text: 'Sabitlenen ' + formatCount(pinned.items) + ' öğe (' + formatSize(pinned.bytes) + ') temizlikten etkilenmez.' }),
      s.gallery && s.gallery.items > 0 && el('p', { class: 'muted', text: 'Site Galerisi: ' + formatCount(s.gallery.items) + ' sayfa (' + formatSize(s.gallery.bytes) + '). Sınıra sayılmaz, otomatik temizlik ona dokunmaz.' }),
      el('h3', { text: 'Otomatik temizlik' }),
      retentionControl(settings.retentionDays),
      state.shortenNote && el('p', { class: 'note', role: 'status', text: state.shortenNote }),
      field('Günlük temizlik saati', time),
      el('div', { class: 'schedule' },
        when('Sonraki temizlik', s.nextCleanupAt ? plainTime(s.nextCleanupAt) : 'Yok (süresiz saklama)'),
        when('Son temizlik', s.lastCleanupAt ? plainTime(s.lastCleanupAt) : 'Henüz yapılmadı')),
      el('p', { class: 'muted', text: 'Bilgisayar o saatte kapalıysa temizlik açılışta yapılır.' }),
      field('Depolama uyarı sınırı (GB)', limit),
      el('div', { class: 'row end' }, button('Şimdi temizle', 'trash', cleanNow, { class: 'btn danger', id: 'clean-now' })));
  }

  async function saveExtension() {
    try {
      const dir = await api.saveExtension();
      if (!dir) return;
      toast('Eklenti kaydedildi: ' + dir);
      if (state.section === 'settings') loadSettings();
    } catch (err) { fail('Eklenti kaydedilemedi', err); }
  }

  async function loadSettings() {
    const mine = ++generation;
    try {
      const [settings, storage] = await Promise.all([api.getSettings(), api.storage()]);
      await pointerReleased();
      if (mine !== generation) return;
      state.storage = storage;
      renderStrip();
      const top = scroller.scrollTop;
      applyTheme(settings.theme, settings.corners);
      const checkbox = (key) => el('input', { type: 'checkbox', class: 'switch', role: 'switch', checked: !!settings[key], id: 'set-' + key,
        onchange: (e) => saveSettings({ [key]: e.target.checked }) });
      const size = commitInput({ type: 'number', min: 1, max: 1000, step: 1, value: String(settings.maxItemMB), id: 'set-maxItemMB' }, (input) => {
        const value = Math.round(Number(input.value));
        if (value >= 1 && value <= 1000) saveSettings({ maxItemMB: value });
        else { input.value = settings.maxItemMB; toast('1 ile 1000 MB arasında bir değer girin', true); }
      });
      const warnings = (settings.warnings || []).map((w) => el('p', { class: 'note', text: typeof w === 'string' ? w : w.message || String(w) }));
      const extensions = settings.connectedExtensions || [];
      const focusedId = document.activeElement && document.activeElement.id;

      content.replaceChildren(el('div', { class: 'panel' },
        ...warnings,
        el('section', { class: 'box' },
          el('h2', { text: 'Görünüm' }),
          el('fieldset', { class: 'themes' },
            el('legend', { text: 'Tema' }),
            ...THEMES.map(([key, name]) => el('label', { class: 'theme' },
              el('input', { type: 'radio', name: 'theme', id: 'theme-' + key, checked: (settings.theme || 'system') === key,
                onchange: () => { applyTheme(key, settings.corners); saveSettings({ theme: key }, 'Tema: ' + name); } }),
              el('span', { class: 'swatch swatch-' + key }, el('i')), name))),
          el('fieldset', { class: 'themes corners' },
            el('legend', { text: 'Kart köşeleri' }),
            ...CORNERS.map(([key, name]) => el('label', { class: 'theme' },
              el('input', { type: 'radio', name: 'corners', id: 'corners-' + key, checked: (settings.corners || 'theme') === key,
                onchange: () => { applyTheme(settings.theme, key); saveSettings({ corners: key }, 'Kart köşeleri: ' + name); } }),
              el('span', { class: 'shape shape-' + (key === 'theme' ? themeCorners(settings.theme) : key) }, el('i'), el('i')), name)))),
        el('section', { class: 'box' },
          el('h2', { text: 'Genel' }),
          field('Kaydı duraklat', checkbox('paused')),
          field('Windows ile birlikte başlat', checkbox('launchAtLogin')),
          field('Donanım hızlandırma', checkbox('hardwareAcceleration'), 'Yeniden başlatınca geçerli olur. Kaydırırken görüntü bozuluyorsa kapalı tutun.'),
          el('div', { class: 'field' }, el('span', { text: 'Pencereyi açma kısayolu' }), shortcutRecorder(settings.shortcut)),
          field('Öğe boyut sınırı (MB)', size)),
        storageBox(settings, storage),
        el('section', { class: 'box' },
          el('h2', { text: 'Bağlı eklentiler' }),
          ...(extensions.length ? extensions.map((x) => el('div', { class: 'field' },
            el('div', null,
              el('div', { class: 'name', text: x.origin }),
              el('div', { class: 'muted', text: 'Bağlanma: ' + formatDate(x.createdAt) })),
            button('Erişimi kaldır', null, async () => {
              await run(() => api.revokeExtension(x.origin), 'Eklenti erişimi kaldırıldı', 'Erişim kaldırılamadı');
              if (state.section === 'settings') loadSettings();
            }, { class: 'btn danger' })))
            : [el('p', { class: 'muted', text: 'Bağlı eklenti yok.' })]),
          el('h3', { text: 'Eklentiyi kur' }),
          el('ol', { class: 'guide' },
            el('li', { text: 'Eklentiyi indir\'e basın ve kaydedilecek yeri seçin. Orada CopyPaste-Eklentisi klasörü oluşur.' }),
            el('li', { text: 'Chrome\'da chrome://extensions adresini açın ve sağ üstten Geliştirici modu\'nu açın.' }),
            el('li', { text: 'Paketlenmemiş öğe yükle\'ye basın ve CopyPaste-Eklentisi klasörünü seçin.' }),
            el('li', { text: 'Eklenti simgesinden Bağlan\'a basın. Klasörü silmeyin; Chrome eklentiyi oradan çalıştırır.' })),
          settings.extensionCopy && el('p', { class: 'muted', text: 'İndirildiği yer: ' + settings.extensionCopy }),
          el('div', { class: 'row' },
            button(settings.extensionCopy ? 'Yeniden indir' : 'Eklentiyi indir', 'save', saveExtension, { class: 'btn primary', id: 'extension-save' }),
            button('Klasörü aç', 'folder', () => run(() => api.openExtensionFolder(), 'Klasör açıldı', 'Klasör açılamadı')),
            button('Yolu kopyala', 'copy', () => run(() => api.copyExtensionPath(), 'Eklenti yolu kopyalandı', 'Yol kopyalanamadı'))))));
      scroller.scrollTop = top;
      if (focusedId && $(focusedId)) $(focusedId).focus({ preventScroll: true });
    } catch (err) {
      if (mine === generation) fail('Ayarlar alınamadı', err);
    }
  }

  // Kullanıcı bir alana yazarken ayarları altından yeniden çizme.
  function editingSettings() {
    const active = document.activeElement;
    return !!active && content.contains(active) &&
      (active.matches('input[type="number"], input[type="time"]') || !!active.dataset.recording);
  }

  // ---------- yenileme ----------

  let refreshTimer = 0;
  function scheduleRefresh(change) {
    if (change && change.reason === 'update') { refreshUpdate(); return; }
    clearTimeout(refreshTimer);
    refreshTimer = setTimeout(() => {
      refreshCounts();
      refreshPaused();
      refreshStorage();
      if (isListSection()) {
        loadItems(true);
        refreshDetail();
      } else if (state.section === 'gallery') {
        loadGallery();
      } else if (state.section === 'update') {
        loadUpdate();
      } else if (!editingSettings()) {
        loadSettings();
      }
    }, 120);
  }

  // ---------- klavye ve olaylar ----------

  function moveSelection(key) {
    const list = cardNodes();
    if (!list.length) return;
    const index = list.findIndex((n) => n.dataset.id === state.selected);
    let next = list[0];
    if (index >= 0) {
      if (key === 'ArrowLeft') next = list[Math.max(0, index - 1)];
      else if (key === 'ArrowRight') next = list[Math.min(list.length - 1, index + 1)];
      else {
        const from = list[index].getBoundingClientRect();
        const down = key === 'ArrowDown';
        const beyond = list.map((node) => ({ node, rect: node.getBoundingClientRect() }))
          .filter(({ rect }) => down ? rect.top > from.top + 4 : rect.top < from.top - 4);
        if (beyond.length) {
          const rowTop = (down ? Math.min : Math.max)(...beyond.map((b) => b.rect.top));
          next = beyond.filter((b) => Math.abs(b.rect.top - rowTop) < 4)
            .sort((a, b) => Math.abs(a.rect.left - from.left) - Math.abs(b.rect.left - from.left))[0].node;
        } else next = list[index];
      }
    }
    select(next.dataset.id, !detail.hidden);
    next.focus({ preventScroll: true });
    next.scrollIntoView({ block: 'nearest' });
    maybeLoadMore();
  }

  function onEscape() {
    if (!detail.hidden) { closeDetail(); focusSelected(); }
    else if (search.value) { search.value = ''; applySearch(); search.focus(); }
    else api.hideWindow();
  }

  document.addEventListener('keydown', (e) => {
    if (dialog.open || cleanupDialog.open || viewer.open || e.defaultPrevented || e.isComposing) return;
    const target = e.target;
    const typing = target.matches('input:not([type="checkbox"]):not([type="radio"]), textarea');

    if (((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'f') || (e.key === '/' && !typing)) {
      e.preventDefault();
      if ($('searchbox').hidden) setSection('all');
      search.focus();
      search.select();
      return;
    }
    if (e.key === 'Escape') { e.preventDefault(); onEscape(); return; }
    if (!isListSection() || e.ctrlKey || e.altKey || e.metaKey) return;

    if (target === search) {
      if (e.key === 'ArrowDown') { e.preventDefault(); focusSelected(); }
      else if (e.key === 'Enter') {
        e.preventDefault();
        const apply = search.value.trim() === state.query ? Promise.resolve() : applySearch();
        apply.then(() => {
          const item = state.items.find((i) => i.id === state.selected) || state.items[0];
          if (item && !item.deletedAt) copyAndHide(item);
        });
      }
      return;
    }

    const onCard = target.classList.contains('card');
    if (!onCard && target !== document.body) return;
    if (e.key.startsWith('Arrow')) { e.preventDefault(); moveSelection(e.key); return; }

    const item = state.items.find((i) => i.id === (onCard ? target.dataset.id : state.selected));
    if (!item) return;
    if (e.key === 'Enter') {
      e.preventDefault();
      if (item.deletedAt) select(item.id, true);
      else if (!e.repeat) copyAndHide(item);
    } else if (e.key === ' ') {
      e.preventDefault();
      select(item.id, true);
    } else if (e.key === 'Delete' && !e.repeat) {
      e.preventDefault();
      if (item.deletedAt) { purgeItem(item); return; }
      const list = cardNodes();
      const index = list.findIndex((n) => n.dataset.id === item.id);
      const neighbour = list[index + 1] || list[index - 1];
      trashItem(item).then((ok) => {
        if (!ok || !neighbour) return;
        closeDetail();
        state.selected = neighbour.dataset.id;
        setTimeout(focusSelected, 250);
      });
    }
  });

  let searchTimer = 0;
  function applySearch() {
    clearTimeout(searchTimer);
    state.query = search.value.trim();
    state.selected = null;
    closeDetail();
    return loadView();
  }
  search.addEventListener('input', () => {
    clearTimeout(searchTimer);
    searchTimer = setTimeout(applySearch, 200);
  });

  scroller.addEventListener('scroll', maybeLoadMore, { passive: true });
  window.addEventListener('resize', maybeLoadMore);
  $('empty-trash').addEventListener('click', emptyTrash);
  $('open-gallery').addEventListener('click', () => run(() => api.openGalleryFolder(), null, 'Klasör açılamadı'));
  viewer.addEventListener('close', () => { $('viewer-page').src = 'about:blank'; });
  $('cleanup-days').addEventListener('change', updatePreview);

  // Göreli zamanlar güncel kalsın.
  setInterval(() => {
    for (const item of state.items) {
      const entry = cards.get(item.id);
      if (entry) entry.node.querySelector('time').textContent = relativeTime(item.lastUsedAt);
    }
  }, 60000);
  setInterval(refreshStorage, 600000);

  buildNav();
  renderPaused();
  setSection('all');
  refreshCounts();
  refreshPaused();
  refreshStorage();
  refreshUpdate();
  api.onChange(scheduleRefresh);
  if (api.onNavigate) api.onNavigate((section) => { if (section === 'settings') openStorageSettings(); else if (section === 'update') setSection('update'); });
}());
