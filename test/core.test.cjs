const test = require('node:test'); const assert = require('node:assert');
const fs = require('node:fs'); const path = require('node:path'); const os = require('node:os');
const { execFileSync } = require('node:child_process');
const { Mods } = require('../lib/mods.cjs'); const { parseVdf } = require('../lib/scan.cjs');
const TAR = path.join(process.env.SystemRoot, 'System32', 'tar.exe');
function setup(extra = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'calcy-t-')); const dir = path.join(root, 'game'); fs.mkdirSync(dir);
  fs.writeFileSync(path.join(dir, 'a.txt'), 'original');
  const game = { id: 'g', name: 'Test', dir, loaders: [], ...extra }; const st = { run: false };
  const mods = new Mods({ home: path.join(root, 'home'), getGame: (id) => (id === 'g' ? game : null), isRunning: async () => st.run });
  const pack = (name, files, meta) => { const d = path.join(root, name); for (const [f, c] of Object.entries(files)) { const p = path.join(d, 'files', f); fs.mkdirSync(path.dirname(p), { recursive: true }); fs.writeFileSync(p, c); } fs.writeFileSync(path.join(d, 'calcy.json'), JSON.stringify({ title: name, games: ['g'], ...meta })); return d; };
  return { root, dir, game, mods, pack, st, read: (f) => fs.readFileSync(path.join(dir, f), 'utf8') };
}
const cp = (t, m, f) => fs.readFileSync(path.join(t.mods.get(m.id).copy, f), 'utf8');
test('Mod liegt nur in der Kopie, das Original bleibt gleich', async () => {
  const t = setup(); fs.mkdirSync(path.join(t.dir, 'x')); fs.writeFileSync(path.join(t.dir, 'x/c.txt'), 'c'); fs.chmodSync(path.join(t.dir, 'x/c.txt'), 0o444);
  const m = await t.mods.importPackage(t.pack('m', { 'A.txt': 'mod', 'neu/b.txt': 'x' }));
  await t.mods.setEnabled(m.id, true); assert.equal(cp(t, m, 'a.txt'), 'mod'); assert.equal(cp(t, m, 'neu/b.txt'), 'x'); assert.equal(cp(t, m, 'x/c.txt'), 'c');
  assert.equal(t.read('a.txt'), 'original'); assert.ok(!fs.existsSync(path.join(t.dir, 'neu')));
  fs.writeFileSync(path.join(t.mods.get(m.id).copy, 'x/c.txt'), 'im spiel geändert'); assert.equal(t.read('x/c.txt'), 'c');
  const dir = t.mods.get(m.id).copy; await t.mods.setEnabled(m.id, false); assert.ok(!fs.existsSync(dir)); assert.equal(t.read('a.txt'), 'original');
});
test('Kopie folgt Spiel-Update und neuer Mod-Version, eigene Stände bleiben', async () => {
  const t = setup(); fs.writeFileSync(path.join(t.dir, 'weg.txt'), 'w'); fs.writeFileSync(path.join(t.dir, 'cfg.txt'), 'alt'); const m = await t.mods.importPackage(t.pack('m', { 'a.txt': 'mod', 'neu/b.txt': 'x' }, { uid: 'mix-1' })); await t.mods.setEnabled(m.id, true);
  const d = t.mods.get(m.id).copy; fs.writeFileSync(path.join(d, 'stand.sav'), 'meins'); fs.writeFileSync(path.join(d, 'cfg.txt'), 'umgestellt'); fs.writeFileSync(path.join(d, 'neu/b.txt'), 'im spiel umgestellt');
  await t.mods.setEnabled(m.id, true); assert.equal(cp(t, m, 'cfg.txt'), 'umgestellt'); assert.equal(cp(t, m, 'neu/b.txt'), 'im spiel umgestellt');
  fs.rmSync(path.join(t.dir, 'weg.txt')); fs.writeFileSync(path.join(t.dir, 'c.txt'), 'update'); await new Promise((r) => setTimeout(r, 5));
  await t.mods.importPackage(t.pack('m2', { 'c.txt': 'mod2' }, { uid: 'mix-1' })); await t.mods.setEnabled(m.id, true);
  assert.equal(cp(t, m, 'a.txt'), 'original'); assert.equal(cp(t, m, 'c.txt'), 'mod2'); assert.equal(cp(t, m, 'stand.sav'), 'meins'); assert.ok(!fs.existsSync(path.join(d, 'neu'))); assert.ok(!fs.existsSync(path.join(d, 'weg.txt'))); assert.equal(t.read('c.txt'), 'update');
});
test('abgebrochenes Kopieren wird beim nächsten Mal fertig', async () => {
  const t = setup(); fs.writeFileSync(path.join(t.dir, 'b.txt'), 'bb'); const m = await t.mods.importPackage(t.pack('m', { 'a.txt': 'mod' })); await t.mods.setEnabled(m.id, true);
  const d = t.mods.get(m.id).copy, st = t.mods.state(m); fs.writeFileSync(st, JSON.stringify({ base: {}, mod: { 'a.txt': 1 }, version: null })); fs.rmSync(path.join(d, 'b.txt')); fs.writeFileSync(path.join(d, 'a.txt'), 'mo');
  await t.mods.setEnabled(m.id, true); assert.equal(cp(t, m, 'a.txt'), 'mod'); assert.equal(cp(t, m, 'b.txt'), 'bb');
});
test('fremder Ordner wird weder benutzt noch gelöscht', async () => {
  const t = setup(); const m = await t.mods.importPackage(t.pack('m', { 'a.txt': 'mod' })); const d = path.join(t.root, 'home/Spielkopien', m.id); fs.mkdirSync(d, { recursive: true }); fs.writeFileSync(path.join(d, 'foto.txt'), 'f');
  await assert.rejects(t.mods.setEnabled(m.id, true), /gehört nicht/); await assert.rejects(t.mods.remove(m.id), /gehört nicht/); assert.ok(fs.existsSync(path.join(d, 'foto.txt')));
});
test('Mod aus 0.4.0 im Original wird zurückgestellt', async () => {
  const t = setup(); const m = await t.mods.importPackage(t.pack('m', { 'a.txt': 'mod', 'neu/b.txt': 'x' })); const h = (x) => require('node:crypto').createHash('sha256').update(x).digest('hex');
  const b = path.join(t.root, 'home/Backups', m.id); fs.mkdirSync(b, { recursive: true }); fs.writeFileSync(path.join(b, 'a.txt'), 'original'); fs.writeFileSync(path.join(t.dir, 'a.txt'), 'mod'); fs.mkdirSync(path.join(t.dir, 'neu')); fs.writeFileSync(path.join(t.dir, 'neu/b.txt'), 'x');
  Object.assign(t.mods.get(m.id), { enabled: true, root: t.dir, record: [{ rel: 'a.txt', had: true, hash: h('mod'), wrote: true }, { rel: 'neu/b.txt', had: false, hash: h('x'), wrote: true }] }); t.mods.save();
  const again = new Mods({ home: path.join(t.root, 'home'), getGame: () => t.game, isRunning: async () => false }); assert.deepEqual(await again.recover(), ['m']); assert.equal(t.read('a.txt'), 'original'); assert.ok(!fs.existsSync(path.join(t.dir, 'neu')));
});
test('Anti-Cheat, Online-Spiele und laufende Kopie', async () => {
  const t = setup({ antiCheat: 'X' }); const m = await t.mods.importPackage(t.pack('m', { 'a.txt': 'mod' }));
  await assert.rejects(t.mods.setEnabled(m.id, true), { code: 'ANTICHEAT' });
  t.st.run = true; await assert.rejects(t.mods.setEnabled(m.id, true, { acceptAntiCheat: true }), /Schließe/); t.st.run = false;
  t.game.locked = true; await assert.rejects(t.mods.setEnabled(m.id, true, { acceptAntiCheat: true }), /Online-Spiel/); assert.equal(t.read('a.txt'), 'original');
});
test('Export und Import, fremdes Zip', async () => {
  const t = setup(); const m = await t.mods.importPackage(t.pack('m', { 'ü/ä.txt': 'mod' })); const f = path.join(t.root, 'x.calcy'); await t.mods.exportPackage(m.id, f); await t.mods.remove(m.id);
  const n = await t.mods.importPackage(f); assert.equal(n.id, m.id); await t.mods.setEnabled(n.id, true); assert.equal(cp(t, n, 'ü/ä.txt'), 'mod');
  const z = path.join(t.root, 'fremd.zip'); fs.writeFileSync(path.join(t.root, 'c.txt'), 'c'); execFileSync(TAR, ['-a', '-cf', z, '-C', t.root, 'c.txt']);
  await assert.rejects(t.mods.importPackage(z), { code: 'NEED_GAME' }); const o = await t.mods.importPackage(z, 'g'); await t.mods.setEnabled(o.id, true); assert.equal(cp(t, o, 'c.txt'), 'c');
});
test('Archiv mit ../ wird abgelehnt', async () => {
  const t = setup(); fs.writeFileSync(path.join(t.root, 'evil.txt'), 'x'); fs.mkdirSync(path.join(t.root, 's')); const z = path.join(t.root, 'e.zip');
  execFileSync(TAR, ['-a', '-P', '-cf', z, '../evil.txt'], { cwd: path.join(t.root, 's') }); await assert.rejects(t.mods.importPackage(z, 'g'), /unerlaubte Pfade/);
});
test('VDF', () => { assert.equal(parseVdf('"A" { "p" "C:\\\\x" "q" { "1" "2" } }').a.p, 'C:\\x'); });
test('Update: nur neuere Version mit richtiger Prüfsumme', async () => {
  const { check, download, newer } = require('../lib/update.cjs'); assert.ok(newer('v0.4.10', '0.4.9')); assert.ok(!newer('v0.4.1', '0.4.1')); assert.ok(!newer('x', '0.4.1'));
  const body = Buffer.from('installer'), sha = require('node:crypto').createHash('sha256').update(body).digest('hex'); let tag = 'v9.0.0', url;
  const s = require('node:http').createServer((q, r) => (q.url === '/latest' ? r.end(JSON.stringify({ tag_name: tag, body: 'neu', assets: [{ name: 'Calcy-Setup-9.0.0.exe', size: 9, digest: `sha256:${sha}`, browser_download_url: url || `${base}/a.exe` }] })) : r.end(body))); let base;
  await new Promise((ok) => s.listen(0, '127.0.0.1', ok)); base = `http://127.0.0.1:${s.address().port}`; const dir = path.join(fs.mkdtempSync(path.join(require('node:os').tmpdir(), 'calcy-u-')), 'x');
  try {
    const u = await check({ version: '0.4.1', base }); assert.equal(u.version, '9.0.0'); assert.equal(fs.readFileSync(await download(u, dir), 'utf8'), 'installer');
    await assert.rejects(download({ ...u, sha: '0'.repeat(64) }, dir), /beschädigt/); assert.equal(fs.readdirSync(dir).length, 0);
    url = 'https://example.com/a.exe'; assert.equal(await check({ version: '0.4.1', base }), null); tag = 'v0.4.1'; assert.equal(await check({ version: '0.4.1', base }), null);
  } finally { s.close(); }
});
test('Passthrough: Gast bekommt eine eigene Kopie, beide Originale bleiben gleich', async () => {
  const t = setup(), g2 = path.join(t.root, 'gastspiel'); fs.mkdirSync(g2); fs.writeFileSync(path.join(g2, 'g.txt'), 'gast original');
  const two = { ...t.game, id: 'gast-1', name: 'Gastspiel', dir: g2, antiCheat: null }, has = { v: true };
  const mods = new Mods({ home: path.join(t.root, 'home2'), getGame: (id) => (id === 'gast-1' ? (has.v ? two : null) : t.game), isRunning: async () => false });
  const src = path.join(t.root, 'paket'); fs.mkdirSync(path.join(src, 'files'), { recursive: true }); fs.mkdirSync(path.join(src, 'gast/gast-1'), { recursive: true });
  fs.writeFileSync(path.join(src, 'files/a.txt'), 'host mod'); fs.writeFileSync(path.join(src, 'gast/gast-1/g.txt'), 'gast mod'); fs.writeFileSync(path.join(src, 'calcy.json'), JSON.stringify({ title: 'Pass', games: [t.game.id], guests: ['gast-1'] }));
  const m = await mods.importPackage(src); assert.deepEqual(m.guests.map((g) => g.game), ['gast-1']); assert.ok(m.games.includes('gast-1')); await mods.setEnabled(m.id, true);
  const [host, guest] = mods.parts(mods.get(m.id)).map((p) => p.at.copy); assert.notEqual(host, guest);
  assert.equal(fs.readFileSync(path.join(host, 'a.txt'), 'utf8'), 'host mod'); assert.equal(fs.readFileSync(path.join(guest, 'g.txt'), 'utf8'), 'gast mod'); assert.equal(t.read('a.txt'), 'original'); assert.equal(fs.readFileSync(path.join(g2, 'g.txt'), 'utf8'), 'gast original');
  const out = path.join(t.root, 'x.calcy'); await mods.exportPackage(m.id, out); const n = await new Mods({ home: path.join(t.root, 'home3'), getGame: (id) => (id === 'gast-1' ? two : t.game), isRunning: async () => false }).importPackage(out); assert.equal(n.guests.length, 1);
  has.v = false; await assert.rejects(mods.setEnabled(m.id, true), /alle seine Spiele/); has.v = true;
  await mods.setEnabled(m.id, false); assert.ok(!fs.existsSync(host) && !fs.existsSync(guest));
});
test('Nutzungslimit: Text und laufende Werte', () => {
  const { parse, when, fromEvent } = require('../lib/limit.cjs'), now = new Date(2026, 11, 24, 21, 0).getTime();
  const l = parse('You are…\n\nCurrent session: 51% used · resets Dec 25, 12:50am (Europe/Berlin)\nCurrent week (all models): 92% used · resets Dec 29, 3am (Europe/Berlin)\nCurrent week (Sonnet only): 0% used\n\n  63%  Start', now);
  assert.deepEqual(l.map((x) => [x.id, x.label, x.percent]), [['five_hour', '5 Stunden', 51], ['seven_day', 'Woche', 92], ['x_week_sonnet_only_', 'Woche Sonnet', 0]]);
  assert.equal(l[0].resetsAt, new Date(2026, 11, 25, 0, 50).getTime()); assert.equal(l[1].resetsAt, new Date(2026, 11, 29, 3).getTime()); assert.equal(l[2].resetsAt, null);
  assert.equal(when('Jan 2, 3pm', now), new Date(2027, 0, 2, 15).getTime()); assert.equal(when('7:50am', now), new Date(2026, 11, 25, 7, 50).getTime()); assert.deepEqual(parse('Unknown command'), []);
  assert.deepEqual(fromEvent({ unifiedWindows: { five_hour: { utilization: 0.5, resetsAt: 10 }, seven_day: { utilization: 0.914, resetsAt: 20 } } }, l).map((x) => x.percent), [50, 91, 0]);
});
test('Spielbilder: leer, unverändert, Auswahl', () => {
  const { plain, same, spread } = require('../lib/bilder.cjs'), one = Buffer.alloc(48 * 30 * 4, 20), two = Buffer.from(one); for (let i = 0; i < 1600; i++) two[i] = 230;
  assert.equal(plain(one), true); assert.equal(plain(two), false); assert.equal(same(one, Buffer.from(one)), true); assert.equal(same(one, two), false);
  assert.deepEqual(spread([1, 2, 3, 4, 5, 6, 7], 3), [1, 4, 7]); assert.deepEqual(spread([1, 2], 6), [1, 2]);
});
test('Schutz: Originale, Spielstände und Kopien bleiben zu, Lesen und das Projekt offen', () => {
  const { check } = require('../lib/schutz.cjs'); const root = fs.mkdtempSync(path.join(os.tmpdir(), 'calcy-s-')), G = path.join(root, 'Spiele', 'Mein Spiel'), P = path.join(root, 'Projekt'), g = G.replace(/\\/g, '/'), u = `/${g[0].toLowerCase()}${g.slice(2)}`;
  fs.mkdirSync(path.join(G, 'Data'), { recursive: true }); fs.mkdirSync(path.join(P, 'dist'), { recursive: true }); fs.symlinkSync(G, path.join(P, 'link'), 'junction');
  const env = { USERPROFILE: path.join(root, 'ich'), APPDATA: path.join(root, 'ich', 'AppData', 'Roaming') };
  const run = (tool, x) => check({ tool, input: tool === 'Write' ? { file_path: x } : { command: x }, cwd: P, project: P, roots: [G], env });
  const no = [['Bash', `cp dist/a.dll "${g}/a.dll"`], ['Bash', `cp dist/a.dll "${u}/"`], ['Bash', `cd "${g}" && rm a.txt`], ['Bash', `G="${g}"; echo x > "$G/a.txt"`], ['Bash', `cp a "\${G2:-x}"; X="${g}"\ncp a "\${X}/b"`], ['Bash', `rm -rf "${path.dirname(G).replace(/\\/g, '/')}"`], ['Bash', `sed -i 's/a/b/' "${g}/a.txt"`], ['Bash', `ln -s "${g}" spiel`], ['Bash', `"${g}/spiel.exe" &`], ['Bash', 'cp a link/b'], ['Bash', `cmd /c "del \\"${G}\\a.txt\\""`.replace(/\\"/g, "'")], ['Bash', `tar -xzf m.tgz -C "${g}"`], ['Bash', `python - <<'X'\nopen(r"${G}\\a.txt","w").write("x")\nX`], ['Bash', 'steam steam://rungameid/1'], ['Bash', `echo a 2>&1 | tee "${g}/x"`], ['Bash', `rm "$APPDATA/.minecraft/saves/Welt" -r`],
    ['PowerShell', `Copy-Item dist\\* -Destination "${G}" -Recurse`], ['PowerShell', `$g = "${G}"\nRemove-Item "$g\\Data" -Recurse`], ['PowerShell', `Get-ChildItem "${G}" | Remove-Item`], ['PowerShell', `Set-Content -Path '${G}\\a.txt' -Value x`], ['PowerShell', `Start-Process "${G}\\spiel.exe"`], ['PowerShell', `& "${G}\\spiel.exe"`], ['PowerShell', 'reg add HKCU\\Software\\X /v a /d b'], ['PowerShell', 'Set-ItemProperty HKCU:\\Software\\X a b'], ['PowerShell', 'Start-Process steam://run/1'], ['PowerShell', `[IO.File]::WriteAllText("${G}\\a.txt", "x")`], ['PowerShell', `Expand-Archive m.zip -DestinationPath "${G}"`], ['PowerShell', `New-Item -ItemType Junction -Path x -Target "${G}"`], ['PowerShell', `robocopy dist "${G}" /E`], ['Write', path.join(G, 'neu.txt')], ['Write', path.join(P, 'link', 'neu.txt')], ['Write', path.join(env.USERPROFILE, 'Saved Games', 'a.sav')]];
  const yes = [['Bash', `cp "${g}/Data/x.dll" lib/`], ['Bash', `cp -r "${g}/Data" .`], ['Bash', `ls "${g}" > liste.txt 2>&1`], ['Bash', `cat "${g}/a.txt" | grep x | tee aus.txt`], ['Bash', `cd "${g}" && ls -la 2>/dev/null`], ['Bash', `ilspycmd "${g}/Data/x.dll" -o quelle`], ['Bash', 'rm -rf dist && mkdir -p dist && dotnet build -o dist'], ['Bash', `cat > notiz.md <<'EOF'\nrm "${g}/a.txt"\ncp a "${g}"\nEOF`], ['Bash', `git commit -m "nutzt > ${g}"`], ['Bash', `python -c "print(open(r'${G}\\a.txt').read())"`],
    ['PowerShell', `Copy-Item "${G}\\Data\\*" -Destination lib -Recurse -Force`], ['PowerShell', `robocopy "${G}" lib /E`], ['PowerShell', `Get-ChildItem "${G}" -Recurse | Select-Object Name | Out-File liste.txt`], ['PowerShell', 'reg query HKCU\\Software\\X'], ['PowerShell', `Expand-Archive "${G}\\a.zip" -DestinationPath lib`], ['Write', path.join(P, 'dist', 'a.txt')], ['Read', path.join(G, 'a.txt')]];
  for (const [t, x] of no) assert.ok(run(t, x), `sollte gesperrt sein: ${x}`); for (const [t, x] of yes) assert.equal(run(t, x), null, `sollte erlaubt sein: ${x}`);
});
