// Keeps the model download cache healthy.
//
// transformers.js writes each model file straight to its final path. If the
// app is closed or crashes mid-download, a half-written file is left behind,
// and every later start loads it and fails (e.g. "Protobuf parsing failed").
//
// Two defenses:
// 1. A small journal (.voicebell-downloads.json in the cache folder) lists
//    every file a download has started for, with its expected size. On the
//    next start, any listed file with the wrong size is deleted, so it is
//    downloaded again. A download that ends short throws, and transformers.js
//    then deletes the partial file itself.
// 2. repairModel(): if a model still fails to load with an error that means
//    "corrupt file", its cache folder is deleted so a retry downloads it fresh.
import fs from 'node:fs';
import path from 'node:path';

const JOURNAL = '.voicebell-downloads.json';

export const CORRUPT_RE = /protobuf|parsing failed|unexpected end of (json|data|input)|in json at position|is not valid json|unexpected eof|truncated/i;

function journalPath(cacheDir) {
  return path.join(cacheDir, JOURNAL);
}

function readJournal(cacheDir) {
  try {
    const data = JSON.parse(fs.readFileSync(journalPath(cacheDir), 'utf8'));
    return data && typeof data === 'object' ? data : {};
  } catch {
    return {};
  }
}

function writeJournal(cacheDir, entries) {
  try {
    if (Object.keys(entries).length === 0) {
      fs.rmSync(journalPath(cacheDir), { force: true });
      return;
    }
    fs.mkdirSync(cacheDir, { recursive: true });
    const tmp = journalPath(cacheDir) + '.tmp';
    fs.writeFileSync(tmp, JSON.stringify(entries, null, 1));
    fs.renameSync(tmp, journalPath(cacheDir));
  } catch {
    // The journal is a safety net; never let it break loading.
  }
}

function fileSize(file) {
  try { return fs.statSync(file).size; } catch { return -1; }
}

// Map a Hugging Face download URL to the file transformers.js caches it as.
// https://huggingface.co/<org>/<repo>/resolve/<revision>/<file>
//   -> <cacheDir>/<org>/<repo>/<file>              (revision "main")
//   -> <cacheDir>/<org>/<repo>/<revision>/<file>   (any other revision)
export function cachePathFor(cacheDir, url) {
  let u;
  try { u = new URL(url); } catch { return null; }
  if (!/(^|\.)huggingface\.co$/i.test(u.hostname)) return null;
  const i = u.pathname.indexOf('/resolve/');
  if (i < 0) return null;
  const model = decodeURIComponent(u.pathname.slice(1, i));
  const rest = u.pathname.slice(i + '/resolve/'.length).split('/').map(decodeURIComponent);
  const revision = rest.shift();
  if (!model || !revision || rest.length === 0) return null;
  const parts = revision === 'main' ? [model, ...rest] : [model, revision, ...rest];
  const file = path.resolve(cacheDir, ...parts);
  // Stay inside the cache folder no matter what the URL says.
  if (!file.startsWith(path.resolve(cacheDir) + path.sep)) return null;
  return file;
}

/**
 * Delete files whose download was interrupted. Call before loading models.
 * Returns the deleted paths.
 * @param {string} cacheDir
 * @param {{ trustUnknown?: boolean }} [opts] trustUnknown: keep files whose
 *   size was not known (used after a model has loaded fine).
 */
export function cleanInterrupted(cacheDir, { trustUnknown = false } = {}) {
  const entries = readJournal(cacheDir);
  const deleted = [];
  const root = path.resolve(cacheDir) + path.sep;
  for (const [file, expected] of Object.entries(entries)) {
    if (!path.resolve(file).startsWith(root)) continue; // never touch outside the cache
    const size = fileSize(file);
    const ok = size >= 0 && (typeof expected === 'number' ? size === expected : trustUnknown);
    if (!ok && size >= 0) {
      try { fs.rmSync(file, { force: true }); deleted.push(file); } catch { /* ignore */ }
    }
  }
  writeJournal(cacheDir, {});
  return deleted;
}

/**
 * Wrap global fetch so every model download is journaled and checked for
 * length. Returns a function that removes the wrapper.
 * @param {string} cacheDir
 * @param {(p: {file: string, loaded: number, total: number|null, done: boolean}) => void} [onProgress]
 *   Called while a model file downloads (at most about 4 times a second per file).
 */
export function guardDownloads(cacheDir, onProgress) {
  const realFetch = globalThis.fetch;
  globalThis.fetch = async function guardedFetch(input, init) {
    const response = await realFetch(input, init);
    const url = typeof input === 'string' ? input : input?.url;
    const file = url && cachePathFor(cacheDir, url);
    if (!file || response.status !== 200 || !response.body) return response;

    // With compression, Content-Length is the compressed size, not the file's.
    const encoded = (response.headers.get('content-encoding') || 'identity') !== 'identity';
    const length = Number(response.headers.get('content-length'));
    const expected = !encoded && Number.isFinite(length) && length > 0 ? length : null;

    const entries = readJournal(cacheDir);
    entries[file] = expected;
    writeJournal(cacheDir, entries);

    let received = 0;
    let lastReport = 0;
    const report = (done) => {
      const now = Date.now();
      if (!done && now - lastReport < 250) return;
      lastReport = now;
      try { onProgress?.({ file, loaded: received, total: expected, done }); } catch { /* never break a download */ }
    };
    report(false);
    const reader = response.body.getReader();
    const body = new ReadableStream({
      async pull(controller) {
        try {
          const { done, value } = await reader.read();
          if (done) {
            report(true);
            if (expected !== null && received !== expected) {
              controller.error(new Error(`download of ${path.basename(file)} ended early (${received} of ${expected} bytes)`));
            } else {
              controller.close();
            }
            return;
          }
          received += value.byteLength;
          report(false);
          controller.enqueue(value);
        } catch (err) {
          report(true);
          controller.error(err);
        }
      },
      cancel(reason) { report(true); return reader.cancel(reason); },
    });
    return new Response(body, { status: response.status, statusText: response.statusText, headers: response.headers });
  };
  return () => { globalThis.fetch = realFetch; };
}

/**
 * Delete one model's cache folder (e.g. "onnx-community/whisper-base") so it
 * downloads fresh. Only ever deletes inside cacheDir.
 */
export function deleteModel(cacheDir, repo) {
  const root = path.resolve(cacheDir);
  const dir = path.resolve(root, ...String(repo).split('/'));
  if (!dir.startsWith(root + path.sep)) return false;
  fs.rmSync(dir, { recursive: true, force: true });
  return true;
}
