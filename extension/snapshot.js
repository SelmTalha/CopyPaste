// Sayfanın o anki halini betiksiz HTML'e çevirir (her çerçevede çalışır, sonucu son ifadedir).
// Kaynaklar HTML'e \0<sıra>\0 yer tutucusuyla girer; page.js onları indirip yerine koyar.
(() => {
  const VOID = new Set(['area', 'br', 'col', 'embed', 'hr', 'img', 'input', 'link', 'meta', 'source', 'track', 'wbr']);
  const SKIP = new Set(['script', 'noscript', 'template', 'base', 'object', 'embed', 'applet', 'source', 'track', 'portal']);
  const LAZY = ['data-src', 'data-lazy-src', 'data-original'];
  const escText = (s) => s.replace(/\0/g, '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/\u00a0/g, '&nbsp;');
  const escAttr = (s) => escText(s).replace(/"/g, '&quot;');
  const rootOf = (el) => { try { return globalThis.chrome?.dom?.openOrClosedShadowRoot(el) ?? el.shadowRoot; } catch { return el.shadowRoot; } };

  function snapshot(doc) {
    const res = [];
    const base = doc.baseURI;
    const here = doc.URL.split('#')[0];
    const put = (r) => `\0${res.push(r) - 1}\0`;
    const abs = (u) => { try { return new URL(u, base).href; } catch { return ''; } };
    const rules = (sheet) => { try { return [...sheet.cssRules].map((r) => r.cssText).join('\n'); } catch { return ''; } };
    const styleTag = (r, media) => `<style${media ? ` media="${escAttr(media)}"` : ''}>${put(r)}</style>`;

    function styleText(el) {
      const text = el.textContent;
      try { // betikle eklenen kurallar metinde görünmez
        const plain = new CSSStyleSheet();
        plain.replaceSync(text);
        const imports = [...el.sheet.cssRules].filter((r) => r.type === 3).length;
        if (el.sheet.cssRules.length - imports !== plain.cssRules.length) return rules(el.sheet);
      } catch { /* metin yeterli */ }
      return text;
    }

    function attrs(el, tag, extra = {}) {
      let out = '';
      for (const { name, value } of el.attributes) {
        if (tag === 'a' && (name === 'target' || name === 'rel')) continue;
        if (name in extra || /^on|[\s"'<>/=\0]/i.test(name)) continue;
        if (['srcset', 'sizes', 'loading', 'integrity', 'nonce', 'crossorigin', 'ping', 'srcdoc', 'background', 'action', 'formaction', 'autofocus'].includes(name)) continue;
        if (name === 'style') out += value.includes('url(') ? ` style="${put({ kind: 'attr', text: value, base })}"` : ` style="${escAttr(value)}"`;
        else if (name === 'value' && tag === 'input' && /^(password|hidden)$/i.test(el.type)) continue; // parola ve gizli anahtarlar saklanmaz
        else if (/^(xlink:)?href$/.test(name) && tag !== 'link') out += href(el, tag, name, value);
        else if (name === 'src' || name === 'poster' || name === 'data') { if (name === 'poster') out += ` poster="${put({ kind: 'img', url: abs(value) })}"`; }
        else out += ` ${name}="${escAttr(value)}"`;
      }
      for (const [name, value] of Object.entries(extra)) if (value !== null) out += ` ${name}="${value}"`;
      return out;
    }

    function href(el, tag, name, value) {
      if (value.startsWith('#')) return ` ${name}="${escAttr(value)}"`;
      const url = abs(value);
      if (/^(fe)?image$/i.test(tag)) return ` ${name}="${put({ kind: 'img', url })}"`;
      if (!/^(https?|mailto|tel):/i.test(url)) return '';
      if (url.startsWith(`${here}#`)) return ` ${name}="${escAttr(url.slice(here.length))}"`;
      return ` ${name}="${escAttr(url)}"${tag === 'a' ? ' target="_blank" rel="noreferrer"' : ''}`; // arşivdeki sayfa yerinde kalsın
    }

    function image(el, tag) {
      let url = el.currentSrc || el.src;
      if (!url || url.startsWith('data:') || !el.naturalWidth) {
        const lazy = LAZY.map((n) => el.getAttribute(n)).find(Boolean);
        if (lazy) url = abs(lazy);
      }
      return `<img${attrs(el, tag, { src: url ? put({ kind: 'img', url }) : null })}>`;
    }

    function link(el) {
      const rel = el.rel.toLowerCase();
      if (/\bstylesheet\b/.test(rel)) {
        return el.sheet && !el.disabled && !/\balternate\b/.test(rel) ? styleTag({ kind: 'css', url: el.href, text: rules(el.sheet) }, el.media) : '';
      }
      return /\bicon\b/.test(rel) && el.href ? `<link rel="icon" href="${put({ kind: 'img', url: el.href })}">` : '';
    }

    function frame(el, tag) {
      const { width, height } = el.getBoundingClientRect();
      if (width < 2 || height < 2) return '';
      let inner = null;
      try { inner = el.contentDocument; } catch { /* başka site */ }
      const r = inner?.documentElement ? { kind: 'frame', doc: snapshot(inner) } : { kind: 'frame', url: el.src };
      return `<iframe${attrs(el, tag, { sandbox: 'allow-popups', srcdoc: put(r) })}></iframe>`;
    }

    function canvas(el) {
      try { return `<img${attrs(el, 'img', { src: el.toDataURL('image/png') })}>`; } catch { return ''; }
    }

    const children = (node) => { let out = ''; for (const c of node.childNodes) out += walk(c); return out; };

    function walk(node) {
      if (node.nodeType === 3) return escText(node.data);
      if (node.nodeType !== 1) return '';
      const tag = node.localName;
      if (SKIP.has(tag) || !/^[a-z][^\s"'<>/=\0]*$/i.test(tag)) return '';
      if (tag === 'style' && node.namespaceURI.endsWith('xhtml')) return node.sheet?.disabled ? '' : styleTag({ kind: 'style', text: styleText(node), base }, node.media);
      if (tag === 'style') return `<style>${put({ kind: 'style', text: node.textContent, base })}</style>`;
      if (tag === 'link') return link(node);
      if (tag === 'meta') return node.httpEquiv || node.hasAttribute('charset') ? '' : `<meta${attrs(node, tag)}>`;
      if (tag === 'img') return image(node, tag);
      if (tag === 'iframe' || tag === 'frame') return frame(node, tag);
      if (tag === 'canvas') return canvas(node);
      const open = `<${tag}${attrs(node, tag)}>`;
      if (VOID.has(tag)) return open;
      const shadow = rootOf(node);
      const inside = shadow ? `<template shadowrootmode="open">${children(shadow)}${adopted(shadow)}</template>` : '';
      return `${open}${inside}${children(node)}${tag === 'head' ? adopted(doc) : ''}</${tag}>`;
    }
    const adopted = (root) => [...(root.adoptedStyleSheets || [])].map((s) => styleTag({ kind: 'style', text: rules(s), base }, s.media?.mediaText)).join('');

    const view = doc.defaultView;
    return {
      html: (doc.doctype ? '<!DOCTYPE html>' : '') + walk(doc.documentElement),
      url: doc.URL, res,
      // Yalnızca gerçekten yüklenmiş yazı tipleri ve arka planlar alınır; stil dosyaları çok daha fazlasını sayar.
      loaded: view ? view.performance.getEntriesByType('resource').map((e) => e.name) : [],
      fonts: [...doc.fonts].filter((f) => f.status === 'loaded').map((f) => f.family.replace(/["']/g, '').toLowerCase()),
    };
  }
  return snapshot(document);
})();
