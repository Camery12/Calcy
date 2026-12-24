// Schaut bei GitHub nach neuen Calcy-Versionen. Installiert wird nur auf Klick.
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { pipeline } = require('node:stream/promises');
const { Readable, Transform } = require('node:stream');

const parts = (v) => (/^v?(\d+)\.(\d+)\.(\d+)$/.exec(v) || []).slice(1).map(Number);
const newer = (a, b) => { const x = parts(a), y = parts(b); if (!x.length || !y.length) return false; for (let i = 0; i < 3; i++) if (x[i] !== y[i]) return x[i] > y[i]; return false; };

// repo: "Name/Projekt". base ist nur für Tests da.
async function check({ repo, version, base }) {
  const api = base ? `${base}/latest` : `https://api.github.com/repos/${repo}/releases/latest`, files = base ? `${base}/` : `https://github.com/${repo}/releases/download/`;
  const r = await fetch(api, { headers: { accept: 'application/vnd.github+json', 'user-agent': 'Calcy' }, signal: AbortSignal.timeout(15000) });
  if (r.status === 404) return null; // Noch keine Version veröffentlicht.
  if (!r.ok) throw new Error('GitHub antwortet gerade nicht. Versuch es später noch mal.');
  const j = await r.json(); if (!newer(j.tag_name, version)) return null;
  const a = (j.assets || []).find((x) => /^Calcy-Setup-[\d.]+\.exe$/.test(x.name)), sha = /^sha256:([0-9a-f]{64})$/.exec(a?.digest || '')?.[1];
  if (!a || !sha || !String(a.browser_download_url).startsWith(files)) return null;
  return { version: j.tag_name.replace(/^v/, ''), text: String(j.body || '').slice(0, 4000), url: a.browser_download_url, size: a.size, sha };
}
async function download(u, dir, onProgress = () => {}) {
  fs.rmSync(dir, { recursive: true, force: true }); fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, `Calcy-Setup-${u.version}.exe`), r = await fetch(u.url); if (!r.ok) throw new Error('Das Update ließ sich nicht laden.');
  const h = crypto.createHash('sha256'); let n = 0;
  await pipeline(Readable.fromWeb(r.body), new Transform({ transform(c, _e, ok) { h.update(c); n += c.length; onProgress(n, u.size); ok(null, c); } }), fs.createWriteStream(file));
  if (h.digest('hex') !== u.sha) { fs.rmSync(file, { force: true }); throw new Error('Das Update kam beschädigt an und wurde gelöscht. Versuch es noch mal.'); }
  return file;
}
module.exports = { check, download, newer };
