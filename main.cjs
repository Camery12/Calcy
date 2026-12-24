const { app, BrowserWindow, ipcMain, dialog, shell, Tray, Menu, Notification, globalShortcut, nativeImage, session, desktopCapturer, protocol, net, screen, safeStorage } = require('electron');
const path = require('node:path');
const fs = require('node:fs');
const os = require('node:os');
const { spawn } = require('node:child_process');
const { pathToFileURL } = require('node:url');
const { readJson, writeJson } = require('./lib/store.cjs');
const { scanGames, fingerprint, slug } = require('./lib/scan.cjs');
const { Mods, walk } = require('./lib/mods.cjs');
const { Player, running, processes } = require('./lib/play.cjs');
const fenster = require('./lib/fenster.cjs');
const { MODEL, Chats, findClaude, claude } = require('./lib/chats.cjs');
const { GameArt, exeIcon } = require('./lib/art.cjs');
const { Catalog } = require('./lib/catalog.cjs');
const { Online, hex } = require('./lib/online.cjs');
const { startBridge } = require('./lib/bridge.cjs');
const update = require('./lib/update.cjs');
const { buildConnector } = require('./lib/connector.cjs');

const HOME = process.env.CALCY_HOME || path.join(os.homedir(), 'Calcy');
const DATA = path.join(HOME, 'data');
app.setPath('userData', path.join(DATA, 'fenster'));
app.setAppUserModelId('local.calcy.launcher');
protocol.registerSchemesAsPrivileged([{ scheme: 'calcy', privileges: { standard: true, secure: true } }]);
if (!app.requestSingleInstanceLock()) { app.quit(); process.exit(0); }
fs.mkdirSync(DATA, { recursive: true });

const settings = { projectsDir: path.join(HOME, 'Projekte'), notifications: true, closeToTray: true, hotkey: true, autostart: false, shopArt: true, updates: true, model: 'default', mode: 'acceptEdits', short: true, welcomed: false, ...readJson(path.join(DATA, 'settings.json'), {}) };
const library = { games: [], manual: [], hidden: [], likes: [], plays: {}, accepted: [], ...readJson(path.join(DATA, 'games.json'), {}) };
const saveLibrary = () => writeJson(path.join(DATA, 'games.json'), library);
let win, overlay, tray, bridge, scanning = false, quitting = false;
const emit = (name, data) => { for (const w of [win, overlay]) if (w && !w.isDestroyed()) w.webContents.send('calcy:event', name, data); };
const getGame = (id) => library.games.find((g) => g.id === id) || null;
// Auf dem Laufwerk des Spiels, damit große Kopien nicht C: füllen.
let copyAt = 0; const copyHome = (g) => { const r = path.parse(path.resolve(g.dir)).root; if (/^[a-z]:\\$/i.test(r) && r.toLowerCase() !== path.parse(path.resolve(HOME)).root.toLowerCase()) { const d = path.join(r, 'Calcy-Spielkopien'); try { fs.mkdirSync(d, { recursive: true }); return d; } catch {} } return path.join(HOME, 'Spielkopien'); };
const mods = new Mods({ home: HOME, getGame, isRunning: async (g) => (await running(g)).length > 0, copyRoot: copyHome, onCopy: (c) => { if (c && Date.now() - copyAt < 250 && c.done < c.total) return; copyAt = Date.now(); emit('copy', c?.total > 5e7 ? c : null); } });
const modView = (m) => { const { record, root, copy, ...v } = m; return { ...v, cover: ['cover.png', 'cover.jpg'].find((f) => fs.existsSync(path.join(mods.dir, m.id, f))) || null }; };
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
const chats = new Chats({
  home: HOME, getGame, getFar: (id) => far.get(id), settings: () => settings, emit,
  getMod: (id) => { const m = mods.items.find((x) => x.id === id); return m && { ...m, path: path.join(mods.dir, id) }; },
  mcpConfig: (chatId) => { const f = path.join(DATA, 'mcp', `${chatId}.json`); writeJson(f, { mcpServers: { calcy: { command: process.execPath, args: [path.join(__dirname, 'mcp.cjs')], env: { ELECTRON_RUN_AS_NODE: '1', CALCY_BRIDGE: path.join(DATA, 'bridge.json'), CALCY_CHAT_KEY: bridge.chatKey(chatId) } } } }); return f; },
  copyDirs: () => [...new Set(mods.items.filter((m) => m.copy).map((m) => path.dirname(m.copy)))],
  onDone: (c) => { fs.rmSync(path.join(DATA, 'mcp', `${c.id}.json`), { force: true }); notify(c.status === 'done' ? 'Claude ist fertig' : 'Claude braucht dich', c.title, c.id); },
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
    for (const old of library.games) if (!found.some((g) => g.id === old.id) && mods.items.some((m) => m.game === old.id && (m.enabled || m.record?.length))) found.push({ ...old, missing: true });
    library.games = found; saveLibrary(); art.load(found).catch(() => {}); emit('games', gamesView());
  } finally { scanning = false; emit('scanning', false); }
}
const gamesView = () => library.games.map((g) => ({ ...g, art: art.view(g.id), liked: library.likes.includes(g.id), hidden: library.hidden.includes(g.id), ...(library.plays[g.id] || { plays: 0, seconds: 0 }) }));

