// VoiceBell <-> Telegram. Sends notifications, questions, images and voice
// notes to your phone through your own Telegram bot, and takes your answers
// back (buttons, text, or voice messages turned into text by local Whisper).
//
// Only ONE Telegram chat is accepted: the one you paired with a code.
// The bot token is stored encrypted with Electron safeStorage (Windows DPAPI,
// macOS Keychain, or the Linux keyring). Without a Linux keyring it falls back
// to plain text in config.json.
import { safeStorage, powerMonitor } from 'electron';
import { spawn, spawnSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import QRCode from 'qrcode';

const API = 'https://api.telegram.org';
const PHOTO_EXT = /\.(png|jpe?g|webp)$/i;

export class TelegramLink {
  /**
   * @param {{config: any, saveConfig: () => void, log: (s: string) => void,
   *   getItem: (id: string) => any, waitingQuestions: () => any[],
   *   answer: (id: string, text: string, via: string) => boolean,
   *   spoken: (it: any) => string,
   *   synth: (text: string) => Promise<{pcm: ArrayBuffer, sampleRate: number}>,
   *   transcribe: (audio: Float32Array) => Promise<string>,
   *   onStatus: () => void}} host
   */
  constructor(host) {
    this.h = host;
    this.offset = 0;
    this.running = false;
    this.abort = null;
    this.me = null;
    this.pairing = null; // {code, link, qr}
    this.error = '';
    this.sent = new Map(); // itemId -> {msgId, text, copyRow}
    this.msgToItem = new Map(); // telegram message id -> itemId
    this.copyTexts = new Map(); // itemId -> {m: message, d: details} for the "copy" buttons
    this.pendingFiles = new Map(); // itemId -> {files, text, timer, prompted} while you send photos/files
    this.ffmpeg = findFfmpeg(host.config.ffmpegPath);
    if (!this.ffmpeg) host.log('ffmpeg not found: Telegram voice notes are off');
  }

  get cfg() { return this.h.config.telegram; }
  get paired() { return Boolean(this.token() && this.cfg.chatId); }

  // ---------- token ----------
  token() {
    const t = this.cfg.tokenEnc || '';
    try {
      if (t.startsWith('dpapi:')) return safeStorage.decryptString(Buffer.from(t.slice(6), 'base64'));
      if (t.startsWith('plain:')) return t.slice(6);
    } catch (e) { this.h.log(`could not decrypt Telegram token: ${e.message}`); }
    return '';
  }
  setToken(token) {
    this.cfg.tokenEnc = safeStorage.isEncryptionAvailable()
      ? 'dpapi:' + safeStorage.encryptString(token).toString('base64')
      : 'plain:' + token;
    this.h.saveConfig();
  }

  status() {
    return {
      hasToken: Boolean(this.token()), bot: this.me?.username || '', paired: this.paired,
      chatName: this.cfg.chatName || '', when: this.cfg.when, voiceNotes: this.cfg.voiceNotes,
      awayAfterMinutes: this.cfg.awayAfterMinutes, ffmpeg: Boolean(this.ffmpeg), pairing: this.pairing, error: this.error,
    };
  }

  // ---------- lifecycle ----------
  async start() {
    if (!this.token()) return;
    try {
      this.me = await this.api('getMe');
      this.error = '';
      this.h.log(`Telegram bot @${this.me.username} connected${this.paired ? '' : ' (not paired yet)'}`);
    } catch (e) {
      this.error = `Telegram: ${e.message}`;
      this.h.log(this.error);
      this.h.onStatus();
      return;
    }
    this.h.onStatus();
    if (!this.running) this.loop();
  }

  stop() {
    this.running = false;
    this.abort?.abort();
  }

  /** Called from the setup window with a token you pasted. */
  async connect(token) {
    token = String(token || '').trim();
    if (!/^\d{5,}:[A-Za-z0-9_-]{30,}$/.test(token)) throw new Error("That doesn't look like a bot token. It looks like 123456789:ABCdef…");
    const me = await this.api('getMe', {}, token); // throws if wrong
    this.stop();
    await new Promise((r) => setTimeout(r, 300));
    this.setToken(token);
    this.cfg.chatId = null;
    this.cfg.chatName = '';
    this.h.saveConfig();
    this.me = me;
    await this.beginPairing();
    await this.start();
    return this.status();
  }

  async beginPairing() {
    const code = String(crypto.randomInt(100000, 1000000));
    const link = `https://t.me/${this.me.username}?start=${code}`;
    this.pairing = { code, link, qr: await QRCode.toDataURL(link, { margin: 1, width: 240 }) };
    this.h.onStatus();
  }

  unpair() {
    this.stop();
    this.cfg.tokenEnc = '';
    this.cfg.chatId = null;
    this.cfg.chatName = '';
    this.me = null;
    this.pairing = null;
    this.h.saveConfig();
    this.h.onStatus();
  }

  // ---------- Bot API ----------
  async api(method, body = {}, token = this.token(), signal) {
    const res = await fetch(`${API}/bot${token}/${method}`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body), signal,
    });
    const json = await res.json().catch(() => ({ ok: false, description: `HTTP ${res.status}` }));
    if (!json.ok) throw new Error(json.description || `HTTP ${res.status}`);
    return json.result;
  }

  async upload(method, fields, files) {
    const fd = new FormData();
    for (const [k, v] of Object.entries(fields)) if (v !== undefined) fd.append(k, typeof v === 'object' ? JSON.stringify(v) : String(v));
    for (const f of files) fd.append(f.field, new Blob([f.data], { type: f.type }), f.name);
    const res = await fetch(`${API}/bot${this.token()}/${method}`, { method: 'POST', body: fd });
    const json = await res.json().catch(() => ({ ok: false, description: `HTTP ${res.status}` }));
    if (!json.ok) throw new Error(json.description || `HTTP ${res.status}`);
    return json.result;
  }

  async loop() {
    this.running = true;
    while (this.running) {
      this.abort = new AbortController();
      try {
        const updates = await this.api('getUpdates', { offset: this.offset, timeout: 50, allowed_updates: ['message', 'callback_query'] }, this.token(), this.abort.signal);
        for (const u of updates) {
          this.offset = u.update_id + 1;
          await this.handle(u).catch((e) => this.h.log(`Telegram update failed: ${e.message}`));
        }
      } catch (e) {
        if (!this.running) break;
        this.h.log(`Telegram polling: ${e.message}`);
        await new Promise((r) => setTimeout(r, /Conflict/.test(e.message) ? 15000 : 5000));
      }
    }
  }

  // ---------- outgoing ----------
  isAway() {
    const idle = powerMonitor.getSystemIdleTime();
    return idle >= (this.cfg.awayAfterMinutes ?? 3) * 60 || powerMonitor.getSystemIdleState(60) === 'locked';
  }

  shouldSend() {
    if (!this.paired || this.cfg.when === 'off') return false;
    return this.cfg.when === 'always' || this.isAway();
  }

  /** A new notification/question arrived. */
  onNew(it) {
    if (this.shouldSend()) this.send(it).catch((e) => this.h.log(`Telegram send failed: ${e.message}`));
  }

  /** Called every so often: questions you didn't answer at the PC go to your phone once you walk away. */
  checkAway() {
    if (!this.paired || this.cfg.when !== 'away' || !this.isAway()) return;
    for (const it of this.h.waitingQuestions()) if (!this.sent.has(it.id)) this.send(it).catch((e) => this.h.log(`Telegram send failed: ${e.message}`));
  }

  async send(it) {
    if (this.sent.has(it.id)) return;
    this.sent.set(it.id, { msgId: null, text: '' }); // reserve
    const chat_id = this.cfg.chatId;

    // 1. Pictures and files first, so the question with its buttons ends up at the bottom.
    for (const id of await this.sendImages([...(it.images || []), ...(it.files || [])])) this.msgToItem.set(id, it.id);

    // 2. The text (with answer buttons for questions, and copy buttons).
    const head = it.kind === 'question' ? `❓ <b>${esc(it.from)}</b> asks:` : it.kind === 'done' ? `✅ <b>${esc(it.from)}</b> finished` : `💬 <b>${esc(it.from)}</b>`;
    let text = `${head}\n${esc(it.message)}`;
    if (it.details) text += `\n<blockquote expandable>${esc(it.details.slice(0, 3000))}</blockquote>`;
    if (it.kind === 'question') text += '\n\n<i>Tap a button, or reply with text, a voice message, or photos/files.</i>';
    const copyRow = this.copyButtons(it);
    const rows = it.kind === 'question' ? it.options.map((o, i) => [{ text: `${i + 1}. ${o}`.slice(0, 60), callback_data: `a:${it.id}:${i}` }]) : [];
    const msg = await this.api('sendMessage', { chat_id, text, parse_mode: 'HTML', reply_markup: { inline_keyboard: [...rows, copyRow] }, link_preview_options: { is_disabled: true } });
    this.sent.set(it.id, { msgId: msg.message_id, text, copyRow });
    this.msgToItem.set(msg.message_id, it.id);

    // 3. A voice note in your VoiceBell voice.
    if (this.cfg.voiceNotes && this.ffmpeg) {
      try {
        const { pcm, sampleRate } = await this.h.synth(this.h.spoken(it));
        const ogg = await runFfmpeg(this.ffmpeg, ['-f', 's16le', '-ar', String(sampleRate), '-ac', '1', '-i', 'pipe:0', '-c:a', 'libopus', '-b:a', '32k', '-f', 'ogg', 'pipe:1'], Buffer.from(pcm));
        const v = await this.upload('sendVoice', { chat_id, disable_notification: true }, [{ field: 'voice', data: ogg, type: 'audio/ogg', name: 'voicebell.ogg' }]);
        this.msgToItem.set(v.message_id, it.id);
      } catch (e) { this.h.log(`Telegram voice note failed: ${e.message}`); }
    }
    // If it got answered at the PC while we were sending, show that.
    const now = this.h.getItem(it.id);
    if (!now || now.status !== 'waiting') this.onClosed(it, now?.status === 'answered' ? now : null);
  }

  // "📋 Copy" buttons. Telegram can copy up to 256 characters straight to the clipboard;
  // longer text is sent as a code block instead, which has its own copy button.
  copyButtons(it) {
    this.copyTexts.set(it.id, { m: it.message, d: it.details });
    if (this.copyTexts.size > 300) this.copyTexts.delete(this.copyTexts.keys().next().value);
    const btn = (label, key, value) => (value.length <= 256
      ? { text: label, copy_text: { text: value } }
      : { text: label, callback_data: `c:${it.id}:${key}` });
    const row = [btn('📋 Copy', 'm', it.message)];
    if (it.details) row.push(btn('📋 Copy details', 'd', it.details));
    return row;
  }

  async sendImages(paths) {
    const chat_id = this.cfg.chatId;
    const ids = [];
    const photos = [];
    const docs = [];
    for (const p of paths) {
      const size = fs.statSync(p, { throwIfNoEntry: false })?.size || 0;
      (PHOTO_EXT.test(p) && size <= 10 * 1024 * 1024 ? photos : docs).push(p);
    }
    for (let i = 0; i < photos.length; i += 10) {
      const batch = photos.slice(i, i + 10);
      const files = batch.map((p, j) => ({ field: `p${j}`, data: fs.readFileSync(p), type: mime(p), name: path.basename(p) }));
      if (batch.length === 1) {
        const m = await this.upload('sendPhoto', { chat_id }, [{ ...files[0], field: 'photo' }]);
        ids.push(m.message_id);
      } else {
        const media = batch.map((_, j) => ({ type: 'photo', media: `attach://p${j}` }));
        const ms = await this.upload('sendMediaGroup', { chat_id, media }, files);
        ids.push(...ms.map((m) => m.message_id));
      }
    }
    for (const p of docs) {
      const m = await this.upload('sendDocument', { chat_id }, [{ field: 'document', data: fs.readFileSync(p), type: mime(p), name: path.basename(p) }]);
      ids.push(m.message_id);
    }
    return ids;
  }

  /** The question was answered (anywhere), dismissed, or the AI stopped waiting. */
  onClosed(it, answered) {
    const s = this.sent.get(it.id);
    if (!s?.msgId) return;
    const n = answered?.answerFiles?.length || 0;
    const tail = answered
      ? `\n\n✅ <b>Answered${answered.via?.startsWith('phone') ? '' : ' on PC'}:</b> ${esc(answered.answer)}${n ? ` 📎 ${n} file${n > 1 ? 's' : ''}` : ''}`
      : '\n\n<i>— no longer waiting for an answer</i>';
    this.api('editMessageText', {
      chat_id: this.cfg.chatId, message_id: s.msgId, text: s.text.replace(/\n\n<i>Tap a button.*<\/i>$/, '') + tail, parse_mode: 'HTML',
      reply_markup: { inline_keyboard: [s.copyRow] }, link_preview_options: { is_disabled: true },
    }).catch((e) => this.h.log(`Telegram edit failed: ${e.message}`));
    this.sent.delete(it.id);
    clearTimeout(this.pendingFiles.get(it.id)?.timer);
    this.pendingFiles.delete(it.id);
  }

  /** Answer a question, including any photos/files you sent for it. */
  finish(itemId, text, via) {
    const pend = this.pendingFiles.get(itemId);
    clearTimeout(pend?.timer);
    this.pendingFiles.delete(itemId);
    const files = pend?.files || [];
    return this.h.answer(itemId, [pend?.text, text].filter(Boolean).join('\n'), files.length && !text && !pend?.text ? 'phone-files' : via, files);
  }

  /** You sent a photo, screenshot, video or file for a question. */
  async onFile(m, item) {
    const f = m.photo ? m.photo[m.photo.length - 1] : (m.document || m.video || m.animation);
    if (f.file_size > 20 * 1024 * 1024) return this.reply(m.chat.id, '📎 That file is over 20 MB, which is the most a Telegram bot can download. Send it smaller, or as a link.', m.message_id);
    const info = await this.api('getFile', { file_id: f.file_id });
    const res = await fetch(`${API}/file/bot${this.token()}/${info.file_path}`);
    const ext = path.extname(info.file_path || '') || (m.photo ? '.jpg' : '');
    const name = f.file_name || `${m.photo ? 'photo' : m.video ? 'video' : 'file'}${ext}`;
    const saved = this.h.saveAttachment(name, Buffer.from(await res.arrayBuffer()));

    const pend = this.pendingFiles.get(item.id) || { files: [], text: '', timer: null, prompted: false };
    pend.files.push(saved);
    if (m.caption) pend.text = [pend.text, m.caption].filter(Boolean).join('\n');
    this.pendingFiles.set(item.id, pend);
    clearTimeout(pend.timer);
    // Albums arrive as several messages: wait a moment for the rest.
    pend.timer = setTimeout(() => {
      if (pend.text) {
        if (this.finish(item.id, '', 'phone-text')) this.reply(m.chat.id, `📎 Sent ${pend.files.length} file${pend.files.length > 1 ? 's' : ''} with your message ✓`);
        return;
      }
      if (pend.prompted) return;
      pend.prompted = true;
      this.api('sendMessage', {
        chat_id: m.chat.id, text: `📎 Got ${pend.files.length} file${pend.files.length > 1 ? 's' : ''}. Type a message to go with ${pend.files.length > 1 ? 'them' : 'it'}, or tap Send.`,
        reply_markup: { inline_keyboard: [[{ text: '📤 Send now', callback_data: `s:${item.id}` }, { text: '✕ Cancel', callback_data: `x:${item.id}` }]] },
      }).then((p) => this.msgToItem.set(p.message_id, item.id)).catch((e) => this.h.log(`Telegram reply failed: ${e.message}`));
    }, 2500);
  }

  async test() {
    await this.api('sendMessage', { chat_id: this.cfg.chatId, text: '🔔 VoiceBell test: your phone is connected.' });
  }

  reply(chat_id, text, replyTo) {
    return this.api('sendMessage', { chat_id, text, parse_mode: 'HTML', reply_parameters: replyTo ? { message_id: replyTo, allow_sending_without_reply: true } : undefined })
      .catch((e) => this.h.log(`Telegram reply failed: ${e.message}`));
  }

  // ---------- incoming ----------
  async handle(u) {
    if (u.callback_query) return this.onButton(u.callback_query);
    const m = u.message;
    if (!m?.chat) return;
    const text = (m.text || '').trim();

    // Pairing: "/start 123456" (from the QR link) or just the code.
    if (this.pairing && m.chat.type === 'private') {
      const code = text.replace(/^\/start\s*/, '');
      if (code === this.pairing.code) {
        this.cfg.chatId = m.chat.id;
        this.cfg.chatName = [m.from?.first_name, m.from?.username && `@${m.from.username}`].filter(Boolean).join(' ');
        this.pairing = null;
        this.h.saveConfig();
        this.h.onStatus();
        this.h.log(`Telegram paired with ${this.cfg.chatName}`);
        return this.reply(m.chat.id, '✅ <b>Paired with VoiceBell.</b>\nYour AI notifications and questions will come here. Answer with the buttons, by typing, or with a voice message.\n\n/status shows what is waiting.');
      }
    }
    if (m.chat.id !== this.cfg.chatId) return; // not you: ignore silently

    if (text === '/status' || text === '/start') {
      const qs = this.h.waitingQuestions();
      return this.reply(m.chat.id, qs.length ? `⏳ Waiting for you:\n${qs.map((q) => `• <b>${esc(q.from)}</b>: ${esc(q.message)}`).join('\n')}` : 'Nothing is waiting for an answer. 👍');
    }
    if (text === '/help') {
      return this.reply(m.chat.id, 'Answer a question with its buttons, by typing, or with a voice message.\nIf several are waiting, swipe-reply to the one you mean.\n/status - what is waiting');
    }

    const target = this.findTarget(m);
    if (!target.item) return this.reply(m.chat.id, target.why, m.message_id);

    if (m.photo || m.document || m.video || m.animation) return this.onFile(m, target.item);

    if (m.voice || m.audio) {
      if (!this.ffmpeg) return this.reply(m.chat.id, "I can't read voice messages on this PC (ffmpeg is missing). Please type it.", m.message_id);
      const file = await this.api('getFile', { file_id: (m.voice || m.audio).file_id });
      const res = await fetch(`${API}/file/bot${this.token()}/${file.file_path}`);
      const buf = Buffer.from(await res.arrayBuffer());
      const raw = await runFfmpeg(this.ffmpeg, ['-i', 'pipe:0', '-f', 'f32le', '-ac', '1', '-ar', '16000', 'pipe:1'], buf);
      const audio = new Float32Array(raw.buffer.slice(raw.byteOffset, raw.byteOffset + raw.byteLength));
      const heard = await this.h.transcribe(audio);
      if (!heard) return this.reply(m.chat.id, "🎤 I couldn't make that out. Try again or type it.", m.message_id);
      if (this.finish(target.item.id, heard, 'phone-voice')) return this.reply(m.chat.id, `🎤 Heard: “${esc(heard)}” — sent ✓`, m.message_id);
      return this.reply(m.chat.id, 'That question was already answered.', m.message_id);
    }
    if (text) {
      if (!this.finish(target.item.id, text, 'phone-text')) this.reply(m.chat.id, 'That question was already answered.', m.message_id);
    }
  }

  // "Copy" on long text: send it as a code block (tap it to copy).
  async sendCopyable(chat_id, text) {
    for (let i = 0; i < text.length; i += 3900) {
      await this.api('sendMessage', { chat_id, text: `<pre>${esc(text.slice(i, i + 3900))}</pre>`, parse_mode: 'HTML' });
    }
  }

  findTarget(m) {
    const replyTo = m.reply_to_message?.message_id;
    if (replyTo && this.msgToItem.has(replyTo)) {
      const it = this.h.getItem(this.msgToItem.get(replyTo));
      if (it?.kind === 'question' && it.status === 'waiting') return { item: it };
      return { why: 'That one is not waiting for an answer anymore.' };
    }
    const qs = this.h.waitingQuestions();
    if (qs.length === 1) return { item: qs[0] };
    if (!qs.length) return { why: 'Nothing is waiting for an answer right now.' };
    // You just sent files for one of them: your next message goes with those files.
    const withFiles = qs.filter((q) => this.pendingFiles.has(q.id));
    if (withFiles.length === 1) return { item: withFiles[0] };
    return { why: `${qs.length} questions are waiting. Swipe left on the one you mean and reply to it.` };
  }

  async onButton(q) {
    if (q.message?.chat?.id !== this.cfg.chatId) return this.api('answerCallbackQuery', { callback_query_id: q.id }).catch(() => {});
    const [kind, id, idx] = String(q.data || '').split(':');
    const done = (text) => this.api('answerCallbackQuery', { callback_query_id: q.id, text }).catch(() => {});
    const it = this.h.getItem(id);

    if (kind === 'c') { // copy long text
      const t = this.copyTexts.get(id)?.[idx];
      await done(t ? 'Tap the gray block to copy it' : 'That message is gone');
      if (t) await this.sendCopyable(q.message.chat.id, t);
      return;
    }
    if (kind === 'x') { // cancel attached files
      clearTimeout(this.pendingFiles.get(id)?.timer);
      this.pendingFiles.delete(id);
      this.api('editMessageText', { chat_id: q.message.chat.id, message_id: q.message.message_id, text: '📎 Files cancelled.' }).catch(() => {});
      return done('Cancelled');
    }
    if (kind === 's') { // send attached files without a message
      const ok = it?.status === 'waiting' && this.finish(id, '', 'phone-files');
      if (ok) this.api('editMessageText', { chat_id: q.message.chat.id, message_id: q.message.message_id, text: '📎 Files sent ✓' }).catch(() => {});
      return done(ok ? 'Sent ✓' : 'Already answered');
    }
    const ok = it && it.status === 'waiting' && it.options[idx] !== undefined && this.finish(id, it.options[idx], 'phone-button');
    await done(ok ? 'Sent ✓' : 'Already answered');
  }
}

