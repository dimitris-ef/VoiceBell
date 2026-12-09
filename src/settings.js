// VoiceBell Settings window.
const $ = (s) => document.querySelector(s);
const $$ = (s) => [...document.querySelectorAll(s)];
let S = null; // latest settings state from the main process

// ---------- sections ----------
function showSection(name) {
  if (!document.getElementById(name)) name = 'models';
  for (const s of $$('main section')) s.hidden = s.id !== name;
  for (const b of $$('nav button')) b.classList.toggle('on', b.dataset.section === name);
  $('main').scrollTop = 0;
  if (name !== 'hotkeys') stopCapture();
}
for (const b of $$('nav button')) b.onclick = () => showSection(b.dataset.section);

// ---------- helpers ----------
const mb = (bytes) => (bytes >= 1e9 ? `${(bytes / 1e9).toFixed(2)} GB` : `${Math.round(bytes / 1e6)} MB`);
const nice = (combo) => String(combo || '').replace(/Control/g, 'Ctrl').replace(/Super/g, 'Win').replace(/\+/g, ' + ');
function setMsg(sel, text, kind) {
  const el = $(sel);
  el.textContent = text || '';
  el.className = `msg ${kind || ''}`;
}
const cleanErr = (e) => String(e?.message || e).replace(/^Error invoking remote method '[^']+': (Error: )?/, '');
// Don't overwrite a field while you're typing in it.
function setValue(el, v) { if (document.activeElement !== el) el.value = v; }

// ---------- render ----------
const STATE_LABEL = { waiting: 'Waiting', loading: 'Loading', downloading: 'Downloading', ready: 'Ready', failed: 'Failed' };

function renderModel(what, m, sizeMb) {
  const card = $(`[data-model="${what}"]`);
  const pill = card.querySelector('[data-pill]');
  pill.textContent = STATE_LABEL[m.state] || m.state;
  pill.className = `pill ${m.state}`;
  const bar = card.querySelector('[data-bar]');
  const busy = m.state === 'downloading' || m.state === 'loading';
  bar.hidden = !busy;
  bar.classList.toggle('indeterminate', m.state === 'loading' || !m.total);
  bar.firstElementChild.style.width = m.state === 'downloading' && m.total ? `${(m.loaded / m.total) * 100}%` : '';
  let progress = '';
  if (m.state === 'downloading') progress = m.total ? `${mb(m.loaded)} of ${mb(m.total)}` : `${mb(m.loaded)} downloaded`;
  else if (m.state === 'loading') progress = 'Loading into memory…';
  else if (m.state === 'waiting') progress = what === 'stt' ? 'Starts after the voice is ready.' : 'Starting…';
  else if (m.state === 'ready') progress = 'Downloaded and working.';
  else if (m.state === 'failed') progress = 'Could not load.';
  card.querySelector('[data-progress]').textContent = progress;
  card.querySelector('[data-disk]').textContent = m.onDisk ? `${mb(m.onDisk)} on disk` : m.onDisk === 0 ? `about ${sizeMb} MB to download` : '';
  const err = card.querySelector('[data-error]');
  err.hidden = !m.error;
  err.textContent = m.error || '';
}

function render(s) {
  S = s;
  $('#version').textContent = `v${s.version}`;

  // Models
  renderModel('voice', s.models.voice, s.voiceModel[2]);
  const stt = s.sttModels.find(([id]) => id === s.sttModel);
  renderModel('stt', s.models.stt, stt ? stt[2] : '?');
  $('#voice-model-name').textContent = `${s.voiceModel[1]} (about ${s.voiceModel[2]} MB)`;
  const sel = $('#stt-model');
  if (!sel.options.length || sel.dataset.sig !== JSON.stringify(s.sttModels)) {
    sel.innerHTML = '';
    for (const [id, label, size] of s.sttModels) sel.add(new Option(`${label} · about ${size} MB`, id));
    if (!s.sttModels.some(([id]) => id === s.sttModel)) sel.add(new Option(`${s.sttModel} (custom)`, s.sttModel));
    sel.dataset.sig = JSON.stringify(s.sttModels);
  }
  sel.value = s.sttModel;
  sel.disabled = s.moving;
  const failed = ['voice', 'stt'].some((w) => s.models[w].state === 'failed');
  $('#retry-row').hidden = !failed;
  const badge = $('#models-badge');
  const busy = ['voice', 'stt'].some((w) => ['downloading', 'loading', 'waiting'].includes(s.models[w].state));
  badge.style.background = failed ? 'var(--err)' : busy ? 'var(--accent)' : 'transparent';
  $('#model-dir').textContent = s.modelDir;
  $('#reset-models').hidden = s.modelDir === s.defaultModelDir;
  for (const id of ['#open-models', '#change-models', '#reset-models']) $(id).disabled = s.moving;
  if (s.moving) setMsg('#models-msg', 'Moving models…');
  else if ($('#models-msg').textContent === 'Moving models…') setMsg('#models-msg', '');

  // Voice
  const vs = $('#voice-select');
  if (!vs.options.length) for (const [id, label] of s.voices) vs.add(new Option(label, id));
  vs.value = s.voice;
  setValue($('#speed'), s.speed);
  $('#speed-label').textContent = `${Number(s.speed).toFixed(2)}x`;
  $('#muted').checked = s.muted;

  // General
  $('#game-mode').checked = s.quietWhenFullscreen;
  $('#game-mode').disabled = !s.fullscreenSupported;
  if (!s.fullscreenSupported) $('#game-mode-note').textContent = 'Fullscreen detection is only available on Windows for now.';
  $('#login-row').hidden = s.openAtLogin === null;
  $('#open-at-login').checked = Boolean(s.openAtLogin);
  setValue($('#remind-every'), s.remindEveryMinutes);
  setValue($('#max-reminders'), s.maxReminders);
  setValue($('#send-delay'), s.sendDelaySeconds);

  // Hotkeys
  renderHotkeys();

  // About
  $('#about-version').textContent = s.version;
  $('#about-version-pill').textContent = `v${s.version}`;
  $('#about-links-card').hidden = !s.repoUrl;
  $('#about-api').textContent = `http://127.0.0.1:${s.port}`;
}

