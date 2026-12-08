const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('tg', {
  status: () => ipcRenderer.invoke('tg-status'),
  connect: (token) => ipcRenderer.invoke('tg-connect', token),
  repair: () => ipcRenderer.invoke('tg-repair'),
  unpair: () => ipcRenderer.invoke('tg-unpair'),
  test: () => ipcRenderer.invoke('tg-test'),
  settings: (s) => ipcRenderer.invoke('tg-settings', s),
  openLink: (url) => ipcRenderer.invoke('open-link', url),
  onStatus: (fn) => ipcRenderer.on('tg-status', (_e, s) => fn(s)),
});
