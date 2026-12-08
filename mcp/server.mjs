#!/usr/bin/env node
// VoiceBell MCP server (stdio). Gives AI tools two tools:
//   notify_user - say something out loud ("I finished X") and show it in the panel
//   ask_user    - ask a question out loud and WAIT for the spoken/typed answer
// It talks to the VoiceBell app on 127.0.0.1 and starts the app if it isn't running.
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { z } from 'zod';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const appDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const PORT = Number(process.env.VOICEBELL_PORT) || 47821;

function call(method, urlPath, body) {
  return new Promise((resolve, reject) => {
    const data = body ? JSON.stringify(body) : null;
    const req = http.request(
      { host: '127.0.0.1', port: PORT, path: urlPath, method, headers: { 'Content-Type': 'application/json', 'X-VoiceBell': '1', ...(data && { 'Content-Length': Buffer.byteLength(data) }) } },
      (res) => {
        let out = '';
        res.on('data', (c) => (out += c));
        res.on('end', () => {
          try {
            const json = JSON.parse(out);
            res.statusCode >= 400 ? reject(new Error(json.error || `HTTP ${res.statusCode}`)) : resolve(json);
          } catch (e) { reject(e); }
        });
      },
    );
    req.on('error', reject);
    req.setTimeout(0);
    if (data) req.write(data);
    req.end();
    return req;
  });
}

async function healthy() {
  try { return (await call('GET', '/health')).app === 'voicebell'; } catch { return false; }
}

let launching = null;
async function ensureApp() {
  if (await healthy()) return;
  launching ||= (async () => {
    const env = { ...process.env };
    delete env.ELECTRON_RUN_AS_NODE; // set in --mcp mode, or when our parent is an Electron app
    delete env.VOICEBELL_APP_EXE;
    // Packaged app ("VoiceBell --mcp"): start that same app. From source: the dev Electron.
    const [cmd, args] = process.env.VOICEBELL_APP_EXE
      ? [process.env.VOICEBELL_APP_EXE, []]
      : [createRequire(import.meta.url)('electron'), [appDir]];
    if (process.env.VOICEBELL_APP_EXE && process.platform === 'win32') {
      // In Electron's node mode our stdio handles stay inheritable on Windows, so a
      // directly spawned app would hold the AI client's pipes open. Start-Process
      // (ShellExecute) starts it without inheriting any handles.
      const ps = `Start-Process -FilePath '${cmd.replace(/'/g, "''")}' -WorkingDirectory '${path.dirname(cmd).replace(/'/g, "''")}'`;
      spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', ps], { env, stdio: 'ignore', windowsHide: true });
    } else {
      spawn(cmd, args, { cwd: process.env.VOICEBELL_APP_EXE ? path.dirname(cmd) : appDir, env, detached: true, stdio: 'ignore' }).unref();
    }
    for (let i = 0; i < 60; i++) {
      await new Promise((r) => setTimeout(r, 500));
      if (await healthy()) return;
    }
    throw new Error('VoiceBell app did not start. Open the VoiceBell app (or run "npm start" in ' + appDir + ').');
  })().finally(() => { launching = null; });
  return launching;
}

// Who is talking: VOICEBELL_NAME, else "Claude" plus the project folder name.
function speakerName() {
  if (process.env.VOICEBELL_NAME) return process.env.VOICEBELL_NAME;
  const folder = path.basename(process.cwd());
  const boring = /^(scratch-|system32$|users?$|windows$)/i.test(folder) || process.cwd() === process.env.USERPROFILE;
  return boring ? 'Claude' : `Claude in ${folder}`;
}

const server = new McpServer({ name: 'voicebell', version: '0.1.0' }, {
  instructions:
    'The user is often doing something else while you work and will not see your chat. ' +
    'When you finish a task they gave you, call notify_user with a one-sentence summary. ' +
    'When you need a decision or information from them, call ask_user instead of ending your turn with a question, then continue with their answer. ' +
    'Keep `message`/`question` short and speakable (it is read aloud); put long text in `details`.',
});

const fromField = z.string().max(40).optional().describe('Who is speaking, e.g. "Claude in my-project". Leave empty for the default.');
const imagesField = z.array(z.string()).max(10).optional().describe(
  'Optional image files to show the user (screenshots, renders, charts): paths on this computer (png, jpg, gif, webp, bmp). ' +
  'Shown as pictures in the panel and on their phone. Relative paths are resolved from your working directory.');
const filesField = z.array(z.string()).max(10).optional().describe(
  'Optional files of any type to give the user (a report, a zip, a PDF, a log...): paths on this computer, up to 50 MB each. ' +
  'Sent to their phone as files and listed in the panel. Never attach secrets (.env, keys, passwords): those are refused.');

const abs = (list) => list?.map((p) => path.resolve(process.cwd(), p));
const skippedNote = (r) => (r.skippedFiles?.length ? ` These files were skipped (missing, too big, or look like secrets): ${r.skippedFiles.join(', ')}.` : '');
const VIA = {
  voice: ' (spoken at the PC, transcribed by speech-to-text)',
  clicked: ' (picked from the options)',
  'phone-voice': ' (voice message from their phone, transcribed by speech-to-text)',
  'phone-text': ' (typed on their phone)',
  'phone-button': ' (picked from the options on their phone)',
  'phone-files': ' (files sent from their phone)',
};
const IMG = { '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.webp': 'image/webp', '.gif': 'image/gif' };