const apply = async (patch) => render(await vb.set(patch));

// ---------- models ----------
$('#stt-model').onchange = (e) => apply({ sttModel: e.target.value });
$('#retry').onclick = async () => render(await vb.retryModels());
$('#open-models').onclick = () => vb.openModelFolder();
$('#change-models').onclick = async () => render(await vb.changeModelFolder(false));
$('#reset-models').onclick = async () => render(await vb.changeModelFolder(true));

// ---------- voice ----------
$('#voice-select').onchange = async (e) => { await apply({ voice: e.target.value }); $('#test-voice').click(); };
$('#speed').oninput = (e) => { $('#speed-label').textContent = `${Number(e.target.value).toFixed(2)}x`; };
$('#speed').onchange = (e) => apply({ speed: Number(e.target.value) });
$('#muted').onchange = (e) => apply({ muted: e.target.checked });
$('#test-voice').onclick = async () => {
  const problem = await vb.testVoice();
  setMsg('#voice-msg', problem || (S?.muted ? 'Voice is muted.' : ''), problem ? 'err' : '');
};

// ---------- general ----------
$('#game-mode').onchange = (e) => apply({ quietWhenFullscreen: e.target.checked });
$('#open-at-login').onchange = (e) => apply({ openAtLogin: e.target.checked });
$('#remind-every').onchange = (e) => apply({ remindEveryMinutes: Number(e.target.value) });
$('#max-reminders').onchange = (e) => apply({ maxReminders: Number(e.target.value) });
$('#send-delay').onchange = (e) => apply({ sendDelaySeconds: Number(e.target.value) });

// ---------- hotkeys ----------
const HOTKEYS = [
  ['talk', 'Talk', 'Answer the selected question by voice.'],
  ['repeat', 'Repeat', 'Say the last message again.'],
  ['panel', 'Show / hide panel', 'Open or close the VoiceBell popup.'],
];
let capturing = null; // hotkey name being recorded

function renderHotkeys() {
  const list = $('#hotkey-list');
  if (!list.children.length) {
    for (const [name, label, hint] of HOTKEYS) {
      const row = document.createElement('div');
      row.className = 'hotkey';
      row.dataset.name = name;
      row.innerHTML = `<div class="label"><span></span><span class="muted"></span></div><kbd></kbd><button class="ghost" data-change>Change</button><button class="ghost" data-reset>Reset</button>`;
      row.querySelector('.label span').textContent = label;
      row.querySelector('.label .muted').textContent = hint;
      row.querySelector('[data-change]').onclick = () => startCapture(name);
      row.querySelector('[data-reset]').onclick = () => saveHotkey(name, null);
      list.append(row);
    }
  }
  for (const row of list.children) {
    const name = row.dataset.name;
    const kbd = row.querySelector('kbd');
    if (capturing === name) continue;
    kbd.className = '';
    kbd.textContent = S.hotkeys.active[name] ? nice(S.hotkeys.active[name]) : 'none free';
  }
}

async function startCapture(name) {
  stopCapture();
  capturing = name;
  await vb.pauseHotkeys();
  const kbd = $(`.hotkey[data-name="${name}"] kbd`);
  kbd.className = 'capture';
  kbd.textContent = 'Press keys…';
  setMsg('#hotkey-msg', 'Press the new key combination, with Ctrl, Alt, Shift or Win. Esc cancels.');
}

function stopCapture() {
  if (!capturing) return;
  capturing = null;
  vb.resumeHotkeys().then(render);
  setMsg('#hotkey-msg', '');
}

async function saveHotkey(name, combo) {
  capturing = null;
  const r = await vb.setHotkey(name, combo);
  render(r.state);
  setMsg('#hotkey-msg', r.error || (combo === null ? 'Back to the default.' : `Saved: ${nice(combo)}`), r.error ? 'err' : 'ok');
}

