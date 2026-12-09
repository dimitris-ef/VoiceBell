// VoiceBell main process.
// - Local HTTP server (127.0.0.1 only) that AI tools call: /notify and /ask.
// - Speaks each message with Kokoro (local voice), shows it in a small
//   always-on-top panel, and collects your answer by voice (Whisper) or typing.
// - Optional: forwards everything to your phone through your own Telegram bot.
import { app, BrowserWindow, clipboard, dialog, globalShortcut, ipcMain, Menu, nativeImage, net, protocol, screen, session, shell, Tray } from 'electron';
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { Worker } from 'node:worker_threads';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { TelegramLink } from './telegram.js';
import { watchFullscreen } from './fullscreen.js';

const here = path.dirname(fileURLToPath(import.meta.url));
// app name and settings folder are set in entry.js (before Electron is ready).
// vbimg://<itemId>/<index> serves an image attached to a message (and nothing else).
protocol.registerSchemesAsPrivileged([{ scheme: 'vbimg', privileges: { standard: true, secure: true, supportFetchAPI: true } }]);

if (!app.requestSingleInstanceLock()) {
  app.quit();
  process.exit(0);
}

// ---------- settings ----------
const VOICES = [
  ['af_heart', 'Heart (US, female)'], ['af_bella', 'Bella (US, female)'], ['af_nicole', 'Nicole (US, female, soft)'],
  ['af_sarah', 'Sarah (US, female)'], ['af_nova', 'Nova (US, female)'], ['am_michael', 'Michael (US, male)'],
  ['am_fenrir', 'Fenrir (US, male)'], ['am_puck', 'Puck (US, male, playful)'], ['am_onyx', 'Onyx (US, male, deep)'],
  ['am_eric', 'Eric (US, male)'], ['am_adam', 'Adam (US, male)'], ['am_liam', 'Liam (US, male)'], ['bf_emma', 'Emma (UK, female)'], ['bf_isabella', 'Isabella (UK, female)'],
  ['bm_george', 'George (UK, male)'], ['bm_fable', 'Fable (UK, male)'], ['bm_daniel', 'Daniel (UK, male)'],
];

// Speech-to-text models you can pick in Settings (about how much each downloads).
const STT_MODELS = [
  ['onnx-community/whisper-base.en', 'Standard (English)', 290],
  ['onnx-community/whisper-small.en', 'Accurate (English, slower)', 970],
];
const VOICE_MODEL = ['onnx-community/Kokoro-82M-v1.0-ONNX', 'Kokoro voice', 330];

const configPath = path.join(app.getPath('userData'), 'config.json');
const firstRun = !fs.existsSync(configPath);
const defaults = {
  port: 47821,
  voice: 'af_heart',
  speed: 1.05,
  muted: false,
  sttModel: 'onnx-community/whisper-base.en',
  // Voice + speech-to-text models are downloaded here on first run (about 620 MB).
  modelDir: path.join(app.getPath('userData'), 'models'),
  // Each hotkey: the first combo in the list that no other app is using wins.
  talkHotkey: ['Control+Alt+Space', 'Alt+`', 'Control+Alt+T', 'Control+Alt+K'],
  repeatHotkey: ['Control+Alt+R', 'Control+Alt+Y', 'Control+Alt+U'],
  panelHotkey: ['Control+Alt+B', 'Control+Alt+N'],
  remindEveryMinutes: 4, // re-announce unanswered questions
  maxReminders: 3,
  sendDelaySeconds: 3, // after a voice answer, time to cancel before it's sent
  ffmpegPath: '', // empty = find it automatically
  // Game mode: while a fullscreen app/game is in front, only talk. Never show or
  // focus the popup over it (that can knock you out of the game).
  quietWhenFullscreen: true,
  telegram: {
    tokenEnc: '', // set from the "Phone (Telegram)" window; stored encrypted
    chatId: null,
    chatName: '',
    when: 'always', // 'always' | 'away' | 'off'
    awayAfterMinutes: 3,
    voiceNotes: true,
  },
};
let config = structuredClone(defaults);
try {
  const saved = JSON.parse(fs.readFileSync(configPath, 'utf8').replace(/^﻿/, ''));
  config = { ...defaults, ...saved, telegram: { ...defaults.telegram, ...(saved.telegram || {}) } };
} catch {}
function saveConfig() {
  fs.mkdirSync(path.dirname(configPath), { recursive: true });
  fs.writeFileSync(configPath, JSON.stringify(config, null, 2));
}
saveConfig(); // so the file exists for people who want to edit it
// For automated tests only: windows open off-screen and never take focus.
const OFFSCREEN = process.env.VOICEBELL_TEST_OFFSCREEN === '1';
// VOICEBELL_PORT overrides the port for this run only (not saved).
const port = Number(process.env.VOICEBELL_PORT) || config.port;

// ---------- local AI worker ----------
let worker = null;
let ttsReady = false;
let sttReady = false;
let nextJob = 1;
const jobs = new Map(); // id -> {resolve, reject}

// What Settings and the panel show about each model:
// state: waiting | loading | downloading | ready | failed
const freshModel = () => ({ state: 'waiting', error: '', loaded: 0, total: 0, files: {} });
const models = { voice: freshModel(), stt: freshModel() };