const tellPlayed = (m) => { if (m?.online && !m.online.mine && online.account) online.call('POST', `/v1/mashups/${hex(m.online.id)}/played`, {}).catch(() => {}); };
async function playGame(gameId, modId = null, { acceptAntiCheat = false } = {}) {
  let game = getGame(gameId); const mod = modId && mods.get(modId);
  if (mod?.kind === 'standalone') {
    const dir = path.join(mods.dir, mod.id, 'files');
    return player.start({ game: { id: `mod:${mod.id}`, dir }, modId, title: mod.title, exe: path.join(dir, mod.exe), onEnd: (s) => { mods.addPlay(modId, s); if (s) tellPlayed(mod); sendMods(); } });
  }
  if (!game) throw new Error('Das Spiel ist nicht installiert.');
  if (player.sessions.has(gameId)) throw new Error(`${game.name} läuft schon.`);
  if (acceptAntiCheat && !library.accepted.includes(gameId)) { library.accepted.push(gameId); saveLibrary(); }
  const onEnd = (seconds) => {
    const p = (library.plays[gameId] ||= { plays: 0, seconds: 0 }); if (seconds) { p.plays++; p.seconds += seconds; p.lastPlayed = Date.now(); if (modId) { mods.addPlay(modId, seconds); tellPlayed(mod); } } saveLibrary();
    emit('games', gamesView()); sendMods();
  };
  if (!modId) { const n = await mods.original(gameId); if (n.length) emit('toast', { text: n.join('\n') }); return player.start({ game, title: game.name, onEnd }); }
  // Ein Mix läuft immer in seiner eigenen Kopie, direkt über deren Startdatei.
  const rel = game.exe && path.relative(game.dir, game.exe);
  if (game.processHint !== 'minecraft' && (!rel || rel.startsWith('..') || path.isAbsolute(rel))) throw new Error(`Calcy kennt die Startdatei von ${game.name} nicht und kann darum keine Kopie starten.`);
  const notes = await checked(modId, true); if (notes.length) emit('toast', { text: notes.join('\n') });
  const dir = mods.get(modId).copy;
  if (game.processHint === 'minecraft') throw new Error(`Die Kopie liegt bereit: ${dir}. Minecraft startet nur über seinen eigenen Launcher. Trag den Ordner dort bei deiner Installation als Spielverzeichnis ein.`);
  const exe = path.join(dir, rel), env = {};
  if (/^\d+$/.test(game.appId || '')) {
    // So startet ein Steam-Spiel aus einem anderen Ordner. Steam muss laufen und prüft weiter, ob dir das Spiel gehört.
    Object.assign(env, { SteamAppId: game.appId, SteamGameId: game.appId }); const f = path.join(path.dirname(exe), 'steam_appid.txt'); if (!fs.existsSync(f)) fs.writeFileSync(f, game.appId);
    const on = async () => (await processes())?.some((p) => /\\steam\.exe$/i.test(p.exe));
    if (!await on()) { await openUri('steam://open/main'); for (let i = 0; i < 20 && !await on(); i++) await sleep(2000); await sleep(6000); }
  }
  failed.delete(modId);
  await player.start({ game: { ...game, dir }, orig: game, modId, title: mod.title, exe, env, onEnd, onFail: (why) => { const text = why === 'original' ? `${game.name} hat sich selbst neu gestartet, und zwar das Original ohne Mod. Dieses Spiel lässt sich nicht aus einer Kopie spielen.` : `${mod.title} ist nicht gestartet.`; failed.set(modId, text); emit('toast', { text, bad: true }); } });
}
let fresh = null;
async function lookForUpdate(asked) {
  if (!asked && !settings.updates) return null;
  try { fresh = await update.check({ repo: require('./package.json').calcyRepo, version: app.getVersion(), base: process.env.CALCY_UPDATES }); emit('update', fresh); return fresh; } catch (e) { if (asked) throw e.name === 'Error' ? e : new Error('Keine Verbindung zu GitHub.'); return null; }
}
const failed = new Map(), sleep = (ms) => new Promise((r) => setTimeout(r, ms));
// Fenster eines laufenden Mixes. Originale und andere Programme sieht und bedient Claude hierüber nie.
async function modWindow(modId, steps) {
  const m = mods.get(modId), s = [...player.sessions.values()].find((x) => x.modId === modId);
  if (!s) throw new Error(failed.get(modId) || 'This mashup is not running. Call play first, or game_log to see why it closed.');
  const pids = (await running({ dir: m.kind === 'standalone' ? path.join(mods.dir, m.id, 'files') : m.copy })).map((p) => p.pid);
  return pids.length ? { ...await fenster.run({ pids, steps }), m } : { hwnd: null, m };
}
async function lookAt(modId, wait) {
  const until = Date.now() + Math.min(60, Math.max(0, Number(wait) || 0)) * 1000; let w;
  while (true) { w = await modWindow(modId); if ((w.hwnd && !w.minimized) || Date.now() >= until) break; await sleep(1500); }
  if (!w.hwnd) throw new Error('The game has no window yet. Try again with wait_seconds.'); if (w.minimized) throw new Error('The game window is minimized. game_input brings it back.');
  const src = (await desktopCapturer.getSources({ types: ['window'], thumbnailSize: { width: 1280, height: 800 } })).find((x) => x.id.split(':')[1] === w.hwnd);
  if (!src || src.thumbnail.isEmpty()) throw new Error('Windows gives no picture of this window. Exclusive fullscreen cannot be captured; use windowed or borderless mode.');
  const { width, height } = src.thumbnail.getSize(); return { image: src.thumbnail.toJPEG(80).toString('base64'), note: `${w.m.title}, ${width}x${height}` };
}
async function gameLog(modId) {
  const m = mods.get(modId), dir = m.kind === 'standalone' ? path.join(mods.dir, m.id, 'files') : m.copy; if (!dir || !fs.existsSync(dir)) throw new Error('This mashup has not been started yet.');
  const cand = ['BepInEx/LogOutput.log', 'MelonLoader/Latest.log', 'logs/latest.log', 'output_log.txt'].map((f) => path.join(dir, f));
  const add = (d) => { try { for (const n of fs.readdirSync(d)) if (/\.log$/i.test(n)) cand.push(path.join(d, n)); } catch {} }; add(dir);
  for (const n of fs.readdirSync(dir)) { add(path.join(dir, n, 'Binaries', 'Win64')); add(path.join(dir, n, 'Saved', 'Logs')); if (/_Data$/.test(n)) try { const [co, prod] = fs.readFileSync(path.join(dir, n, 'app.info'), 'utf8').split(/\r?\n/); if (co && prod) cand.push(path.join(os.homedir(), 'AppData', 'LocalLow', co, prod, 'Player.log')); } catch {} }
  const logs = [...new Set(cand)].map((f) => { try { return { f, t: fs.statSync(f).mtimeMs }; } catch { return null; } }).filter(Boolean).sort((a, b) => b.t - a.t).slice(0, 4);
  const tail = (f) => { const fd = fs.openSync(f, 'r'); try { const n = fs.fstatSync(fd).size, b = Buffer.alloc(Math.min(n, 7000)); fs.readSync(fd, b, 0, b.length, n - b.length); return b.toString('utf8'); } finally { fs.closeSync(fd); } };
  return { running: [...player.sessions.values()].some((x) => x.modId === modId), failed: failed.get(modId), copy: dir, logs: logs.map((l) => ({ file: l.f, changed: new Date(l.t).toLocaleString('sv'), tail: tail(l.f) })) };
}
const checked = (id, on) => { const m = mods.get(id); return mods.setEnabled(id, on, { acceptAntiCheat: library.accepted.includes(m.game) }).finally(sendMods); };

