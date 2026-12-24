// Fenster eines Spiels finden und darin Tasten und Maus bedienen. Nur in Programmen aus einer Spielkopie.
const { execFile } = require('node:child_process');
const KEYS = { space: 32, enter: 13, esc: 27, tab: 9, shift: 16, ctrl: 17, backspace: 8, left: 37, up: 38, right: 39, down: 40, ...Object.fromEntries([...'abcdefghijklmnopqrstuvwxyz0123456789'].map((c) => [c, c.toUpperCase().charCodeAt(0)])), ...Object.fromEntries(Array.from({ length: 12 }, (_, i) => [`f${i + 1}`, 112 + i])) };
const CODE = `
using System; using System.Collections.Generic; using System.Runtime.InteropServices; using System.Threading;
public static class W {
  delegate bool E(IntPtr h, IntPtr l); [StructLayout(LayoutKind.Sequential)] public struct R { public int l,t,r,b; }
  [StructLayout(LayoutKind.Sequential)] struct M { public int dx,dy; public uint data,flags,time; public IntPtr x; }
  [StructLayout(LayoutKind.Sequential)] struct K { public ushort vk,scan; public uint flags,time; public IntPtr x; }
  [StructLayout(LayoutKind.Explicit)] struct U { [FieldOffset(0)] public M m; [FieldOffset(0)] public K k; }
  [StructLayout(LayoutKind.Sequential)] struct I { public uint type; public U u; }
  [DllImport("user32.dll")] static extern bool EnumWindows(E e, IntPtr l); [DllImport("user32.dll")] static extern bool IsWindowVisible(IntPtr h); [DllImport("user32.dll")] static extern bool IsIconic(IntPtr h);
  [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr h, out uint p); [DllImport("user32.dll")] static extern bool GetWindowRect(IntPtr h, out R r);
  [DllImport("dwmapi.dll")] static extern int DwmGetWindowAttribute(IntPtr h, int a, out R r, int s);
  [DllImport("user32.dll")] static extern IntPtr GetForegroundWindow(); [DllImport("user32.dll")] static extern bool SetForegroundWindow(IntPtr h); [DllImport("user32.dll")] static extern bool ShowWindow(IntPtr h, int c);
  [DllImport("user32.dll", SetLastError=true)] static extern uint SendInput(uint n, I[] i, int s); [DllImport("user32.dll")] static extern int GetSystemMetrics(int i); [DllImport("user32.dll")] static extern uint MapVirtualKey(uint c, uint t); [DllImport("user32.dll")] static extern bool SetCursorPos(int x, int y); [DllImport("user32.dll")] static extern IntPtr SetThreadDpiAwarenessContext(IntPtr c);
  static HashSet<uint> P = new HashSet<uint>(); static IntPtr H; static HashSet<int> down = new HashSet<int>(); static uint mouse = 0;
  static uint Pid(IntPtr h) { uint p; GetWindowThreadProcessId(h, out p); return p; }
  public static string Find(int[] pids) { SetThreadDpiAwarenessContext(new IntPtr(-4)); foreach (var p in pids) P.Add((uint)p); long best = 0; EnumWindows((h, l) => { if (!IsWindowVisible(h) || !P.Contains(Pid(h))) return true; R r; GetWindowRect(h, out r); long a = Math.Max(1, (long)(r.r - r.l) * (r.b - r.t)); if (a > best) { best = a; H = h; } return true; }, IntPtr.Zero); return H == IntPtr.Zero ? "" : H.ToInt64() + (IsIconic(H) ? " min" : ""); }
  static bool Mine() { var f = GetForegroundWindow(); return f != IntPtr.Zero && P.Contains(Pid(f)); }
  static void Check() { if (!Mine()) throw new Exception("SWITCHED"); }
  static void Send(I i) { SendInput(1, new[] { i }, Marshal.SizeOf(typeof(I))); }
  static void Key(int vk, bool up) { var i = new I { type = 1 }; i.u.k.vk = (ushort)vk; i.u.k.scan = (ushort)MapVirtualKey((uint)vk, 0); i.u.k.flags = (up ? 2u : 0u) | (vk >= 37 && vk <= 40 ? 1u : 0u); Send(i); if (up) down.Remove(vk); else down.Add(vk); }
  static void Mouse(int dx, int dy, uint f) { var i = new I { type = 0 }; i.u.m.dx = dx; i.u.m.dy = dy; i.u.m.flags = f; Send(i); }
  // Bewegen und Drücken in einem Zug, damit die echte Maus nicht dazwischenkommt.
  static void MoveDown(int px, int py, uint f) { int vx = GetSystemMetrics(76), vy = GetSystemMetrics(77), vw = GetSystemMetrics(78), vh = GetSystemMetrics(79); var a = new I { type = 0 }; a.u.m.dx = (int)(((px - vx) * 65536L + 32768) / vw); a.u.m.dy = (int)(((py - vy) * 65536L + 32768) / vh); a.u.m.flags = 0xC001; var b = new I { type = 0 }; b.u.m.flags = f; SendInput(2, new[] { a, b }, Marshal.SizeOf(typeof(I))); }
  static void Wait(int ms) { while (ms > 0) { Check(); Thread.Sleep(Math.Min(ms, 50)); ms -= 50; } }
  public static void Front() { if (IsIconic(H)) ShowWindow(H, 9); for (int n = 0; n < 10 && !Mine(); n++) { var i = new I { type = 1 }; i.u.k.vk = 18; Send(i); i.u.k.flags = 2; Send(i); SetForegroundWindow(H); Thread.Sleep(150); } if (!Mine()) throw new Exception("NOFOCUS"); }
  public static void Hold(int[] vks, int ms) { Check(); foreach (var k in vks) Key(k, false); Wait(ms); foreach (var k in vks) Key(k, true); Thread.Sleep(40); }
  public static void Pause(int ms) { Wait(ms); }
  public static void Click(double x, double y, bool right, int ms) { Check(); R r; if (DwmGetWindowAttribute(H, 9, out r, 16) != 0) GetWindowRect(H, out r); int px = r.l + (int)((r.r - r.l - 1) * x), py = r.t + (int)((r.b - r.t - 1) * y); SetCursorPos(px, py); Thread.Sleep(80); Check(); MoveDown(px, py, right ? 8u : 2u); mouse = right ? 16u : 4u; Wait(ms); Mouse(0, 0, mouse); mouse = 0; Thread.Sleep(60); }
  public static void Look(int dx, int dy) { int n = 20; for (int i = 0; i < n; i++) { Check(); Mouse(dx * (i + 1) / n - dx * i / n, dy * (i + 1) / n - dy * i / n, 1); Thread.Sleep(10); } }
  public static void Free() { foreach (var k in new List<int>(down)) Key(k, true); if (mouse != 0) Mouse(0, 0, mouse); }
}`;
const PS = `$ErrorActionPreference='Stop';[Console]::OutputEncoding=[Text.Encoding]::UTF8;Add-Type -TypeDefinition $env:CALCY_CODE;$j=$env:CALCY_DO|ConvertFrom-Json;$w=[W]::Find([int[]]@($j.pids));Write-Output "W $w";if($w -and $j.steps){try{[W]::Front();foreach($s in $j.steps){switch($s.do){'keys'{[W]::Hold([int[]]@($s.vk),$s.ms)}'click'{[W]::Click($s.x,$s.y,$s.right,$s.ms)}'look'{[W]::Look($s.dx,$s.dy)}'wait'{[W]::Pause($s.ms)}}};Write-Output 'OK'}catch{Write-Output ('E '+$_.Exception.GetBaseException().Message)}finally{[W]::Free()}}`;
const run = (job) => new Promise((ok, no) => execFile('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', PS], { windowsHide: true, timeout: 60000, env: { ...process.env, CALCY_CODE: CODE, CALCY_DO: JSON.stringify(job) } }, (e, out, err) => {
  const w = /^W ?(\d*)( min)?/m.exec(out || ''); if (!w) return no(new Error(`Window helper failed: ${String(err || e?.message).slice(0, 300)}`));
  ok({ hwnd: w[1] || null, minimized: !!w[2], ok: /^OK/m.test(out), error: /^E (.*)/m.exec(out)?.[1] });
}));
const num = (v, lo, hi, d) => Math.min(hi, Math.max(lo, Number.isFinite(+v) ? +v : d));
// Prüft Claudes Wunschliste. Windows-Taste und Alt gibt es absichtlich nicht.
function steps(list) {
  if (!Array.isArray(list) || !list.length || list.length > 40) throw new Error('steps must contain 1 to 40 entries');
  let total = 0;
  const out = list.map((s) => {
    const ms = Math.round(num(s.ms, 0, 8000, 80)); total += ms;
    if (Array.isArray(s.keys)) { const names = s.keys.map((k) => String(k).toLowerCase()), vk = names.map((k) => KEYS[k]); if (!vk.length || vk.some((k) => !k) || vk.length > 4) throw new Error(`Unknown key. Allowed: ${Object.keys(KEYS).join(' ')}`); if (names.includes('ctrl') && names.includes('esc')) throw new Error('ctrl+esc is not allowed'); return { do: 'keys', vk, ms: Math.max(30, ms) }; }
    if (Array.isArray(s.click)) return { do: 'click', x: num(s.click[0], 0, 1, 0.5), y: num(s.click[1], 0, 1, 0.5), right: s.button === 'right', ms: Math.max(30, ms) };
    if (Array.isArray(s.look)) return { do: 'look', dx: Math.round(num(s.look[0], -3000, 3000, 0)), dy: Math.round(num(s.look[1], -3000, 3000, 0)) };
    return { do: 'wait', ms };
  });
  if (total > 30000) throw new Error('At most 30 seconds per call');
  return out;
}
module.exports = { run, steps };
