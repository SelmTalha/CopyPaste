import test from 'node:test';
import assert from 'node:assert/strict';
import { buildPage, readMhtml } from '../page.js';

const reply = (type, body, status = 200) => new Response(body, { status, headers: { 'content-type': type } });
const site = {
  'https://s.test/a.css': reply('text/css', '@charset "utf-8";@import "alt.css" screen;@font-face{font-family:F;src:url(f.woff2),url(kullanilmayan.woff2)}@font-face{font-family:G;src:url(g.woff2)}body{background:url(arka.png)}i{background:url(yuklenmemis.png)}'),
  'https://s.test/alt.css': reply('text/css; charset=utf-8', 'b{color:red}</style>'),
  'https://s.test/f.woff2': reply('font/woff2', 'FF'),
  'https://s.test/arka.png': reply('image/png', 'PP'),
  'https://s.test/hata.png': reply('text/html', '<p>404</p>'),
};
const asked = [];
const fetcher = async (url) => { asked.push(url); if (!site[url]) throw new TypeError('ağ yok'); return site[url].clone(); };
const page = (html, res, extra) => ({ html, res, url: 'https://s.test/', loaded: ['https://s.test/f.woff2', 'https://s.test/arka.png'], fonts: ['f'], ...extra });

test('stiller, yazı tipleri ve görseller gömülür; kullanılmayanlar indirilmez', async () => {
  const out = await buildPage(page('<style>\u00000\u0000</style>', [{ kind: 'css', url: 'https://s.test/a.css', text: '' }]), { fetcher });
  assert.match(out, /@media screen \{b\{color:red\}<\\\/style>\}/);
  assert.match(out, /data:font\/woff2;base64,RkY=/);
  assert.match(out, /body\{background:url\("data:image\/png;base64,UFA="\)\}/);
  assert.doesNotMatch(out, /font-family:G|https?:/);
  assert.equal(asked.some((u) => /yuklenmemis|kullanilmayan|g\.woff2/.test(u)), false);
  assert.equal(out.match(/<\/style>/g).length, 1);
});

test('indirilemeyen stil için sayfadaki kurallar, görsel için arşiv kullanılır', async () => {
  const archive = new Map([['https://s.test/arsiv.png', { mime: 'image/png', data: 'QVJT' }]]);
  const res = [{ kind: 'css', url: 'https://s.test/yok.css', text: 'p{color:blue}' }, { kind: 'img', url: 'https://s.test/arsiv.png#x' }, { kind: 'img', url: 'https://s.test/hata.png' }, { kind: 'img', url: 'javascript:1' }];
  const out = await buildPage(page('\u00000\u0000|\u00001\u0000|\u00002\u0000|\u00003\u0000', res), { fetcher, archive });
  assert.equal(out, 'p{color:blue}|data:image/png;base64,QVJT#x|data:,|data:,');
});

test('çerçeveler kaçışlanarak içeri alınır', async () => {
  const inner = page('<p title="a&amp;b">\u00000\u0000</p>', [{ kind: 'attr', text: 'x:url("arka.png")', base: 'https://s.test/' }]);
  const out = await buildPage(page('<iframe srcdoc="\u00000\u0000"></iframe><iframe srcdoc="\u00001\u0000"></iframe>',
    [{ kind: 'frame', url: 'https://baska.test/' }, { kind: 'frame', url: 'https://yok.test/' }]), { fetcher, frames: new Map([['https://baska.test/', inner]]) });
  assert.equal(out, '<iframe srcdoc="&lt;p title=&quot;a&amp;amp;b&quot;&gt;x:url(&amp;quot;data:image/png;base64,UFA=&amp;quot;)&lt;/p&gt;"></iframe><iframe srcdoc=""></iframe>');
});

test('MHTML içinden yalnızca görseller okunur', () => {
  const part = (head, body) => `------B\r\n${head}\r\n\r\n${body}\r\n`;
  const text = `Content-Type: multipart/related;\r\n\ttype="text/html";\r\n\tboundary="----B"\r\n\r\n${part('Content-Type: text/html\r\nContent-Location: https://s.test/', '<p>')}${part('Content-Type: image/png\r\nContent-Transfer-Encoding: base64\r\nContent-Location: https://s.test/a.png', 'QUJD\r\nREVG')}${part('Content-Type: image/svg+xml\r\nContent-Transfer-Encoding: quoted-printable\r\nContent-Location: https://s.test/b.svg', '<svg a=3D"1"=\r\n/>')}------B--`;
  const got = readMhtml(text);
  assert.deepEqual([...got.keys()], ['https://s.test/a.png', 'https://s.test/b.svg']);
  assert.equal(got.get('https://s.test/a.png').data, 'QUJDREVG');
  assert.equal(atob(got.get('https://s.test/b.svg').data), '<svg a="1"/>');
});
