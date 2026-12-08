// VoiceBell panel: shows messages, plays the voice, records voice answers.
const MIC = '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round"><rect x="9" y="3" width="6" height="11" rx="3"/><path d="M5 11a7 7 0 0 0 14 0M12 18v3"/></svg>';
const COPY = '<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><rect x="9" y="9" width="12" height="12" rx="2"/><path d="M5 15V5a2 2 0 0 1 2-2h10"/></svg>';
const CLIP = '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="M21 11.5l-8.5 8.5a5 5 0 0 1-7-7L14 4.5a3.5 3.5 0 0 1 5 5L10.5 18a2 2 0 0 1-3-3l8-8"/></svg>';
const $ = (s) => document.querySelector(s);
const list = $('#list');
const els = new Map(); // item id -> element
const attached = new Map(); // question id -> [file paths you attached]
let selected = null;
let lastState = { items: [] };
const baseName = (p) => String(p).split(/[\\/]/).pop();

function copyText(btn, text) {
  bell.copy(text);
  const old = btn.innerHTML;
  btn.textContent = '✓';
  setTimeout(() => { btn.innerHTML = old; }, 1200);
}

// ---------- rendering ----------
let modelStatus = ''; // e.g. "downloading voice 45%" while models load
function showStatus() {
  $('#status').textContent = lastState.muted ? 'muted' : modelStatus;
}
bell.on('models', ({ summary }) => { modelStatus = summary || ''; showStatus(); });

bell.on('state', (state) => {
  lastState = state;
  showStatus();
  const k = state.hotkeys;
  $('#keys').innerHTML = `<kbd>${k.talk}</kbd> talk · <kbd>${k.repeat}</kbd> repeat · <kbd>${k.panel}</kbd> show/hide`;
  $('#clear').hidden = !state.items.some((i) => i.kind !== 'question');
  const mute = $('#mute');
  mute.innerHTML = state.muted ? SPEAKER_OFF : SPEAKER_ON;
  mute.classList.toggle('on', state.muted);
  mute.title = state.muted ? 'Voice is muted. Click to turn it back on.' : 'Mute voice (you still get the chime and the popup)';

  const ids = new Set(state.items.map((i) => i.id));
  for (const [id, el] of els) if (!ids.has(id)) { el.remove(); els.delete(id); if (selected === id) select(null); }
  for (const it of state.items) {
    let el = els.get(it.id);
    if (!el) { el = renderItem(it); els.set(it.id, el); list.prepend(el); }
    updateItem(el, it);
  }
  if (!selected || !els.has(selected)) {
    const q = state.items.find((i) => i.kind === 'question' && i.status === 'waiting');
    if (q) select(q.id);
  }
  resize();
});

// ---------- voice controls ----------
const SPEAKER_ON = '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M11 5 6 9H3v6h3l5 4z"/><path d="M15.5 8.5a5 5 0 0 1 0 7M18.5 5.5a9 9 0 0 1 0 13"/></svg>';
const SPEAKER_OFF = '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M11 5 6 9H3v6h3l5 4z"/><path d="m22 9-6 6M16 9l6 6"/></svg>';
$('#stop').onclick = () => bell.stopVoice();
$('#mute').onclick = () => bell.setMuted(!lastState.muted);
bell.on('speaking', (on) => { $('#stop').hidden = !on; });

bell.on('status', ({ error }) => {
  const e = $('#err');
  e.hidden = !error;
  e.textContent = error || '';
  resize();
});

