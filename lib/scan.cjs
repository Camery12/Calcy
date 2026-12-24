// Findet installierte Spiele in allen gängigen Launchern.
const fs = require('node:fs');
const fsp = fs.promises;
const path = require('node:path');
const { execFile } = require('node:child_process');

const exists = (p) => fsp.access(p).then(() => true, () => false);
const list = (p) => fsp.readdir(p, { withFileTypes: true }).catch(() => []);
const norm = (p) => path.resolve(p).toLowerCase();

function parseVdf(text) {
  const tokens = [...text.matchAll(/"((?:\\.|[^"\\])*)"|([{}])/g)].map((m) => m[2] || { s: m[1].replace(/\\(.)/g, '$1') });
  let i = 0;
  const obj = () => {
    const out = Object.create(null);
    while (i < tokens.length && tokens[i] !== '}') {
      const key = tokens[i++];
      if (typeof key === 'string') continue;
      if (tokens[i] === '{') { i++; out[key.s.toLowerCase()] = obj(); i++; }
      else if (tokens[i] && typeof tokens[i] !== 'string') out[key.s.toLowerCase()] = tokens[i++].s;
    }
    return out;
  };
  return obj();
}

function registry() {
  const script = `
[Console]::OutputEncoding=[Text.Encoding]::UTF8
$ErrorActionPreference='SilentlyContinue'
function Rows($p){ @(Get-ItemProperty $p | ForEach-Object { $h=@{key=$_.PSChildName}; foreach($n in 'DisplayName','Publisher','InstallLocation','DisplayIcon','InstallDir','gameName','path','exe','gameID','dependsOn'){ if($_.$n){$h[$n]=[string]$_.$n} }; [pscustomobject]$h }) }
$steam=(Get-ItemProperty 'HKCU:\\Software\\Valve\\Steam').SteamPath
if(-not $steam){$steam=(Get-ItemProperty 'HKLM:\\SOFTWARE\\WOW6432Node\\Valve\\Steam').InstallPath}
@{ steam=$steam
 gog=Rows 'HKLM:\\SOFTWARE\\WOW6432Node\\GOG.com\\Games\\*'
 ubisoft=Rows 'HKLM:\\SOFTWARE\\WOW6432Node\\Ubisoft\\Launcher\\Installs\\*'
 apps=(Rows 'HKLM:\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\*')+(Rows 'HKLM:\\SOFTWARE\\WOW6432Node\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\*')+(Rows 'HKCU:\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\*')
 store=@(Get-AppxPackage | Where-Object { $_.SignatureKind -eq 'Store' -and $_.InstallLocation -and (Test-Path -LiteralPath (Join-Path $_.InstallLocation 'MicrosoftGame.config')) } | ForEach-Object { $m=Get-AppxPackageManifest $_; [pscustomobject]@{name=[string]$m.Package.Properties.DisplayName; pkg=$_.Name; dir=$_.InstallLocation; aumid=$_.PackageFamilyName+'!'+@($m.Package.Applications.Application)[0].Id} })
 drives=@(Get-PSDrive -PSProvider FileSystem | ForEach-Object {$_.Root}) } | ConvertTo-Json -Depth 4 -Compress`;
  return new Promise((resolve) => {
    execFile('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', script], { windowsHide: true, maxBuffer: 32e6, timeout: 60000 }, (_e, out) => {
      try { resolve(JSON.parse(out)); } catch { resolve({}); }
    });
  });
}
const arr = (v) => (Array.isArray(v) ? v : v ? [v] : []);

const NOT_A_GAME = /^(proton|steam linux runtime|steamworks|steamvr$)|redistributable|dedicated server|\bsdk\b|soundtrack|wallpaper engine|^obs studio$|^lossless scaling$|^blender$|^krita$|^aseprite$|^minecraft launcher$|\bplugin\b/i;

