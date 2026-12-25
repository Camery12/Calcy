const { app, BrowserWindow, ipcMain, dialog, shell, Tray, Menu, Notification, globalShortcut, nativeImage, session, desktopCapturer, protocol, net, screen, safeStorage } = require('electron');
const path = require('node:path');
const fs = require('node:fs');
const os = require('node:os');
const crypto = require('node:crypto');
const { spawn } = require('node:child_process');
const { pathToFileURL } = require('node:url');
const { readJson, writeJson } = require('./lib/store.cjs');
const { scanGames, fingerprint, slug } = require('./lib/scan.cjs');
const { Mods, walk } = require('./lib/mods.cjs');
const { Player, running, processes } = require('./lib/play.cjs'); const { Verbindung } = require('./lib/verbindung.cjs');
const fenster = require('./lib/fenster.cjs');
const { MODEL, EFFORT, Chats, findClaude, claude } = require('./lib/chats.cjs');
const { GameArt, exeIcon } = require('./lib/art.cjs');
const { Catalog } = require('./lib/catalog.cjs');
const { Online, hex } = require('./lib/online.cjs');
const { startBridge } = require('./lib/bridge.cjs');
const usage = require('./lib/limit.cjs');
const bilder = require('./lib/bilder.cjs');
const update = require('./lib/update.cjs');
const { buildConnector } = require('./lib/connector.cjs');

const HOME = process.env.CALCY_HOME || path.join(os.homedir(), 'Calcy');
const DATA = path.join(HOME, 'data');
app.setPath('userData', path.join(DATA, 'fenster'));
app.setAppUserModelId('local.calcy.launcher');
protocol.registerSchemesAsPrivileged([{ scheme: 'calcy', privileges: { standard: true, secure: true } }]);
if (!app.requestSingleInstanceLock()) { app.quit(); process.exit(0); }
fs.mkdirSync(DATA, { recursive: true });

const settings = { projectsDir: path.join(HOME, 'Projekte'), notifications: true, closeToTray: true, hotkey: true, autostart: false, shopArt: true, updates: true, testOverlay: true, model: 'default', mode: 'default', effort: '', short: true, resume: true, stay: true, welcomed: false, ...readJson(path.join(DATA, 'settings.json'), {}) };
const library = { games: [], manual: [], hidden: [], likes: [], plays: {}, accepted: [], ...readJson(path.join(DATA, 'games.json'), {}) };
const saveLibrary = () => writeJson(path.join(DATA, 'games.json'), library);
let win, overlay, tray, bridge, scanning = false, quitting = false;
const emit = (name, data) => { for (const w of [win, overlay]) if (w && !w.isDestroyed()) w.webContents.send('calcy:event', name, data); };
const getGame = (id) => library.games.find((g) => g.id === id) || null;
// Auf dem Laufwerk des Spiels, damit große Kopien nicht C: füllen.
let copyAt = 0; const copyHome = (g) => { const r = path.parse(path.resolve(g.dir)).root; if (/^[a-z]:\\$/i.test(r) && r.toLowerCase() !== path.parse(path.resolve(HOME)).root.toLowerCase()) { const d = path.join(r, 'Calcy-Spielkopien'); try { fs.mkdirSync(d, { recursive: true }); return d; } catch {} } return path.join(HOME, 'Spielkopien'); };
const mods = new Mods({ home: HOME, getGame, isRunning: async (g) => (await running(g)).length > 0, copyRoot: copyHome, onCopy: (c) => { if (c && Date.now() - copyAt < 250 && c.done < c.total) return; copyAt = Date.now(); emit('copy', c?.total > 5e7 ? c : null); } });
const modView = (m) => { const { record, root, copy, guests, ...v } = m; v.guests = (guests || []).map((g) => g.game); return { ...v, cover: ['cover.png', 'cover.jpg'].find((f) => fs.existsSync(path.join(mods.dir, m.id, f))) || null }; };
const sendMods = () => emit('mods', mods.items.map(modView));

