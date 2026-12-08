#!/usr/bin/env node
// Ring VoiceBell from any script or hook.
//   node bell.mjs notify "Build finished" [--from "My script"]
//   node bell.mjs notify "Render done" --image C:\renders\shot.png --file C:\renders\log.txt
//   node bell.mjs ask "Deploy now?" --options "Yes|No"     (prints the answer, then any attached files)
// --image and --file can be repeated. Options are split on | (or on commas if there is no |).
import http from 'node:http';
import path from 'node:path';

const [cmd, text, ...rest] = process.argv.slice(2);
const flag = (name) => { const i = rest.indexOf(`--${name}`); return i >= 0 ? rest[i + 1] : undefined; };
const many = (name) => rest.flatMap((a, i) => (a === `--${name}` && rest[i + 1] ? [path.resolve(rest[i + 1])] : []));
if (!['notify', 'ask'].includes(cmd) || !text) {
  console.error('usage: node bell.mjs notify "message" [--from NAME] [--image PATH] [--file PATH]\n       node bell.mjs ask "question" [--options "A|B"] [--from NAME] [--image PATH] [--file PATH]');
  process.exit(2);
}
const opts = flag('options');
const options = opts?.split(opts.includes('|') ? '|' : ',').map((s) => s.trim()).filter(Boolean);
const body = JSON.stringify({ message: text, from: flag('from') || 'Script', options, images: many('image'), files: many('file') });
const req = http.request({ host: '127.0.0.1', port: Number(process.env.VOICEBELL_PORT) || 47821, path: `/${cmd}`, method: 'POST', headers: { 'Content-Type': 'application/json', 'X-VoiceBell': '1' } }, (res) => {
  let out = '';
  res.on('data', (c) => (out += c));
  res.on('end', () => {
    const r = JSON.parse(out);
    if (r.skippedFiles?.length) console.error(`skipped: ${r.skippedFiles.join(', ')}`);
    if (cmd === 'ask') {
      console.log(r.answer ?? (r.dismissed ? '(dismissed)' : '(no answer)'));
      for (const f of r.files || []) console.log(`attached: ${f}`);
    }
    process.exit(res.statusCode < 400 ? 0 : 1);
  });
});
req.on('error', (e) => { console.error(`VoiceBell is not running (${e.message})`); process.exit(1); });
req.setTimeout(0);
req.end(body);