async function steam(root) {
  if (!root) return [];
  const libs = new Map([[norm(root), root]]);
  try {
    const v = parseVdf(await fsp.readFile(path.join(root, 'steamapps', 'libraryfolders.vdf'), 'utf8'));
    for (const e of Object.values(v.libraryfolders || {})) { const p = typeof e === 'string' ? e : e.path; if (p && /^[a-z]:/i.test(p)) libs.set(norm(p), p); }
  } catch {}
  const games = [];
  for (const lib of libs.values()) {
    const apps = path.join(lib, 'steamapps');
    for (const f of await list(apps)) {
      if (!/^appmanifest_\d+\.acf$/.test(f.name)) continue;
      try {
        const a = parseVdf(await fsp.readFile(path.join(apps, f.name), 'utf8')).appstate;
        if (!a?.installdir || a.appid === '228980' || NOT_A_GAME.test(a.name || '')) continue;
        games.push({ id: `steam-${a.appid}`, name: !a.name || /^appid_\d+$/.test(a.name) ? a.installdir : a.name, launcher: 'Steam', dir: path.join(apps, 'common', a.installdir), size: Number(a.sizeondisk) || 0, uri: `steam://rungameid/${a.appid}`, appId: a.appid, steamCache: path.join(root, 'appcache', 'librarycache') });
      } catch {}
    }
  }
  return games;
}
async function epic() {
  const dir = path.join(process.env.ProgramData || 'C:\\ProgramData', 'Epic', 'EpicGamesLauncher', 'Data', 'Manifests');
  const out = [];
  for (const f of await list(dir)) {
    if (!f.name.endsWith('.item')) continue;
    try {
      const m = JSON.parse(await fsp.readFile(path.join(dir, f.name), 'utf8'));
      const cats = m.AppCategories || [];
      if (!cats.includes('games') || cats.includes('addons') || !m.InstallLocation) continue;
      out.push({ id: `epic-${m.AppName}`, name: m.DisplayName, launcher: 'Epic', dir: m.InstallLocation, exe: m.LaunchExecutable && path.join(m.InstallLocation, m.LaunchExecutable), size: m.InstallSize || 0,
        uri: `com.epicgames.launcher://apps/${encodeURIComponent([m.CatalogNamespace, m.CatalogItemId, m.AppName].join(':'))}?action=launch&silent=true` });
    } catch {}
  }
  return out;
}
const slug = (s) => s.toLowerCase().normalize('NFKD').replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'spiel';

const STUDIOS = [[/electronic arts/i, 'EA'], [/blizzard/i, 'Battle.net'], [/riot games/i, 'Riot'], [/rockstar games/i, 'Rockstar']];
const LAUNCHER_APP = /launcher|\bea app\b|ea desktop|origin$|battle\.net$|riot client|riot vanguard|social club|redist|anti.?cheat/i;