const catalog = new Catalog();
let artTimer; const art = new GameArt({ catalog, dir: path.join(DATA, 'bilder'), online: () => settings.shopArt, thumb: exeIcon, onChange: () => { clearTimeout(artTimer); artTimer = setTimeout(() => { emit('games', gamesView()); emit('far', farView()); }, 250); } });
// Spiele, die hier nicht installiert sind, aber in Mashups oder Projekten vorkommen.
const FAR = path.join(DATA, 'fern.json'), far = new Map(readJson(FAR, []).map((g) => [g.id, g])), farView = () => Object.fromEntries([...far].map(([id, g]) => [id, { id, name: g.name, art: art.view(id) }]));
const online = new Online({ url: process.env.CALCY_SERVER || require('./package.json').calcyServer, file: path.join(DATA, 'konto.json'), seal: (t) => safeStorage.encryptString(t).toString('base64'), unseal: (t) => safeStorage.decryptString(Buffer.from(t, 'base64')) });
// Merkt sich fremde Spiele, damit auch dafür ein Bild da ist.
function addFar(games) { const neu = games.filter((g) => g?.name && /^[a-z0-9-]{2,100}$/.test(g.id) && !getGame(g.id) && !far.has(g.id)).map((g) => ({ id: g.id, name: String(g.name).slice(0, 90) })); for (const g of neu) far.set(g.id, g); if (neu.length) { writeJson(FAR, [...far.values()].slice(-600)); emit('far', farView()); art.loadFar(neu).catch(() => {}); } }
function withArt(items) { addFar(items.flatMap((m) => m.games)); return items; }
const openUri = async (uri) => {
  if (/^shell:AppsFolder\\[\w.!-]+$/.test(uri)) { spawn('explorer.exe', [uri], { detached: true, stdio: 'ignore' }).unref(); return; }
  if (!/^(steam|com\.epicgames\.launcher|uplay):\/\//.test(uri)) throw new Error('Unbekannter Startbefehl.');
  await shell.openExternal(uri);
};
const player = new Player({ openUri, onChange: () => { emit('sessions', player.list()); sendMods(); } });
const verbindung = new Verbindung(path.join(DATA, 'link'));
const chats = new Chats({
  home: HOME, getGame, getFar: (id) => far.get(id), settings: () => settings, emit,
  getMod: (id) => { const m = mods.items.find((x) => x.id === id); return m && { ...m, path: path.join(mods.dir, id) }; },
  mcpConfig: (chatId) => { const f = path.join(DATA, 'mcp', `${chatId}.json`); writeJson(f, { mcpServers: { calcy: { command: process.execPath, args: [path.join(__dirname, 'mcp.cjs')], env: { ELECTRON_RUN_AS_NODE: '1', CALCY_BRIDGE: path.join(DATA, 'bridge.json'), CALCY_CHAT_KEY: bridge.chatKey(chatId) } } } }); return f; },
  copyDirs: () => [...new Set(mods.items.flatMap((m) => mods.parts(m)).filter((p) => p.at.copy).map((p) => path.dirname(p.at.copy)))],
  hooks: (chatId) => ({ url: `http://127.0.0.1:${bridge.port}/hook`, key: bridge.keyOf(chatId) }),
  guarded: () => library.games.map((g) => g.dir),
  onLimit: (info) => { limit = { items: usage.fromEvent(info, limit?.items), at: Date.now() }; emit('limit', limit); },
  onDone: (c) => { loadLimit(); fs.rmSync(path.join(DATA, 'mcp', `${c.id}.json`), { force: true }); notify(c.status === 'done' ? 'Claude ist fertig' : 'Claude braucht dich', c.title, c.id); },
});
function notify(title, body, chatId) {
  if (!settings.notifications || win?.isFocused() || overlay?.isFocused() || !Notification.isSupported()) return;
  const n = new Notification({ title, body, icon: ICON }); n.on('click', () => { showWindow(); emit('open-chat', chatId); }); n.show();
}
const ICON = path.join(__dirname, 'build', 'icon.png');

async function refreshGames() {
  if (scanning) return; scanning = true; emit('scanning', true);
  try {
    const found = await scanGames(library.manual);
    // Ist ein Laufwerk kurz weg, dürfen aktive Mods ihr Spiel nicht verlieren.
    for (const old of library.games) if (!found.some((g) => g.id === old.id) && mods.items.some((m) => (m.game === old.id || m.guests?.some((x) => x.game === old.id)) && (m.enabled || m.record?.length))) found.push({ ...old, missing: true });
    library.games = found; saveLibrary(); art.load(found).catch(() => {}); emit('games', gamesView());
  } finally { scanning = false; emit('scanning', false); }
}
const gamesView = () => library.games.map((g) => ({ ...g, art: art.view(g.id), liked: library.likes.includes(g.id), hidden: library.hidden.includes(g.id), ...(library.plays[g.id] || { plays: 0, seconds: 0 }) }));

const tellPlayed = (m) => { if (m?.online && !m.online.mine && online.account) online.call('POST', `/v1/mashups/${hex(m.online.id)}/played`, {}).catch(() => {}); };
async function playGame(gameId, modId = null, { acceptAntiCheat = false } = {}) {
  let game = getGame(gameId); const mod = modId && mods.get(modId);
  if (mod?.kind === 'standalone') {
    const dir = path.join(mods.dir, mod.id, 'files');
    return player.start({ game: { id: `mod:${mod.id}`, dir }, modId, title: mod.title, exe: path.join(dir, mod.exe), onEnd: (s) => { endTest(mod.id); mods.addPlay(modId, s); if (s) tellPlayed(mod); sendMods(); } });
  }
  if (!game) throw new Error('Das Spiel ist nicht installiert.');
  if (player.sessions.has(gameId)) throw new Error(`${game.name} läuft schon.`);
  if (acceptAntiCheat && !library.accepted.includes(gameId)) { library.accepted.push(gameId); saveLibrary(); }
  const onEnd = (seconds) => {
    const p = (library.plays[gameId] ||= { plays: 0, seconds: 0 }); if (seconds) { p.plays++; p.seconds += seconds; p.lastPlayed = Date.now(); if (modId) { mods.addPlay(modId, seconds); tellPlayed(mod); } } saveLibrary();
    emit('games', gamesView()); sendMods();
  };
  if (!modId) { const n = await mods.original(gameId); if (n.length) emit('toast', { text: n.join('\n') }); return player.start({ game, title: game.name, onEnd }); }
  // Ein Mix läuft immer in eigenen Kopien, direkt über deren Startdateien. Gastspiele zuerst, damit ihre Seite der Verbindung bereit ist.
  if (acceptAntiCheat) { for (const g of mod.guests || []) if (!library.accepted.includes(g.game)) library.accepted.push(g.game); saveLibrary(); }
  const parts = mods.parts(mod).map((p) => { const g = getGame(p.game); return { ...p, info: g, rel: g?.exe && path.relative(g.dir, g.exe) }; });
  for (const { info: g, rel, guest } of parts) {
    if (!g) throw new Error('Für diesen Mix müssen alle seine Spiele installiert sein. Eins davon fehlt.');
    if (guest && player.sessions.has(g.id)) throw new Error(`${g.name} läuft schon.`);
    if (g.processHint !== 'minecraft' && (!rel || rel.startsWith('..') || path.isAbsolute(rel))) throw new Error(`Calcy kennt die Startdatei von ${g.name} nicht und kann darum keine Kopie starten.`);
  }
  const notes = await checked(modId, true); if (notes.length) emit('toast', { text: notes.join('\n') });
  const live = mods.parts(mods.get(modId)).map((p, i) => ({ ...parts[i], dir: p.at.copy }));
  if (game.processHint === 'minecraft') throw new Error(`Die Kopie liegt bereit: ${live[0].dir}. Minecraft startet nur über seinen eigenen Launcher. Trag den Ordner dort bei deiner Installation als Spielverzeichnis ein.`);
  // Darüber finden die Mods beider Spiele zueinander und zu den Originaldateien, auf jedem PC neu.
  const link = { CALCY_LINK: `calcy-${crypto.randomBytes(12).toString('hex')}`, CALCY_GAMES: JSON.stringify(Object.fromEntries(live.map((p) => [p.game, { name: p.info.name, dir: p.info.dir, copy: p.dir, role: p.guest ? 'guest' : 'host' }]))) };
  const ports = verbindung.prepare(modId, live.map((p) => p.game));
  failed.delete(modId);
  const closeGuests = () => { for (const s of [...player.sessions.values()]) if (s.modId === modId && s.guest) player.stop(s.gameId).catch(() => {}); };
  const say = (text) => { failed.set(modId, [failed.get(modId), text].filter(Boolean).join(' ')); emit('toast', { text, bad: true }); };
  try {
    for (const p of [...live.filter((x) => x.guest), live[0]]) {
      if (p.info.processHint === 'minecraft') { emit('toast', { text: `Starte Minecraft jetzt selbst mit diesem Spielverzeichnis: ${p.dir}` }); continue; }
      const env = { ...link, ...ports[live.indexOf(p)], ...await steamEnv(p.info, path.join(p.dir, p.rel)) };
      await player.start({ game: { ...p.info, dir: p.dir }, orig: p.info, modId, guest: !!p.guest, title: p.guest ? `${mod.title}: ${p.info.name}` : mod.title, exe: path.join(p.dir, p.rel), env, onEnd: async (sec) => { if (p.guest) return; endTest(modId); closeGuests(); await onEnd(sec); },
        onFail: (why) => say(why === 'original' ? `${p.info.name} hat sich selbst neu gestartet, und zwar das Original ohne Mod. Dieses Spiel lässt sich nicht aus einer Kopie spielen.` : `${p.guest ? p.info.name : mod.title} ist nicht gestartet.`) });
    }
  } catch (e) { closeGuests(); throw e; }
}
// So startet ein Steam-Spiel aus einem anderen Ordner. Steam muss laufen und prüft weiter, ob dir das Spiel gehört.
async function steamEnv(game, exe) {
  if (!/^\d+$/.test(game.appId || '')) return {};
  const f = path.join(path.dirname(exe), 'steam_appid.txt'); if (!fs.existsSync(f)) fs.writeFileSync(f, game.appId);
  const on = async () => (await processes())?.some((p) => /\\steam\.exe$/i.test(p.exe));
  if (!await on()) { await openUri('steam://open/main'); for (let i = 0; i < 20 && !await on(); i++) await sleep(2000); await sleep(6000); }
  return { SteamAppId: game.appId, SteamGameId: game.appId };
}
// Claude-Nutzungslimit. Kostet die Abfrage bei einer anderen Claude-Code-Version doch Tokens, bleibt sie aus.
let limit = null, limitBusy = null, limitOff = false;
const loadLimit = () => (limitBusy ||= (async () => {
  if (limitOff) return limit;
  try {
    const r = await claude(['-p', '/usage', '--model', 'haiku', '--tools', '', '--strict-mcp-config', '--setting-sources', 'local', '--no-session-persistence', '--output-format', 'json'], 40000), d = JSON.parse(r.out);
    if (d.total_cost_usd > 0) limitOff = true;
    const items = usage.parse(d.result); if (items.length) limit = { items, at: Date.now() }; else if (!limit) limit = { items: [], at: Date.now() };
  } catch { limit ||= { items: [], at: Date.now() }; }
  emit('limit', limit); return limit;
})().finally(() => { limitBusy = null; }));
let fresh = null;
async function lookForUpdate(asked) {
  if (!asked && !settings.updates) return null;
  try { fresh = await update.check({ repo: require('./package.json').calcyRepo, version: app.getVersion(), base: process.env.CALCY_UPDATES }); emit('update', fresh); return fresh; } catch (e) { if (asked) throw e.name === 'Error' ? e : new Error('Keine Verbindung zu GitHub.'); return null; }
}
// Ein Test von Claude: Er legt die Zeit fest, die Person sieht sie im Overlay und kann verlängern oder beenden.
const tests = new Map(), testsView = () => [...tests.values()].map(({ timer, opened, ...t }) => t);
const minutes = (v, d) => Math.min(60, Math.max(1, Number.isFinite(+v) && +v > 0 ? +v : d));
function setTest(modId, chatId, min) {
  const old = tests.get(modId); clearTimeout(old?.timer);
  const t = { ...old, modId, chatId: chatId || old?.chatId, title: mods.get(modId).title, until: Date.now() + min * 60000 };
  t.timer = setTimeout(() => { failed.set(modId, 'The test time you chose is over, so Calcy closed the game. Report what you saw, or call play again if you really need another test.'); stopMix(modId); }, min * 60000);
  tests.set(modId, t); if (!old) filmTest(modId).catch(() => {}); if (!old && t.chatId && settings.testOverlay) t.opened = showOverlay(true); emit('tests', testsView());
}
function endTest(modId) { const t = tests.get(modId); if (!t) return; clearTimeout(t.timer); tests.delete(modId); emit('tests', testsView()); if (t.opened && !tests.size && !chats.waiting(t.chatId) && !overlay?.isFocused()) overlay?.hide(); }
const stopMix = (modId) => Promise.all([...player.sessions.values()].filter((s) => s.modId === modId).map((s) => player.stop(s.gameId))).catch((e) => emit('toast', { text: e.message, bad: true }));
const failed = new Map(), sleep = (ms) => new Promise((r) => setTimeout(r, ms));
// Fenster eines laufenden Mixes. Originale und andere Programme sieht und bedient Claude hierüber nie.
// Der Teil eines Mixes, den Claude meint: ohne Angabe das Hauptspiel.
function partOf(modId, gameId) { const m = mods.get(modId), p = mods.parts(m).find((x) => (gameId ? x.game === gameId : !x.guest)); if (!p) throw new Error('This game is not part of the mashup.'); return { m, p, dir: m.kind === 'standalone' ? p.src : p.at.copy }; }
const sessionOf = (modId, p) => [...player.sessions.values()].find((x) => x.modId === modId && (p.guest ? x.guest && x.gameId === p.game : !x.guest));
async function modWindow(modId, steps, gameId) {
  const { m, p, dir } = partOf(modId, gameId), s = sessionOf(modId, p);
  if (!s && !(p.guest && getGame(p.game)?.processHint === 'minecraft')) throw new Error(failed.get(modId) || 'This mashup is not running. Call play first, or game_log to see why it closed.');
  const pids = (await running({ dir })).map((x) => x.pid);
  return pids.length ? { ...await fenster.run({ pids, steps }), m } : { hwnd: null, m };
}
// Ein Bild von genau diesem Fenster. Andere Fenster werden sofort verworfen.
async function grab(hwnd, width = 1280) {
  const src = (await desktopCapturer.getSources({ types: ['window'], thumbnailSize: { width, height: Math.round(width * 0.625) } })).find((x) => x.id.split(':')[1] === hwnd);
  if (!src || src.thumbnail.isEmpty()) return null;
  const { width: w, height: h } = src.thumbnail.getSize(); return { at: Date.now(), w, h, jpg: src.thumbnail.toJPEG(80), raw: src.thumbnail.resize({ width: 48, height: 30 }).toBitmap() };
}
// Während eines Tests alle zehn Sekunden ein Bild je Spiel. Bleibt nur im Arbeitsspeicher, höchstens zwei Minuten.
const film = new Map();
async function filmTest(modId) {
  const all = new Map(); film.set(modId, all);
  while (tests.has(modId) && film.get(modId) === all) {
    for (const p of mods.parts(mods.get(modId))) {
      const s = sessionOf(modId, p); if (!s?.seen) continue;
      const f = all.get(p.game) || { list: [] }; all.set(p.game, f);
      try { if (!f.hwnd || Date.now() - f.found > 60000) { const w = await modWindow(modId, undefined, p.guest ? p.game : undefined); f.hwnd = w.minimized ? null : w.hwnd; f.found = Date.now(); } const g = f.hwnd && sessionOf(modId, p) === s && await grab(f.hwnd, 800); if (g) { f.list.push(g); f.list.splice(0, f.list.length - 12); } else f.hwnd = null; } catch { f.hwnd = null; }
    }
    await sleep(10000);
  }
}
function pictures(list, title, text = '') {
  const gap = list.map((g) => `${((g.at - list[0].at) / 1000).toFixed(1)}s`).join(', '), notes = [`${title}, ${list[0].w}x${list[0].h}`, list.length > 1 ? `${list.length} pictures, oldest first, at ${gap}` : '', text];
  if (list.every((g) => bilder.plain(g.raw))) notes.push('The picture is one single colour: still loading, a black screen, or exclusive fullscreen. Look again in a few seconds and read game_log.');
  else if (list.length > 1 && list.every((g) => bilder.same(g.raw, list[0].raw))) notes.push('Nothing visible changed between these pictures.');
  const images = list.map((g) => g.jpg.toString('base64')); return { image: images[0], images, note: notes.filter(Boolean).join('. ') };
}
async function lookAt(modId, a = {}) {
  const { m, p } = partOf(modId, a.game_id), old = film.get(modId)?.get(p.game)?.list || [], ago = () => `The newest is ${Math.round((Date.now() - old.at(-1).at) / 1000)} seconds old`;
  if (!sessionOf(modId, p) && old.length) return pictures(bilder.spread(old.slice(-6), 4), `The game is closed. Last pictures of ${m.title}`, [ago(), failed.get(modId)].filter(Boolean).join('. '));
  if (a.recent) { if (!old.length) throw new Error('There are no pictures from the test yet. Try again in ten seconds, or without recent.'); return pictures(bilder.spread(old, 6), m.title, ago()); }
  const until = Date.now() + Math.min(60, Math.max(0, Number(a.wait_seconds) || 0)) * 1000; let w;
  while (true) { w = await modWindow(modId, undefined, a.game_id); if ((w.hwnd && !w.minimized) || Date.now() >= until) break; await sleep(1500); }
  if (!w.hwnd) throw new Error('The game has no window yet. Try again with wait_seconds.'); if (w.minimized) throw new Error('The game window is minimized. game_input brings it back.');
  const n = Math.min(6, Math.max(1, Math.round(Number(a.count) || 1))), every = Math.min(5000, Math.max(200, Number(a.every_ms) || 700)), list = [];
  for (let i = 0; i < n; i++) { const t = Date.now(), g = await grab(w.hwnd, n > 1 ? 800 : 1280); if (g) list.push(g); else if (!list.length && old.length) return pictures(bilder.spread(old.slice(-6), 3), `No live picture right now, the game may be closing. Last pictures of ${m.title}`, ago()); else if (!list.length) throw new Error('Windows gives no picture of this window. Exclusive fullscreen cannot be captured; use windowed or borderless mode.'); else break; if (i < n - 1) await sleep(Math.max(0, every - (Date.now() - t))); }
  return { ...pictures(list, w.m.title), plain: list.every((g) => bilder.plain(g.raw)) };
}
// Das erste Bild nach dem Start. Wartet kurz, bis mehr als eine leere Fläche zu sehen ist.
async function firstLook(modId, res) {
  let v = null; for (let i = 0; i < 5; i++) { try { v = await lookAt(modId, {}); if (!v.plain) break; } catch {} if (!tests.has(modId)) break; await sleep(2000); }
  return v?.images ? { image: v.image, images: v.images, note: JSON.stringify({ ...res, picture: v.note }) } : res;
}
// Reden die Spiele des laufenden Mixes miteinander?
async function linkOf(modId, seconds) {
  const parts = mods.parts(mods.get(modId)), games = [...parts.filter((p) => !p.guest), ...parts.filter((p) => p.guest)].map((p) => p.game);
  if (games.length < 2) throw new Error('This mashup has only one game, so there is nothing to connect. Add the other game with guests in package_mod.');
  if (!games.some((g) => player.sessions.get(g)?.modId === modId)) throw new Error(failed.get(modId) || 'This mashup is not running. Call play first.');
  return verbindung.check(modId, games, Math.min(10, Math.max(1, Number(seconds) || 2)) * 1000);
}
async function linkMove(a) {
  const id = String(a.mod_id), parts = mods.parts(mods.get(id)), names = (Array.isArray(a.moves) ? a.moves : []).map((m) => m?.name);
  // Ohne Angabe das Spiel, das diesen Wert wirklich sendet, sonst der Gast.
  const from = a.game_id || a.moves?.[0]?.game_id || parts.find((p) => names.some((n) => n in (verbindung.read(id, p.game)?.sent || {})))?.game || parts.find((p) => p.guest)?.game;
  const { p } = partOf(id, from); if (!sessionOf(id, p)) throw new Error('This mashup is not running. Call play first.');
  const ms = verbindung.simulate(id, p.game, a.moves), check = linkOf(id, Math.max(1, ms / 1000));
  let v = null, why = ''; try { v = await lookAt(id, { game_id: parts.some((x) => x.guest && x.game === a.watch_game_id) ? a.watch_game_id : undefined, count: 5, every_ms: Math.max(200, Math.round((ms + 300) / 5)) }); } catch (e) { why = e.message; }
  const link = await check; return v ? { image: v.image, images: v.images, note: JSON.stringify({ movedIn: p.game, picture: v.note, link }), link } : { movedIn: p.game, note: `No picture: ${why}`, link };
}
async function gameLog(modId, gameId) {
  const { p, dir } = partOf(modId, gameId); if (!dir || !fs.existsSync(dir)) throw new Error('This mashup has not been started yet.');
  const cand = ['BepInEx/LogOutput.log', 'MelonLoader/Latest.log', 'logs/latest.log', 'output_log.txt'].map((f) => path.join(dir, f));
  const add = (d) => { try { for (const n of fs.readdirSync(d)) if (/\.log$/i.test(n)) cand.push(path.join(d, n)); } catch {} }; add(dir);
  for (const n of fs.readdirSync(dir)) { add(path.join(dir, n, 'Binaries', 'Win64')); add(path.join(dir, n, 'Saved', 'Logs')); if (/_Data$/.test(n)) try { const [co, prod] = fs.readFileSync(path.join(dir, n, 'app.info'), 'utf8').split(/\r?\n/); if (co && prod) cand.push(path.join(os.homedir(), 'AppData', 'LocalLow', co, prod, 'Player.log')); } catch {} }
  const logs = [...new Set(cand)].map((f) => { try { return { f, t: fs.statSync(f).mtimeMs }; } catch { return null; } }).filter(Boolean).sort((a, b) => b.t - a.t).slice(0, 4);
  const tail = (f) => { const fd = fs.openSync(f, 'r'); try { const n = fs.fstatSync(fd).size, b = Buffer.alloc(Math.min(n, 7000)); fs.readSync(fd, b, 0, b.length, n - b.length); return b.toString('utf8'); } finally { fs.closeSync(fd); } };
  return { running: !!sessionOf(modId, p), failed: failed.get(modId), copy: dir, logs: logs.map((l) => ({ file: l.f, changed: new Date(l.t).toLocaleString('sv'), tail: tail(l.f) })) };
}
const checked = (id, on) => { return mods.setEnabled(id, on, { acceptAntiCheat: (g) => library.accepted.includes(g) }).finally(sendMods); };

// Aus welchem Ordner lädt der Mod-Loader wirklich? Andere Launcher biegen das manchmal um.
function loaderOf(dir) {
  try {
    const t = fs.readFileSync(path.join(dir, 'doorstop_config.ini'), 'utf8'), target = t.match(/^\s*target_?assembly\s*=\s*(.+?)\s*$/im)?.[1]; if (!target) return undefined;
    const root = path.dirname(path.dirname(target)), on = !/^\s*enabled\s*=\s*false/im.test(t) && ['winhttp.dll', 'version.dll'].some((f) => fs.existsSync(path.join(dir, f)));
    return { target, active: on, targetExists: fs.existsSync(path.resolve(dir, target)), pluginsFolder: path.join(root, 'plugins') };
  } catch { return undefined; }
}
async function fromClaude(method, a, chatId) {
  const brief = (g) => ({ id: g.id, name: g.name, launcher: g.launcher, engine: g.engine, vrFiles: !!g.vr, antiCheat: g.antiCheat, onlineOnly: g.locked, loaders: g.loaders, dir: g.dir });
  // Ohne Angabe ist der laufende Mix dieses Chats gemeint.
  if (['look_at_game', 'game_input', 'game_log', 'link_check', 'link_simulate', 'test_time', 'stop_game'].includes(method) && !a.mod_id && !(method === 'stop_game' && a.game_id)) {
    const on = [...new Set([...player.sessions.values()].map((s) => s.modId).filter(Boolean))], own = chatId && chats.get(chatId).modId, id = on.includes(own) ? own : on.length === 1 ? on[0] : own;
    if (!id) throw new Error('mod_id is missing. Call list_mods to find it.'); a = { ...a, mod_id: id };
  }
  switch (method) {
    case 'calcy_status': return { running: player.list(), enabled: mods.items.filter((m) => m.enabled).map((m) => ({ id: m.id, title: m.title, game: m.game })), projects: settings.projectsDir };
    case 'list_games': return library.games.filter((g) => !a.query || g.name.toLowerCase().includes(String(a.query).toLowerCase())).map(brief);
    case 'inspect_game': { const g = getGame(a.game_id); if (!g) throw new Error('Unknown game id'); return { ...brief(g), exe: g.exe, protectedFolder: !!g.protectedDir, modLoader: loaderOf(g.dir), entries: fs.readdirSync(g.dir).slice(0, 200), mods: mods.items.filter((m) => m.game === g.id).map((m) => ({ id: m.id, title: m.title, version: m.version, copyReady: m.enabled })) }; }
    case 'list_mods': return mods.items.map((m) => ({ id: m.id, title: m.title, version: m.version, game: m.game, games: m.games, kind: m.kind, copyReady: m.enabled, copyDir: m.copy || undefined, guests: m.guests?.length ? m.guests.map((g) => ({ game: g.game, copyDir: g.copy || undefined })) : undefined }));
    case 'package_mod': {
      if (!path.isAbsolute(a.files_dir || '') || !fs.existsSync(a.files_dir)) throw new Error('files_dir must be an existing absolute path');
      const chat = chatId && chats.get(chatId), src = mods.items.find((m) => m.id === (a.mod_id || chat?.modId)), foreign = src?.online && !src.online.mine;
      if (foreign && !src.online.remix) throw new Error('The creator of this mashup does not allow modified versions.');
      const old = foreign ? null : src; // Fremdes bleibt unverändert, der Umbau wird ein eigener Mod.
      if (a.mod_id && !src) throw new Error('Unknown mod_id');
      const base = a.base_game || src?.game || chat?.games[0];
      const tmp = fs.mkdtempSync(path.join(DATA, 'paket-'));
      try {
        await walk(a.files_dir); fs.cpSync(a.files_dir, path.join(tmp, 'files'), { recursive: true });
        const parts = new Map(); // Gastspiel -> Ordner mit seinen Dateien, null = läuft unverändert mit
        if (Array.isArray(a.guests)) for (const g of a.guests) parts.set(String(g.game_id), g.files_dir || null);
        else {
          for (const g of src?.guests || []) parts.set(g.game, path.join(mods.dir, src.id, 'gast', slug(g.game)));
          // Auch ohne Angabe finden: dist-gast/<id> neben den Dateien oder <id> darin.
          for (const g of chat?.games || []) if (g !== base && getGame(g)) for (const d of [path.join(path.dirname(path.resolve(a.files_dir)), 'dist-gast', g), path.join(a.files_dir, g)]) if (fs.existsSync(d)) { parts.set(g, d); if (d.startsWith(path.resolve(a.files_dir) + path.sep)) fs.rmSync(path.join(tmp, 'files', g), { recursive: true, force: true }); break; }
        }
        const guests = [...parts.keys()];
        if (old && old.kind !== 'standalone' && a.kind !== 'standalone' && !Array.isArray(a.guests) && base !== old.game) throw new Error(`This mod belongs to ${old.game}. Packaging files for ${base} alone would replace it. Keep base_game ${old.game} and pass the files for ${base} in guests: [{"game_id":"${base}","files_dir":"..."}]. If ${base} really should become the main game, pass guests explicitly, even if empty.`);
        for (const g of guests) {
          if (!getGame(g)) throw new Error(`Unknown guest game id: ${g}`); if (g === base) throw new Error('A guest game must differ from base_game');
          const from = parts.get(g), to = path.join(tmp, 'gast', slug(g));
          if (from && fs.existsSync(from)) { if (!path.isAbsolute(from)) throw new Error('files_dir of a guest must be absolute'); await walk(from); fs.cpSync(from, to, { recursive: true }); } else if (from && Array.isArray(a.guests)) throw new Error(`files_dir of guest ${g} does not exist`);
        }
        if (a.cover) { const ext = path.extname(a.cover).toLowerCase(); if (!['.png', '.jpg', '.jpeg'].includes(ext)) throw new Error('cover must be PNG or JPG'); fs.copyFileSync(a.cover, path.join(tmp, ext === '.png' ? 'cover.png' : 'cover.jpg')); }
        writeJson(path.join(tmp, 'calcy.json'), { uid: old?.id, title: a.title, description: a.description, version: (old?.version || 0) + 1, games: [base, ...(a.games || src?.games || chat?.games || [])].filter(Boolean), kind: a.kind || old?.kind, exe: a.exe || old?.exe, guests, multiplayer: a.multiplayer ?? old?.multiplayer });
        if (old) await mods.keep(old.id).catch(() => {});
        const m = await mods.importPackage(tmp, a.kind === 'standalone' ? null : base, { made: true, basedOn: foreign ? src.online.id : null });
        if (chat) chats.patch(chatId, { modId: m.id, games: [...new Set([...chat.games, ...guests])] }); sendMods();
        const count = await Promise.all(mods.parts(m).filter((p) => p.guest).map(async (p) => ({ game: p.game, files: (await walk(p.src)).length }))), rest = m.kind === 'standalone' ? [] : (chat?.games || []).filter((g) => g !== base && !guests.includes(g) && getGame(g) && !getGame(g).locked);
        return { id: m.id, version: m.version, game: m.game, files: m.fileCount, guests: count, ...(rest.length ? { notIncluded: rest, hint: `These chosen games will NOT start with this mashup. For a passthrough call package_mod again with guests: ${JSON.stringify(rest.map((g) => ({ game_id: g, files_dir: 'absolute path of its mod files' })))}` } : {}), next: 'Call play with this mod_id to test it. It starts every game of the mashup.' };
      } finally { fs.rmSync(tmp, { recursive: true, force: true }); }
    }
    case 'set_mod_enabled': return { ok: true, notes: await checked(a.mod_id, !!a.enabled) };
    case 'play': if (!!a.mod_id === !!a.game_id) throw new Error('Pass exactly one of mod_id or game_id'); await playGame(a.mod_id ? mods.get(a.mod_id).game : a.game_id, a.mod_id || null); if (a.mod_id && [...player.sessions.values()].some((x) => x.modId === a.mod_id)) setTest(a.mod_id, chatId, minutes(a.test_minutes, 5)); if (!a.mod_id) return { started: true }; for (let i = 0; i < 45; i++) { const s = [...player.sessions.values()].find((x) => x.modId === a.mod_id && !x.guest); if (!s) throw new Error(failed.get(a.mod_id) || 'The game closed right after starting. Read game_log.'); const wait = [...player.sessions.values()].some((x) => x.modId === a.mod_id && !x.seen); if (!wait) { const gs = mods.get(a.mod_id).guests || [], off = gs.filter((g) => !player.sessions.get(g.game)?.seen).map((g) => g.game); const link = gs.length ? await linkOf(a.mod_id).catch(() => undefined) : undefined, seen = await firstLook(a.mod_id, { running: true, link: link && { connected: link.connected, problems: link.problems, ...(link.connected ? {} : { hint: 'Still loading? Call link_check again in a moment.' }) }, ...(gs.length ? { guestsRunning: gs.map((g) => g.game).filter((g) => !off.includes(g)), guestsNotRunning: off } : {}), next: 'Look closely at the picture, then game_log. look_at_game with count shows movement. For a guest game pass its game_id too.' }); return { ...seen, link }; } await sleep(2000); } return { running: false, note: 'Still starting. Try look_at_game.' };
    case 'look_at_game': { const { plain, ...r } = await lookAt(String(a.mod_id), a); return r; }
    case 'test_time': if (!tests.has(a.mod_id)) throw new Error('No test is running for this mashup.'); setTest(a.mod_id, null, minutes(a.minutes, 5)); return { minutesLeft: minutes(a.minutes, 5) };
    case 'game_input': { for (let i = 0; i < 20 && overlay?.isFocused(); i++) await sleep(1000); if (overlay?.isFocused()) throw new Error('The person is writing in the overlay. Wait for the message, then go on.'); const list = fenster.steps(a.steps), w = await modWindow(String(a.mod_id), list, a.game_id); if (!w.hwnd) throw new Error('The game has no window yet.'); if (w.ok) { if (a.picture === false) return { done: true }; await sleep(300); try { const v = await lookAt(String(a.mod_id), { game_id: a.game_id }); return { image: v.image, images: v.images, note: `Done. ${v.note}` }; } catch { return { done: true, note: 'No picture afterwards. Call look_at_game.' }; } } throw new Error({ SWITCHED: 'The person switched to another window, so the input stopped. Do not fight for the focus.', NOFOCUS: 'The game window could not be brought to the front. The person is probably busy with something else.' }[w.error] || w.error || 'Input failed'); }
    case 'link_check': { const link = await linkOf(String(a.mod_id), a.seconds); return { ...link, link }; }
    case 'link_simulate': return linkMove(a);
    case 'game_log': return gameLog(String(a.mod_id), a.game_id);
    case 'stop_game': { a = { ...a, game_id: a.game_id || a.mod_id }; if (tests.size === 0 && a.game_id && ![...player.sessions.values()].some((x) => x.gameId === a.game_id || x.modId === a.game_id) && mods.items.some((m) => m.id === a.game_id || (chatId && chats.get(chatId).modId === m.id && m.guests?.some((g) => g.game === a.game_id)))) return { stopped: true, note: 'It was already closed.' }; const s = player.sessions.get(a.game_id) || [...player.sessions.values()].find((x) => x.modId === a.game_id && !x.guest) || [...player.sessions.values()].find((x) => x.modId === a.game_id); if (!s) throw new Error('This game was not started through Calcy'); const open = () => player.sessions.get(s.gameId) === s || (!s.guest && s.modId && [...player.sessions.values()].some((x) => x.modId === s.modId)); await player.stop(s.gameId); for (let i = 0; i < 25 && open(); i++) await sleep(1000); if (open()) throw new Error('The game is still closing. Try again in a moment.'); } return { stopped: true };
    case 'ask_person': if (!chatId) throw new Error('Only inside a Calcy chat'); return chats.question(chatId, a.question, a.options);
    case 'ask_permission': if (!chatId) throw new Error('Only inside a Calcy chat'); return chats.ask(chatId, String(a.tool_name), a.input);
    default: throw new Error('Unknown method');
  }
}

const dirSize = async (dir) => { let n = 0; try { for (const e of await fs.promises.readdir(dir, { withFileTypes: true, recursive: true })) if (e.isFile()) n += (await fs.promises.stat(path.join(e.parentPath, e.name)).catch(() => ({ size: 0 }))).size; } catch {} return n; };
// Eingefügte Bilder liegen nur kurz hier. Beim Abschicken kommen sie in den Projektordner.
const PASTE = path.join(DATA, 'einfuegen');
function keepPicture(name, data, ext) { fs.mkdirSync(PASTE, { recursive: true }); const f = path.join(PASTE, `${name} ${new Date().toLocaleTimeString('sv').replace(/:/g, '-')}-${crypto.randomBytes(2).toString('hex')}.${ext}`); fs.writeFileSync(f, data); return f; }
const pick = async (options) => { const r = await dialog.showOpenDialog(win, options); return r.canceled ? [] : r.filePaths; };
const api = {
  state: () => ({ version: app.getVersion(), update: fresh, limit, tests: testsView(), games: gamesView(), mods: mods.items.map(modView), chats: chats.list(), sessions: player.list(), settings, scanning, me: online.me(), hasServer: !!online.url, far: farView() }),
  refresh: () => { refreshGames(); },
  addGame: async () => {
    const [exe] = await pick({ title: 'Startdatei des Spiels wählen', filters: [{ name: 'Programm', extensions: ['exe'] }], properties: ['openFile'] }); if (!exe) return null;
    const dir = path.dirname(exe); if (dir === path.parse(dir).root || /^[a-z]:\\windows/i.test(dir) || path.resolve(dir) === os.homedir()) throw new Error('Das Spiel muss in einem eigenen Ordner liegen.');
    const known = library.games.find((g) => path.resolve(g.dir).toLowerCase() === dir.toLowerCase()); if (known) return known.id;
    const name = path.basename(exe, '.exe'), g = { id: `eigen-${slug(name)}-${Date.now().toString(36)}`, name, launcher: 'Eigenes', dir, exe };
    library.manual.push(g); library.games.push(await fingerprint(g)); saveLibrary(); await art.load([getGame(g.id)]); emit('games', gamesView()); return g.id;
  },
  setImage: async (kind, id, reset) => {
    let f = null; if (!reset) { [f] = await pick({ title: 'Bild auswählen', filters: [{ name: 'Bilder', extensions: ['png', 'jpg', 'jpeg'] }], properties: ['openFile'] }); if (!f) return; if (nativeImage.createFromPath(f).isEmpty()) throw new Error('Das Bild lässt sich nicht öffnen.'); }
    if (kind === 'mod') { await mods.setCover(id, f); sendMods(); } else await art.setOwn(getGame(id), f);
  },
  gameFlag: (id, key, on) => { const l = { liked: 'likes', hidden: 'hidden' }[key]; if (!l) return; library[l] = library[l].filter((x) => x !== id); if (on) library[l].push(id); saveLibrary(); emit('games', gamesView()); },
  openGame: (id) => shell.openPath(getGame(id).dir),
  play: (gameId, modId, opts) => playGame(gameId, modId, opts),
  stopGame: (id) => player.stop(id),
  chooseMod: async () => (await pick({ title: 'Mod auswählen', filters: [{ name: 'Mods', extensions: ['calcy', 'zip', '7z', 'rar'] }], properties: ['openFile'] }))[0] || null,
  importMod: async (file, gameId) => { const m = await mods.importPackage(file, gameId); sendMods(); return m.id; },
  enableMod: (id, on, opts) => { const m = mods.get(id); if (opts?.acceptAntiCheat) { for (const p of mods.parts(m)) if (!library.accepted.includes(p.game)) library.accepted.push(p.game); saveLibrary(); } return checked(id, on); },
  patchMod: (id, p) => { mods.patch(id, p); sendMods(); },
  removeMod: async (id) => { await mods.remove(id); sendMods(); },
  openMod: (id) => { mods.get(id); return shell.openPath(path.join(mods.dir, id)); },
  exportMod: async (id) => { const m = mods.get(id); const r = await dialog.showSaveDialog(win, { title: 'Mod speichern', defaultPath: path.join(app.getPath('downloads'), `${slug(m.title)}-v${m.version}.calcy`), filters: [{ name: 'Calcy-Mod', extensions: ['calcy'] }] }); if (r.canceled) return null; await mods.exportPackage(id, r.filePath); shell.showItemInFolder(r.filePath); return r.filePath; },
  netMe: () => online.refresh(), netJoin: (name) => online.join(String(name)), netLeave: () => online.leave(), netBio: (bio) => online.call('PATCH', '/v1/me', { bio }),
  netList: async (q) => { const r = await online.list(q); withArt(r.items); return r; },
  netGames: async (q) => { const r = (await online.games(q)).items; addFar(r); return r; }, netPeople: async (q) => (await online.people(q)).items,
  netMine: async () => { const r = (await online.call('GET', '/v1/mine')).items; withArt(r); return r; },
  netGet: async (id) => { const m = await online.get(id); withArt([m]); return m; },
  netPerson: (id) => online.call('GET', `/v1/people/${hex(id)}`),
  netFollow: (id, on) => online.call('PUT', `/v1/people/${hex(id)}/follow`, { on: !!on }), netVote: (id, up) => online.call('PUT', `/v1/mashups/${hex(id)}/vote`, { up }),
  netReport: (id, reason) => online.call('POST', `/v1/mashups/${hex(id)}/report`, { reason }),
  netRemove: async (id) => { await online.call('DELETE', `/v1/mashups/${hex(id)}`); for (const m of mods.items) if (m.online?.id === id && m.online.mine) mods.setOnline(m.id, null); sendMods(); },
  netInstall: async (id, gameId) => {
    const m = await online.get(id), own = mods.items.find((x) => x.online?.id === id && x.online.mine); if (own) return own.id;
    const tmp = path.join(DATA, `netz-${hex(id)}-${Date.now()}.zip`);
    try { await online.download(`/f/${id}/${Number(m.version)}/mod.zip`, tmp, m); const x = await mods.importPackage(tmp, gameId || null, { uid: `netz-${id}`, online: { id, version: m.version, title: String(m.title).slice(0, 80), text: String(m.text), owner: m.owner.id, ownerName: String(m.owner.name).slice(0, 60), remix: m.remix, games: m.games } }); sendMods(); return x.id; } finally { fs.rmSync(tmp, { force: true }); }
  },
  netUpdates: async () => Object.fromEntries((await Promise.all(mods.items.filter((m) => m.online && !m.online.mine).slice(0, 60).map(async (m) => { try { const o = await online.get(m.online.id); return o.version > m.online.version ? [m.id, o.version] : null; } catch { return null; } }))).filter(Boolean)),
  pickPictures: () => pick({ title: 'Bis zu fünf Bilder aus deinem Mashup', filters: [{ name: 'Bilder', extensions: ['png', 'jpg', 'jpeg'] }], properties: ['openFile', 'multiSelections'] }),
  netPublish: async (modId, d, files) => {
    const m = mods.get(modId); if (m.online && !m.online.mine) throw new Error('Das ist ein Mashup von jemand anderem.');
    if (scanning) throw new Error('Calcy sucht noch deine Spiele. Versuch es in ein paar Sekunden noch mal.');
    const pictures = files.slice(0, 5).map((f) => { let i = nativeImage.createFromPath(f); if (i.isEmpty()) throw new Error('Ein Bild lässt sich nicht öffnen.'); if (i.getSize().width > 1280) i = i.resize({ width: 1280, quality: 'best' }); return i.toJPEG(85); });
    const games = m.games.map((id) => ({ id, name: getGame(id)?.name || far.get(id)?.name || m.online?.games?.find((g) => g.id === id)?.name })).filter((g) => g.name && !g.id.startsWith('eigen-'));
    if (m.kind === 'files' && games[0]?.id !== m.game) throw new Error('Das Grundspiel hast du selbst hinzugefügt. Andere können es nicht zuordnen, darum geht das Hochladen hier nicht.');
    mods.patch(modId, { title: d.title, description: d.text }); const zip = path.join(DATA, `hoch-${Date.now()}.zip`), details = { title: d.title, text: d.text, remix: !!d.remix, games, kind: m.kind, multiplayer: m.multiplayer };
    const mark = (id) => { mods.setOnline(modId, { id, mine: true, games }); sendMods(); };
    try { await mods.exportPackage(modId, zip); const r = await online.publish({ id: m.online?.id, basedOn: m.basedOn, details, zip, pictures }); mark(r.id); return r; } catch (e) { if (e.mashup) mark(e.mashup); throw e; } finally { fs.rmSync(zip, { force: true }); }
  },
  netShare: (id) => { const u = `${online.url}/m/${hex(id)}`; require('electron').clipboard.writeText(u); return u; },
  netCheck: async () => { const r = await online.call('GET', '/v1/check'); withArt(r.waiting.map((m) => m.next)); return r; },
  netCheckDo: (id, what, sha) => online.call('POST', `/v1/check/${hex(id)}`, { do: what, sha }),
  // Nur ablegen und den Ordner zeigen, nie ausführen.
  netCheckFile: async (id, n) => { const dir = path.join(HOME, 'Prüfen'); fs.mkdirSync(dir, { recursive: true }); const f = path.join(dir, `${hex(id)}-${hex(n.sha).slice(0, 8)}.zip`); await online.download(`/neu/${id}/mod.zip`, f, n); shell.showItemInFolder(f); },
  shopList: async (kind, o) => { if (!settings.shopArt) throw new Error('Die Shop-Verbindung ist in den Einstellungen ausgeschaltet.'); return catalog.list(kind, o); },
  shopTags: async () => (settings.shopArt ? (await catalog.tags()).slice(0, 90) : []), shopItem: async (id) => (settings.shopArt && /^\d+$/.test(id) ? catalog.item(id) : null),
  far: (games) => { addFar(games); },
  chat: (id) => chats.view(chats.get(id)),
  createChat: (r) => chats.create(r), sendChat: (id, text, files) => chats.send(id, text, files), stopChat: (id) => chats.stop(id), retryChat: (id) => chats.retry(id), patchChat: (id, p) => chats.patch(id, p), removeChat: (id) => chats.remove(id),
  unqueue: (id, msg) => chats.unqueue(id, msg), sendNow: (id) => chats.sendNow(id),
  copy: (text) => { require('electron').clipboard.writeText(String(text)); },
  savePaste: async (data) => { const i = nativeImage.createFromBuffer(Buffer.from(data)); if (i.isEmpty()) throw new Error('Das Bild aus der Zwischenablage lässt sich nicht lesen.'); return keepPicture('Bild', i.toPNG(), 'png'); },
  shotGame: async (modId) => { let v; try { v = await lookAt(modId, {}); } catch { throw new Error('Vom Spiel gibt es gerade kein Bild. Im exklusiven Vollbild geht das nicht, stell es auf Fenster oder randlos.'); } return keepPicture('Spiel', Buffer.from(v.images.at(-1), 'base64'), 'jpg'); },
  versions: (id) => mods.versions(id),
  restoreVersion: async (id, v) => {
    if ([...player.sessions.values()].some((s) => s.modId === id)) throw new Error('Schließ zuerst das Spiel.'); if (chats.list().some((c) => c.modId === id && chats.procs.has(c.id))) throw new Error('Claude arbeitet gerade daran. Warte kurz oder stopp ihn zuerst.');
    const m = await mods.restore(id, v); sendMods(); for (const c of chats.list()) if (c.modId === id) chats.patch(c.id, { note: `Hinweis von Calcy: Die Person hat Version ${Number(v)} zurückgeholt, sie ist jetzt Version ${m.version}. Ihre verpackten Dateien liegen in ${path.join(mods.dir, id)}. Der Projektordner enthält noch den neueren Stand. Bau auf der zurückgeholten Version auf und übernimm Änderungen von danach nur, wenn die Person das will.` }); return m.version;
  },
  answer: (askId, choice) => chats.answer(askId, choice),
  openProject: (id) => shell.openPath(chats.get(id).dir),
  pickFiles: () => pick({ title: 'Dateien anhängen', properties: ['openFile', 'multiSelections'] }),
  agent: async () => { const exe = findClaude(); if (!exe) return { installed: false }; const [v, s, m] = await Promise.all([claude(['--version']), claude(['auth', 'status']), claude(['mcp', 'get', 'calcy'])]); let loggedIn = s.ok; try { loggedIn = JSON.parse(s.out).loggedIn; } catch {} return { installed: true, version: v.out.trim(), loggedIn, connected: m.ok }; },
  // Öffnet Calcy als Erweiterung in der Claude-App. Dort bestätigt man die Installation selbst.
  connector: async () => { const f = await buildConnector({ root: __dirname, out: path.join(DATA, 'Calcy.mcpb'), bridge: path.join(DATA, 'bridge.json'), version: app.getVersion() }), e = process.env.CALCY_HOME ? '' : await shell.openPath(f); if (e) { shell.showItemInFolder(f); return { opened: false }; } return { opened: true, file: f }; },
  checkUpdate: () => lookForUpdate(true),
  installUpdate: async () => {
    if (!fresh) throw new Error('Es gibt gerade kein Update.');
    const busy = () => { if (player.sessions.size) throw new Error('Schließ zuerst dein Spiel, dann geht das Update.'); if (chats.procs.size) throw new Error('Claude arbeitet gerade noch. Warte kurz, dann geht das Update.'); };
    busy(); let at = 0; const f = await update.download(fresh, path.join(app.getPath('temp'), 'calcy-update'), (n, all) => { if (Date.now() - at > 250) { at = Date.now(); emit('update', { ...fresh, done: n / all }); } }).finally(() => emit('update', fresh)); busy();
    if (process.env.CALCY_UPDATES) return f; // Im Test wird nichts gestartet.
    spawn(f, ['--updated', '/S', '--force-run'], { detached: true, stdio: 'ignore' }).unref(); quitting = true; app.quit();
  },
  login: () => { const exe = findClaude(); if (!exe) return shell.openExternal('https://code.claude.com/docs/en/setup'); spawn('cmd.exe', ['/c', 'start', '', exe, 'auth', 'login'], { detached: true, stdio: 'ignore' }).unref(); },
  connect: async (on) => {
    await claude(['mcp', 'remove', '--scope', 'user', 'calcy']);
    if (on) { const r = await claude(['mcp', 'add-json', '--scope', 'user', 'calcy', JSON.stringify({ type: 'stdio', command: process.execPath, args: [path.join(__dirname, 'mcp.cjs')], env: { ELECTRON_RUN_AS_NODE: '1', CALCY_BRIDGE: path.join(DATA, 'bridge.json') } })]); if (!r.ok) throw new Error(r.err || r.out); }
    return api.agent();
  },
  set: (key, value) => {
    const kinds = { notifications: 'boolean', closeToTray: 'boolean', hotkey: 'boolean', autostart: 'boolean', shopArt: 'boolean', updates: 'boolean', testOverlay: 'boolean', welcomed: 'boolean', short: 'boolean', resume: 'boolean', stay: 'boolean', model: MODEL, effort: ['', ...EFFORT], mode: ['default', 'acceptEdits', 'auto'] }, k = kinds[key];
    if (!k || (Array.isArray(k) ? !k.includes(value) : k instanceof RegExp ? !k.test(value) : typeof value !== k)) throw new Error('Ungültige Einstellung.');
    settings[key] = value; writeJson(path.join(DATA, 'settings.json'), settings);
    if (key === 'autostart') app.setLoginItemSettings({ openAtLogin: value, args: ['--versteckt'] }); if (key === 'hotkey') hotkey(); emit('settings', settings);
  },
  chooseProjects: async () => { const [d] = await pick({ title: 'Ordner für neue Projekte', properties: ['openDirectory', 'createDirectory'] }); if (d) { settings.projectsDir = d; writeJson(path.join(DATA, 'settings.json'), settings); emit('settings', settings); } },
  storage: async () => { const [p, m, b, c, ...k] = await Promise.all([settings.projectsDir, mods.dir, mods.backups, path.join(HOME, 'Clips'), ...mods.items.flatMap((m) => mods.parts(m)).filter((p) => p.at.copy).map((p) => p.at.copy)].map(dirSize)); return { projects: p, mods: m, backups: b, clips: c, copies: k.reduce((x, y) => x + y, 0) }; },
  openStorage: (which) => { const d = { projects: settings.projectsDir, mods: mods.dir, backups: mods.backups, clips: path.join(HOME, 'Clips'), copies: mods.items.find((x) => x.copy) ? path.dirname(mods.items.find((x) => x.copy).copy) : path.join(HOME, 'Spielkopien') }[which]; if (!d) return; fs.mkdirSync(d, { recursive: true }); return shell.openPath(d); },
  // Nur alte Reste löschen, nie Sicherungen von gerade aktiven Mods.
  cleanBackups: async () => { const active = new Set(mods.items.filter((m) => m.record?.length || m.busy).map((m) => m.id)); for (const n of await fs.promises.readdir(mods.backups).catch(() => [])) if (!active.has(n)) await shell.trashItem(path.join(mods.backups, n)); },
  saveClip: async (data) => { const dir = path.join(HOME, 'Clips'); fs.mkdirSync(dir, { recursive: true }); const f = path.join(dir, `Clip ${new Date().toLocaleString('sv').replace(/:/g, '-')}.webm`); await fs.promises.writeFile(f, Buffer.from(data)); return f; },
  link: (url) => { if (/^https?:\/\//.test(url)) return shell.openExternal(url); },
  limit: (max) => (limit && Date.now() - limit.at < (Number(max) || 0) ? limit : loadLimit()),
  testMore: (modId) => { const t = tests.get(modId); if (t) setTest(modId, null, minutes((t.until - Date.now()) / 60000 + 5, 5)); },
  testStop: (modId) => { if (tests.has(modId)) failed.set(modId, 'The person ended this test. Do not start it again unless they ask for it.'); return stopMix(modId); },
  overlay: (on) => { on ? showOverlay() : overlay?.hide(); }, showMain: (chatId) => { showWindow(); overlay?.hide(); if (chatId) emit('open-chat', chatId); },
};
ipcMain.handle('calcy:call', async (e, method, args) => {
  if (!e.senderFrame?.url.startsWith(UI) || !Object.hasOwn(api, method)) return { error: 'Nicht erlaubt' };
  try { return { value: await api[method](...args) }; } catch (x) { return { error: x.message, code: x.code }; }
});
const UI = pathToFileURL(path.join(__dirname, 'ui', 'index.html')).href;
const prefs = { preload: path.join(__dirname, 'preload.cjs'), sandbox: true, contextIsolation: true, nodeIntegration: false, backgroundThrottling: false };
function guard(w) { w.webContents.setWindowOpenHandler(() => ({ action: 'deny' })); w.webContents.on('will-navigate', (e) => e.preventDefault()); }
function createWindow(hidden) {
  win = new BrowserWindow({ width: 1320, height: 840, minWidth: 940, minHeight: 620, show: false, backgroundColor: '#141414', title: 'Calcy', icon: ICON, titleBarStyle: 'hidden', titleBarOverlay: { color: '#00000000', symbolColor: '#f5f5f5', height: 48 }, webPreferences: prefs });
  guard(win); win.loadURL(UI); if (!hidden) win.once('ready-to-show', () => win.show());
  win.on('close', (e) => { if (!quitting && settings.closeToTray) { e.preventDefault(); win.hide(); } else if (!quitting) { e.preventDefault(); setImmediate(() => app.quit()); } });
}
const showWindow = () => { if (!win || win.isDestroyed()) createWindow(); if (win.isMinimized()) win.restore(); win.show(); win.focus(); };
// quiet: zeigt das Overlay, ohne dem Spiel den Fokus zu nehmen. Meldet, ob es vorher zu war.
function showOverlay(quiet) {
  if (!overlay || overlay.isDestroyed()) {
    const a = screen.getPrimaryDisplay().workArea;
    overlay = new BrowserWindow({ width: 300, height: 420, minWidth: 260, minHeight: 300, x: a.x + a.width - 316, y: a.y + 20, frame: false, alwaysOnTop: true, skipTaskbar: true, show: false, backgroundColor: '#141414', title: 'Calcy Overlay', icon: ICON, webPreferences: prefs });
    overlay.setAlwaysOnTop(true, 'screen-saver'); overlay.setOpacity(0.78); overlay.on('focus', () => overlay.setOpacity(1)); overlay.on('blur', () => overlay.setOpacity(0.78)); guard(overlay); overlay.loadURL(`${UI}#overlay`); overlay.on('close', (e) => { if (!quitting) { e.preventDefault(); overlay.hide(); } });
  }
  const was = overlay.isVisible(); if (quiet === true) overlay.showInactive(); else { overlay.show(); overlay.focus(); }
  return !was;
}
function hotkey() { globalShortcut.unregisterAll(); if (settings.hotkey) globalShortcut.register('Alt+C', () => (overlay?.isVisible() ? overlay.hide() : showOverlay())); }
const openArg = (argv) => { const f = argv.find((x) => /\.calcy$/i.test(x) && fs.existsSync(x)); if (f) setTimeout(() => emit('import-file', path.resolve(f)), 800); const l = argv.map((x) => /^calcy:\/\/m\/([0-9a-f]{4,64})\/?$/.exec(x)).find(Boolean); if (l) setTimeout(() => emit('open-net', l[1]), 800); };

app.on('second-instance', (_e, argv) => { showWindow(); openArg(argv); });
app.on('window-all-closed', () => {});
app.on('before-quit', (e) => {
  if (!quitting && player.sessions.size && dialog.showMessageBoxSync(win, { type: 'question', message: 'Es läuft noch ein Spiel.', detail: 'Es läuft weiter, aber Calcy zählt die Spielzeit dann nicht mehr.', buttons: ['Offen lassen', 'Trotzdem beenden'], defaultId: 0, cancelId: 0 }) === 0) { e.preventDefault(); return; }
  quitting = true; chats.stopAll(); bridge?.close(); fs.rmSync(path.join(DATA, 'bridge.json'), { force: true });
});
app.whenReady().then(async () => {
  protocol.handle('calcy', (req) => { const u = new URL(req.url); if (u.host === 'net') return /^\/[0-9a-f]+\/\d+\/[0-4]\.jpg$/.test(u.pathname) && online.url ? net.fetch(`${online.url}/f${u.pathname}`, { redirect: 'error' }).catch(() => new Response('', { status: 502 })) : new Response('', { status: 404 }); if (u.host === 'shop') { const [, id, what] = u.pathname.split('/'), to = settings.shopArt && catalog.url(id, what); return to ? net.fetch(to, { redirect: 'error' }).catch(() => new Response('', { status: 502 })) : new Response('', { status: 404 }); } if (u.host === 'neu') { const n = path.basename(decodeURIComponent(u.pathname)), f = path.join(PASTE, n); return /\.(png|jpg)$/.test(n) && fs.existsSync(f) ? net.fetch(pathToFileURL(f).href) : new Response('', { status: 404 }); } if (u.host === 'bild') { const [, id, kind, name] = u.pathname.split('/'), f = chats.picFile(id, kind, decodeURIComponent(name || '')); return f ? net.fetch(pathToFileURL(f).href) : new Response('', { status: 404 }); } if (u.host === 'art') { const [, kind, id] = u.pathname.split('/'); const f = art.file(decodeURIComponent(id || ''), kind); return f ? net.fetch(pathToFileURL(f).href) : new Response('', { status: 404 }); } const m = mods.items.find((x) => x.id === u.pathname.slice(1)); const c = m && modView(m).cover; return c ? net.fetch(pathToFileURL(path.join(mods.dir, m.id, c)).href) : new Response('', { status: 404 }); });
  session.defaultSession.setPermissionRequestHandler((_w, p, ok) => ok(p === 'display-capture' || p === 'media'));
  session.defaultSession.setDisplayMediaRequestHandler(async (_r, ok) => { const s = await desktopCapturer.getSources({ types: ['screen'] }); ok(s[0] ? { video: s[0], audio: 'loopback' } : {}); });
  Menu.setApplicationMenu(null); fs.rmSync(PASTE, { recursive: true, force: true });
  if (app.isPackaged && !process.env.CALCY_HOME) app.setAsDefaultProtocolClient('calcy');
  bridge = await startBridge(async (method, a, chatId) => { try { const r = await fromClaude(method, a, chatId); if (chatId) chats.did(chatId, method, a, r); return r; } catch (e) { if (chatId) chats.did(chatId, method, a, null, e); throw e; } }, (id, e) => chats.hook(id, e)); writeJson(path.join(DATA, 'bridge.json'), { port: bridge.port, key: bridge.key });
  createWindow(process.argv.includes('--versteckt')); hotkey();
  tray = new Tray(nativeImage.createFromPath(ICON).resize({ width: 16, height: 16 })); tray.setToolTip('Calcy');
  tray.setContextMenu(Menu.buildFromTemplate([{ label: 'Calcy öffnen', click: showWindow }, { label: 'Overlay (Alt+C)', click: () => showOverlay() }, { type: 'separator' }, { label: 'Beenden', click: () => app.quit() }])); tray.on('click', showWindow);
  const fixed = await mods.recover().catch((e) => { emit('toast', { text: e.message, bad: true }); return []; }); if (fixed.length) setTimeout(() => emit('toast', { text: `Originalspiel wiederhergestellt: ${fixed.join(', ')}. Mods laufen ab jetzt in einer eigenen Kopie.` }), 1500);
  openArg(process.argv); art.load(library.games).catch(() => {}); art.loadFar([...far.values()]).catch(() => {}); refreshGames().finally(() => { if (settings.resume && !quitting) chats.resumeCut(); });
  if (!process.env.CALCY_HOME || process.env.CALCY_UPDATES) { lookForUpdate(); setInterval(lookForUpdate, 6 * 3600e3); }
});