function onWorkerMessage(msg) {
  if (msg.type === 'tts-ready') {
    ttsReady = true;
    setModel('voice', { state: 'ready' });
    refreshModelSizes();
    log(`voice loaded in ${(msg.loadMs / 1000).toFixed(1)}s`);
    pumpSpeech();
    pushState();
  } else if (msg.type === 'stt-ready') {
    sttReady = true;
    setModel('stt', { state: 'ready' });
    refreshModelSizes();
    log(`speech-to-text loaded in ${(msg.loadMs / 1000).toFixed(1)}s`);
    pushState();
  } else if (msg.type === 'log') {
    log(msg.message);
  } else if (msg.type === 'model-state') {
    setModel(msg.what, { state: msg.state, error: '' });
  } else if (msg.type === 'model-progress') {
    const m = models[msg.what];
    if (!m) return;
    m.files[msg.file] = { loaded: msg.loaded, total: msg.total || 0, done: msg.done };
    const files = Object.values(m.files);
    setModel(msg.what, {
      state: files.some((f) => !f.done) ? 'downloading' : 'loading',
      loaded: files.reduce((a, f) => a + f.loaded, 0),
      total: files.reduce((a, f) => a + Math.max(f.total, f.loaded), 0),
    });
  } else if (msg.type === 'init-error') {
    log(`${msg.what} failed to load: ${msg.message}`);
    send('status', { error: `Local ${msg.what} failed to load: ${msg.message}` });
    setModel(msg.what === 'voice' ? 'voice' : 'stt', { state: 'failed', error: msg.message });
    if (msg.what === 'voice') { ttsReady = 'failed'; pumpSpeech(); }
  } else {
    const job = jobs.get(msg.id);
    if (!job) return;
    jobs.delete(msg.id);
    if (msg.type === 'audio') job.resolve({ pcm: msg.pcm, sampleRate: msg.sampleRate });
    else if (msg.type === 'text') job.resolve(msg.text);
    else job.reject(new Error(msg.message));
  }
}

/** (Re)start the AI thread: on launch, and after the model folder or model changes. */
function startWorker() {
  if (worker) {
    const old = worker;
    worker = null;
    old.removeAllListeners();
    old.terminate();
  }
  for (const job of jobs.values()) job.reject(new Error('AI restarted'));
  jobs.clear();
  ttsReady = false;
  sttReady = false;
  models.voice = freshModel();
  models.stt = freshModel();
  send('status', { error: '' });
  const w = new Worker(path.join(here, 'ai-worker.js'));
  worker = w;
  w.on('message', onWorkerMessage);
  w.on('error', (err) => {
    log(`AI worker crashed: ${err.message}`);
    for (const what of ['voice', 'stt']) if (models[what].state !== 'ready') setModel(what, { state: 'failed', error: err.message });
  });
  w.postMessage({ type: 'init', cacheDir: config.modelDir, sttModel: config.sttModel });
  pushModels();
}

function setModel(what, patch) {
  if (!models[what]) return;
  Object.assign(models[what], patch);
  pushModels();
}

// Short status for the panel header and tray tooltip, e.g. "downloading voice 45%".
function modelSummary() {
  for (const [what, label] of [['voice', 'voice'], ['stt', 'speech-to-text']]) {
    const m = models[what];
    if (m.state === 'downloading') return `downloading ${label} ${m.total ? Math.floor((m.loaded / m.total) * 100) : 0}%`;
    if (m.state === 'loading' || m.state === 'waiting') return `loading ${label}…`;
    if (m.state === 'failed') return `${label} failed`;
  }
  return '';
}

let lastSummary = null;
function pushModels() {
  const summary = modelSummary();
  if (summary !== lastSummary) {
    lastSummary = summary;
    send('models', { summary });
    if (tray) tray.setToolTip(summary ? `VoiceBell - ${summary}` : 'VoiceBell - AI voice notifications');
  }
  pushSettings();
}

function workerJob(msg, transfer) {
  const id = nextJob++;
  return new Promise((resolve, reject) => {
    jobs.set(id, { resolve, reject });
    worker.postMessage({ ...msg, id }, transfer);
  });
}

// ---------- items (notifications + questions) ----------
/** @type {Map<string, any>} */
const items = new Map();
let itemSeq = 1;
let lastSpoken = null;

function publicItem(it) {
  const { resolve, reminders, timer, ...rest } = it;
  return rest;
}
function pushState() {
  const list = [...items.values()].map(publicItem);
  send('state', { items: list, sttReady, ttsReady: ttsReady === true, muted: config.muted, hotkeys: hotkeyLabels(), sendDelaySeconds: config.sendDelaySeconds });
  if (list.length) showPanel(false);
  else if (win && !win.isDestroyed()) win.hide();
}

function addItem({ kind, from, message, details, options, images, files }) {
  const id = String(itemSeq++);
  const it = {
    id, kind, from: (from || 'AI').slice(0, 40), message: String(message || '').slice(0, 2000),
    details: details ? String(details).slice(0, 8000) : '', options: Array.isArray(options) ? options.slice(0, 8).map(String) : [],
    images: images || [], files: files || [], createdAt: Date.now(), status: kind === 'question' ? 'waiting' : 'info', reminders: 0,
  };
  items.set(id, it);
  announce(it);
  pushState();
  telegram.onNew(it);
  return it;
}

// Files an AI attaches: absolute paths, up to 10, 50 MB each (Telegram's bot limit).
// Images are shown as pictures; anything else as a file. Secret-looking files are refused
// so an AI can't accidentally send keys or passwords to your phone.
const IMG_EXT = /\.(png|jpe?g|gif|webp|bmp)$/i;
const SECRET = /(^\.env|\.pem$|\.key$|\.pfx$|\.p12$|^id_(rsa|ed25519|ecdsa|dsa)|\.kdbx$|credentials|secrets?\.(json|ya?ml|txt)$|^\.?npmrc$|^\.git-credentials$)/i;
function checkFiles(...lists) {
  const images = [];
  const files = [];
  const skipped = [];
  const all = lists.flatMap((l) => (Array.isArray(l) ? l : [])).map(String);
  for (const p of [...new Set(all)].slice(0, 10)) {
    const st = path.isAbsolute(p) ? fs.statSync(p, { throwIfNoEntry: false }) : null;
    if (!st?.isFile() || st.size > 50 * 1024 * 1024 || SECRET.test(path.basename(p))) skipped.push(p);
    else (IMG_EXT.test(p) ? images : files).push(p);
  }
  return { images, files, skipped };
}