// ---------- helpers ----------
function esc(s) {
  return String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

function mime(p) {
  const ext = path.extname(p).toLowerCase();
  return { '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.webp': 'image/webp', '.gif': 'image/gif', '.bmp': 'image/bmp' }[ext] || 'application/octet-stream';
}

function findFfmpeg(configured) {
  if (configured && fs.existsSync(configured)) return configured;
  const win = process.platform === 'win32';
  try {
    const r = spawnSync(win ? 'where' : 'which', ['ffmpeg'], { encoding: 'utf8', windowsHide: true });
    const first = r.stdout?.split(/\r?\n/).map((l) => l.trim()).find((l) => l && (!win || l.toLowerCase().endsWith('.exe')));
    if (first) return first;
  } catch {}
  if (!win) {
    for (const p of ['/usr/bin/ffmpeg', '/usr/local/bin/ffmpeg', '/snap/bin/ffmpeg', '/opt/homebrew/bin/ffmpeg']) if (fs.existsSync(p)) return p;
    return null;
  }
  // winget installs don't always end up on PATH for GUI apps
  const winget = path.join(process.env.LOCALAPPDATA || '', 'Microsoft', 'WinGet', 'Packages');
  try {
    for (const pkg of fs.readdirSync(winget).filter((d) => /ffmpeg/i.test(d))) {
      const stack = [path.join(winget, pkg)];
      while (stack.length) {
        const dir = stack.pop();
        for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
          const full = path.join(dir, e.name);
          if (e.isDirectory()) stack.push(full);
          else if (e.name.toLowerCase() === 'ffmpeg.exe') return full;
        }
      }
    }
  } catch {}
  return null;
}

function runFfmpeg(bin, args, input) {
  return new Promise((resolve, reject) => {
    const p = spawn(bin, ['-hide_banner', '-loglevel', 'error', ...args], { windowsHide: true });
    const out = [];
    let err = '';
    p.stdout.on('data', (c) => out.push(c));
    p.stderr.on('data', (c) => { err += c; });
    p.on('error', reject);
    p.on('close', (code) => (code === 0 ? resolve(Buffer.concat(out)) : reject(new Error(`ffmpeg: ${err.trim() || 'exit ' + code}`))));
    p.stdin.on('error', () => {});
    p.stdin.end(input);
  });
}
