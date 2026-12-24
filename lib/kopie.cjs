// Jeder Mix spielt in einer eigenen, echten Kopie des Spiels. Das Original wird nur gelesen.
// Keine Hardlinks: Schreibt ein Spiel in so eine Datei, wäre das Original mit verändert.
const fs = require('node:fs');
const fsp = fs.promises;
const path = require('node:path');
const { readJson, writeJson } = require('./store.cjs');

const MARK = '.calcy-kopie';
const LOGINS = /^(launcher_accounts|launcher_msa_credentials|launcher_entitlements|webcache2?[\\/])/i; // Anmeldedaten von Minecraft bleiben, wo sie sind.
const low = (s) => s.toLowerCase();

async function stats(root, skip) {
  const out = new Map(), dirs = [''];
  const one = async (rel) => {
    const full = path.join(root, rel);
    await Promise.all((await fsp.readdir(full, { withFileTypes: true })).map(async (e) => {
      const r = path.join(rel, e.name); if (r === MARK || skip?.(r)) return;
      const s = e.isDirectory() ? null : await fsp.stat(path.join(root, r)).catch(() => null);
      if (s?.isDirectory()) throw new Error(`Der Ordner ${path.join(root, r)} ist eine Verknüpfung. Dieses Spiel kann Calcy nicht kopieren.`);
      if (e.isDirectory()) dirs.push(r); else if (s?.isFile()) out.set(low(r), { rel: r, size: s.size, time: Math.floor(s.mtimeMs) });
    }));
  };
  while (dirs.length) await Promise.all(dirs.splice(0, 16).map(one));
  return out;
}
async function put(from, to) {
  await fsp.mkdir(path.dirname(to), { recursive: true });
  const part = `${to}.calcy-teil`; await fsp.copyFile(from, part); await fsp.chmod(part, 0o666);
  await fsp.chmod(to, 0o666).catch(() => {}); await fsp.rename(part, to);
}
async function drop(root, rel) {
  const f = path.join(root, rel); await fsp.chmod(f, 0o666).catch(() => {}); await fsp.rm(f, { force: true });
  for (let d = path.dirname(f); d.length > root.length; d = path.dirname(d)) { try { await fsp.rmdir(d); } catch { break; } }
}
const marked = (dir, id) => { try { return fs.readFileSync(path.join(dir, MARK), 'utf8') === id; } catch { return false; } };

// Bringt die Kopie auf den Stand "Original von heute plus Mod". Kopiert nur, was sich geändert hat.
// Was das Spiel selbst in der Kopie angelegt oder umgestellt hat, bleibt erhalten.
async function sync({ id, src, files, dir, state, version, onProgress = () => {} }) {
  if (fs.existsSync(dir) && !marked(dir, id)) { if ((await fsp.readdir(dir)).length) throw new Error(`Der Ordner ${dir} gehört nicht zu dieser Kopie. Calcy fasst ihn nicht an.`); }
  await fsp.mkdir(dir, { recursive: true });
  if ((await fsp.lstat(dir)).isSymbolicLink()) throw new Error(`Der Ordner ${dir} ist eine Verknüpfung.`);
  fs.writeFileSync(path.join(dir, MARK), id);
  const old = readJson(state, { base: {}, mod: {}, version: null });
  const base = await stats(src, (r) => LOGINS.test(r)), mod = await stats(files), have = await stats(dir), jobs = [];
  if (!base.size) throw new Error('Im Spielordner liegen keine Dateien.');
  for (const [k, b] of base) {
    if (mod.has(k)) continue;
    const h = have.get(k), o = old.base[k];
    // Ohne Eintrag (abgebrochener Lauf) zählt, ob die Datei schon genau so da liegt.
    if (h && !(k in old.mod) && (o ? o[0] === b.size && o[1] === b.time : h.size === b.size && h.time === b.time)) continue;
    jobs.push({ from: path.join(src, b.rel), to: path.join(dir, b.rel), size: b.size });
  }
  for (const [k, m] of mod) if (!have.has(k) || !(k in old.mod) || old.version !== version) jobs.push({ from: path.join(files, m.rel), to: path.join(dir, m.rel), size: m.size });
  const gone = Object.keys({ ...old.base, ...old.mod }).filter((k) => !base.has(k) && !mod.has(k) && have.has(k)).map((k) => have.get(k).rel);
  const total = jobs.reduce((a, j) => a + j.size, 0), disk = await fsp.statfs(dir), free = disk.bavail * disk.bsize;
  if (total + 3e9 > free && total > 1e6) throw new Error(`Für die Spielkopie fehlt Platz auf ${path.parse(dir).root} Nötig sind ${gb(total)}, frei sind ${gb(free)}. Lösch eine alte Spielkopie oder schaff Platz.`);
  // Vorher merken, welche Moddateien da liegen können, damit ein Abbruch nichts verliert.
  writeJson(state, { base: old.base, mod: { ...old.mod, ...Object.fromEntries([...mod.keys()].map((k) => [k, 1])) }, version: null });
  for (const rel of gone) await drop(dir, rel);
  let done = 0; onProgress(0, total);
  // Große Dateien zuerst und wenige gleichzeitig, das ist auf Festplatten am schnellsten.
  jobs.sort((a, b) => b.size - a.size);
  const work = async () => { for (let j; (j = jobs.shift());) { await put(j.from, j.to); done += j.size; onProgress(done, total); } };
  const res = await Promise.allSettled([work(), work(), work()]), bad = res.find((r) => r.status === 'rejected'); if (bad) throw bad.reason;
  writeJson(state, { base: Object.fromEntries([...base].map(([k, b]) => [k, [b.size, b.time]])), mod: Object.fromEntries([...mod.keys()].map((k) => [k, 1])), version });
  return { copied: total };
}
const gb = (n) => (n > 1e9 ? `${(n / 1e9).toFixed(1).replace('.', ',')} GB` : `${Math.ceil(n / 1e6)} MB`);
async function removeCopy(dir, id, state) {
  if (fs.existsSync(dir)) { if (!marked(dir, id) || path.basename(dir) !== id) throw new Error(`Der Ordner ${dir} gehört nicht zu dieser Kopie. Calcy löscht ihn nicht.`); await fsp.rm(dir, { recursive: true, force: true, maxRetries: 3 }); }
  await fsp.rm(state, { force: true });
}
module.exports = { sync, removeCopy };