function renderItem(it) {
  const el = document.createElement('div');
  el.className = `item ${it.kind}`;
  el.dataset.id = it.id;
  const tag = it.kind === 'question' ? 'question' : it.kind === 'done' ? 'finished' : 'note';
  el.innerHTML = `
    <div class="meta"><span class="from"></span><span class="tag">${tag}</span><span class="time"></span>
      <button class="icon-btn copy" title="Copy message">${COPY}</button><button class="icon-btn x" title="Dismiss">✕</button></div>
    <div class="msg"></div>`;
  el.querySelector('.from').textContent = it.from;
  el.querySelector('.time').textContent = new Date(it.createdAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
  el.querySelector('.msg').textContent = it.message;
  el.querySelector('.x').onclick = (e) => { e.stopPropagation(); bell.dismiss(it.id); };
  el.querySelector('.copy').onclick = (e) => { e.stopPropagation(); copyText(e.currentTarget, it.message); };

  if (it.images?.length) {
    const box = document.createElement('div');
    box.className = `imgs${it.images.length > 1 ? ' many' : ''}`;
    it.images.forEach((_, i) => {
      const img = document.createElement('img');
      img.src = `vbimg://${it.id}/${i}`;
      img.title = 'Open full size';
      img.onload = resize;
      img.onclick = (e) => { e.stopPropagation(); bell.openImage(it.id, i); };
      box.append(img);
    });
    el.append(box);
  }
  if (it.files?.length) {
    const box = document.createElement('div');
    box.className = 'files';
    for (const p of it.files) {
      const chip = document.createElement('button');
      chip.className = 'chip';
      chip.textContent = `📄 ${baseName(p)}`;
      chip.title = `Show in folder: ${p}`;
      chip.onclick = (e) => { e.stopPropagation(); bell.revealFile(p); };
      box.append(chip);
    }
    el.append(box);
  }
  if (it.details) {
    const d = document.createElement('details');
    d.innerHTML = `<summary>Details <button class="icon-btn copy-d" title="Copy details">${COPY}</button></summary><pre></pre>`;
    d.querySelector('pre').textContent = it.details;
    d.querySelector('.copy-d').onclick = (e) => { e.preventDefault(); e.stopPropagation(); copyText(e.currentTarget, it.details); };
    d.ontoggle = resize;
    el.append(d);
  }
  if (it.kind === 'question') {
    if (it.options.length) {
      const opts = document.createElement('div');
      opts.className = 'options';
      it.options.forEach((o, i) => {
        const b = document.createElement('button');
        b.className = 'opt';
        b.textContent = `${i + 1}. ${o}`;
        b.onclick = () => bell.answer(it.id, o, 'clicked', attached.get(it.id) || []);
        opts.append(b);
      });
      el.append(opts);
    }
    const reply = document.createElement('div');
    reply.className = 'reply';
    reply.innerHTML = `<input placeholder="Type an answer… (Ctrl+V pastes screenshots)" /><button class="btn attach" title="Attach files or screenshots">${CLIP}</button><button class="btn mic" title="Answer by voice">${MIC}</button><button class="btn send">Send</button>`;
    const input = reply.querySelector('input');
    const sendIt = () => {
      const files = attached.get(it.id) || [];
      if (input.value.trim() || files.length) bell.answer(it.id, input.value, 'typed', files);
    };
    reply.querySelector('.send').onclick = sendIt;
    input.onkeydown = (e) => { if (e.key === 'Enter') sendIt(); };
    input.oninput = () => bell.typing(it.id); // started replying: stop reading this one out
    input.onfocus = () => select(it.id);
    input.onpaste = (e) => {
      const files = [...(e.clipboardData?.files || [])];
      if (files.length) { e.preventDefault(); addFiles(it.id, files); }
    };
    reply.querySelector('.attach').onclick = async () => addPaths(it.id, await bell.pickFiles());
    reply.querySelector(".mic").onclick = () => bell.talk(it.id);
    el.append(reply);
    const att = document.createElement('div');
    att.className = 'files attach-list';
    el.append(att);
    el.ondragover = (e) => { e.preventDefault(); el.classList.add('drop'); };
    el.ondragleave = () => el.classList.remove('drop');
    el.ondrop = (e) => { e.preventDefault(); el.classList.remove('drop'); addFiles(it.id, [...e.dataTransfer.files]); };
    const hint = document.createElement('div');
    hint.className = 'hint';
    el.append(hint);
  }
  el.onclick = () => { if (it.kind === 'question') select(it.id); };
  return el;
}

function updateItem(el, it) {
  el.classList.toggle('answered', it.status === 'answered');
  const hint = el.querySelector('.hint');
  if (hint) hint.textContent = el.classList.contains('selected') && it.status === 'waiting' ? `Press ${lastState.hotkeys.talk} and just talk — it stops when you go quiet.` : '';
  if (it.status === 'answered' && !el.querySelector('.done-answer')) {
    el.querySelector('.reply')?.remove();
    el.querySelector('.options')?.remove();
    el.querySelector('.countdown')?.remove();
    el.querySelector('.attach-list')?.remove();
    attached.delete(it.id);
    const a = document.createElement('div');
    a.className = 'done-answer';
    const n = it.answerFiles?.length || 0;
    a.textContent = `✓ Sent: ${it.answer || ''}${n ? `${it.answer ? ' · ' : ''}📎 ${n} file${n > 1 ? 's' : ''}` : ''}`;
    el.append(a);
  }
}

// ---------- attaching files to an answer ----------
async function addFiles(id, files) {
  const paths = [];
  for (const f of files) {
    let p = bell.pathForFile(f);
    if (!p) p = await bell.savePasted(f.name || `screenshot.${(f.type.split('/')[1] || 'png')}`, new Uint8Array(await f.arrayBuffer()));
    paths.push(p);
  }
  addPaths(id, paths);
}

function addPaths(id, paths) {
  if (!paths?.length) return;
  const list = attached.get(id) || [];
  for (const p of paths) if (!list.includes(p) && list.length < 10) list.push(p);
  attached.set(id, list);
  renderAttached(id);
  select(id);
}

function renderAttached(id) {
  const box = els.get(id)?.querySelector('.attach-list');
  if (!box) return;
  box.innerHTML = '';
  for (const p of attached.get(id) || []) {
    const chip = document.createElement('span');
    chip.className = 'chip';
    chip.textContent = `📎 ${baseName(p)}`;
    chip.title = p;
    const x = document.createElement('button');
    x.textContent = '✕';
    x.title = 'Remove';
    x.onclick = (e) => { e.stopPropagation(); attached.set(id, attached.get(id).filter((q) => q !== p)); renderAttached(id); };
    chip.append(x);
    box.append(chip);
  }
  resize();
}

// Dropping a file anywhere on the panel attaches it to the selected question.
document.addEventListener('dragover', (e) => e.preventDefault());
document.addEventListener('drop', (e) => {
  e.preventDefault();
  if (selected && e.dataTransfer?.files.length) addFiles(selected, [...e.dataTransfer.files]);
});

function select(id) {
  selected = id;
  for (const [i, el] of els) el.classList.toggle('selected', i === id);
  bell.select(id);
  for (const it of lastState.items) { const el = els.get(it.id); if (el) updateItem(el, it); }
}

function resize() {
  requestAnimationFrame(() => bell.height($('#panel').getBoundingClientRect().height + 12));
}
new ResizeObserver(resize).observe($('#panel'));

$('#hide').onclick = () => bell.hide();
$('#gear').onclick = () => bell.openSettings();
$('#clear').onclick = () => bell.clearDone();

// ---------- audio out ----------
let ctx = null;
let current = null;
const audioCtx = () => (ctx ||= new AudioContext());

bell.on('chime', (kind) => {
  const ac = audioCtx();
  const notes = kind === 'question' ? [660, 880] : [880, 660];
  notes.forEach((f, i) => {
    const o = ac.createOscillator();
    const g = ac.createGain();
    const t = ac.currentTime + i * 0.13;
    o.frequency.value = f;
    o.type = 'sine';
    g.gain.setValueAtTime(0, t);
    g.gain.linearRampToValueAtTime(0.18, t + 0.02);
    g.gain.exponentialRampToValueAtTime(0.001, t + 0.35);
    o.connect(g).connect(ac.destination);
    o.start(t);
    o.stop(t + 0.4);
  });
});

bell.on('play', ({ pcm, sampleRate }) => {
  const ac = audioCtx();
  const bytes = new Uint8Array(pcm).slice(); // copy so it's aligned
  const i16 = new Int16Array(bytes.buffer, 0, bytes.byteLength >> 1);
  const buf = ac.createBuffer(1, i16.length, sampleRate);
  const ch = buf.getChannelData(0);
  for (let i = 0; i < i16.length; i++) ch[i] = i16[i] / 32768;
  const src = ac.createBufferSource();
  src.buffer = buf;
  src.connect(ac.destination);
  src.onended = () => { if (current === src) current = null; bell.played(); };
  current = src;
  src.start(ac.currentTime + 0.35); // after the chime
});

bell.on('stop-audio', () => { try { current?.stop(); } catch {} current = null; });

// ---------- voice answers ----------
let rec = null;

bell.on('start-recording', async ({ id }) => {
  select(id);
  const el = els.get(id);
  const mic = el?.querySelector('.mic');
  try {
    const stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true, channelCount: 1 } });
    const ac = new AudioContext({ sampleRate: 16000 });
    const source = ac.createMediaStreamSource(stream);
    const proc = ac.createScriptProcessor(4096, 1, 1);
    const chunks = [];
    const started = performance.now();
    let heard = false;
    let lastLoud = performance.now();
    rec = { id, stop: null };
    proc.onaudioprocess = (e) => {
      const data = e.inputBuffer.getChannelData(0);
      chunks.push(new Float32Array(data));
      let sum = 0;
      for (let i = 0; i < data.length; i++) sum += data[i] * data[i];
      const rms = Math.sqrt(sum / data.length);
      const now = performance.now();
      if (rms > 0.015) { heard = true; lastLoud = now; }
      if ((heard && now - lastLoud > 1600) || (!heard && now - started > 7000) || now - started > 60000) rec?.stop();
    };
    source.connect(proc);
    proc.connect(ac.destination);
    mic?.classList.add('rec');
    if (mic) mic.innerHTML = "■";
    setHint(el, 'Listening… stops when you go quiet (or press the hotkey).');

    rec.stop = async () => {
      if (!rec || rec.stopping) return;
      rec.stopping = true;
      proc.disconnect(); source.disconnect();
      stream.getTracks().forEach((t) => t.stop());
      ac.close();
      mic?.classList.remove('rec');
      if (mic) mic.innerHTML = MIC;
      rec = null;
      const total = chunks.reduce((n, c) => n + c.length, 0);
      const audio = new Float32Array(total);
      let off = 0;
      for (const c of chunks) { audio.set(c, off); off += c.length; }
      if (!heard) { setHint(el, "Didn't hear anything. Press the hotkey to try again."); bell.transcribe(id, new Float32Array(0)); return; }
      setHint(el, 'Turning speech into text…');
      const { text } = await bell.transcribe(id, audio);
      if (!text) return setHint(el, "Couldn't make that out. Press the hotkey to try again.");
      startCountdown(id, text);
    };
  } catch (err) {
    rec = null;
    bell.recordingFailed(err.message || String(err));
    setHint(el, `Microphone error: ${err.message}`);
  }
});

