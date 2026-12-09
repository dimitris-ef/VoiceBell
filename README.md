<p align="center"><img src="docs/logo.png" width="128" alt="VoiceBell logo"></p>

<h1 align="center">VoiceBell</h1>

<p align="center">
  <a href="LICENSE"><img src="https://img.shields.io/badge/license-PolyForm%20Noncommercial%201.0.0-blue" alt="License: PolyForm Noncommercial 1.0.0" /></a>
</p>

**Your AI agents tell you out loud when they finish or need you, and you answer by voice, typing, or from your phone.**

Start a long task in Claude Code (or any MCP client), walk away, and VoiceBell will:

- 🗣️ **say** "Claude finished: the login bug is fixed" in a natural local voice
- ❓ **ask** you questions out loud and wait for your answer
- 🎙️ let you **answer by voice** (one hotkey), typing, buttons, or files/screenshots
- 📱 optionally forward everything to **your phone** (Telegram) so you can answer from anywhere

Everything runs on your computer: the voice (Kokoro) and speech-to-text (Whisper) are local and free.

VoiceBell is **source-available**: free for personal and noncommercial use. Commercial use needs permission (see [License & commercial use](#license--commercial-use)).

---

## Contents

- [Install](#install)
- [Connect your AI (MCP)](#connect-your-ai-mcp)
- [Using it](#using-it)
- [Phone (Telegram)](#phone-telegram)
- [Scripts and hooks](#scripts-and-hooks)
- [Settings](#settings)
- [Privacy](#privacy)
- [Linux notes](#linux-notes)
- [Build from source](#build-from-source)
- [License & commercial use](#license--commercial-use)

---

## Install

Download from the [Releases](../../releases) page:

| System | File | Notes |
|---|---|---|
| Windows | `VoiceBell-Setup-x.y.z.exe` | Installer (recommended). No admin needed. |
| Windows | `VoiceBell-x.y.z-win-x64.zip` | No install: unzip anywhere, run `voicebell.exe`. |
| Windows | `VoiceBell-Portable-x.y.z.exe` | Single file, no install. Starts slower. Can't be the MCP command (see below). |
| Linux | `VoiceBell-x.y.z-x86_64.AppImage` | `chmod +x` it, then run it. |
| Linux (Debian/Ubuntu) | `VoiceBell-x.y.z-amd64.deb` | `sudo apt install ./VoiceBell-*.deb` |
| Linux | `VoiceBell-x.y.z-x64.tar.gz` | Unpack anywhere, run `voicebell`. |

**First run:** VoiceBell downloads its local models once (about **330 MB** voice + **290 MB** speech-to-text). The **Settings** window opens so you can watch the download. After that it works offline. If the download gets cut off, VoiceBell deletes the half-downloaded files and fetches them again on the next start.

> The builds are not code-signed yet, so Windows SmartScreen may warn you. Click "More info" → "Run anyway".

---

## Connect your AI (MCP)

VoiceBell includes an MCP server with two tools:

- **`notify_user`**: says "*AI* finished. *message*" and shows it in the popup.
- **`ask_user`**: asks out loud, **waits** for your answer (PC or phone), and returns it to the AI, with any files you attached.

The MCP server starts the VoiceBell app automatically if it isn't running.

### The command to use

| You installed… | MCP command |
|---|---|
| Windows installer | `%LOCALAPPDATA%\Programs\VoiceBell\voicebell.exe --mcp` |
| Windows zip | `C:\path\to\VoiceBell\voicebell.exe --mcp` |
| Linux `.deb` | `voicebell --mcp` (installed in `/opt/VoiceBell`) |
| Linux AppImage | `/path/to/VoiceBell-x.y.z-x86_64.AppImage --mcp` |
| From source | `node /path/to/voicebell/mcp/server.mjs` |

> The single-file **portable .exe can't be the MCP command** (its launcher doesn't pass the AI's input and output through). Use the installer or the zip for that.

### Claude Code

```powershell
claude mcp add --scope user voicebell -- "$env:LOCALAPPDATA\Programs\VoiceBell\voicebell.exe" --mcp
```

Linux:

```bash
claude mcp add --scope user voicebell -- voicebell --mcp
```

### Other clients (Cursor, Claude Desktop, LM Studio, …)

Add this to the client's MCP config (use the full path for your install):

```json
{
  "mcpServers": {
    "voicebell": {
      "command": "C:\\Users\\YOU\\AppData\\Local\\Programs\\VoiceBell\\voicebell.exe",
      "args": ["--mcp"]
    }
  }
}
```

From source, use `"command": "node", "args": ["/path/to/voicebell/mcp/server.mjs"]`.

**Tip:** the server already tells the AI when to use the tools. To make it a habit, you can also add a line to your `CLAUDE.md`:

> When you finish a task, call `notify_user`. When you need a decision, call `ask_user` instead of ending your turn with a question.

---

## Using it

The popup sits in the bottom-right corner and **never steals focus**. Click the **⚙ gear** in the popup (or the tray icon → **Settings…**) to change everything below.

![VoiceBell Settings](docs/settings.png)

### 🎮 Game mode

While a **fullscreen game or app** is in front, VoiceBell **only talks**. It never shows or focuses a window over it, so it can't knock you out of your game. Messages wait, and the popup appears when you leave fullscreen. The voice hotkey still works.

- Works for exclusive fullscreen and borderless-windowed games (Windows).
- Turn it off in **Settings → General**.
- Not available on Linux yet.

### Hotkeys

Change them in **Settings → Hotkeys** (click **Change**, then press the new keys). By default each action tries these combos in order, and the first one not used by another app wins. The active keys are shown at the bottom of the popup.

| Action | Keys (in order of preference) |
|---|---|
| 🎙️ Answer by voice (press, talk, stop talking) | `Ctrl+Alt+Space`, `` Alt+` ``, `Ctrl+Alt+T`, `Ctrl+Alt+K` |
| 🔁 Repeat the last message | `Ctrl+Alt+R`, `Ctrl+Alt+Y`, `Ctrl+Alt+U` |
| 👁️ Show / hide the popup | `Ctrl+Alt+B`, `Ctrl+Alt+N` |

- A voice answer is sent after **3 seconds** (change it in Settings → General). Press the talk key again to re-record, or click "Edit instead".
- **■ Stop** (red) stops the voice. The **speaker icon** mutes it (you still get a chime and the popup).
- A message stops talking as soon as you answer it, dismiss it, or start typing.

### Copy and attach

- 📋 copies a message or its details. Right-click works too.
- Attach to an answer: **Ctrl+V** a screenshot, **drag files** onto the popup, or click **📎**.

---

## Phone (Telegram)

Get notifications and questions on your phone through **your own private Telegram bot**.

1. **Settings → Phone** (or run VoiceBell with `--phone-setup`).
2. In Telegram, ask **@BotFather** for a new bot (`/newbot`) and paste its token.
3. Scan the QR code with your phone and tap **Start**. Only that one chat is accepted.

What you get:

- The message, any images, and a **voice note** in your VoiceBell voice.
- Answer with buttons, text, a **voice message**, or photos/files (up to 20 MB).
- Several questions waiting? Swipe-reply to the one you mean. `/status` lists them.
- Answering on the phone closes the question on the PC, and the other way around.
- **Settings → Phone**: send Always / Only when I'm away (idle 3+ min or locked) / Never.

Voice notes and voice answers need **ffmpeg** (found automatically on `PATH`; on Windows also WinGet installs).

---

## Scripts and hooks

From the source folder (or anywhere with Node):

```bash
node bell.mjs notify "Render finished" --from "Blender" --image /path/to/shot.png
node bell.mjs ask "Deploy now?" --options "Yes|No"
```

Or plain HTTP (local only):

```
POST http://127.0.0.1:47821/notify     (or /ask, which waits for the answer)
Header: X-VoiceBell: 1
Body:   { "message": "...", "from": "...", "options": ["Yes", "No"] }
```

`GET /health` returns `{ "ok": true, "app": "voicebell", ... }`.

---

## Settings

Most settings are in the **Settings** window (⚙ in the popup, or tray → **Settings…**):

| Page | What you can change |
|---|---|
| **Models** | Watch downloads, see what's on disk, pick the speech-to-text model, move the model folder, retry a failed load |
| **Voice** | Voice, speed, mute, test |
| **General** | Game mode, start at sign-in, reminders, voice-answer delay |
| **Hotkeys** | Record new hotkeys or reset them |
| **Phone** | Telegram setup and when to send |
| **About** | Version, local API address, open the settings file or log |

Everything is saved in a settings file you can also edit by hand (Settings → About → **Open settings file**, then restart VoiceBell).

| | Windows | Linux |
|---|---|---|
| Settings | `%APPDATA%\voicebell\config.json` | `~/.config/voicebell/config.json` |
| Models | `%APPDATA%\voicebell\models` | `~/.config/voicebell/models` |
| Log | `%APPDATA%\voicebell\voicebell.log` | `~/.config/voicebell/voicebell.log` |
| Attachments | `%APPDATA%\voicebell\attachments` | `~/.config/voicebell/attachments` |

Useful settings: `voice`, `speed`, `port`, `modelDir`, the hotkey lists, `remindEveryMinutes`, `quietWhenFullscreen`, `ffmpegPath`.

Environment variables:

| Variable | What it does |
|---|---|
| `VOICEBELL_PORT` | Use another port (app, MCP server and `bell.mjs`). Default `47821`. |
| `VOICEBELL_NAME` | Who the MCP server says is talking. Default: "Claude in *folder*". |
| `VOICEBELL_HOME` | Use another settings folder (e.g. a second, test instance). |

---

## Privacy

- 🏠 **Voice and speech-to-text run locally.** Your audio never leaves your computer.
- 🌐 Network use: the one-time model download (Hugging Face), and Telegram only if you set it up.
- 🔒 The HTTP server listens on `127.0.0.1` only and requires the `X-VoiceBell` header.
- 🔑 The Telegram bot token is encrypted with your OS keystore (Windows DPAPI, or the Linux keyring). **On Linux without a keyring** it is saved as plain text in `config.json`.
- 🚫 The AI can't send you secret-looking files (`.env`, keys, …); they are refused.

---

## Linux notes

- **Game mode** (no popup over fullscreen games) is Windows-only for now.
- **Global hotkeys may not work on Wayland** (an Electron limitation). Use an X11 session, or click the tray icon / popup instead.
- **Tray icon on GNOME** needs the "AppIndicator and KStatusNotifierItem Support" extension.
- **Token encryption** needs a keyring (GNOME Keyring or KWallet). Without one, see [Privacy](#privacy).
- For phone voice notes: `sudo apt install ffmpeg`.
- AppImages may need FUSE: `sudo apt install libfuse2`.

---

## Build from source

Needs [Node.js](https://nodejs.org) 20+.

```bash
git clone https://github.com/dimitris-ef/VoiceBell.git
cd voicebell
npm install
npm start            # run the app
npm run test:mcp     # talk to the MCP server like an AI would
```

Packages (output in `dist/`):

```bash
npm run dist:win     # Windows installer + portable .exe
npm run dist:linux   # AppImage, .deb, .tar.gz (build on Linux or WSL)
```

Build Linux packages on Linux (or WSL), so npm installs the Linux native modules. Pushing a tag like `v0.1.0` builds both platforms with GitHub Actions and attaches the files to a draft release.

Test a packaged build's MCP server:

```bash
node scripts/test-mcp.mjs --exe dist/win-unpacked/voicebell.exe
```

### How it fits together

| File | What it does |
|---|---|
| `src/entry.js` | Starts the app, or the MCP server with `--mcp` |
| `src/main.js` | HTTP server, speech queue, popup, tray, hotkeys |
| `src/settings.html`, `src/settings.js` | The Settings window |
| `src/model-cache.js` | Download progress and recovery from broken downloads |
| `src/ai-worker.js` | Kokoro (voice) and Whisper (speech-to-text) in a worker thread |
| `src/telegram.js` | The optional phone link |
| `scripts/make-icon.mjs` | Makes the app icon, tray icon and social preview from docs/logo.png |
| `src/fullscreen.js` | Game mode: detects fullscreen apps (Windows) |
| `mcp/server.mjs` | The MCP server (stdio) |
| `bell.mjs` | Command-line client |

---

## License & commercial use

VoiceBell is released under the [PolyForm Noncommercial License 1.0.0](LICENSE). It is source-available, not "open source" in the OSI sense, because commercial use is not included.

- **Free** for personal, hobby, educational and non-profit use. You may use it, change it and share it for those purposes.
- **Commercial use needs written permission from the author.** That includes use by businesses, in paid websites or services, and bundling it in paid products. To ask, open a GitHub issue or contact [`dimitris-ef`](https://github.com/dimitris-ef).
- **Keep the notice.** Every copy, changed or not, must include the license terms (or their URL) and the `Required Notice:` copyright line at the top of [LICENSE](LICENSE).

The voice and speech-to-text models VoiceBell downloads (Kokoro, Whisper) come under their own licenses from their authors.
