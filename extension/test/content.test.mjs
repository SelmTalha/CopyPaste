import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { readFileSync } from 'node:fs';

function load(active = null) {
  const sent = [];
  const listeners = [];
  const ctx = {
    window: {
      addEventListener: (type, fn, opt) => listeners.push({ type, fn, capture: opt === true }),
      removeEventListener: () => {},
      getSelection: () => ({ toString: () => 'seçim', rangeCount: 0 }),
    },
    document: { activeElement: active, title: 'T' },
    location: { href: 'https://a.com/' },
    chrome: { runtime: { sendMessage: (m) => { sent.push(m.data); } } },
    setTimeout,
  };
  vm.createContext(ctx);
  vm.runInContext(readFileSync(new URL('../content.js', import.meta.url), 'utf8'), ctx);
  const fire = (extra = {}) => {
    const e = { type: 'copy', isTrusted: true, defaultPrevented: false, composedPath: () => [], ...extra };
    listeners.filter((l) => l.type === 'copy' && l.capture).forEach((l) => l.fn(e));
    listeners.filter((l) => l.type === 'copy' && !l.capture).forEach((l) => l.fn(e));
  };
  return { api: ctx.__copypaste, sent, fire };
}

const field = (type, autocomplete) => ({ tagName: 'INPUT', type, getAttribute: () => autocomplete });

test('hassas alanlar', () => {
  const { api } = load();
  assert.equal(api.isSensitiveField(field('password', null)), true);
  for (const a of ['cc-number', 'billing cc-csc', 'one-time-code', 'new-password', 'current-password']) {
    assert.equal(api.isSensitiveField(field('text', a)), true, a);
  }
  assert.equal(api.isSensitiveField(field('text', 'email')), false);
});

test('seçim ve sayfanın koyduğu veri gönderilir; güvenilmez ve hassas olan gönderilmez', () => {
  const a = load();
  a.fire();
  a.fire({ defaultPrevented: true, clipboardData: { getData: (t) => (t === 'text/plain' ? 'sayfa' : '') } });
  a.fire({ isTrusted: false });
  assert.deepEqual(a.sent.map((d) => d.text), ['seçim', 'sayfa']);
  const b = load(field('password', null));
  b.fire();
  assert.equal(b.sent.length, 0);
});