async function fromClaude(method, a, chatId) {
  const brief = (g) => ({ id: g.id, name: g.name, launcher: g.launcher, engine: g.engine, antiCheat: g.antiCheat, onlineOnly: g.locked, loaders: g.loaders, dir: g.dir });
  switch (method) {
    case 'calcy_status': return { running: player.list(), enabled: mods.items.filter((m) => m.enabled).map((m) => ({ id: m.id, title: m.title, game: m.game })), projects: settings.projectsDir };
    case 'list_games': return library.games.filter((g) => !a.query || g.name.toLowerCase().includes(String(a.query).toLowerCase())).map(brief);
    case 'inspect_game': { const g = getGame(a.game_id); if (!g) throw new Error('Unknown game id'); return { ...brief(g), exe: g.exe, protectedFolder: !!g.protectedDir, entries: fs.readdirSync(g.dir).slice(0, 200), mods: mods.items.filter((m) => m.game === g.id).map((m) => ({ id: m.id, title: m.title, version: m.version, copyReady: m.enabled })) }; }
    case 'list_mods': return mods.items.map((m) => ({ id: m.id, title: m.title, version: m.version, game: m.game, games: m.games, kind: m.kind, copyReady: m.enabled, copyDir: m.copy || undefined }));
    case 'package_mod': {
      if (!path.isAbsolute(a.files_dir || '') || !fs.existsSync(a.files_dir)) throw new Error('files_dir must be an existing absolute path');
      const chat = chatId && chats.get(chatId), src = mods.items.find((m) => m.id === (a.mod_id || chat?.modId)), foreign = src?.online && !src.online.mine;
      if (foreign && !src.online.remix) throw new Error('The creator of this mashup does not allow modified versions.');
      const old = foreign ? null : src; // Fremdes bleibt unverändert, der Umbau wird ein eigener Mod.
      if (a.mod_id && !src) throw new Error('Unknown mod_id');
      const tmp = fs.mkdtempSync(path.join(DATA, 'paket-'));
      try {
        await walk(a.files_dir); fs.cpSync(a.files_dir, path.join(tmp, 'files'), { recursive: true });
        if (a.cover) { const ext = path.extname(a.cover).toLowerCase(); if (!['.png', '.jpg', '.jpeg'].includes(ext)) throw new Error('cover must be PNG or JPG'); fs.copyFileSync(a.cover, path.join(tmp, ext === '.png' ? 'cover.png' : 'cover.jpg')); }
        const base = a.base_game || src?.game || chat?.games[0];
        writeJson(path.join(tmp, 'calcy.json'), { uid: old?.id, title: a.title, description: a.description, version: (old?.version || 0) + 1, games: [base, ...(a.games || src?.games || chat?.games || [])].filter(Boolean), kind: a.kind || old?.kind, exe: a.exe || old?.exe, multiplayer: a.multiplayer ?? old?.multiplayer });
        const m = await mods.importPackage(tmp, a.kind === 'standalone' ? null : base, { made: true, basedOn: foreign ? src.online.id : null });
        if (chat) chats.patch(chatId, { modId: m.id }); sendMods();
        return { id: m.id, version: m.version, files: m.fileCount, next: 'Call play with this mod_id to test it.' };
      } finally { fs.rmSync(tmp, { recursive: true, force: true }); }
    }
    case 'set_mod_enabled': return { ok: true, notes: await checked(a.mod_id, !!a.enabled) };
    case 'play': if (!!a.mod_id === !!a.game_id) throw new Error('Pass exactly one of mod_id or game_id'); await playGame(a.mod_id ? mods.get(a.mod_id).game : a.game_id, a.mod_id || null); if (!a.mod_id) return { started: true }; for (let i = 0; i < 45; i++) { const s = [...player.sessions.values()].find((x) => x.modId === a.mod_id); if (!s) throw new Error(failed.get(a.mod_id) || 'The game closed right after starting. Read game_log.'); if (s.seen) return { running: true, next: 'Call look_at_game with wait_seconds, then game_log.' }; await sleep(2000); } return { running: false, note: 'Still starting. Try look_at_game.' };
    case 'look_at_game': return lookAt(String(a.mod_id), a.wait_seconds);
    case 'game_input': { const list = fenster.steps(a.steps), w = await modWindow(String(a.mod_id), list); if (!w.hwnd) throw new Error('The game has no window yet.'); if (w.ok) return { done: true }; throw new Error({ SWITCHED: 'The person switched to another window, so the input stopped. Do not fight for the focus.', NOFOCUS: 'The game window could not be brought to the front. The person is probably busy with something else.' }[w.error] || w.error || 'Input failed'); }
    case 'game_log': return gameLog(String(a.mod_id));
    case 'stop_game': { const s = player.sessions.get(a.game_id) || [...player.sessions.values()].find((x) => x.modId === a.game_id); if (!s) throw new Error('This game was not started through Calcy'); await player.stop(s.gameId); for (let i = 0; i < 20 && player.sessions.get(s.gameId) === s; i++) await sleep(1000); if (player.sessions.get(s.gameId) === s) throw new Error('The game is still closing. Try again in a moment.'); } return { stopped: true };
    case 'ask_person': if (!chatId) throw new Error('Only inside a Calcy chat'); return chats.question(chatId, a.question, a.options);
    case 'ask_permission': if (!chatId) throw new Error('Only inside a Calcy chat'); return chats.ask(chatId, String(a.tool_name), a.input);
    default: throw new Error('Unknown method');
  }
}

