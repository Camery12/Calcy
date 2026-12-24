// Spiele starten, beobachten und beenden.
const { execFile, spawn } = require('node:child_process');
const path = require('node:path');

function processes() {
  return new Promise((ok) => execFile('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', "[Console]::OutputEncoding=[Text.Encoding]::UTF8; Get-CimInstance Win32_Process -Property ProcessId,ExecutablePath,CommandLine,Name | Where-Object ExecutablePath | ForEach-Object { \"$($_.ProcessId)`t$($_.ExecutablePath)`t$(if($_.Name -like 'java*'){$_.CommandLine})\" }"], { windowsHide: true, maxBuffer: 32e6, timeout: 20000 }, (e, out) => {
    if (e) return ok(null);
    ok(out.split(/\r?\n/).filter(Boolean).map((l) => { const [pid, exe, cmd] = l.split('\t'); return { pid: Number(pid), exe, cmd: cmd || '' }; }));
  }));
}
const owns = (game) => {
  const root = path.resolve(game.dir).toLowerCase() + path.sep;
  return (p) => p.exe.toLowerCase().startsWith(root) || (game.processHint === 'minecraft' && /javaw?\.exe$/i.test(p.exe) && /net\.minecraft|fabricmc|minecraftforge|neoforged/i.test(p.cmd));
};
async function running(game) { const all = await processes(); if (!all) throw new Error('Windows hat die laufenden Programme nicht gemeldet. Versuch es noch mal.'); return all.filter(owns(game)); }

class Player {
  constructor({ openUri, onChange, interval = 4000 }) { Object.assign(this, { openUri, onChange, interval }); this.sessions = new Map(); }
  list() { return [...this.sessions.values()].map(({ gameId, modId, title, startedAt, seen, guest }) => ({ gameId, modId, title, startedAt, seen, guest })); }
  async start({ game, modId = null, title, exe, onEnd, env, orig = null, onFail, guest = false }) {
    if (this.sessions.has(game.id)) throw new Error(`${title} läuft schon.`);
    const s = { gameId: game.id, modId, title, startedAt: Date.now(), seen: false, game, onEnd, orig, onFail, guest, stop: false };
    this.sessions.set(game.id, s);
    try {
      if (exe || !game.uri) {
        const file = exe || game.exe;
        if (!file) throw new Error('Calcy hat keine Startdatei gefunden. Füge das Spiel von Hand hinzu.');
        await new Promise((ok, no) => { const c = spawn(file, [], { cwd: path.dirname(file), detached: true, stdio: 'ignore', env: { ...process.env, ...env } }); c.once('error', no); c.once('spawn', () => { c.unref(); ok(); }); });
      } else await this.openUri(game.uri);
    } catch (e) { this.sessions.delete(game.id); await onEnd?.(0); throw e; }
    this.onChange(); this.watch(s);
  }
  async watch(s) {
    let missing = 0, first = 0;
    while (true) {
      await new Promise((r) => setTimeout(r, this.interval));
      const all = await processes(); if (!all) continue;
      if (all.some(owns(s.game))) { missing = 0; if (!s.seen) { s.seen = true; first = Date.now(); this.onChange(); } continue; }
      missing++;
      // Manche Spiele starten sich über ihren Launcher neu, und der kennt nur das Original.
      if (!s.seen && s.orig && all.some(owns(s.orig))) { s.why = 'original'; break; }
      if (s.seen ? missing >= 2 : (s.stop || Date.now() - s.startedAt > (s.orig ? 60000 : 180000))) break;
    }
    this.sessions.delete(s.gameId); if (!s.seen && !s.stop) s.onFail?.(s.why || 'none');
    try { await s.onEnd?.(first ? Math.round((Date.now() - first) / 1000) : 0); } finally { this.onChange(); }
  }
  async stop(gameId) {
    const s = this.sessions.get(gameId); if (!s) return; s.stop = true;
    const kill = (pid, force) => new Promise((ok) => execFile('taskkill.exe', ['/PID', String(pid), '/T', ...(force ? ['/F'] : [])], { windowsHide: true }, () => ok()));
    for (const p of await running(s.game)) await kill(p.pid, false);
    await new Promise((r) => setTimeout(r, 5000));
    for (const p of await running(s.game)) await kill(p.pid, true);
  }
}
module.exports = { Player, running, processes };