// KeyboardEvent -> Electron accelerator ("Control+Alt+Space"), or null if it's only modifiers.
function accelerator(e) {
  const code = e.code;
  let key = null;
  if (/^Key[A-Z]$/.test(code)) key = code.slice(3);
  else if (/^Digit\d$/.test(code)) key = code.slice(5);
  else if (/^Numpad\d$/.test(code)) key = `num${code.slice(6)}`;
  else if (/^F([1-9]|1\d|2[0-4])$/.test(code)) key = code;
  else {
    key = {
      Space: 'Space', Backquote: '`', Minus: '-', Equal: '=', BracketLeft: '[', BracketRight: ']', Backslash: '\\',
      Semicolon: ';', Quote: "'", Comma: ',', Period: '.', Slash: '/', Enter: 'Enter', Tab: 'Tab', Backspace: 'Backspace',
      Delete: 'Delete', Insert: 'Insert', Home: 'Home', End: 'End', PageUp: 'PageUp', PageDown: 'PageDown',
      ArrowUp: 'Up', ArrowDown: 'Down', ArrowLeft: 'Left', ArrowRight: 'Right', Pause: 'Pause',
    }[code] || null;
  }
  if (!key) return null;
  const mods = [];
  if (e.ctrlKey) mods.push('Control');
  if (e.altKey) mods.push('Alt');
  if (e.shiftKey) mods.push('Shift');
  if (e.metaKey) mods.push('Super');
  return { combo: [...mods, key].join('+'), mods: mods.length, fkey: /^F\d+$/.test(key) };
}

window.addEventListener('keydown', (e) => {
  if (!capturing) return;
  e.preventDefault();
  e.stopPropagation();
  if (e.key === 'Escape' && !e.ctrlKey && !e.altKey && !e.shiftKey && !e.metaKey) return stopCapture();
  const a = accelerator(e);
  if (!a) return; // still holding modifiers
  if (!a.mods && !a.fkey) return setMsg('#hotkey-msg', 'Add Ctrl, Alt, Shift or Win so normal typing isn\'t caught.', 'err');
  saveHotkey(capturing, a.combo);
}, true);
window.addEventListener('blur', () => stopCapture());

// ---------- about ----------
$('#open-config').onclick = () => vb.openPath('config');
$('#open-log').onclick = () => vb.openPath('log');
$('#open-data').onclick = () => vb.openPath('data');
for (const page of ['home', 'releases', 'issues', 'license']) $(`#repo-${page}`).onclick = () => vb.openRepo(page);

// ---------- phone (Telegram) ----------
function renderPhone(s) {
  const pairing = Boolean(s.pairing);
  $('#step-token').hidden = s.hasToken && (s.paired || pairing);
  $('#step-pair').hidden = !pairing;
  $('#step-done').hidden = !s.paired || pairing;
  $('#phone-settings').hidden = !s.paired;
  if (pairing) {
    $('#qr').src = s.pairing.qr;
    $('#code').textContent = s.pairing.code;
    $('#bot-link').textContent = `@${s.bot}`;
    $('#bot-link').onclick = () => tg.openLink(s.pairing.link);
  }
  if (s.paired) $('#paired-label').textContent = `Linked to ${s.chatName || 'your Telegram'}${s.bot ? ` via @${s.bot}` : ''}`;
  for (const r of $$('input[name=when]')) r.checked = r.value === s.when;
  $('#voice-notes').checked = s.voiceNotes;
  $('#voice-notes').disabled = !s.ffmpeg;
  $('#ffmpeg-note').hidden = s.ffmpeg;
  setValue($('#away-min'), s.awayAfterMinutes);
  if (s.error) setMsg('#token-msg', s.error, 'err');
}

$('#connect').onclick = async () => {
  const btn = $('#connect');
  btn.disabled = true;
  setMsg('#token-msg', 'Checking…');
  try {
    renderPhone(await tg.connect($('#token').value));
    $('#token').value = '';
    setMsg('#token-msg', '');
  } catch (e) {
    setMsg('#token-msg', cleanErr(e), 'err');
  } finally {
    btn.disabled = false;
  }
};
$('#token').onkeydown = (e) => { if (e.key === 'Enter') $('#connect').click(); };
$('#test').onclick = async () => {
  try { await tg.test(); setMsg('#done-msg', 'Sent. Check your phone.', 'ok'); } catch (e) { setMsg('#done-msg', cleanErr(e), 'err'); }
};
$('#repair').onclick = async () => renderPhone(await tg.repair());
$('#unpair').onclick = async () => { if (confirm('Disconnect your phone and forget the bot token?')) renderPhone(await tg.unpair()); };
for (const r of $$('input[name=when]')) r.onchange = async () => renderPhone(await tg.settings({ when: r.value }));
$('#voice-notes').onchange = async (e) => renderPhone(await tg.settings({ voiceNotes: e.target.checked }));
$('#away-min').onchange = async (e) => renderPhone(await tg.settings({ awayAfterMinutes: Number(e.target.value) }));
tg.onStatus(renderPhone);
tg.status().then(renderPhone);

// ---------- start ----------
vb.onSection(showSection);
showSection(location.hash.slice(1));
vb.onUpdate(render);
vb.get().then(render);
