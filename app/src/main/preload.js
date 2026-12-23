'use strict';
const { contextBridge, ipcRenderer } = require('electron');

const methods = ['list', 'get', 'readText', 'counts', 'stats', 'copy', 'pin', 'trash', 'restore', 'purge',
  'saveAs', 'reveal', 'openUrl', 'getSettings', 'setSettings', 'revokeExtension', 'hideWindow', 'openExtensionFolder', 'copyExtensionPath', 'saveExtension',
  'updateState', 'updateCheck', 'updateDownload', 'updateInstall',
  'pages', 'openPage', 'revealPage', 'removePage', 'openGalleryFolder',
  'storage', 'cleanupPreview', 'runCleanup'];
const api = Object.fromEntries(methods.map((m) => [m, (...args) => ipcRenderer.invoke(`api:${m}`, ...args)]));
const subscribe = (channel) => (cb) => {
  const listener = (_event, payload) => cb(payload);
  ipcRenderer.on(channel, listener);
  return () => ipcRenderer.removeListener(channel, listener);
};
api.onChange = subscribe('change');
api.onNavigate = subscribe('navigate');
contextBridge.exposeInMainWorld('api', api);
