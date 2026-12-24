// Sucht die echten Bilder der Spiele: eigenes Bild, Steam-Speicher, Spielordner, Steam-Shop, Programmsymbol.
const fs = require('node:fs');
const fsp = fs.promises;
const path = require('node:path');
const { execFile } = require('node:child_process');
const { readJson, writeJson } = require('./store.cjs');
const { msPoster } = require('./catalog.cjs');
const list = (p) => fsp.readdir(p, { withFileTypes: true }).catch(() => []);
const same = (s) => String(s).toLowerCase().replace(/[®™:'’\-–.,!]/g, ' ').replace(/\b(edition|legacy|enhanced)\b/g, '').replace(/\s+/g, ' ').trim();
const key = (id) => Buffer.from(id).toString('base64url');

class GameArt {
  constructor({ dir, online, thumb, onChange, catalog }) { Object.assign(this, { dir, online, thumb, onChange, catalog }); this.map = new Map(); this.tried = readJson(path.join(dir, 'gesucht-2.json'), {}); fs.mkdirSync(dir, { recursive: true }); }
  view(id) { const a = this.map.get(id); return a ? { tall: !!a.tall, wide: !!a.wide, logo: !!a.logo, v: a.v } : null; }
  file(id, kind) { return ['tall', 'wide', 'logo'].includes(kind) ? this.map.get(id)?.[kind] || null : null; }
  async local(g) {
    const own = (await list(this.dir)).filter((e) => e.name.startsWith(`${key(g.id)}.`)).map((e) => path.join(this.dir, e.name));
    const mine = own.find((f) => /\.eigen\.\w+$/.test(f)); if (mine) return { tall: mine, wide: mine, v: Math.round((await fsp.stat(mine)).mtimeMs) };
    const a = { v: 1 };
    if (g.appId && g.steamCache) {
      const root = path.join(g.steamCache, g.appId), files = [];
      for (const e of await list(root)) e.isDirectory() ? files.push(...(await list(path.join(root, e.name))).map((x) => path.join(root, e.name, x.name))) : files.push(path.join(root, e.name));
      const get = (...names) => { for (const n of names) { const f = files.find((x) => path.basename(x).toLowerCase() === `${n}.jpg`) || files.find((x) => path.basename(x).toLowerCase().startsWith(`${n}_`) && /\.jpg$/i.test(x) && !/blur|2x/.test(x)); if (f) return f; } };
      a.tall = get('library_600x900', 'library_capsule'); a.wide = get('library_header', 'header', 'library_hero');
    }
    a.tall ||= own.find((f) => /\.hoch\.jpg$/.test(f)); a.wide ||= own.find((f) => /\.shop\.jpg$/.test(f));
    const logoDir = g.launcher === 'Xbox' ? g.dir : g.id === 'minecraft-java' ? this.games?.find((x) => /^minecraft for windows$/i.test(x.name))?.dir : null;
    if (!a.tall && !a.wide && logoDir) { const names = await list(logoDir); for (const re of [/^square480x480logo.*\.png$/i, /^largelogo.*\.png$/i, /^graphicslogo.*\.png$/i, /^square150x150logo.*\.png$/i, /^storelogo.*\.png$/i, /^logo\.png$/i]) { const f = names.find((e) => re.test(e.name)); if (f) { a.logo = path.join(logoDir, f.name); break; } } }
    if (!a.tall && !a.wide && !a.logo) a.logo = own.find((f) => /\.symbol\.png$/.test(f));
    return a;
  }
  async shop(g) {
    // Eigene Spiele werden nie im Shop gesucht, damit keine privaten Namen rausgehen.
    if (!this.online() || /^(Eigenes|Ordner|itch\.io)$/.test(g.launcher) || Date.now() - (this.tried[g.id] || 0) < 7 * 864e5) return false;
    const grab = (u) => fetch(u, { signal: AbortSignal.timeout(12000) });
    const save = async (buf, kind) => { if (!buf || buf.length > 8e6 || !(buf[0] === 0xff && buf[1] === 0xd8 || buf.subarray(1, 4).toString() === 'PNG')) return false; await fsp.writeFile(path.join(this.dir, `${key(g.id)}.${kind}.jpg`), buf); return true; };
    try {
      if (await save(await msPoster(g.id), 'hoch')) return true;
      let id = g.appId;
      if (!id) { for (const term of new Set([g.name, same(g.name)])) { const r = await (await grab(`https://store.steampowered.com/api/storesearch/?cc=DE&l=english&term=${encodeURIComponent(term)}`)).json(); id = r.items?.find((i) => same(i.name) === same(g.name))?.id; if (id) break; } }
      if (id) {
        await this.catalog.byIds([id]); const u2 = this.catalog.url(String(id), 'tall'); if (u2) { const r = await grab(u2); if (r.ok && await save(Buffer.from(await r.arrayBuffer()), 'hoch')) return true; }
        const d = (await (await grab(`https://store.steampowered.com/api/appdetails?filters=basic&appids=${Number(id)}`)).json())?.[id]?.data, u = d?.header_image && new URL(d.header_image);
        if (u?.protocol === 'https:' && /(^|\.)(steamstatic\.com|akamaihd\.net)$/.test(u.hostname)) { const img = await grab(u); const buf = Buffer.from(await img.arrayBuffer()); if (img.ok && buf.length < 5e6 && buf[0] === 0xff && buf[1] === 0xd8) { await fsp.writeFile(path.join(this.dir, `${key(g.id)}.shop.jpg`), buf); return true; } }
      }
      this.tried[g.id] = Date.now(); writeJson(path.join(this.dir, 'gesucht-2.json'), this.tried);
    } catch {}
    return false;
  }
  async load(games) {
    if (games.length > 1) this.games = games;
    await Promise.all(games.map(async (g) => this.map.set(g.id, await this.local(g)))); this.onChange();
    for (const g of games) {
      const a = this.map.get(g.id); if (a.tall) continue;
      if (await this.shop(g)) { this.map.set(g.id, await this.local(g)); this.onChange(); continue; }
      if (!a.logo && !a.wide && g.exe) { const png = await this.thumb(g.exe).catch(() => null); if (png) { await fsp.writeFile(path.join(this.dir, `${key(g.id)}.symbol.png`), png); this.map.set(g.id, await this.local(g)); this.onChange(); } }
    }
  }
  // Spiele aus fremden Mashups, die hier nicht installiert sind.
  async loadFar(games) {
    for (const g of games) { if (this.map.has(g.id)) continue; const x = { id: g.id, name: g.name, launcher: 'Fern', appId: /^steam-(\d+)$/.exec(g.id)?.[1] };
      this.map.set(g.id, await this.local(x)); if (!this.map.get(g.id).tall && await this.shop(x)) this.map.set(g.id, await this.local(x)); this.onChange(); }
  }
  async setOwn(g, file) {
    for (const e of await list(this.dir)) if (e.name.startsWith(`${key(g.id)}.eigen.`)) await fsp.rm(path.join(this.dir, e.name));
    if (file) await fsp.copyFile(file, path.join(this.dir, `${key(g.id)}.eigen${path.extname(file).toLowerCase()}`));
    this.map.set(g.id, await this.local(g)); if (!file) await this.load([g]); this.onChange();
  }
}
// Großes Symbol aus einer .exe holen. Der Pfad kommt über eine Umgebungsvariable, nie in den Befehl.
function exeIcon(exe) {
  const ps = `Add-Type -ReferencedAssemblies System.Drawing -TypeDefinition 'using System;using System.Runtime.InteropServices;public class Ico{[DllImport("user32.dll",CharSet=CharSet.Unicode)]public static extern uint PrivateExtractIcons(string f,int i,int x,int y,IntPtr[] h,uint[] id,uint n,uint l);public static string Get(string f){var h=new IntPtr[1];if(PrivateExtractIcons(f,0,256,256,h,new uint[1],1,0)==0||h[0]==IntPtr.Zero)return "";using(var i=System.Drawing.Icon.FromHandle(h[0]))using(var b=i.ToBitmap())using(var m=new System.IO.MemoryStream()){b.Save(m,System.Drawing.Imaging.ImageFormat.Png);return Convert.ToBase64String(m.ToArray());}}}'; [Ico]::Get($env:CALCY_EXE)`;
  return new Promise((ok) => execFile('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', ps], { windowsHide: true, timeout: 20000, maxBuffer: 8e6, env: { ...process.env, CALCY_EXE: exe } }, (e, out) => ok(e || !out.trim() ? null : Buffer.from(out.trim(), 'base64'))));
}
module.exports = { GameArt, exeIcon };
