'use strict';
const path = require('path');
const { buildCfHtml, buildDropFiles } = require('./parse');

const CF_BITMAP = 2, CF_DIB = 8, CF_UNICODETEXT = 13, CF_HDROP = 15, CF_DIBV5 = 17;

/** Native layer. Throws when not on Windows or koffi cannot load. */
function createNative() {
  if (process.platform !== 'win32') throw new Error('Pano izleme yalnızca Windows üzerinde çalışır');
  const koffi = require('koffi');
  const user32 = koffi.load('user32.dll');
  const kernel32 = koffi.load('kernel32.dll');
  const shell32 = koffi.load('shell32.dll');
  const u = (sig) => user32.func(sig);
  const k = (sig) => kernel32.func(sig);

  const sequence = u('uint32_t __stdcall GetClipboardSequenceNumber()');
  const open = u('int __stdcall OpenClipboard(uintptr_t hwnd)');
  const close = u('int __stdcall CloseClipboard()');
  const empty = u('int __stdcall EmptyClipboard()');
  const getData = u('uintptr_t __stdcall GetClipboardData(uint32_t format)');
  const setData = u('uintptr_t __stdcall SetClipboardData(uint32_t format, uintptr_t mem)');
  const available = u('int __stdcall IsClipboardFormatAvailable(uint32_t format)');
  const register = u('uint32_t __stdcall RegisterClipboardFormatW(str16 name)');
  const getOwner = u('uintptr_t __stdcall GetClipboardOwner()');
  const foreground = u('uintptr_t __stdcall GetForegroundWindow()');
  const windowPid = u('uint32_t __stdcall GetWindowThreadProcessId(uintptr_t hwnd, _Out_ uint32_t *pid)');
  const createWindow = u('uintptr_t __stdcall CreateWindowExW(uint32_t ex, str16 cls, str16 name, uint32_t style, int x, int y, int w, int h, intptr_t parent, uintptr_t menu, uintptr_t inst, uintptr_t param)');
  const globalAlloc = k('uintptr_t __stdcall GlobalAlloc(uint32_t flags, size_t bytes)');
  const globalFree = k('uintptr_t __stdcall GlobalFree(uintptr_t mem)');
  const globalLock = k('uintptr_t __stdcall GlobalLock(uintptr_t mem)');
  const globalUnlock = k('int __stdcall GlobalUnlock(uintptr_t mem)');
  const globalSize = k('size_t __stdcall GlobalSize(uintptr_t mem)');
  const copyOut = k('void __stdcall RtlMoveMemory(_Out_ uint8_t *dst, uintptr_t src, size_t n)');
  const copyIn = k('void __stdcall RtlMoveMemory(uintptr_t dst, const uint8_t *src, size_t n)');
  const openProcess = k('uintptr_t __stdcall OpenProcess(uint32_t access, int inherit, uint32_t pid)');
  const closeHandle = k('int __stdcall CloseHandle(uintptr_t h)');
  const imageName = k('int __stdcall QueryFullProcessImageNameW(uintptr_t h, uint32_t flags, _Out_ uint8_t *name, _Inout_ uint32_t *size)');
  const dragQuery = shell32.func('uint32_t __stdcall DragQueryFileW(uintptr_t drop, uint32_t index, _Out_ uint8_t *file, uint32_t cch)');

  const format = (name) => {
    const id = register(name);
    if (!id) throw new Error('RegisterClipboardFormatW başarısız: ' + name);
    return id;
  };
  let formats;
  const ids = () => formats || (formats = {
    exclude: format('ExcludeClipboardContentFromMonitorProcessing'),
    ignore: format('Clipboard Viewer Ignore'),
    history: format('CanIncludeInClipboardHistory'),
    html: format('HTML Format'),
    png: format('PNG'),
  });

  function readBytes(fmt) {
    if (!available(fmt)) return null;
    const handle = getData(fmt);
    if (!handle) return null;
    const size = Number(globalSize(handle));
    const ptr = size && globalLock(handle);
    if (!ptr) return null;
    try {
      const buf = Buffer.alloc(size);
      copyOut(buf, ptr, size);
      return buf;
    } finally { globalUnlock(handle); }
  }

  function readFiles() {
    if (!available(CF_HDROP)) return [];
    const drop = getData(CF_HDROP);
    if (!drop) return [];
    const files = [];
    const count = dragQuery(drop, 0xffffffff, null, 0);
    for (let i = 0; i < count; i++) {
      const len = dragQuery(drop, i, null, 0);
      const buf = Buffer.alloc((len + 1) * 2);
      dragQuery(drop, i, buf, len + 1);
      files.push(buf.toString('utf16le', 0, len * 2));
    }
    return files;
  }

  function exeOf(hwnd) {
    if (!hwnd) return undefined;
    const pid = [0];
    windowPid(hwnd, pid);
    const proc = pid[0] && openProcess(0x1000, 0, pid[0]); // PROCESS_QUERY_LIMITED_INFORMATION
    if (!proc) return undefined;
    try {
      const buf = Buffer.alloc(65536), size = [32768];
      return imageName(proc, 0, buf, size) ? path.win32.basename(buf.toString('utf16le', 0, size[0] * 2)) : undefined;
    } finally { closeHandle(proc); }
  }

  /** null = clipboard busy. Throws if the privacy check cannot be completed. */
  function snapshot() {
    const f = ids();
    let app;
    try { app = exeOf(getOwner()) || exeOf(foreground()); } catch { /* best effort */ }
    if (!open(0)) return null;
    try {
      let excluded = !!(available(f.exclude) || available(f.ignore));
      if (!excluded && available(f.history)) {
        const v = readBytes(f.history);
        excluded = !v || v.length < 4 || v.readUInt32LE(0) === 0; // unreadable counts as excluded
      }
      if (excluded) return { excluded };
      const files = readFiles();
      const raw = readBytes(CF_UNICODETEXT);
      let text = null;
      if (raw) text = raw.toString('utf16le', 0, raw.length & ~1).split('\0', 1)[0];
      const hasImage = [CF_BITMAP, CF_DIB, CF_DIBV5, f.png].some((id) => available(id));
      return { excluded, files, text, html: readBytes(f.html), hasImage, app };
    } finally { close(); }
  }

  let owner; // EmptyClipboard needs an owner window for SetClipboardData to succeed
  function put(entries) {
    owner = owner || createWindow(0, 'STATIC', 'CopyPaste', 0, 0, 0, 0, 0, -3, 0, 0, 0); // HWND_MESSAGE
    if (!owner || !open(owner)) return false;
    try {
      if (!empty()) return false;
      for (const [fmt, data] of entries) {
        const mem = globalAlloc(2, data.length); // GMEM_MOVEABLE
        const ptr = mem && globalLock(mem);
        if (!ptr) { if (mem) globalFree(mem); throw new Error('Pano belleği ayrılamadı'); }
        copyIn(ptr, data, data.length);
        globalUnlock(mem);
        if (!setData(fmt, mem)) { globalFree(mem); throw new Error('SetClipboardData başarısız'); }
      }
      return true;
    } finally { close(); }
  }

  return {
    sequence: () => sequence(),
    snapshot,
    writeText(text, html) {
      const entries = [[CF_UNICODETEXT, Buffer.from(text + '\0', 'utf16le')]];
      if (html) entries.push([ids().html, buildCfHtml(html)]);
      return put(entries);
    },
    writeFiles: (paths) => put([[CF_HDROP, buildDropFiles(paths)]]),
  };
}

module.exports = { createNative };
