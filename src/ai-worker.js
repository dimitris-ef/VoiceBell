// One background thread for the free local AI: Kokoro (voice) and Whisper
// (speech-to-text). They share one thread because onnxruntime crashes when it
// runs in two threads at once.
//
// In:  init {cacheDir, sttModel} · speak {id, text, voice, speed} · transcribe {id, audio}
// Out: tts-ready · stt-ready · init-error {what, message} · log {message}
//      model-state {what: 'voice'|'stt', state: 'loading'}
//      model-progress {what, file, loaded, total, done}
//      audio {id, pcm, sampleRate} · speak-error {id, message}
//      text {id, text} · transcribe-error {id, message}
import { parentPort } from 'node:worker_threads';
import path from 'node:path';
import { cleanInterrupted, guardDownloads, deleteModel, CORRUPT_RE } from './model-cache.js';

let tts = null;
let asr = null;
let chain = Promise.resolve(); // one job at a time
let ttsReady = null;
let sttReady = null;

parentPort.on('message', (msg) => {
  if (msg.type === 'init') init(msg);
  else if (msg.type === 'speak') chain = chain.then(() => speak(msg));
  else if (msg.type === 'transcribe') chain = chain.then(() => transcribe(msg));
});

const KOKORO = 'onnx-community/Kokoro-82M-v1.0-ONNX';
const log = (message) => parentPort.postMessage({ type: 'log', message });

async function transformers(cacheDir) {
  const mod = await import('@huggingface/transformers');
  mod.env.cacheDir = cacheDir;
  return mod;
}

// Load a model. If it fails because a cached file is corrupt, delete that
// model's cache folder and try once more (it downloads fresh).
async function loadWithRepair(cacheDir, repo, what, load) {
  try {
    await load();
  } catch (err) {
    const message = err?.message || String(err);
    if (!CORRUPT_RE.test(message) || !deleteModel(cacheDir, repo)) throw err;
    log(`${what} model files look damaged (${message.length > 100 ? "…" + message.slice(-100) : message}); downloading them again`);
    await load();
  }
  // Loaded fine: every file it downloaded is good, so clear the journal.
  cleanInterrupted(cacheDir, { trustUnknown: true });
}

function init({ cacheDir, sttModel }) {
  const removed = cleanInterrupted(cacheDir);
  if (removed.length) log(`removed ${removed.length} half-downloaded model file(s); they will download again`);
  // Which model a downloaded file belongs to, for the progress shown in Settings.
  const owner = (file) => {
    for (const [what, repo] of [['voice', KOKORO], ['stt', sttModel]]) {
      const dir = path.resolve(cacheDir, ...String(repo).split('/')) + path.sep;
      if (file.startsWith(dir)) return what;
    }
    return null;
  };
  guardDownloads(cacheDir, ({ file, loaded, total, done }) => {
    const what = owner(file);
    if (what) parentPort.postMessage({ type: 'model-progress', what, file: path.basename(file), loaded, total, done });
  });
  ttsReady = (async () => {
    try {
      const t0 = Date.now();
      parentPort.postMessage({ type: 'model-state', what: 'voice', state: 'loading' });
      await transformers(cacheDir);
      const { KokoroTTS } = await import('kokoro-js');
      await loadWithRepair(cacheDir, KOKORO, 'voice', async () => {
        tts = await KokoroTTS.from_pretrained(KOKORO, { dtype: 'fp32', device: 'cpu' });
        await tts.generate('Ready.', { voice: 'af_heart' }); // warm-up
      });
      parentPort.postMessage({ type: 'tts-ready', loadMs: Date.now() - t0 });
    } catch (err) {
      tts = null;
      parentPort.postMessage({ type: 'init-error', what: 'voice', message: err?.message || String(err) });
    }
  })();
  // Load Whisper after Kokoro so the first announcement isn't delayed.
  sttReady = ttsReady.then(async () => {
    try {
      const t0 = Date.now();
      parentPort.postMessage({ type: 'model-state', what: 'stt', state: 'loading' });
      const { pipeline } = await transformers(cacheDir);
      await loadWithRepair(cacheDir, sttModel, 'speech-to-text', async () => {
        asr = await pipeline('automatic-speech-recognition', sttModel, { dtype: 'fp32', device: 'cpu' });
        await asr(new Float32Array(16000)); // warm-up with 1s of silence
      });
      parentPort.postMessage({ type: 'stt-ready', loadMs: Date.now() - t0 });
    } catch (err) {
      asr = null;
      parentPort.postMessage({ type: 'init-error', what: 'speech-to-text', message: err?.message || String(err) });
    }
  });
  chain = chain.then(() => ttsReady);
}

async function speak({ id, text, voice, speed }) {
  try {
    if (!tts) throw new Error('voice not loaded');
    const out = await tts.generate(text, { voice, speed });
    const f32 = out.audio;
    const pcm = new Int16Array(f32.length);
    for (let i = 0; i < f32.length; i++) {
      const v = Math.max(-1, Math.min(1, f32[i]));
      pcm[i] = v < 0 ? v * 32768 : v * 32767;
    }
    parentPort.postMessage({ type: 'audio', id, pcm: pcm.buffer, sampleRate: out.sampling_rate }, [pcm.buffer]);
  } catch (err) {
    parentPort.postMessage({ type: 'speak-error', id, message: err?.message || String(err) });
  }
}

async function transcribe({ id, audio }) {
  try {
    await sttReady;
    if (!asr) throw new Error('speech-to-text not loaded');
    const out = await asr(audio);
    parentPort.postMessage({ type: 'text', id, text: String(out?.text || '').trim() });
  } catch (err) {
    parentPort.postMessage({ type: 'transcribe-error', id, message: err?.message || String(err) });
  }
}
