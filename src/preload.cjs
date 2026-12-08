const { contextBridge, ipcRenderer, webUtils } = require('electron');

const channels = ['state', 'status', 'models', 'chime', 'play', 'stop-audio', 'speaking', 'start-recording', 'stop-recording', 'cancel-send'];

contextBridge.exposeInMainWorld('bell', {
  on(channel, fn) {
    if (channels.includes(channel)) ipcRenderer.on(channel, (_e, data) => fn(data));
  },
  played: () => ipcRenderer.send('played'),
  height: (h) => ipcRenderer.send('panel-height', h),
  select: (id) => ipcRenderer.send('select', id),
  dismiss: (id) => ipcRenderer.send('dismiss', id),
  clearDone: () => ipcRenderer.send('clear-done'),
  answer: (id, answer, via, files) => ipcRenderer.send('answer', { id, answer, via, files }),
  talk: (id) => ipcRenderer.send('talk', id),
  countdown: (data) => ipcRenderer.send('send-countdown', data),
  cancelCountdown: () => ipcRenderer.send('cancel-countdown'),
  hide: () => ipcRenderer.send('hide'),
  openSettings: () => ipcRenderer.send('open-settings'),
  stopVoice: () => ipcRenderer.send('stop-voice'),
  setMuted: (m) => ipcRenderer.send('set-muted', m),
  typing: (id) => ipcRenderer.send('typing', id),
  openImage: (id, idx) => ipcRenderer.send('open-image', { id, idx }),
  revealFile: (p) => ipcRenderer.send('reveal-file', p),
  copy: (text) => ipcRenderer.send('copy', text),
  pickFiles: () => ipcRenderer.invoke('pick-files'),
  savePasted: (name, data) => ipcRenderer.invoke('save-pasted', { name, data }),
  // Dropped files: their real path on disk (empty for pasted screenshots, which have none).
  pathForFile: (file) => { try { return webUtils.getPathForFile(file); } catch { return ''; } },
  recordingFailed: (msg) => ipcRenderer.send('recording-failed', msg),
  transcribe: (id, audio) => ipcRenderer.invoke('transcribe', { id, audio }),
});