// The user's answer, plus any screenshots/files they attached: small images are
// included so you can see them right away; every file is listed by its path.
function answerContent(r) {
  const files = r.files || [];
  let text = `The user answered${VIA[r.via] || ''}: ${r.answer || '(no text, only attachments)'}`;
  if (files.length) text += `\n\nThey attached ${files.length} file${files.length > 1 ? 's' : ''} (saved on this computer; open with your file tools if needed):\n${files.map((f) => `- ${f}`).join('\n')}`;
  const content = [{ type: 'text', text: text + skippedNote(r) }];
  for (const f of files.slice(0, 5)) {
    const mimeType = IMG[path.extname(f).toLowerCase()];
    try {
      if (mimeType && fs.statSync(f).size <= 4 * 1024 * 1024) content.push({ type: 'image', data: fs.readFileSync(f).toString('base64'), mimeType });
    } catch {}
  }
  return content;
}

server.registerTool('notify_user', {
  title: 'Tell the user out loud',
  description:
    'Speak a short message to the user with their local voice and show it in their VoiceBell panel. ' +
    'Use it when you FINISH a task they asked for (e.g. "Done: the login bug is fixed and tests pass"), or for something important they should know while they are away. ' +
    'Returns immediately. Keep `message` to one or two plain sentences (no markdown, no code, no file paths); put extra info in `details`.',
  inputSchema: {
    message: z.string().min(1).max(500).describe('Short, speakable sentence(s). This is read aloud.'),
    details: z.string().max(8000).optional().describe('Optional longer text shown (not spoken) in the panel.'),
    images: imagesField,
    files: filesField,
    from: fromField,
  },
}, async ({ message, details, images, files, from }) => {
  try {
    await ensureApp();
    const r = await call('POST', '/notify', { kind: 'done', message, details, images: abs(images), files: abs(files), from: from || speakerName() });
    return { content: [{ type: 'text', text: `The user was told (out loud and in the VoiceBell panel${r.phone ? ', and on their phone' : ''}).${skippedNote(r)}` }] };
  } catch (err) {
    return { isError: true, content: [{ type: 'text', text: `Could not reach VoiceBell: ${err.message}` }] };
  }
});

server.registerTool('ask_user', {
  title: 'Ask the user out loud and wait',
  description:
    'Ask the user a question with their local voice and WAIT for the answer (they reply by voice or typing in the VoiceBell panel, or from their phone). ' +
    'Use this instead of ending your turn when you need a decision, approval, or missing information, so the user can answer without coming back to the chat. ' +
    'The question is read aloud: keep it short, plain, and answerable in a few words. Give `options` when there are clear choices. Put background in `details`. ' +
    'Returns the user\'s answer as text (voice answers are speech-to-text, so allow for small transcription errors). ' +
    'The user can also attach screenshots or files to their answer: those come back as file paths, and small images are included so you can see them.',
  inputSchema: {
    question: z.string().min(1).max(500).describe('Short, speakable question. This is read aloud.'),
    options: z.array(z.string().max(80)).max(8).optional().describe('Optional quick answers shown as buttons and read out as numbered choices.'),
    details: z.string().max(8000).optional().describe('Optional longer context shown (not spoken) in the panel.'),
    timeout_minutes: z.number().min(1).max(1440).optional().describe('How long to wait for an answer. Default 30.'),
    images: imagesField,
    files: filesField,
    from: fromField,
  },
}, async ({ question, options, details, timeout_minutes, images, files, from }, extra) => {
  const minutes = timeout_minutes ?? 30;
  // Keep-alive progress pings while we wait (if the client asked for progress).
  const token = extra?._meta?.progressToken;
  let n = 0;
  const ping = token !== undefined
    ? setInterval(() => extra.sendNotification({ method: 'notifications/progress', params: { progressToken: token, progress: ++n, message: 'Waiting for the user to answer…' } }).catch(() => {}), 20_000)
    : null;
  try {
    await ensureApp();
    const r = await call('POST', '/ask', { message: question, options, details, images: abs(images), files: abs(files), from: from || speakerName(), timeoutSeconds: minutes * 60 });
    if (r.answer !== undefined) return { content: answerContent(r) };
    if (r.dismissed) return { content: [{ type: 'text', text: 'The user dismissed the question without answering. Do not repeat it right away; continue with your best judgement or ask in chat.' }] };
    return { content: [{ type: 'text', text: `No answer after ${minutes} minutes. Continue with your best judgement and say what you assumed, or end your turn and ask in chat.` }] };
  } catch (err) {
    return { isError: true, content: [{ type: 'text', text: `Could not reach VoiceBell: ${err.message}. Ask the question in chat instead.` }] };
  } finally {
    if (ping) clearInterval(ping);
  }
});

await server.connect(new StdioServerTransport());