async function others(reg) {
  const out = [];
  for (const g of arr(reg.gog)) if (g.path && g.gameName && !g.dependsOn) out.push({ id: `gog-${g.gameID || g.key}`, name: g.gameName, launcher: 'GOG', dir: g.path, exe: g.exe && (path.isAbsolute(g.exe) ? g.exe : path.join(g.path, g.exe)) });
  for (const u of arr(reg.ubisoft)) if (u.InstallDir) out.push({ id: `ubisoft-${u.key}`, name: path.basename(path.resolve(u.InstallDir)), launcher: 'Ubisoft', dir: u.InstallDir, uri: `uplay://launch/${u.key}/0` });
  for (const a of arr(reg.apps)) {
    const hit = STUDIOS.find(([re]) => re.test(a.Publisher || ''));
    const dir = (a.InstallLocation || '').replace(/"/g, '');
    if (hit && dir && a.DisplayName && !LAUNCHER_APP.test(a.DisplayName)) out.push({ id: `${slug(hit[1])}-${slug(a.DisplayName)}`, name: a.DisplayName, launcher: hit[1], dir });
  }
  for (const d of arr(reg.drives)) {
    const xbox = path.join(d, 'XboxGames');
    for (const g of await list(xbox)) {
      const content = path.join(xbox, g.name, 'Content');
      if (g.isDirectory() && !NOT_A_GAME.test(g.name) && await exists(path.join(content, 'MicrosoftGame.config'))) out.push({ id: `xbox-${slug(g.name)}`, name: g.name, launcher: 'Xbox', dir: content });
    }
  }
  for (const a of arr(reg.store)) {
    const name = /^ms-resource/.test(a.name || '') ? a.pkg.replace(/^.*?\./, '') : a.name;
    if (!NOT_A_GAME.test(name) && !out.some((g) => g.launcher === 'Xbox' && slug(g.name) === slug(name))) out.push({ id: `store-${slug(a.pkg)}`, name, launcher: 'Xbox', dir: a.dir, uri: `shell:AppsFolder\\${a.aumid}`, protectedDir: true });
  }
  // Ordner, in denen Spiele oft ohne Launcher-Eintrag liegen.
  for (const d of arr(reg.drives)) for (const [folder, launcher] of [['Rockstar Games', 'Rockstar'], ['GOG Games', 'GOG'], ['Games', 'Ordner'], ['Spiele', 'Ordner']]) for (const base of [d, path.join(d, 'Program Files')]) {
    for (const g of await list(path.join(base, folder))) {
      const dir = path.join(base, folder, g.name);
      if (g.isDirectory() && !/^(launcher|social club)$/i.test(g.name) && (await list(dir)).some((e) => /\.exe$/i.test(e.name) && !EXE_SKIP.test(e.name))) out.push({ id: `ordner-${slug(g.name)}`, name: g.name, launcher, dir });
    }
  }
  const appdata = process.env.APPDATA || '', local = process.env.LOCALAPPDATA || '';
  const itch = path.join(appdata, 'itch', 'apps');
  for (const g of await list(itch)) if (g.isDirectory()) out.push({ id: `itch-${slug(g.name)}`, name: g.name, launcher: 'itch.io', dir: path.join(itch, g.name) });
  const mc = path.join(appdata, '.minecraft');
  if (await exists(mc)) {
    const launchers = [path.join(process.env['ProgramFiles(x86)'] || '', 'Minecraft Launcher', 'MinecraftLauncher.exe'), path.join(local, 'Microsoft', 'WindowsApps', 'MinecraftLauncher.exe')];
    let exe; for (const l of launchers) if (await exists(l)) { exe = l; break; }
    out.push({ id: 'minecraft-java', name: 'Minecraft: Java Edition', launcher: 'Minecraft', dir: mc, exe, engine: 'Java (Minecraft)', processHint: 'minecraft' });
  }
  const rbx = path.join(local, 'Roblox', 'Versions');
  for (const v of await list(rbx)) if (await exists(path.join(rbx, v.name, 'RobloxPlayerBeta.exe'))) { out.push({ id: 'roblox', name: 'Roblox', launcher: 'Roblox', dir: path.join(rbx, v.name), exe: path.join(rbx, v.name, 'RobloxPlayerBeta.exe'), engine: 'Roblox', locked: true, antiCheat: 'Hyperion' }); break; }
  return out;
}

// Nur Online-Spiele: verändern bedeutet hier fast sicher einen Bann.
const ONLINE_ONLY = /^(counter-strike|valorant|league of legends|fortnite|apex legends|pubg|overwatch|rust$|dota 2|team fortress 2|rainbow six|tom clancy's rainbow|escape from tarkov|destiny 2|roblox$|call of duty(®|:)? ?(warzone|hq)?$|marvel rivals|deadlock|fall guys|rocket league)/i;
const EXE_SKIP = /unins|crash|redist|setup|install|helper|report|easyanticheat|battleye|beservice|start_protected|dxweb|vc_|dotnet|unitycrash|touchup|cleanup|launcherpatcher|notification/i;

async function fingerprint(game) {
  const files = [], dirs = new Set(), names = new Set();
  const walk = async (dir, depth, budget) => {
    for (const e of (await list(dir)).slice(0, 600)) {
      if (budget.n-- <= 0) return;
      const full = path.join(dir, e.name), rel = path.relative(game.dir, full).toLowerCase();
      if (e.isDirectory()) { dirs.add(rel); if (depth > 0 && !/^(_?commonredist|redist|node_modules|__installer|\.git)$/i.test(e.name)) await walk(full, depth - 1, budget); }
      else if (e.isFile()) { files.push(full); names.add(rel); }
    }
  };
  await walk(game.dir, 3, { n: 6000 });
  const has = (re) => files.some((f) => re.test(path.relative(game.dir, f)));
  const dir = (re) => [...dirs].some((d) => re.test(d));
  let engine = game.engine;
  if (!engine) {
    if (has(/GameAssembly\.dll$/i)) engine = 'Unity (IL2CPP)';
    else if (has(/UnityPlayer\.dll$/i) || dir(/_data\\managed$/)) engine = 'Unity (Mono)';
    else if (has(/-Win(64|GDK)-Shipping\.exe$/i) || dir(/^engine\\binaries/)) engine = 'Unreal Engine';
    else if (has(/(^|\\)engine2\.dll$/i)) engine = 'Source 2';
    else if (has(/(^|\\)gameinfo\.txt$/i)) engine = 'Source';
    else if (has(/(^|\\)data\.win$/i)) engine = 'GameMaker';
    else if (has(/\.pck$/i)) engine = 'Godot';
    else if (dir(/^renpy$/)) engine = "Ren'Py";
    else if (has(/(rpg_core|rmmz_core)\.js$/i)) engine = 'RPG Maker';
    else if (has(/resources\\app\.asar$/i)) engine = 'Electron';
    else if (has(/(^|\\)nw\.dll$/i)) engine = 'NW.js';
    else if (has(/(FNA|MonoGame\.Framework|Microsoft\.Xna\.Framework)\.dll$/i)) engine = 'XNA / MonoGame';
    else if (has(/mmfs2\.dll$/i)) engine = 'Clickteam Fusion';
    else engine = 'Unbekannt';
  }
  let antiCheat = game.antiCheat || null;
  if (!antiCheat) {
    if (has(/easyanticheat|start_protected_game\.exe$/i) || dir(/easyanticheat/)) antiCheat = 'Easy Anti-Cheat';
    else if (has(/beservice|beclient/i) || dir(/battleye/)) antiCheat = 'BattlEye';
    else if (/Riot/.test(game.launcher)) antiCheat = 'Vanguard';
  }
  // Hinweis auf VR. Manche flachen Spiele liefern solche Dateien ungenutzt mit, darum prüft Claude nach.
  const vr = /\bvr\b/i.test(game.name) || has(/(openvr_api|openxr_loader|UnityOpenXR|XRSDKOpenVR|OVRPlugin)\.dll$/i);
  const loaders = [];
  if (dir(/^bepinex$/)) loaders.push('BepInEx');
  if (dir(/^melonloader$/)) loaders.push('MelonLoader');
  if (has(/ue4ss\.dll$/i)) loaders.push('UE4SS');
  let exe = game.exe && await exists(game.exe) ? game.exe : null;
  if (!exe) {
    const want = slug(game.name).replace(/-/g, '');
    let best = -Infinity;
    for (const f of files) {
      if (!/\.exe$/i.test(f) || EXE_SKIP.test(path.basename(f))) continue;
      const base = slug(path.basename(f, '.exe')).replace(/-/g, '');
      const size = (await fsp.stat(f).catch(() => ({ size: 0 }))).size;
      const score = (want.includes(base) || base.includes(want) ? 1000 : 0) + Math.min(size / 1e6, 300) - (/launcher/i.test(path.basename(f)) ? 1500 : 0) - path.relative(game.dir, f).split(path.sep).length * 20 + 100;
      if (score > best) { best = score; exe = f; }
    }
  }
  return { ...game, engine, antiCheat, loaders, vr, exe: exe || null, locked: !!game.locked || ONLINE_ONLY.test(game.name) };
}

async function scanGames(manual = []) {
  const reg = await registry();
  const found = [...await steam(reg.steam && path.normalize(reg.steam)), ...await epic(), ...await others(reg), ...manual];
  const seen = new Set(), unique = [];
  for (const g of found) {
    const key = norm(g.dir);
    if (seen.has(key) || !await exists(g.dir)) continue;
    seen.add(key); unique.push({ ...g, dir: path.resolve(g.dir) });
  }
  const out = new Array(unique.length); let next = 0;
  await Promise.all(Array.from({ length: 8 }, async () => { while (next < unique.length) { const i = next++; out[i] = await fingerprint(unique[i]); } }));
  return out.sort((a, b) => a.name.localeCompare(b.name, 'de'));
}
module.exports = { scanGames, fingerprint, parseVdf, slug };
