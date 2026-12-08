// Offline checks for src/model-cache.js (no models or network needed).
//   node scripts/test-model-cache.mjs
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { cachePathFor, cleanInterrupted, guardDownloads, deleteModel, CORRUPT_RE } from '../src/model-cache.js';

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'vb-cache-test-'));
const HF = 'https://huggingface.co/onnx-community/whisper-base.en/resolve/main';
let failed = 0;
async function test(name, fn) {
  try { await fn(); console.log(`ok   ${name}`); } catch (err) { failed++; console.log(`FAIL ${name}\n     ${err.message}`); }
}
const journal = () => { try { return JSON.parse(fs.readFileSync(path.join(dir, '.voicebell-downloads.json'), 'utf8')); } catch { return {}; } };

await test('maps download URLs to cache paths', () => {
  assert.equal(cachePathFor(dir, `${HF}/onnx/encoder_model.onnx`), path.join(dir, 'onnx-community', 'whisper-base.en', 'onnx', 'encoder_model.onnx'));
  assert.equal(cachePathFor(dir, 'https://huggingface.co/a/b/resolve/v2/c.json'), path.join(dir, 'a', 'b', 'v2', 'c.json'));
  assert.equal(cachePathFor(dir, 'https://example.com/a/b/resolve/main/c.json'), null);
  assert.equal(cachePathFor(dir, 'https://huggingface.co/a/b/resolve/main/%2e%2e/%2e%2e/%2e%2e/x'), null);
});

await test('cleanInterrupted deletes short files and keeps complete ones', () => {
  const good = path.join(dir, 'm', 'good.bin');
  const bad = path.join(dir, 'm', 'bad.bin');
  const unknown = path.join(dir, 'm', 'unknown.json');
  fs.mkdirSync(path.dirname(good), { recursive: true });
  fs.writeFileSync(good, Buffer.alloc(10));
  fs.writeFileSync(bad, Buffer.alloc(4));
  fs.writeFileSync(unknown, '{"a":');
  fs.writeFileSync(path.join(dir, '.voicebell-downloads.json'), JSON.stringify({ [good]: 10, [bad]: 10, [unknown]: null }));
  const removed = cleanInterrupted(dir);
  assert.deepEqual(removed.sort(), [bad, unknown].sort());
  assert.ok(fs.existsSync(good));
  assert.deepEqual(journal(), {});
});

await test('trustUnknown keeps files whose size was not known', () => {
  const f = path.join(dir, 'm', 'cfg.json');
  fs.writeFileSync(f, '{}');
  fs.writeFileSync(path.join(dir, '.voicebell-downloads.json'), JSON.stringify({ [f]: null }));
  assert.deepEqual(cleanInterrupted(dir, { trustUnknown: true }), []);
  assert.ok(fs.existsSync(f));
});

await test('cleanInterrupted never deletes outside the cache folder', () => {
  const outside = path.join(os.tmpdir(), `vb-outside-${process.pid}.txt`);
  fs.writeFileSync(outside, 'x');
  fs.writeFileSync(path.join(dir, '.voicebell-downloads.json'), JSON.stringify({ [outside]: 999 }));
  cleanInterrupted(dir);
  assert.ok(fs.existsSync(outside));
  fs.rmSync(outside);
});

function fakeResponse(bytes, claimed) {
  return new Response(new ReadableStream({ start(c) { c.enqueue(new Uint8Array(bytes)); c.close(); } }), {
    status: 200, headers: { 'content-length': String(claimed) },
  });
}

await test('guardDownloads journals a download and passes a complete body', async () => {
  const real = globalThis.fetch;
  globalThis.fetch = async () => fakeResponse(8, 8);
  const undo = guardDownloads(dir);
  try {
    const res = await fetch(`${HF}/config.json`);
    assert.equal((await res.arrayBuffer()).byteLength, 8);
    const file = path.join(dir, 'onnx-community', 'whisper-base.en', 'config.json');
    assert.equal(journal()[file], 8);
  } finally { undo(); globalThis.fetch = real; }
});

await test('guardDownloads fails a body that ends early', async () => {
  const real = globalThis.fetch;
  globalThis.fetch = async () => fakeResponse(5, 8);
  const undo = guardDownloads(dir);
  try {
    const res = await fetch(`${HF}/onnx/encoder_model.onnx`);
    await assert.rejects(res.arrayBuffer());
  } finally { undo(); globalThis.fetch = real; }
});

await test('guardDownloads ignores non-model URLs', async () => {
  cleanInterrupted(dir, { trustUnknown: true });
  const real = globalThis.fetch;
  globalThis.fetch = async () => fakeResponse(3, 3);
  const undo = guardDownloads(dir);
  try {
    await (await fetch('https://api.telegram.org/x')).arrayBuffer();
    assert.deepEqual(journal(), {});
  } finally { undo(); globalThis.fetch = real; }
});

await test('deleteModel only deletes inside the cache folder', () => {
  fs.mkdirSync(path.join(dir, 'org', 'model'), { recursive: true });
  assert.equal(deleteModel(dir, 'org/model'), true);
  assert.ok(!fs.existsSync(path.join(dir, 'org', 'model')));
  assert.equal(deleteModel(dir, '../../etc'), false);
  assert.equal(deleteModel(dir, path.resolve(dir, '..')), false);
});

await test('corrupt-file errors are recognised', () => {
  assert.ok(CORRUPT_RE.test('Load model from x.onnx failed:Protobuf parsing failed.'));
  assert.ok(CORRUPT_RE.test('Unexpected end of JSON input'));
  assert.ok(!CORRUPT_RE.test('fetch failed'));
  assert.ok(!CORRUPT_RE.test('getaddrinfo ENOTFOUND huggingface.co'));
});

fs.rmSync(dir, { recursive: true, force: true });
console.log(failed ? `\n${failed} failed` : '\nall passed');
process.exit(failed ? 1 : 0);
