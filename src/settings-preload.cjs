const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('vb', {
  get: () => ipcRenderer.invoke('settings-get'),
  set: (patch) => ipcRenderer.invoke('settings-set', patch),
  testVoice: () => ipcRenderer.invoke('settings-test-voice'),
  retryModels: () => ipcRenderer.invoke('models-retry'),
  openModelFolder: () => ipcRenderer.invoke('models-open-folder'),
  changeModelFolder: (reset) => ipcRenderer.invoke('models-change-folder', Boolean(reset)),
  openPath: (which) => ipcRenderer.invoke('open-path', which),
  openRepo: (page) => ipcRenderer.invoke('open-repo', page),
  pauseHotkeys: () => ipcRenderer.invoke('hotkeys-pause'),
  resumeHotkeys: () => ipcRenderer.invoke('hotkeys-resume'),
  setHotkey: (name, combo) => ipcRenderer.invoke('hotkey-set', { name, combo }),
  onUpdate: (fn) => ipcRenderer.on('settings', (_e, s) => fn(s)),
  onSection: (fn) => ipcRenderer.on('show-section', (_e, s) => fn(s)),
});

// Phone (Telegram) setup.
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
