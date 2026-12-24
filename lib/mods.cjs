// Mods importieren, ein- und ausschalten. Jede überschriebene Datei wird vorher gesichert.
const fs = require('node:fs');
const fsp = fs.promises;
const path = require('node:path');
const crypto = require('node:crypto');
const { execFile } = require('node:child_process');
const { readJson, writeJson } = require('./store.cjs');
const { slug } = require('./scan.cjs');
const { sync, removeCopy } = require('./kopie.cjs');

const TAR = path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'tar.exe');
const run = (args, cwd) => new Promise((ok, no) => execFile(TAR, args, { cwd, windowsHide: true, maxBuffer: 64e6 }, (e, out, err) => (e ? no(new Error(`Archiv-Fehler: ${(err || e.message).trim().slice(0, 300)}`)) : ok(out))));
const exists = (p) => fsp.lstat(p).then(() => true, () => false);
function hash(file) {
  return new Promise((ok, no) => { const h = crypto.createHash('sha256'); fs.createReadStream(file).on('data', (d) => h.update(d)).on('end', () => ok(h.digest('hex'))).on('error', no); });
}
function inside(root, rel) {
  const full = path.resolve(root, rel);
  const back = path.relative(path.resolve(root), full);
  if (!back || back.startsWith('..') || path.isAbsolute(back) || /[:*?"<>|\0]/.test(rel)) throw new Error(`Unerlaubter Dateipfad im Mod: ${rel}`);
  return full;
}
async function walk(root) {
  const out = [];
  const go = async (dir) => {
    for (const e of await fsp.readdir(dir, { withFileTypes: true })) {
      const full = path.join(dir, e.name);
      if (e.isSymbolicLink()) throw new Error(`Verknüpfungen sind in Mods nicht erlaubt: ${e.name}`);
      if (e.isDirectory()) await go(full); else if (e.isFile()) out.push(path.relative(root, full));
    }
  };
  if (await exists(root)) await go(root);
  return out;
}

class Mods {
  constructor({ home, getGame, isRunning, onCopy = () => {}, copyRoot }) {
    this.onCopy = onCopy; this.copyRoot = copyRoot || (() => path.join(home, 'Spielkopien'));
    this.dir = path.join(home, 'Mods'); this.backups = path.join(home, 'Backups'); this.file = path.join(home, 'data', 'mods.json');
    this.getGame = getGame; this.isRunning = isRunning;
    this.items = readJson(this.file, []); this.queue = Promise.resolve();
    fs.mkdirSync(this.dir, { recursive: true });
  }
  save() { writeJson(this.file, this.items); }
  get(id) { const m = this.items.find((x) => x.id === id); if (!m) throw new Error('Diesen Mod gibt es nicht mehr.'); return m; }
  // Dateiaktionen laufen strikt nacheinander.
  serial(fn) { const p = this.queue.then(fn); this.queue = p.catch(() => {}); return p; }

  // Nach einem Absturz: halb installierte Mods zurückrollen.
  recover() { return this.serial(async () => { const done = []; for (const m of this.items) if (m.busy || m.record?.length) { await this._off(m); done.push(m.title); } return done; }); }

  importPackage(file, gameId, extra) { return this.serial(() => this._import(file, gameId, extra)); }
  async _import(file, gameId, extra = {}) {
    const tmp = path.join(this.dir, `.neu-${crypto.randomUUID()}`);
    await fsp.mkdir(tmp, { recursive: true });
    try {
      if ((await fsp.stat(file)).isDirectory()) await fsp.cp(file, tmp, { recursive: true });
      else {
        for (const line of (await run(['-tf', file])).split(/\r?\n/)) if (line && (/(^|[\\/])\.\.([\\/]|$)/.test(line) || /^([a-z]:|[\\/])/i.test(line))) throw new Error('Das Archiv enthält unerlaubte Pfade.');
        await run(['-xf', file, '-C', tmp]);
      }
      let meta = null;
      if (await exists(path.join(tmp, 'calcy.json'))) { try { meta = JSON.parse(await fsp.readFile(path.join(tmp, 'calcy.json'), 'utf8')); } catch { throw new Error('Die calcy.json im Paket ist kaputt.'); } }
      if (!meta && extra.online) throw new Error('Das Paket ist kein Calcy-Mashup.');
      if (!meta) {
        // Fremdes Archiv: in das Calcy-Format bringen.
        const inner = path.join(tmp, '__f'); const before = await fsp.readdir(tmp);
        await fsp.mkdir(inner); for (const n of before) await fsp.rename(path.join(tmp, n), path.join(inner, n));
        const title = path.basename(file).replace(/\.(zip|7z|rar|calcy)$/i, '');
        const game = gameId && this.getGame(gameId);
        const top = await fsp.readdir(inner, { withFileTypes: true });
        const loosePlugin = top.some((e) => /\.dll$/i.test(e.name)) && !top.some((e) => /^(winhttp|version|dinput8|dxgi)\.dll$|^bepinex$/i.test(e.name)) && game?.loaders?.includes('BepInEx');
        const target = path.join(tmp, 'files', loosePlugin ? path.join('BepInEx', 'plugins', slug(title)) : '');
        await fsp.mkdir(path.dirname(target), { recursive: true }); await fsp.rename(inner, target);
        // Bild des Erstellers übernehmen, wenn eins beiliegt.
        for (const n of ['cover.png', 'cover.jpg', 'preview.png', 'preview.jpg', 'icon.png']) if (await exists(path.join(target, n))) { await fsp.copyFile(path.join(target, n), path.join(tmp, `cover${path.extname(n)}`)); break; }
        meta = { title, version: 1, description: 'Importierter Mod', games: gameId ? [gameId] : [] };
      }
      return await this._adopt(tmp, meta, gameId, extra);
    } catch (e) { await fsp.rm(tmp, { recursive: true, force: true }); throw e; }
  }
  async _adopt(tmp, meta, gameId, extra) {
    const base = gameId || (Array.isArray(meta.games) && meta.games[0]);
    const standalone = meta.kind === 'standalone';
    if (!standalone) { if (!base) throw Object.assign(new Error('Wähle das Spiel aus, zu dem der Mod gehört.'), { code: 'NEED_GAME' }); if (!this.getGame(base)) throw Object.assign(new Error('Das Spiel zu diesem Mod ist hier nicht installiert. Wähle es selbst aus.'), { code: 'NEED_GAME' }); }
    const files = await walk(path.join(tmp, 'files'));
    if (!files.length) throw new Error('Das Paket enthält keine Dateien im Ordner "files".');
    if (standalone) { if (!meta.exe) throw new Error('Einem eigenständigen Spiel fehlt die Angabe "exe".'); if (!await exists(inside(path.join(tmp, 'files'), String(meta.exe)))) throw new Error('Die angegebene Startdatei fehlt im Paket.'); }
    // Aus dem Netz geladene Mods dürfen nie einen eigenen Mod überschreiben, darum zählt ihre eigene Kennung nicht.
    const uid = extra.uid ? extra.uid : /^[a-z0-9-]{3,80}$/.test(meta.uid || '') && !meta.uid.startsWith('netz-') ? meta.uid : `${slug(String(meta.title || 'mod')).slice(0, 40)}-${crypto.randomBytes(3).toString('hex')}`;
    const old = this.items.find((m) => m.id === uid);
    if (old?.busy || old?.record?.length) await this._off(old);
    const guests = standalone ? [] : [...new Set(arrOf(meta.guests).filter((g) => typeof g === 'string' && g !== base && g.length < 120))].slice(0, 3);
    if (new Set(guests.map(slug)).size !== guests.length) throw new Error('Zwei Gastspiele haben dieselbe Kennung.');
    for (const g of guests) await walk(path.join(tmp, 'gast', slug(g)));
    if (old?.copy && (standalone || old.game !== base || (old.guests || []).some((g) => !guests.includes(g.game)))) await this._drop(old);
    const dir = path.join(this.dir, uid);
    await fsp.rm(dir, { recursive: true, force: true }); await fsp.rename(tmp, dir);
    const size = (await Promise.all(files.map((f) => fsp.stat(path.join(dir, 'files', f)).then((s) => s.size)))).reduce((a, b) => a + b, 0);
    const text = (v, n) => String(v ?? '').slice(0, n);
    const mod = { liked: false, plays: 0, seconds: 0, createdAt: Date.now(), ...old, id: uid, title: text(meta.title || 'Mod', 80), description: text(meta.description, 600), version: Math.max(1, parseInt(meta.version, 10) || 1), author: text(meta.author, 60),
      kind: standalone ? 'standalone' : 'files', exe: standalone ? String(meta.exe) : null, game: base || null, games: [...new Set([base, ...guests, ...arrOf(meta.games)].filter((g) => typeof g === 'string'))].slice(0, 100), multiplayer: !!meta.multiplayer, fileCount: files.length, size, updatedAt: Date.now(), enabled: !!old?.enabled && !standalone, busy: false, record: [], copy: old?.copy || null, guests: guests.map((g) => ({ game: g, copy: old?.guests?.find((x) => x.game === g)?.copy || null })), made: !!(extra.made || old?.made), basedOn: extra.basedOn || old?.basedOn || null, ...(extra.online ? { online: extra.online, version: extra.online.version, title: extra.online.title, description: text(extra.online.text, 600), author: extra.online.ownerName } : {}) };
    this.items = [mod, ...this.items.filter((m) => m.id !== uid)]; this.save();
    return mod;
  }
  setEnabled(id, on, opts) { return this.serial(async () => { const m = this.get(id); if (on) return this._on(m, opts); const n = await this._off(m); await this._drop(m); return n; }); }

  // Legt die eigene Spielkopie an oder bringt sie auf den neuesten Stand.
  // Ein Mix kann mehrere Spiele gleichzeitig laufen lassen: das Hauptspiel und Gastspiele, jedes in seiner eigenen Kopie.
  parts(mod) {
    const root = path.join(this.dir, mod.id);
    return [{ game: mod.game, id: mod.id, src: path.join(root, 'files'), at: mod }, ...(mod.guests || []).map((g) => ({ game: g.game, id: `${mod.id}--${slug(g.game)}`, src: path.join(root, 'gast', slug(g.game)), at: g, guest: true }))];
  }
  async _on(mod, { acceptAntiCheat = false } = {}) {
    if (mod.kind === 'standalone') return [];
    const parts = this.parts(mod).map((p) => ({ ...p, info: this.getGame(p.game) })), ok = (id) => (typeof acceptAntiCheat === 'function' ? acceptAntiCheat(id) : acceptAntiCheat), notes = [];
    if (parts.some((p) => !p.info)) throw new Error(parts.length > 1 ? 'Für diesen Mix müssen alle seine Spiele installiert sein. Eins davon fehlt.' : 'Das Spiel ist nicht installiert.');
    for (const { info: game } of parts) {
    if (game.locked) throw new Error(`${game.name} ist ein Online-Spiel mit Anti-Cheat. Calcy moddet es nicht, weil du sonst gebannt werden kannst.`);
    if (game.protectedDir) throw new Error(`Windows schützt den Ordner von ${game.name}. Dieses Spiel kann Calcy nicht kopieren.`);
    }
    const risky = parts.map((p) => p.info).filter((g) => g.antiCheat && !ok(g.id));
    if (risky.length) throw Object.assign(new Error(`${risky.map((g) => `${g.name} nutzt ${g.antiCheat}.`).join(' ')} Mit Mods riskierst du online einen Bann.`), { code: 'ANTICHEAT' });
    for (const p of parts) if (p.at.copy && await this.isRunning({ dir: p.at.copy })) throw new Error(`Schließe zuerst ${mod.title}.`);
    for (const { info: game, src, id, at } of parts) {
    notes.push(...await this._legacy(game.id));
    const files = await walk(src);
    for (const rel of files) { const t = inside(game.dir, rel), st = await fsp.lstat(t).catch(() => null); if (st && !st.isFile()) throw new Error(`${rel} ist im Spiel keine normale Datei.`); }
    const dir = at.copy || path.join(this.copyRoot(game), id);
    if (await this.isRunning({ dir })) throw new Error(`Schließe zuerst ${mod.title}.`);
    at.copy = dir; this.save();
    await sync({ id, src: game.dir, files: src, dir, state: this.state({ id }), version: mod.updatedAt, onProgress: (done, total) => this.onCopy({ id: mod.id, title: mod.title, game: game.name, done, total }) }).finally(() => this.onCopy(null));
    }
    mod.enabled = true; this.save();
    return notes;
  }
  state(mod) { return path.join(path.dirname(this.file), 'kopien', `${mod.id}.json`); }
  async _drop(mod) {
    const parts = this.parts(mod).filter((p) => p.at.copy);
    for (const p of parts) if (await this.isRunning({ dir: p.at.copy })) throw new Error(`Schließe zuerst ${mod.title}.`);
    for (const p of parts) { await removeCopy(p.at.copy, p.id, this.state(p)); p.at.copy = null; } mod.enabled = false; this.save();
  }
  // Bis 0.4.0 lagen Mods im Originalspiel. Das wird hier einmal zurückgestellt.
  async _legacy(gameId) { const notes = []; for (const m of this.items) if (m.game === gameId && m.record?.length) notes.push(...await this._off(m)); return notes; }
  async _off(mod) { // Holt Originaldateien zurück, die Calcy bis 0.4.0 ausgetauscht hat.
    if (mod.kind === 'standalone' || !mod.record?.length) { mod.enabled = false; mod.busy = false; this.save(); return []; }
    const game = this.getGame(mod.game), root = mod.root || game?.dir, notes = [];
    if (game && await this.isRunning(game)) throw new Error(`Schließe zuerst ${game.name}.`);
    mod.busy = true; this.save();
    const bdir = path.join(this.backups, mod.id);
    for (const r of [...mod.record].reverse()) {
      const target = inside(root, r.rel), backup = path.join(bdir, r.rel);
      const present = await exists(target), same = present && await hash(target) === r.hash;
      if (r.had && await exists(backup)) {
        if (present && !same && r.wrote) {
          // Das Spiel wurde inzwischen aktualisiert: nicht mit dem alten Stand überschreiben.
          const keep = path.join(this.backups, `${mod.id}-alt-${Date.now()}`, r.rel);
          await fsp.mkdir(path.dirname(keep), { recursive: true }); await fsp.copyFile(backup, keep);
          notes.push(`${r.rel} wurde seitdem geändert und bleibt so. Das alte Original liegt unter ${keep}.`);
        } else { await fsp.mkdir(path.dirname(target), { recursive: true }); await fsp.copyFile(backup, target); }
      } else if (!r.had && present) {
        if (!same && r.wrote) { const keep = path.join(this.backups, `${mod.id}-einstellungen`, r.rel); await fsp.mkdir(path.dirname(keep), { recursive: true }); await fsp.copyFile(target, keep); }
        await fsp.rm(target, { force: true });
        for (let d = path.dirname(target); d.length > path.resolve(root).length; d = path.dirname(d)) { try { await fsp.rmdir(d); } catch { break; } }
      }
    }
    await fsp.rm(bdir, { recursive: true, force: true });
    mod.record = []; mod.enabled = false; mod.busy = false; this.save();
    return notes;
  }
  // Das Original spielen: vorher Reste aus alten Versionen zurückstellen.
  original(gameId) { return this.serial(() => this._legacy(gameId)); }

  // Frühere Versionen eines selbst gebauten Mixes. Die letzten fünf bleiben, sehr große werden nicht aufgehoben.
  past(id) { return path.join(this.dir, '..', 'data', 'versionen', id); }
  async keep(id) {
    const m = this.get(id); if (m.size > 3e8) return; const to = path.join(this.past(id), String(m.version));
    await fsp.rm(to, { recursive: true, force: true }); await fsp.cp(path.join(this.dir, id), to, { recursive: true });
    writeJson(path.join(to, 'calcy.json'), { uid: m.id, title: m.title, description: m.description, version: m.version, author: m.author, kind: m.kind, exe: m.exe || undefined, games: m.games, guests: (m.guests || []).map((g) => g.game), multiplayer: m.multiplayer, savedAt: m.updatedAt, count: m.fileCount });
    for (const v of this.versions(id).slice(5)) await fsp.rm(path.join(this.past(id), String(v.version)), { recursive: true, force: true });
  }
  versions(id) {
    this.get(id); let l = []; try { l = fs.readdirSync(this.past(id)).filter((n) => /^\d+$/.test(n)); } catch {}
    return l.map((n) => { try { const j = JSON.parse(fs.readFileSync(path.join(this.past(id), n, 'calcy.json'), 'utf8')); return { version: +n, title: j.title, at: j.savedAt, files: j.count }; } catch { return null; } }).filter(Boolean).sort((a, b) => b.version - a.version);
  }
  // Holt eine frühere Version als neue Version zurück. Die jetzige bleibt ebenfalls aufgehoben.
  async restore(id, version) {
    const m = this.get(id), from = path.join(this.past(id), String(Number(version))); if (!this.versions(id).some((v) => v.version === Number(version))) throw new Error('Diese Version gibt es nicht mehr.');
    const tmp = await fsp.mkdtemp(path.join(this.dir, '..', 'data', 'zurueck-'));
    try { await fsp.cp(from, tmp, { recursive: true }); const f = path.join(tmp, 'calcy.json'), j = JSON.parse(await fsp.readFile(f, 'utf8')); await this.keep(id); writeJson(f, { ...j, version: m.version + 1 }); return await this.importPackage(tmp, j.kind === 'standalone' ? null : j.games[0], { made: true }); } finally { await fsp.rm(tmp, { recursive: true, force: true }); }
  }

  remove(id) { return this.serial(async () => { const m = this.get(id); await fsp.rm(this.past(id), { recursive: true, force: true }); await this._off(m); await this._drop(m); await fsp.rm(path.join(this.dir, id), { recursive: true, force: true }); this.items = this.items.filter((x) => x !== m); this.save(); }); }
  patch(id, p) { const m = this.get(id); for (const k of ['liked', 'title', 'description']) if (k in p) m[k] = k === 'liked' ? !!p[k] : String(p[k]).slice(0, k === 'title' ? 80 : 600); this.save(); return m; }
  setOnline(id, online) { const m = this.get(id); m.online = online; this.save(); return m; }
  addPlay(id, seconds) { const m = this.items.find((x) => x.id === id); if (m) { m.plays++; m.seconds += seconds; m.lastPlayed = Date.now(); this.save(); } }

  async setCover(id, file) { const m = this.get(id), dir = path.join(this.dir, id); for (const n of ['cover.png', 'cover.jpg']) await fsp.rm(path.join(dir, n), { force: true }); if (file) await fsp.copyFile(file, path.join(dir, /\.png$/i.test(file) ? 'cover.png' : 'cover.jpg')); m.coverAt = Date.now(); this.save(); }
  async exportPackage(id, file) {
    const m = this.get(id), dir = path.join(this.dir, id);
    writeJson(path.join(dir, 'calcy.json'), { uid: m.id, title: m.title, description: m.description, version: m.version, author: m.author, kind: m.kind, exe: m.exe || undefined, games: m.games, guests: (m.guests || []).map((g) => g.game), multiplayer: m.multiplayer });
    const tmp = path.join(path.dirname(file), `.calcy-${Date.now()}.zip`);
    await run(['-a', '-cf', tmp, 'calcy.json', 'files', ...['gast', 'cover.png', 'cover.jpg'].filter((f) => fs.existsSync(path.join(dir, f)))], dir); await fsp.rename(tmp, file);
    return file;
  }
}
const arrOf = (v) => (Array.isArray(v) ? v : []);
module.exports = { Mods, walk, inside };