// Files YOU attach to an answer (pasted screenshots, photos from your phone) are saved here.
function attachmentsDir() {
  const d = path.join(app.getPath('userData'), 'attachments', new Date().toISOString().slice(0, 10));
  fs.mkdirSync(d, { recursive: true });
  return d;
}
function saveAttachment(name, data) {
  const clean = path.basename(String(name || 'file')).replace(/[^\w.\- ()]/g, '_').slice(-80) || 'file';
  const stamp = new Date().toTimeString().slice(0, 8).replace(/:/g, '');
  const p = path.join(attachmentsDir(), `${stamp}_${clean}`);
  fs.writeFileSync(p, data);
  return p;
}

function spokenText(it, reminder = false) {
  if (it.kind === 'question') {
    let s = reminder ? `Reminder. ${it.from} is still waiting for your answer. ${it.message}` : `${it.from} has a question. ${it.message}`;
    if (it.options.length) s += ' Options: ' + it.options.map((o, i) => `${i + 1}, ${o}.`).join(' ');
    return s;
  }
  if (it.kind === 'done') return `${it.from} finished. ${it.message}`;
  return `${it.from} says: ${it.message}`;
}

function announce(it, reminder = false) {
  const text = spokenText(it, reminder);
  lastSpoken = text;
  speak(text, it.kind === 'question' ? 'question' : 'done', it.id);
}

function answerItem(id, answer, via, files = []) {
  const it = items.get(id);
  if (!it || it.kind !== 'question' || it.status !== 'waiting') return false;
  files = files.filter((p) => path.isAbsolute(p) && fs.existsSync(p));
  if (!answer && !files.length) return false;
  it.status = 'answered';
  it.answer = answer;
  it.answerFiles = files;
  it.via = via;
  clearInterval(it.timer);
  it.resolve?.({ answer, via, files });
  telegram.onClosed(it, it);
  stopItemSpeech(id);
  // Keep it briefly so you see it went through, then remove it.
  setTimeout(() => { items.delete(id); pushState(); }, 2500);
  pushState();
  return true;
}

function dismissItem(id) {
  const it = items.get(id);
  if (!it) return;
  if (it.kind === 'question' && it.status === 'waiting') { it.resolve?.({ dismissed: true }); telegram.onClosed(it, null); }
  clearInterval(it.timer);
  stopItemSpeech(id);
  items.delete(id);
  pushState();
}

/** The AI stopped waiting (timeout or it cancelled). */
function expireItem(it) {
  if (it.status !== 'waiting') return;
  it.status = 'expired';
  clearInterval(it.timer);
  stopItemSpeech(it.id);
  items.delete(it.id);
  telegram.onClosed(it, null);
  pushState();
}

function waitingQuestions() {
  return [...items.values()].filter((it) => it.kind === 'question' && it.status === 'waiting');
}
function oldestWaitingQuestion() {
  return waitingQuestions()[0];
}

// ---------- phone (Telegram) ----------
const telegram = new TelegramLink({
  config, saveConfig, log,
  getItem: (id) => items.get(id),
  waitingQuestions,
  answer: (id, text, via, files) => answerItem(id, String(text || '').trim(), via, files),
  saveAttachment,
  spoken: (it) => spokenText(it),
  synth: async (text) => {
    if (ttsReady !== true) throw new Error('voice not loaded');
    return workerJob({ type: 'speak', text, voice: config.voice, speed: config.speed });
  },
  transcribe: async (audio) => {
    if (audio.length < 16000 * 0.3) return '';
    return cleanTranscript(await workerJob({ type: 'transcribe', audio }, [audio.buffer]));
  },
  onStatus: () => {
    if (settingsWin && !settingsWin.isDestroyed()) settingsWin.webContents.send('tg-status', telegram.status());
    if (tray) buildTrayMenu();
  },
});

// ---------- settings window ----------
let settingsWin = null;

/**
 * @param {string} [section] models | voice | general | hotkeys | phone
 * @param {boolean} [focus] false = open without taking focus (automatic opens)
 */
function openSettings(section = '', focus = true) {
  if (settingsWin && !settingsWin.isDestroyed()) {
    if (section) settingsWin.webContents.send('show-section', section);
    if (focus && !OFFSCREEN) { settingsWin.show(); settingsWin.focus(); } else if (!settingsWin.isVisible()) settingsWin.showInactive();
    return;
  }
  if (OFFSCREEN) focus = false;
  settingsWin = new BrowserWindow({
    width: 760, height: 600, minWidth: 620, minHeight: 460, show: false, title: 'VoiceBell Settings',
    ...(OFFSCREEN ? { x: -5000, y: -5000, skipTaskbar: true } : {}),
    autoHideMenuBar: true, backgroundColor: '#17171c', icon: appIcon(),
    webPreferences: { preload: path.join(here, 'settings-preload.cjs') },
  });
  settingsWin.loadFile(path.join(here, 'settings.html'), { hash: section });
  settingsWin.once('ready-to-show', () => { if (focus) settingsWin.show(); else settingsWin.showInactive(); });
  settingsWin.on('closed', () => { settingsWin = null; resumeHotkeys(); });
  addEditMenu(settingsWin);
}

function appIcon() {
  return nativeImage.createFromPath(path.join(here, 'logo.png'));
}

