// Klasik içerik betiği: copy/cut olaylarını izler. Sayfanın ana dünyasına hiçbir şey enjekte edilmez;
// bu yüzden navigator.clipboard.writeText kullanan "kopyala" düğmeleri burada görülemez (masaüstü uygulaması yakalar,
// eklenti penceresi de uygulamanın geçmişini gösterdiği için orada görünür).
// document.execCommand('copy') olayları tarayıcıda güvenilir (isTrusted) sayılır ve yakalanır.
(() => {
  const MAX_TEXT = 5 * 1024 * 1024;
  const MAX_HTML = 500 * 1024;

  function isSensitiveField(el) {
    if (!el || !el.tagName) return false;
    if (el.tagName === 'INPUT' && String(el.type).toLowerCase() === 'password') return true;
    const tokens = String(el.getAttribute?.('autocomplete') || '').toLowerCase().split(/\s+/);
    return tokens.some((t) => t.startsWith('cc-') || t === 'one-time-code' || t === 'current-password' || t === 'new-password');
  }

  function focused() {
    let el = document.activeElement;
    while (el?.shadowRoot?.activeElement) el = el.shadowRoot.activeElement;
    return el;
  }

  function selectionHtml(sel) {
    if (!sel.rangeCount) return '';
    const box = document.implementation.createHTMLDocument('').createElement('div');
    for (let i = 0; i < sel.rangeCount; i++) box.appendChild(sel.getRangeAt(i).cloneContents());
    box.querySelectorAll('script, style, input, textarea, select').forEach((n) => n.remove());
    return box.firstElementChild ? box.innerHTML : '';
  }

  function selected() {
    const el = focused();
    if ((el?.tagName === 'INPUT' || el?.tagName === 'TEXTAREA') && el.selectionStart != null && el.selectionEnd > el.selectionStart) {
      return { text: el.value.slice(el.selectionStart, el.selectionEnd), html: '' };
    }
    const sel = window.getSelection();
    if (!sel) return { text: '', html: '' };
    return { text: sel.toString(), html: selectionHtml(sel) };
  }

  function send({ text, html }) {
    if (!text || !text.trim()) return;
    try {
      chrome.runtime.sendMessage({
        kind: 'capture',
        data: {
          text: text.slice(0, MAX_TEXT),
          html: html && html.length <= MAX_HTML ? html : '',
          url: location.href,
          title: document.title,
        },
      })?.catch(() => {});
    } catch { /* eklenti yeniden yüklendi: bağlam geçersiz */ }
  }

  function onCopy(event) {
    if (!event.isTrusted) return;
    if (isSensitiveField(event.composedPath?.()[0]) || isSensitiveField(focused())) return;
    const before = selected(); // "cut" sonrası seçim kaybolur
    let done = false;
    // Sayfanın işleyicileri çalıştıktan sonra oku; clipboardData yalnızca olay sırasında okunabilir.
    const late = () => {
      if (done) return;
      done = true;
      if (event.defaultPrevented) {
        const d = event.clipboardData;
        send({ text: d?.getData('text/plain'), html: d?.getData('text/html') });
      } else {
        const now = selected();
        send(now.text ? now : before);
      }
    };
    window.addEventListener(event.type, late, { once: true });
    setTimeout(() => { // sayfa yayılımı durdurduysa
      window.removeEventListener(event.type, late);
      if (!done && !event.defaultPrevented) send(before);
      done = true;
    }, 0);
  }

  window.addEventListener('copy', onCopy, true);
  window.addEventListener('cut', onCopy, true);
  globalThis.__copypaste = { isSensitiveField, onCopy };
})();
