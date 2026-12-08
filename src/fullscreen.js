// Game mode: tells main.js when a fullscreen app or game is in front, so
// VoiceBell can stay voice-only and never show (or focus) a window over it.
// An always-on-top window popping up over a fullscreen game can minimize the
// game, which feels like being alt-tabbed out.
//
// Windows: a small hidden PowerShell loop asks Windows every 1.5 s
// (SHQueryUserNotificationState, plus "does the foreground window cover its
// whole monitor?" for borderless-windowed games) and prints 1/0 on change.
// Other systems: not detected (always "not fullscreen").
import { spawn } from 'node:child_process';

const CSHARP = `
using System; using System.Runtime.InteropServices; using System.Text;
public static class VBFullscreen {
  [DllImport("shell32.dll")] static extern int SHQueryUserNotificationState(out int state);
  [DllImport("user32.dll")] static extern IntPtr GetForegroundWindow();
  [DllImport("user32.dll")] static extern IntPtr GetShellWindow();
  [DllImport("user32.dll")] static extern IntPtr GetDesktopWindow();
  [DllImport("user32.dll")] static extern bool GetWindowRect(IntPtr h, out RECT r);
  [DllImport("user32.dll")] static extern IntPtr MonitorFromWindow(IntPtr h, uint flags);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern bool GetMonitorInfo(IntPtr m, ref MONITORINFO mi);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern int GetClassName(IntPtr h, StringBuilder s, int n);
  [StructLayout(LayoutKind.Sequential)] public struct RECT { public int L, T, R, B; }
  [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
  public struct MONITORINFO { public int cbSize; public RECT rcMonitor; public RECT rcWork; public uint dwFlags; }
  public static int Check() {
    int s;
    // 2 = fullscreen app, 3 = Direct3D exclusive fullscreen, 4 = presentation mode
    if (SHQueryUserNotificationState(out s) == 0 && (s == 2 || s == 3 || s == 4)) return 1;
    IntPtr h = GetForegroundWindow();
    if (h == IntPtr.Zero || h == GetShellWindow() || h == GetDesktopWindow()) return 0;
    var cls = new StringBuilder(64); GetClassName(h, cls, 64);
    string c = cls.ToString();
    if (c == "Progman" || c == "WorkerW" || c == "Shell_TrayWnd") return 0;
    RECT r; if (!GetWindowRect(h, out r)) return 0;
    var mi = new MONITORINFO(); mi.cbSize = Marshal.SizeOf(mi);
    if (!GetMonitorInfo(MonitorFromWindow(h, 2), ref mi)) return 0;
    return (r.L <= mi.rcMonitor.L && r.T <= mi.rcMonitor.T && r.R >= mi.rcMonitor.R && r.B >= mi.rcMonitor.B) ? 1 : 0;
  }
}`;

function script(parentPid) {
  return [
    "$ErrorActionPreference = 'Stop'",
    `Add-Type -TypeDefinition @'\n${CSHARP}\n'@`,
    '$last = -1',
    'while ($true) {',
    `  if (-not (Get-Process -Id ${parentPid} -ErrorAction SilentlyContinue)) { exit }`,
    '  $v = [VBFullscreen]::Check()',
    '  if ($v -ne $last) { [Console]::Out.WriteLine($v); [Console]::Out.Flush(); $last = $v }',
    '  Start-Sleep -Milliseconds 1500',
    '}',
  ].join('\n');
}

/**
 * Calls onChange(true/false) whenever a fullscreen app comes to / leaves the front.
 * Returns a stop() function.
 */
export function watchFullscreen(onChange, log = () => {}) {
  if (process.platform !== 'win32') return () => {};
  let stopped = false;
  let child = null;
  let restarts = 0;
  const start = () => {
    const encoded = Buffer.from(script(process.pid), 'utf16le').toString('base64');
    child = spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-EncodedCommand', encoded], {
      stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true,
    });
    let buf = '';
    child.stdout.on('data', (d) => {
      buf += d;
      let i;
      while ((i = buf.indexOf('\n')) >= 0) {
        const line = buf.slice(0, i).trim();
        buf = buf.slice(i + 1);
        if (line === '1' || line === '0') onChange(line === '1');
      }
    });
    let err = '';
    child.stderr.on('data', (d) => { err += d; });
    child.on('error', (e) => log(`fullscreen check failed to start: ${e.message}`));
    child.on('exit', (code) => {
      if (stopped) return;
      onChange(false);
      if (++restarts > 3) return log(`fullscreen check stopped (exit ${code}): ${err.trim().slice(0, 300)}`);
      setTimeout(start, 5000);
    });
  };
  start();
  return () => { stopped = true; child?.kill(); };
}
