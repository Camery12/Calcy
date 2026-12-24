// Verbindung zum Calcy-Online-Bereich. Ohne Profil kann man nur schauen und herunterladen.
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { Readable, Transform } = require('node:stream');
const { pipeline } = require('node:stream/promises');
const { readJson, writeJson } = require('./store.cjs');
const hex = (s) => { if (!/^[0-9a-f]{4,64}$/.test(String(s))) throw new Error('Ungültige Kennung.'); return s; };

class Online {
  constructor({ url, file, seal, unseal }) { this.url = url ? new URL(url).origin : null; this.file = file; this.seal = seal; this.unseal = unseal; const a = readJson(file, null); this.account = a?.server === this.url ? a : null; }
  me() { return this.account ? { id: this.account.id, name: this.account.name, admin: !!this.account.admin } : null; }
  save(a) { this.account = a; if (a) writeJson(this.file, a); else fs.rmSync(this.file, { force: true }); }
  async raw(method, p, { body, headers = {}, timeout = 20000 } = {}) {
    if (!this.url) throw Object.assign(new Error('Der Online-Bereich ist noch nicht eingerichtet.'), { code: 'NO_SERVER' });
    const h = { ...headers }; if (this.account) h.authorization = `Bearer ${this.unseal(this.account.token)}`;
    let r; try { r = await fetch(this.url + p, { method, headers: h, body, redirect: 'error', signal: AbortSignal.timeout(timeout) }); } catch { throw Object.assign(new Error('Der Online-Bereich ist gerade nicht erreichbar.'), { code: 'OFFLINE' }); }
    if (!r.ok) { const e = await r.json().catch(() => ({})); throw Object.assign(new Error(e.error || `Der Server antwortet mit Fehler ${r.status}.`), { code: r.status === 401 ? 'NO_PROFILE' : undefined, status: r.status }); }
    return r;
  }
  async call(method, p, body, more) { return (await this.raw(method, p, { ...more, ...(body === undefined ? {} : { body: JSON.stringify(body), headers: { 'content-type': 'application/json' } }) })).json(); }
  async join(name) { const a = await this.call('POST', '/v1/people', { name }); this.save({ server: this.url, id: a.id, name: a.name, token: this.seal(a.token) }); return this.me(); }
  async refresh() { if (!this.account) return null; const m = await this.call('GET', '/v1/me'); this.save({ ...this.account, name: m.name, admin: m.admin }); return this.me(); }
  async leave() { await this.call('DELETE', '/v1/me'); this.save(null); }
  list(q) { const u = new URLSearchParams(); for (const k of ['sort', 'q', 'kind', 'multi', 'owner', 'game', 'with', 'page']) if (q?.[k]) u.set(k, String(q[k])); return this.call('GET', `/v1/mashups?${u}`); }
  games(q) { const u = new URLSearchParams(); for (const k of ['q', 'with']) if (q?.[k]) u.set(k, String(q[k])); return this.call('GET', `/v1/games?${u}`); }
  people(q) { return this.call('GET', `/v1/people?${new URLSearchParams({ q: String(q) })}`); }
  get(id) { return this.call('GET', `/v1/mashups/${hex(id)}`); }
  // Lädt in eine Datei und prüft Größe und Prüfsumme, bevor irgendetwas ausgepackt wird.
  async download(p, file, { size, sha }) {
    const r = await this.raw('GET', p, { timeout: 15 * 60000 }); const h = crypto.createHash('sha256'); let n = 0;
    await pipeline(Readable.fromWeb(r.body), new Transform({ transform(c, _e, ok) { n += c.length; h.update(c); n > size ? ok(new Error('Der Download ist größer als angegeben.')) : ok(null, c); } }), fs.createWriteStream(file));
    if (n !== size || h.digest('hex') !== sha) throw new Error('Der Download ist beschädigt. Versuch es noch mal.');
  }
  async publish({ id, basedOn, details, zip, pictures }) {
    if (!id) id = (await this.call('POST', '/v1/mashups', { ...details, basedOn })).id;
    try {
      let n = 0; for (const p of pictures) await this.raw('PUT', `/v1/mashups/${hex(id)}/picture/${n++}`, { body: p, headers: { 'content-type': 'image/jpeg' }, timeout: 120000 });
      const h = crypto.createHash('sha256'); await pipeline(fs.createReadStream(zip), h);
      const r = await (await this.raw('PUT', `/v1/mashups/${hex(id)}/file?pictures=${n}`, { body: await fs.openAsBlob(zip), headers: { 'content-type': 'application/zip', 'x-sha256': h.digest('hex'), 'x-details': encodeURIComponent(JSON.stringify(details)) }, timeout: 20 * 60000 })).json();
      return { id, live: r.live };
    } catch (e) { e.mashup = id; throw e; }
  }
}
module.exports = { Online, hex };
