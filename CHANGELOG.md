# Changelog

## 0.1.0 (first release)

- 🗣️ Local voice (Kokoro) says when your AI finishes or needs you.
- ❓ `ask_user` asks out loud and waits; answer by voice (one hotkey), typing, buttons or files.
- 🧩 MCP server built in: `voicebell --mcp` from the installed app, or `node mcp/server.mjs` from source. It starts the app if needed.
- ⚙️ Settings window (gear in the popup, or tray → Settings…): model downloads with live progress, speech-to-text model choice, model folder, voice and speed, game mode, start at sign-in, reminders, hotkey recording, phone setup.
- 🎮 Game mode: while a fullscreen game or app is in front, VoiceBell only talks and never pops up or takes focus (Windows).
- 📱 Optional phone link through your own Telegram bot, with voice notes and voice answers.
- 🛟 Interrupted or damaged model downloads are cleaned up and downloaded again automatically.
- 📦 Windows installer, zip and portable exe; Linux AppImage, .deb and .tar.gz.