// The project page, from package.json ("homepage"). Settings → About links here.
const REPO_URL = (() => {
  try { return String(JSON.parse(fs.readFileSync(path.join(app.getAppPath(), 'package.json'), 'utf8')).homepage || '').replace(/#.*$/, ''); } catch { return ''; }
})();

let settingsTimer = null;
function pushSettings() {
  if (!settingsWin || settingsWin.isDestroyed() || settingsTimer) return;
  settingsTimer = setTimeout(() => {
    settingsTimer = null;
    if (settingsWin && !settingsWin.isDestroyed()) settingsWin.webContents.send('settings', settingsState());
  }, 150);
}

const modelSizes = {}; // repo -> bytes on disk (filled in the background)
async function folderSize(dir) {
  let total = 0;
  const walk = async (d) => {
    let entries = [];
    try { entries = await fs.promises.readdir(d, { withFileTypes: true }); } catch { return; }
    for (const e of entries) {
      const p = path.join(d, e.name);
      if (e.isDirectory()) await walk(p);
      else if (e.isFile()) { try { total += (await fs.promises.stat(p)).size; } catch {} }
    }
  };
  await walk(dir);
  return total;
}
const repoDir = (repo) => path.join(config.modelDir, ...repo.split('/'));
async function refreshModelSizes() {
  for (const repo of [VOICE_MODEL[0], ...STT_MODELS.map((m) => m[0])]) modelSizes[repo] = await folderSize(repoDir(repo));
  pushSettings();
}

function loginItemSupported() {
  return process.platform === 'win32' || process.platform === 'darwin';
}
function loginItemOptions() {
  // The portable .exe unpacks to a temp folder each run, so register the .exe you started.
  const exe = process.env.PORTABLE_EXECUTABLE_FILE || process.execPath;
  return app.isPackaged ? { path: exe } : { path: process.execPath, args: [app.getAppPath()] };
}

function settingsState() {
  return {
    version: app.getVersion(),
    repoUrl: REPO_URL,
    platform: process.platform,
    port,
    configPath,
    logPath: path.join(app.getPath('userData'), 'voicebell.log'),
    modelDir: config.modelDir,
    defaultModelDir: defaults.modelDir,
    voice: config.voice,
    voices: VOICES,
    speed: config.speed,
    muted: config.muted,
    sttModel: config.sttModel,
    sttModels: STT_MODELS,
    voiceModel: VOICE_MODEL,
    models: {
      voice: { ...models.voice, files: undefined, onDisk: modelSizes[VOICE_MODEL[0]] ?? null },
      stt: { ...models.stt, files: undefined, onDisk: modelSizes[config.sttModel] ?? null },
    },
    quietWhenFullscreen: config.quietWhenFullscreen,
    fullscreenSupported: process.platform === 'win32',
    remindEveryMinutes: config.remindEveryMinutes,
    maxReminders: config.maxReminders,
    sendDelaySeconds: config.sendDelaySeconds,
    openAtLogin: loginItemSupported() ? app.getLoginItemSettings(loginItemOptions()).openAtLogin : null,
    hotkeys: { active: { ...activeHotkeys }, configured: { talk: config.talkHotkey, repeat: config.repeatHotkey, panel: config.panelHotkey } },
    moving: movingModels,
  };
}

const clampNum = (v, min, max, fallback) => (Number.isFinite(Number(v)) ? Math.min(max, Math.max(min, Number(v))) : fallback);

ipcMain.handle('settings-get', () => { refreshModelSizes(); return settingsState(); });
ipcMain.handle('settings-set', (_e, s) => {
  s = s || {};
  if (VOICES.some(([id]) => id === s.voice)) config.voice = s.voice;
  if (s.speed !== undefined) config.speed = Math.round(clampNum(s.speed, 0.7, 1.6, config.speed) * 100) / 100;
  if (typeof s.muted === 'boolean') setMuted(s.muted);
  if (s.remindEveryMinutes !== undefined) config.remindEveryMinutes = Math.round(clampNum(s.remindEveryMinutes, 0, 120, config.remindEveryMinutes));
  if (s.maxReminders !== undefined) config.maxReminders = Math.round(clampNum(s.maxReminders, 0, 20, config.maxReminders));
  if (s.sendDelaySeconds !== undefined) config.sendDelaySeconds = Math.round(clampNum(s.sendDelaySeconds, 0, 15, config.sendDelaySeconds));
  if (typeof s.quietWhenFullscreen === 'boolean' && s.quietWhenFullscreen !== config.quietWhenFullscreen) {
    config.quietWhenFullscreen = s.quietWhenFullscreen;
    setGameMode(s.quietWhenFullscreen);
  }
  if (typeof s.openAtLogin === 'boolean' && loginItemSupported()) app.setLoginItemSettings({ ...loginItemOptions(), openAtLogin: s.openAtLogin });
  let restart = false;
  if (STT_MODELS.some(([id]) => id === s.sttModel) && s.sttModel !== config.sttModel) { config.sttModel = s.sttModel; restart = true; }
  saveConfig();
  if (tray) buildTrayMenu();
  if (restart) { startWorker(); refreshModelSizes(); }
  return settingsState();
});
ipcMain.handle('settings-test-voice', () => {
  const name = VOICES.find(([id]) => id === config.voice)?.[1].split(' ')[0] || 'VoiceBell';
  if (ttsReady !== true) return 'The voice is still loading.';
  speak(`Hi, this is ${name}. This is how I sound.`);
  return '';
});
ipcMain.handle('models-retry', () => { startWorker(); return settingsState(); });
ipcMain.handle('models-open-folder', () => { fs.mkdirSync(config.modelDir, { recursive: true }); shell.openPath(config.modelDir); });
ipcMain.handle('models-change-folder', async (e, reset) => {
  let dir = defaults.modelDir;
  if (!reset) {
    const r = await dialog.showOpenDialog(BrowserWindow.fromWebContents(e.sender), {
      title: 'Choose where VoiceBell keeps its models', defaultPath: config.modelDir, properties: ['openDirectory', 'createDirectory'],
    });
    if (r.canceled || !r.filePaths[0]) return settingsState();
    dir = r.filePaths[0];
  }
  await changeModelFolder(dir, BrowserWindow.fromWebContents(e.sender));
  return settingsState();
});
ipcMain.handle('open-repo', (_e, page) => {
  if (!/^https:\/\/github\.com\/[\w.-]+\/[\w.-]+$/.test(REPO_URL)) return;
  const sub = { home: '', releases: '/releases', issues: '/issues/new', license: '/blob/main/LICENSE' }[page];
  if (sub !== undefined) shell.openExternal(REPO_URL + sub);
});
ipcMain.handle('open-path', (_e, which) => {
  if (which === 'config') shell.openPath(configPath);
  else if (which === 'log') shell.openPath(path.join(app.getPath('userData'), 'voicebell.log'));
  else if (which === 'data') shell.openPath(app.getPath('userData'));
});

// Move to a new model folder. The models VoiceBell uses are copied over; the old
// copies are deleted only if they were in VoiceBell's own folder (a folder you
// picked yourself may be shared with other apps, so it is left alone).
let movingModels = false;
async function changeModelFolder(dir, parentWin) {
  dir = path.resolve(dir);
  const old = path.resolve(config.modelDir);
  if (dir === old || movingModels) return;
  const repos = [VOICE_MODEL[0], config.sttModel];
  const present = repos.filter((r) => fs.existsSync(path.join(old, ...r.split('/'))));
  let copy = false;
  if (present.length) {
    const size = (await Promise.all(present.map((r) => folderSize(path.join(old, ...r.split('/')))))).reduce((a, b) => a + b, 0);
    const { response } = await dialog.showMessageBox(parentWin, {
      type: 'question', buttons: ['Copy them', 'Download again', 'Cancel'], defaultId: 0, cancelId: 2,
      title: 'Move models', message: `Copy the models you already have (${Math.round(size / 1e6)} MB) to the new folder?`,
      detail: 'Otherwise VoiceBell downloads them again.',
    });
    if (response === 2) return;
    copy = response === 0;
  }
  movingModels = true;
  pushSettings();
  try {
    if (worker) { worker.removeAllListeners(); worker.terminate(); worker = null; }
    fs.mkdirSync(dir, { recursive: true });
    if (copy) {
      for (const r of present) {
        await fs.promises.cp(path.join(old, ...r.split('/')), path.join(dir, ...r.split('/')), { recursive: true, force: false, errorOnExist: false });
      }
      const ownFolder = old === path.resolve(defaults.modelDir);
      if (ownFolder) for (const r of present) await fs.promises.rm(path.join(old, ...r.split('/')), { recursive: true, force: true });
    }
    config.modelDir = dir;
    saveConfig();
    log(`model folder is now ${dir}`);
  } catch (err) {
    log(`moving models failed: ${err.message}`);
    dialog.showMessageBox(parentWin, { type: 'error', title: 'Move models', message: 'Could not use that folder.', detail: err.message });
  } finally {
    movingModels = false;
    startWorker();
    refreshModelSizes();
  }
}

ipcMain.handle('tg-status', () => telegram.status());
ipcMain.handle('tg-connect', (_e, token) => telegram.connect(token));
ipcMain.handle('tg-repair', async () => { await telegram.beginPairing(); return telegram.status(); });
ipcMain.handle('tg-unpair', () => { telegram.unpair(); return telegram.status(); });
ipcMain.handle('tg-test', async () => { await telegram.test(); return true; });
ipcMain.handle('tg-settings', (_e, s) => {
  if (['always', 'away', 'off'].includes(s.when)) config.telegram.when = s.when;
  if (typeof s.voiceNotes === 'boolean') config.telegram.voiceNotes = s.voiceNotes;
  if (Number(s.awayAfterMinutes) >= 1) config.telegram.awayAfterMinutes = Number(s.awayAfterMinutes);
  saveConfig();
  buildTrayMenu();
  return telegram.status();
});
ipcMain.handle('open-link', (_e, url) => { if (/^https:\/\/t\.me\//.test(url)) shell.openExternal(url); });

// ---------- speech queue ----------
// Each line remembers which message it belongs to (itemId), so answering or
// dismissing that message cuts its voice off, even mid-sentence.
const speechQueue = []; // [{text, chime, itemId}]
let current = null; // the line being generated/played: {itemId, cancelled}
let playDone = null;

function speak(text, chime, itemId = null) {
  if (config.muted) {
    if (chime) send('chime', chime);
    return;
  }
  speechQueue.push({ text, chime, itemId });
  pumpSpeech();
}

async function pumpSpeech() {
  if (current || !speechQueue.length || !ttsReady) return;
  const { text, chime, itemId } = speechQueue.shift();
  const me = (current = { itemId, cancelled: false });
  try {
    if (chime) send('chime', chime);
    if (ttsReady === true) {
      const { pcm, sampleRate } = await workerJob({ type: 'speak', text, voice: config.voice, speed: config.speed });
      if (!me.cancelled) {
        send('speaking', true);
        await new Promise((resolve) => {
          playDone = resolve;
          send('play', { pcm: Buffer.from(pcm), sampleRate });
          setTimeout(resolve, (pcm.byteLength / 2 / sampleRate) * 1000 + 5000); // safety net
        });
      }
    } else {
      await new Promise((r) => setTimeout(r, 800)); // voice failed: chime + panel only
    }
  } catch (err) {
    log(`speak failed: ${err.message}`);
  } finally {
    playDone = null;
    current = null;
    if (!speechQueue.length) send('speaking', false);
    pumpSpeech();
  }
}

function cutCurrent() {
  if (!current) return;
  current.cancelled = true;
  send('stop-audio');
  playDone?.();
}

/** Stop everything: the line being said and everything waiting. */
function stopSpeaking() {
  speechQueue.length = 0;
  cutCurrent();
  send('speaking', false);
}

/** Stop only what belongs to one message (it was answered, dismissed or cleared). */
function stopItemSpeech(id) {
  for (let i = speechQueue.length - 1; i >= 0; i--) if (speechQueue[i].itemId === id) speechQueue.splice(i, 1);
  if (current?.itemId === id) cutCurrent();
}

function setMuted(muted) {
  config.muted = Boolean(muted);
  saveConfig();
  if (config.muted) stopSpeaking();
  if (tray) buildTrayMenu();
  pushState();
}

// ---------- voice answers ----------
let recordingFor = null; // question id
let pendingSend = null; // {id} while the "sending in 3s" countdown runs

function onTalkHotkey() {
  if (pendingSend) { // cancel the countdown and record again
    send('cancel-send', pendingSend);
    const id = pendingSend.id;
    pendingSend = null;
    return startRecording(id);
  }
  if (recordingFor) return send('stop-recording');
  const target = (selectedId && items.get(selectedId)?.status === 'waiting') ? items.get(selectedId) : oldestWaitingQuestion();
  if (!target) return speak('Nothing is waiting for an answer right now.');
  startRecording(target.id);
}

function startRecording(id) {
  if (!sttReady) return speak('Speech to text is still loading. Type your answer for now.');
  stopSpeaking();
  recordingFor = id;
  showPanel(false);
  send('start-recording', { id });
}

let selectedId = null;

// ---------- window + tray ----------
let win = null;
let tray = null;

function createWindow() {
  win = new BrowserWindow({
    width: 400, height: 220, show: false, frame: false, resizable: false, skipTaskbar: true,
    alwaysOnTop: true, transparent: true, backgroundColor: '#00000000', focusable: true,
    webPreferences: { preload: path.join(here, 'preload.cjs'), backgroundThrottling: false },
  });
  win.setAlwaysOnTop(true, 'screen-saver');
  win.loadFile(path.join(here, 'panel.html'));
  win.webContents.on('did-finish-load', () => { pushState(); lastSummary = null; pushModels(); });
  win.webContents.on('will-navigate', (e) => e.preventDefault()); // a dropped file must not replace the panel
  addEditMenu(win);
  win.on('close', (e) => { if (!quitting) { e.preventDefault(); win.hide(); } });
}

// Right-click menu with Copy / Paste / Cut / Select all (Electron has none by default).
function addEditMenu(w) {
  w.webContents.on('context-menu', (_e, p) => {
    const t = [];
    if (p.isEditable) t.push({ role: 'cut', enabled: p.editFlags.canCut }, { role: 'copy', enabled: p.editFlags.canCopy }, { role: 'paste', enabled: p.editFlags.canPaste }, { type: 'separator' }, { role: 'selectAll' });
    else if (p.selectionText.trim()) t.push({ role: 'copy' });
    else t.push({ role: 'selectAll' });
    Menu.buildFromTemplate(t).popup({ window: w });
  });
}

function placeWindow(height) {
  const { workArea } = screen.getPrimaryDisplay();
  const h = Math.min(Math.max(120, Math.round(height)), workArea.height - 40);
  win.setBounds({ x: workArea.x + workArea.width - 400 - 16, y: workArea.y + workArea.height - h - 16, width: 400, height: h });
}

// focus: only for things YOU clicked or pressed (tray, panel hotkey). Everything
// automatic shows the panel without focus, and not at all in game mode.
function showPanel(focus) {
  if (!win || win.isDestroyed()) return;
  if (fullscreenInFront && !focus) return; // game mode: voice only, popup comes back afterwards
  if (OFFSCREEN) return;
  if (focus) { win.show(); win.focus(); } else if (!win.isVisible()) win.showInactive(); // don't steal your focus
}

// ---------- game mode ----------
let fullscreenInFront = false;
let stopFullscreenWatch = () => {};
function setGameMode(on) {
  stopFullscreenWatch();
  stopFullscreenWatch = () => {};
  if (on) stopFullscreenWatch = watchFullscreen(onFullscreenChange, log);
  else onFullscreenChange(false);
}
function onFullscreenChange(on) {
  if (on === fullscreenInFront) return;
  fullscreenInFront = on;
  log(on ? 'fullscreen app in front: game mode on (voice only, no popup)' : 'game mode off');
  if (!win || win.isDestroyed()) return;
  if (on) { if (win.isVisible()) win.hide(); } else if (items.size) showPanel(false);
}

function trayIcon() {
  // src/tray.png (+ tray@2x.png for high-DPI screens), made by scripts/make-icon.mjs.
  return nativeImage.createFromPath(path.join(here, 'tray.png'));
}

function buildTrayMenu() {
  tray.setContextMenu(Menu.buildFromTemplate([
    { label: 'Show panel', click: () => showPanel(true) },
    { label: 'Mute voice', type: 'checkbox', checked: config.muted, click: (m) => setMuted(m.checked) },
    { label: 'Settings…', click: () => openSettings() },
    { label: telegram.paired ? `Phone (Telegram): ${config.telegram.chatName || 'paired'}…` : 'Phone (Telegram): set up…', click: () => openSettings('phone') },
    { type: 'separator' },
    { label: 'Test: finished message', click: () => addItem({ kind: 'done', from: 'Test', message: 'This is what it sounds like when an AI finishes a task.' }) },
    { label: 'Test: question', click: () => testQuestion() },
    { type: 'separator' },
    { label: 'Quit VoiceBell', click: () => { quitting = true; app.quit(); } },
  ]));
}

function testQuestion() {
  const it = addItem({ kind: 'question', from: 'Test', message: 'Should I use the blue or the red button?', options: ['Blue', 'Red'] });
  it.resolve = ({ answer, dismissed }) => log(dismissed ? 'test question dismissed' : `test answer: ${answer}`);
  startReminders(it);
}

const activeHotkeys = { talk: null, repeat: null, panel: null };

function hotkeyLabels() {
  const nice = (k) => (k ? k.replace('Control', 'Ctrl') : '(none free)');
  return { talk: nice(activeHotkeys.talk), repeat: nice(activeHotkeys.repeat), panel: nice(activeHotkeys.panel) };
}

const HOTKEYS = {
  talk: { key: 'talkHotkey', fn: () => onTalkHotkey() },
  repeat: { key: 'repeatHotkey', fn: () => { if (lastSpoken) speak(lastSpoken); } },
  panel: { key: 'panelHotkey', fn: () => { if (win.isVisible()) win.hide(); else showPanel(true); } },
};

function registerHotkeys() {
  globalShortcut.unregisterAll();
  for (const [name, { key, fn }] of Object.entries(HOTKEYS)) {
    activeHotkeys[name] = null;
    // Tests must not grab real keys from the VoiceBell you're actually using.
    if (OFFSCREEN) { activeHotkeys[name] = [].concat(config[key])[0] || null; continue; }
    for (const combo of [].concat(config[key])) {
      try {
        if (globalShortcut.register(combo, fn)) { activeHotkeys[name] = combo; log(`${name} hotkey: ${combo}`); break; }
        log(`hotkey ${combo} is taken by another app`);
      } catch (e) { log(`bad hotkey ${combo}: ${e.message}`); }
    }
  }
}

// While Settings records a new hotkey, ours are off so pressing them reaches the window.
let hotkeysPaused = false;
function pauseHotkeys() { hotkeysPaused = true; globalShortcut.unregisterAll(); }
function resumeHotkeys() { if (!hotkeysPaused) return; hotkeysPaused = false; registerHotkeys(); }

ipcMain.handle('hotkeys-pause', () => { pauseHotkeys(); });
ipcMain.handle('hotkeys-resume', () => { resumeHotkeys(); return settingsState(); });
// combo: an Electron accelerator like "Control+Alt+Space", or null to go back to the defaults.
ipcMain.handle('hotkey-set', (_e, { name, combo }) => {
  const h = HOTKEYS[name];
  if (!h) return { error: 'unknown hotkey', state: settingsState() };
  hotkeysPaused = false;
  globalShortcut.unregisterAll();
  if (combo === null) {
    config[h.key] = structuredClone(defaults[h.key]);
  } else {
    combo = String(combo);
    const usedBy = Object.entries(HOTKEYS).find(([n, o]) => n !== name && activeHotkeys[n] === combo);
    if (usedBy) { registerHotkeys(); return { error: `${combo.replace('Control', 'Ctrl')} is already your ${usedBy[0]} hotkey.`, state: settingsState() }; }
    let ok = false;
    try { ok = globalShortcut.register(combo, () => {}); } catch (e) { registerHotkeys(); return { error: `That key can't be used (${e.message}).`, state: settingsState() }; }
    globalShortcut.unregister(combo);
    if (!ok) { registerHotkeys(); return { error: `${combo.replace('Control', 'Ctrl')} is taken by another app.`, state: settingsState() }; }
    config[h.key] = [combo];
  }
  saveConfig();
  registerHotkeys();
  pushState();
  return { error: '', state: settingsState() };
});

// ---------- renderer messages ----------
function send(channel, data) {
  if (win && !win.isDestroyed()) win.webContents.send(channel, data);
}

ipcMain.on('played', () => playDone?.());
ipcMain.on('panel-height', (_e, h) => placeWindow(h));
ipcMain.on('select', (_e, id) => { selectedId = id; });
ipcMain.on('dismiss', (_e, id) => dismissItem(id));
ipcMain.on('clear-done', () => { for (const it of [...items.values()]) if (it.kind !== 'question') { stopItemSpeech(it.id); items.delete(it.id); } pushState(); });
ipcMain.on('stop-voice', () => stopSpeaking());
ipcMain.on('set-muted', (_e, muted) => setMuted(muted));
ipcMain.on('typing', (_e, id) => stopItemSpeech(id)); // you're already replying, so you've read it
ipcMain.on('answer', (_e, { id, answer, via, files }) => { pendingSend = null; answerItem(id, String(answer || '').trim(), via || 'typed', Array.isArray(files) ? files.map(String) : []); });
ipcMain.on('copy', (_e, text) => clipboard.writeText(String(text)));
ipcMain.handle('pick-files', async () => {
  const r = await dialog.showOpenDialog(win, { title: 'Attach files', properties: ['openFile', 'multiSelections'] });
  return r.canceled ? [] : r.filePaths;
});
ipcMain.handle('save-pasted', (_e, { name, data }) => saveAttachment(name, Buffer.from(data)));
ipcMain.on('reveal-file', (_e, p) => { if (typeof p === 'string' && path.isAbsolute(p)) shell.showItemInFolder(p); });
ipcMain.on('talk', (_e, id) => { if (id) selectedId = id; onTalkHotkey(); });
ipcMain.on('send-countdown', (_e, data) => { pendingSend = data; });
ipcMain.on('cancel-countdown', () => { pendingSend = null; });
ipcMain.on('hide', () => win.hide());
ipcMain.on('open-settings', () => openSettings());
ipcMain.on('open-image', (_e, { id, idx }) => { const p = items.get(id)?.images?.[idx]; if (p) shell.openPath(p); });
ipcMain.on('recording-failed', (_e, message) => { recordingFor = null; log(`mic: ${message}`); speak('I could not use your microphone.'); });
ipcMain.handle('transcribe', async (_e, { id, audio }) => {
  recordingFor = null;
  const f32 = new Float32Array(audio.buffer ? audio.buffer.slice(audio.byteOffset, audio.byteOffset + audio.byteLength) : audio);
  if (f32.length < 16000 * 0.3) return { id, text: '' };
  const text = await workerJob({ type: 'transcribe', audio: f32 }, [f32.buffer]);
  return { id, text: cleanTranscript(text) };
});

function cleanTranscript(t) {
  t = t.replace(/\[(BLANK_AUDIO|MUSIC|NOISE)[^\]]*\]|\(.*?\)/gi, '').trim();
  return /^(you|thank you\.?|\.)$/i.test(t) ? '' : t; // common Whisper hallucinations on silence
}

// ---------- HTTP API ----------
function startReminders(it) {
  if (!config.remindEveryMinutes) return;
  it.timer = setInterval(() => {
    if (it.status !== 'waiting' || it.reminders >= config.maxReminders) return clearInterval(it.timer);
    it.reminders++;
    announce(it, true);
  }, config.remindEveryMinutes * 60_000);
}

function readJson(req) {
  return new Promise((resolve, reject) => {
    let body = '';
    req.on('data', (c) => { body += c; if (body.length > 100_000) req.destroy(); });
    req.on('end', () => { try { resolve(body ? JSON.parse(body) : {}); } catch (e) { reject(e); } });
  });
}

function reply(res, code, obj) {
  res.writeHead(code, { 'Content-Type': 'application/json' });
  res.end(JSON.stringify(obj));
}

const server = http.createServer(async (req, res) => {
  try {
    if (req.method === 'GET' && req.url === '/health') return reply(res, 200, { ok: true, app: 'voicebell', ttsReady: ttsReady === true, sttReady });
    // A custom header means web pages can't call this (browsers would need CORS permission we never give).
    if (req.headers['x-voicebell'] !== '1') return reply(res, 403, { error: 'missing X-VoiceBell header' });
    if (req.method !== 'POST') return reply(res, 404, { error: 'not found' });
    const body = await readJson(req);
    if (!body.message) return reply(res, 400, { error: 'message is required' });

    const att = checkFiles(body.images, body.files);

    if (req.url === '/notify') {
      const it = addItem({ kind: body.kind === 'info' ? 'info' : 'done', from: body.from, message: body.message, details: body.details, images: att.images, files: att.files });
      return reply(res, 200, { ok: true, id: it.id, skippedFiles: att.skipped, phone: telegram.paired && config.telegram.when !== 'off' });
    }

    if (req.url === '/ask') {
      const it = addItem({ kind: 'question', from: body.from, message: body.message, details: body.details, options: body.options, images: att.images, files: att.files });
      startReminders(it);
      const timeoutMs = Math.min(Math.max(Number(body.timeoutSeconds) || 1800, 10), 86400) * 1000;
      let finished = false;
      const finish = (result) => {
        if (finished) return;
        finished = true;
        clearTimeout(t);
        if (!res.writableEnded) reply(res, 200, result);
      };
      it.resolve = (r) => finish(r.dismissed ? { dismissed: true } : { answer: r.answer, via: r.via, files: r.files || [], skippedFiles: att.skipped });
      const t = setTimeout(() => {
        expireItem(it);
        finish({ timedOut: true });
      }, timeoutMs);
      res.on('close', () => { // the AI stopped waiting (cancelled / closed)
        if (!finished && it.status === 'waiting') { finished = true; clearTimeout(t); expireItem(it); }
      });
      return;
    }
    reply(res, 404, { error: 'not found' });
  } catch (err) {
    reply(res, 500, { error: err.message });
  }
});
server.requestTimeout = 0;
server.headersTimeout = 0;
server.on('error', (err) => { log(`server error: ${err.message}`); });

// ---------- app lifecycle ----------
let quitting = false;

app.whenReady().then(() => {
  session.defaultSession.setPermissionRequestHandler((_wc, perm, cb) => cb(perm === 'media'));
  session.defaultSession.setPermissionCheckHandler((_wc, perm) => perm === 'media');
  protocol.handle('vbimg', (req) => {
    const u = new URL(req.url);
    const p = items.get(u.hostname)?.images?.[Number(u.pathname.slice(1))];
    return p ? net.fetch(pathToFileURL(p).toString()) : new Response('not found', { status: 404 });
  });
  startWorker();
  createWindow();
  telegram.start();
  setInterval(() => telegram.checkAway(), 30_000);
  tray = new Tray(trayIcon());
  tray.on('click', () => showPanel(true));
  buildTrayMenu();
  pushModels();
  registerHotkeys();
  if (config.quietWhenFullscreen) setGameMode(true);
  server.listen(port, '127.0.0.1', () => log(`listening on http://127.0.0.1:${port}`));
  const asked = sectionFromArgs(process.argv);
  if (asked !== null) openSettings(asked);
  else if (firstRun) {
    // First launch: show Settings so you can watch the models download. Wait a
    // moment for game mode to see what's in front, and never take focus: an AI
    // tool may have started VoiceBell while you're busy.
    setTimeout(() => { if (!fullscreenInFront) openSettings('models', false); }, 3000);
  }
});
function sectionFromArgs(argv) {
  if (argv.includes('--phone-setup')) return 'phone';
  return argv.includes('--settings') ? '' : null;
}
// A second launch (e.g. an AI client starting VoiceBell again) never takes focus.
app.on('second-instance', (_e, argv) => {
  const asked = sectionFromArgs(argv);
  if (asked !== null) openSettings(asked);
  else showPanel(false);
});
app.on('window-all-closed', (e) => e.preventDefault());
app.on('before-quit', () => { quitting = true; });
app.on('will-quit', () => { stopFullscreenWatch(); globalShortcut.unregisterAll(); telegram.stop(); worker?.terminate(); });

function log(msg) {
  const line = `[${new Date().toLocaleTimeString()}] ${msg}`;
  console.log(line);
  try { fs.appendFileSync(path.join(app.getPath('userData'), 'voicebell.log'), line + '\n'); } catch {}
}
