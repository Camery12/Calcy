// Prüft, ob die Spiele eines Mixes wirklich miteinander reden. Die Mods schreiben ihren Stand auf, Calcy vergleicht zwei Messungen.
const fs = require('node:fs'); const path = require('node:path');
const { slug } = require('./scan.cjs');
class Verbindung {
  constructor(dir) { this.dir = dir; }
  files(modId, game) { const d = path.join(this.dir, slug(modId)); return { d, state: path.join(d, `${slug(game)}.json`), input: path.join(d, `${slug(game)}.txt`) }; }
  // Vor jedem Start frisch, damit nichts vom letzten Mal zählt. games: Hauptspiel zuerst.
  prepare(modId, games) {
    return games.map((g, i) => { const f = this.files(modId, g); fs.mkdirSync(f.d, { recursive: true }); fs.rmSync(f.state, { force: true }); fs.writeFileSync(f.input, ''); return { CALCY_INDEX: String(i), CALCY_STATE: f.state, CALCY_INPUT: f.input }; });
  }
  read(modId, game) { try { const f = this.files(modId, game).state; return fs.statSync(f).size < 200000 ? JSON.parse(fs.readFileSync(f, 'utf8')) : null; } catch { return null; } }
  async sample(modId, games) { return Promise.all(games.map(async (g) => { for (let i = 0; i < 5; i++) { const s = this.read(modId, g); if (s) return s; await new Promise((r) => setTimeout(r, 40)); } return null; })); }
  async check(modId, games, ms = 2000) { const a = await this.sample(modId, games); await new Promise((r) => setTimeout(r, ms)); return judge(games, a, await this.sample(modId, games), Date.now()); }
  // Künstliche Kopf- und Handbewegungen. Der Mod dieses Spiels sendet sie anstelle der echten.
  simulate(modId, game, moves) {
    if (!Array.isArray(moves) || !moves.length || moves.length > 16) throw new Error('moves needs 1 to 16 entries');
    const lines = moves.map((m) => {
      if (!/^[\w.:-]{1,31}$/.test(m?.name || '')) throw new Error('Every move needs a name like hand.r');
      const ms = Math.round(Number(m.ms) || 1000); if (ms < 50 || ms > 20000) throw new Error('ms must be 50 to 20000');
      if (!Array.isArray(m.points) || !m.points.length || m.points.length > 50 || m.points.some((p) => !Array.isArray(p) || !p.length || p.length > 500 || p.length !== m.points[0].length || p.some((n) => typeof n !== 'number' || !Number.isFinite(n)))) throw new Error('points must be 1 to 50 rows of numbers, all of the same length');
      return `${m.name} ${ms} ${m.points.map((p) => p.map((n) => +n.toFixed(5)).join(',')).join(';')}\n`;
    });
    if (!this.read(modId, game)) throw new Error('This game does not report through CalcyLink yet, so nothing would arrive. Its mod must call CalcyLink.Open once and Tick every frame.');
    fs.appendFileSync(this.files(modId, game).input, lines.join('')); return Math.max(...moves.map((m) => Number(m.ms) || 1000));
  }
}
const sum = (o) => Object.values(o || {}).reduce((n, v) => n + (Number(v) || 0), 0);
// Verbunden heißt: Jedes Spiel lebt, und jedes Gastspiel tauscht mit dem Hauptspiel in mindestens einer Richtung laufend etwas aus, das drüben auch abgeholt wird.
function judge(games, a, b, now) {
  const problems = [], flow = [], alive = b.map((s, i) => {
    if (!s) { problems.push(`${games[i]}: no report. Its mod is not loaded, or it never calls CalcyLink.Open and Tick. Read game_log for this game.`); return false; }
    if (now - s.time > 2500 || (a[i] && s.ticks <= a[i].ticks)) { problems.push(`${games[i]}: stands still. The game hangs, is loading, or pauses in the background (runInBackground).`); return false; }
    return true;
  });
  const moved = (to, from) => { const x = a[to]?.peers?.[from], y = b[to]?.peers?.[from]; return y ? Math.max(0, sum(y.got) - sum(x?.got)) + Math.max(0, (y.events || 0) - (x?.events || 0)) : 0; };
  const pushed = (i) => Math.max(0, sum(b[i]?.sent) - sum(a[i]?.sent)) + Math.max(0, (b[i]?.eventsSent || 0) - (a[i]?.eventsSent || 0));
  for (let i = 1; i < games.length; i++) {
    const down = moved(0, i), up = moved(i, 0); flow.push({ from: games[i], to: games[0], updates: down }, { from: games[0], to: games[i], updates: up });
    if (!alive[0] || !alive[i] || down || up) continue;
    problems.push(pushed(0) || pushed(i) ? `${games[i]} and ${games[0]}: values are sent, but the other side never reads them. Check the index and the name in Get.` : `${games[i]} and ${games[0]}: both run, but nothing is sent.`);
  }
  return { connected: !problems.length, problems, flow, games: Object.fromEntries(games.map((g, i) => [g, b[i] ? { index: i, ticksPerSecond: a[i] ? Math.round((b[i].ticks - a[i].ticks) / Math.max(0.25, (b[i].time - a[i].time) / 1000)) : undefined, sent: b[i].sent, peers: b[i].peers, say: b[i].say, simulated: b[i].simulated } : null])) };
}
module.exports = { Verbindung, judge };