bell.on('stop-recording', () => rec?.stop());

function setHint(el, text) {
  const h = el?.querySelector('.hint');
  if (h) h.textContent = text;
  resize();
}

// After a voice answer: show it, and send it after a few seconds unless cancelled.
let countdown = null;
function startCountdown(id, text) {
  const el = els.get(id);
  if (!el) return;
  const input = el.querySelector('.reply input');
  if (input) input.value = text;
  el.querySelector('.countdown')?.remove();
  const box = document.createElement('div');
  box.className = 'countdown';
  box.innerHTML = '<span></span><button>Edit instead</button>';
  el.append(box);
  let left = lastState.sendDelaySeconds ?? 3;
  const tick = () => {
    box.querySelector('span').textContent = `Sending “${text}” in ${left}…`;
    if (left-- <= 0) { clearInterval(countdown); countdown = null; box.remove(); bell.answer(id, input ? input.value : text, 'voice', attached.get(id) || []); }
  };
  clearInterval(countdown);
  countdown = setInterval(tick, 1000);
  tick();
  setHint(el, `Press ${lastState.hotkeys.talk} to say it again.`);
  bell.countdown({ id });
  box.querySelector('button').onclick = () => { cancelCountdown(id); input?.focus(); };
}

function cancelCountdown(id) {
  clearInterval(countdown);
  countdown = null;
  els.get(id)?.querySelector('.countdown')?.remove();
  bell.cancelCountdown();
  resize();
}
bell.on('cancel-send', ({ id }) => cancelCountdown(id));
