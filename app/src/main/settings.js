'use strict';
const fs = require('node:fs');
const path = require('node:path');

const DEFAULTS = {
  paused: false, launchAtLogin: false, shortcut: 'CommandOrControl+Shift+V', maxItemMB: 200,
  retentionDays: 3, cleanupTime: '03:00', storageWarnMB: 2048,
  theme: 'system', corners: 'theme', hardwareAcceleration: false, autoUpdateCheck: true, // bazı ekran kartlarında kaydırırken görüntü parçalanıyor
};
const intIn = (min, max) => (v) => Number.isInteger(v) && v >= min && v <= max;
// Arayüzün değiştirebildiği anahtarlar
const VALID = {
  paused: (v) => typeof v === 'boolean',
  launchAtLogin: (v) => typeof v === 'boolean',
  theme: (v) => ['system', 'light', 'dark', 'neon', 'yilbasi', 'sonbahar'].includes(v),
  corners: (v) => ['theme', 'round', 'square', 'scoop', 'cut', 'step', 'leaf'].includes(v),
  autoUpdateCheck: (v) => typeof v === 'boolean',
  hardwareAcceleration: (v) => typeof v === 'boolean',
  shortcut: (v) => typeof v === 'string' && v.length <= 60 &&
    /^((CommandOrControl|CmdOrCtrl|Control|Ctrl|Command|Cmd|Alt|AltGr|Shift|Super|Meta)\+)+[^+\s]+$/i.test(v) &&
    /(Command|Cmd|Control|Ctrl|Alt|Super|Meta)/i.test(v),
  maxItemMB: intIn(1, 1000),
  retentionDays: intIn(0, 365),
  cleanupTime: (v) => typeof v === 'string' && /^([01]\d|2[0-3]):[0-5]\d$/.test(v),
  storageWarnMB: intIn(100, 1000000),
};
// Yalnızca ana sürecin yazdığı zaman damgaları
const STAMPS = ['lastCleanupAt', 'scheduleChangedAt', 'lastWarnAt'];
const validToken = (t) => t && typeof t.token === 'string' && t.token.length >= 32 && typeof t.origin === 'string';

function validatePatch(patch) {
  if (!patch || typeof patch !== 'object' || Array.isArray(patch)) throw new Error('Geçersiz ayar');
  for (const [k, v] of Object.entries(patch)) {
    if (!Object.hasOwn(VALID, k) || !VALID[k](v)) throw new Error(`Geçersiz ayar: ${k}`);
  }
}

function openSettings(dir) {
  const file = path.join(dir, 'settings.json');
  const data = { ...DEFAULTS, lastCleanupAt: null, scheduleChangedAt: null, lastWarnAt: null, extensionCopy: null, installed: null, tokens: [] };
  try {
    const raw = JSON.parse(fs.readFileSync(file, 'utf8'));
    for (const k of Object.keys(VALID)) if (VALID[k](raw[k])) data[k] = raw[k];
    for (const k of STAMPS) if (Number.isFinite(raw[k])) data[k] = raw[k];
    if (typeof raw.extensionCopy === 'string') data.extensionCopy = raw.extensionCopy;
    if (raw.installed && typeof raw.installed.version === 'string' && Number.isFinite(raw.installed.at)) data.installed = raw.installed;
    if (Array.isArray(raw.tokens)) data.tokens = raw.tokens.filter(validToken);
  } catch (err) {
    // bozuk dosya: yedekle, varsayılanlarla devam et
    if (err.code !== 'ENOENT') try { fs.renameSync(file, `${file}.bak`); } catch {}
  }
  const save = () => {
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(`${file}.tmp`, JSON.stringify(data, null, 2), { mode: 0o600 });
    fs.renameSync(`${file}.tmp`, file);
  };
  return {
    get: () => data,
    set(patch, now = Date.now()) {
      validatePatch(patch);
      // takvim değişince geçmişte kalan saat "kaçırılmış" sayılmasın
      if (['retentionDays', 'cleanupTime'].some((k) => k in patch && patch[k] !== data[k])) data.scheduleChangedAt = now;
      Object.assign(data, patch);
      save();
    },
    stamp(key, at) {
      if (!STAMPS.includes(key)) throw new Error('Geçersiz ayar');
      data[key] = at;
      save();
    },
    // Çalışan sürüm: { version, at: bu bilgisayara geldiği an, releasedAt: GitHub'da yayınlandığı an }
    setInstalled(info) { data.installed = info; save(); },
    setExtensionCopy(dir) { data.extensionCopy = dir; save(); },
    addToken(entry) {
      data.tokens = [...data.tokens.filter((t) => t.origin !== entry.origin), entry];
      save();
    },
    revoke(origin) { data.tokens = data.tokens.filter((t) => t.origin !== origin); save(); },
    public() {
      const { tokens, scheduleChangedAt, lastWarnAt, ...rest } = data;
      return { ...rest, connectedExtensions: tokens.map(({ origin, createdAt }) => ({ origin, createdAt })) };
    },
  };
}

module.exports = { openSettings, validatePatch, DEFAULTS };