const dirSize = async (dir) => { let n = 0; try { for (const e of await fs.promises.readdir(dir, { withFileTypes: true, recursive: true })) if (e.isFile()) n += (await fs.promises.stat(path.join(e.parentPath, e.name)).catch(() => ({ size: 0 }))).size; } catch {} return n; };
const pick = async (options) => { const r = await dialog.showOpenDialog(win, options); return r.canceled ? [] : r.filePaths; };
const api = {
  state: () => ({ version: app.getVersion(), update: fresh, games: gamesView(), mods: mods.items.map(modView), chats: chats.list(), sessions: player.list(), settings, scanning, me: online.me(), hasServer: !!online.url, far: farView() }),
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
  enableMod: (id, on, opts) => { const m = mods.get(id); if (opts?.acceptAntiCheat && !library.accepted.includes(m.game)) { library.accepted.push(m.game); saveLibrary(); } return checked(id, on); },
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
    const kinds = { notifications: 'boolean', closeToTray: 'boolean', hotkey: 'boolean', autostart: 'boolean', shopArt: 'boolean', updates: 'boolean', welcomed: 'boolean', short: 'boolean', model: MODEL, mode: ['default', 'acceptEdits', 'auto'] }, k = kinds[key];
    if (!k || (Array.isArray(k) ? !k.includes(value) : k instanceof RegExp ? !k.test(value) : typeof value !== k)) throw new Error('Ungültige Einstellung.');
    settings[key] = value; writeJson(path.join(DATA, 'settings.json'), settings);
    if (key === 'autostart') app.setLoginItemSettings({ openAtLogin: value, args: ['--versteckt'] }); if (key === 'hotkey') hotkey(); emit('settings', settings);
  },
  chooseProjects: async () => { const [d] = await pick({ title: 'Ordner für neue Projekte', properties: ['openDirectory', 'createDirectory'] }); if (d) { settings.projectsDir = d; writeJson(path.join(DATA, 'settings.json'), settings); emit('settings', settings); } },
  storage: async () => { const [p, m, b, c, ...k] = await Promise.all([settings.projectsDir, mods.dir, mods.backups, path.join(HOME, 'Clips'), ...mods.items.filter((x) => x.copy).map((x) => x.copy)].map(dirSize)); return { projects: p, mods: m, backups: b, clips: c, copies: k.reduce((x, y) => x + y, 0) }; },
  openStorage: (which) => { const d = { projects: settings.projectsDir, mods: mods.dir, backups: mods.backups, clips: path.join(HOME, 'Clips'), copies: mods.items.find((x) => x.copy) ? path.dirname(mods.items.find((x) => x.copy).copy) : path.join(HOME, 'Spielkopien') }[which]; if (!d) return; fs.mkdirSync(d, { recursive: true }); return shell.openPath(d); },
  // Nur alte Reste löschen, nie Sicherungen von gerade aktiven Mods.
  cleanBackups: async () => { const active = new Set(mods.items.filter((m) => m.record?.length || m.busy).map((m) => m.id)); for (const n of await fs.promises.readdir(mods.backups).catch(() => [])) if (!active.has(n)) await shell.trashItem(path.join(mods.backups, n)); },
  saveClip: async (data) => { const dir = path.join(HOME, 'Clips'); fs.mkdirSync(dir, { recursive: true }); const f = path.join(dir, `Clip ${new Date().toLocaleString('sv').replace(/:/g, '-')}.webm`); await fs.promises.writeFile(f, Buffer.from(data)); return f; },
  link: (url) => { if (/^https?:\/\//.test(url)) return shell.openExternal(url); },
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
  win.on('close', (e) => { if (!quitting && settings.closeToTray) { e.preventDefault(); win.hide(); } else if (!quitting) { e.preventDefault(); app.quit(); } });
}
const showWindow = () => { if (!win || win.isDestroyed()) createWindow(); if (win.isMinimized()) win.restore(); win.show(); win.focus(); };
function showOverlay() {
  if (!overlay || overlay.isDestroyed()) {
    const a = screen.getPrimaryDisplay().workArea;
    overlay = new BrowserWindow({ width: 400, height: 560, x: a.x + a.width - 420, y: a.y + 20, frame: false, alwaysOnTop: true, skipTaskbar: true, show: false, backgroundColor: '#141414', title: 'Calcy Overlay', icon: ICON, webPreferences: prefs });
    overlay.setAlwaysOnTop(true, 'screen-saver'); guard(overlay); overlay.loadURL(`${UI}#overlay`); overlay.on('close', (e) => { if (!quitting) { e.preventDefault(); overlay.hide(); } });
  }
  overlay.show(); overlay.focus();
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
  protocol.handle('calcy', (req) => { const u = new URL(req.url); if (u.host === 'net') return /^\/[0-9a-f]+\/\d+\/[0-4]\.jpg$/.test(u.pathname) && online.url ? net.fetch(`${online.url}/f${u.pathname}`, { redirect: 'error' }).catch(() => new Response('', { status: 502 })) : new Response('', { status: 404 }); if (u.host === 'shop') { const [, id, what] = u.pathname.split('/'), to = settings.shopArt && catalog.url(id, what); return to ? net.fetch(to, { redirect: 'error' }).catch(() => new Response('', { status: 502 })) : new Response('', { status: 404 }); } if (u.host === 'art') { const [, kind, id] = u.pathname.split('/'); const f = art.file(decodeURIComponent(id || ''), kind); return f ? net.fetch(pathToFileURL(f).href) : new Response('', { status: 404 }); } const m = mods.items.find((x) => x.id === u.pathname.slice(1)); const c = m && modView(m).cover; return c ? net.fetch(pathToFileURL(path.join(mods.dir, m.id, c)).href) : new Response('', { status: 404 }); });
  session.defaultSession.setPermissionRequestHandler((_w, p, ok) => ok(p === 'display-capture' || p === 'media'));
  session.defaultSession.setDisplayMediaRequestHandler(async (_r, ok) => { const s = await desktopCapturer.getSources({ types: ['screen'] }); ok(s[0] ? { video: s[0], audio: 'loopback' } : {}); });
  Menu.setApplicationMenu(null);
  if (app.isPackaged && !process.env.CALCY_HOME) app.setAsDefaultProtocolClient('calcy');
  bridge = await startBridge(fromClaude); writeJson(path.join(DATA, 'bridge.json'), { port: bridge.port, key: bridge.key });
  createWindow(process.argv.includes('--versteckt')); hotkey();
  tray = new Tray(nativeImage.createFromPath(ICON).resize({ width: 16, height: 16 })); tray.setToolTip('Calcy');
  tray.setContextMenu(Menu.buildFromTemplate([{ label: 'Calcy öffnen', click: showWindow }, { label: 'Overlay (Alt+C)', click: showOverlay }, { type: 'separator' }, { label: 'Beenden', click: () => app.quit() }])); tray.on('click', showWindow);
  const fixed = await mods.recover().catch((e) => { emit('toast', { text: e.message, bad: true }); return []; }); if (fixed.length) setTimeout(() => emit('toast', { text: `Originalspiel wiederhergestellt: ${fixed.join(', ')}. Mods laufen ab jetzt in einer eigenen Kopie.` }), 1500);
  openArg(process.argv); art.load(library.games).catch(() => {}); art.loadFar([...far.values()]).catch(() => {}); refreshGames();
  if (!process.env.CALCY_HOME || process.env.CALCY_UPDATES) { lookForUpdate(); setInterval(lookForUpdate, 6 * 3600e3); }
});
