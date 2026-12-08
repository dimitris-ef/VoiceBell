// App entry point.
//   VoiceBell            -> the app (tray, popup, local voice)
//   VoiceBell --mcp      -> the MCP server on stdio, for AI tools (Claude Code etc.)
//
// In --mcp mode we re-run this same executable as plain Node
// (ELECTRON_RUN_AS_NODE=1) with mcp/server.mjs, so a packaged build works as
// an MCP server without a separate Node install.
import { app } from 'electron';
import { spawn } from 'node:child_process';
import os from 'node:os';
import path from 'node:path';

// Must run before Electron is ready: settings live in <appData>/voicebell.
app.setName('voicebell');
// VOICEBELL_HOME: use another settings folder (e.g. to run a second, test instance).
if (process.env.VOICEBELL_HOME) app.setPath('userData', path.resolve(process.env.VOICEBELL_HOME));

if (process.argv.includes('--mcp')) {
  // This process only relays stdio: no GPU, and its own scratch folder so it
  // doesn't fight the running app over Chromium's cache.
  app.disableHardwareAcceleration();
  app.setPath('userData', path.join(os.tmpdir(), 'voicebell-mcp'));
  // The file to start when VoiceBell isn't running. Portable .exe and AppImage
  // run from a temporary folder, so prefer the original file in those cases.
  const appExe = process.env.PORTABLE_EXECUTABLE_FILE || process.env.APPIMAGE || process.execPath;
  const server = path.join(app.getAppPath(), 'mcp', 'server.mjs');
  const child = spawn(process.execPath, [server], {
    stdio: 'inherit',
    windowsHide: true,
    env: { ...process.env, ELECTRON_RUN_AS_NODE: '1', VOICEBELL_APP_EXE: appExe },
  });
  child.on('exit', (code) => app.exit(code ?? 0));
  child.on('error', (err) => { console.error(`VoiceBell MCP server failed to start: ${err.message}`); app.exit(1); });
} else {
  await import('./main.js');
}
