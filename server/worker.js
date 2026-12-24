// Online-Bereich von Calcy: Mashups hochladen, finden, bewerten. Läuft als Cloudflare Worker mit D1 (Daten) und R2 (Dateien).
const MAX = 95e6, PIC = 3e6, DAY = 864e5;
const BAD = /\.(bat|cmd|ps1|psm1|vbs|vbe|wsf|wsh|hta|scr|pif|com|msi|msp|reg|lnk|url|cpl|jse|appx|msix|iso|vhdx?)$/i, PROGRAM = /\.(exe|dll|asi|sys|jar|so|node)$/i;
class Stop extends Error { constructor(status, text) { super(text); this.status = status; } }
const json = (v, status = 200) => new Response(JSON.stringify(v), { status, headers: { 'content-type': 'application/json; charset=utf-8', 'x-content-type-options': 'nosniff' } });
const hex = (b) => [...new Uint8Array(b)].map((x) => x.toString(16).padStart(2, '0')).join('');
const sha = async (s) => hex(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(s)));
const rid = (n = 12) => hex(crypto.getRandomValues(new Uint8Array(n)));
const clean = (v, max) => String(v ?? '').replace(/[\u0000-\u0009\u000b-\u001f\u007f\u200b-\u200f\u202a-\u202e\u2066-\u2069]/g, '').trim().slice(0, max);
const html = (s) => String(s).replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

async function limit(env, key, max) {
  const day = Math.floor(Date.now() / DAY);
  const r = await env.DB.prepare('INSERT INTO limits (key,n,day) VALUES (?1,1,?2) ON CONFLICT(key) DO UPDATE SET n=CASE WHEN day=?2 THEN n+1 ELSE 1 END, day=?2 RETURNING n').bind(key, day).first();
  if (r.n > max) throw new Stop(429, 'Das war heute zu oft. Versuch es morgen wieder.');
  if (r.n === 1) await env.DB.prepare('DELETE FROM limits WHERE day<?').bind(day).run();
}
async function who(req, env, need = true) {
  const t = /^Bearer ([0-9a-f]{64})$/.exec(req.headers.get('authorization') || '')?.[1];
  const p = t && await env.DB.prepare('SELECT * FROM people WHERE token=?').bind(await sha(t)).first();
  if (p?.blocked) throw new Stop(403, 'Dieses Konto ist gesperrt.');
  if (!p && need) throw new Stop(401, 'Dafür brauchst du ein Calcy-Profil.');
  return p || null;
}
// Liest nur das Inhaltsverzeichnis der ZIP-Datei und sortiert gefährliche Dateien aus.
async function inspectZip(bucket, key, size) {
  const part = async (offset, length) => new Uint8Array(await (await bucket.get(key, { range: { offset, length } })).arrayBuffer());
  const tailLen = Math.min(size, 65557), tail = await part(size - tailLen, tailLen), tv = new DataView(tail.buffer);
  let e = -1; for (let i = tail.length - 22; i >= 0; i--) if (tv.getUint32(i, true) === 0x06054b50 && i + 22 + tv.getUint16(i + 20, true) === tail.length) { e = i; break; }
  if (e < 0) throw new Stop(400, 'Das ist keine gültige Mod-Datei.');
  const count = tv.getUint16(e + 10, true), len = tv.getUint32(e + 12, true), off = tv.getUint32(e + 16, true);
  if (count === 65535 || len > 8e6 || off + len > size || !count) throw new Stop(400, 'Das Paket hat zu viele Dateien.');
  const dir = await part(off, len), v = new DataView(dir.buffer); let p = 0, total = 0, meta = false, files = 0, programs = 0; const seen = new Set();
  for (let i = 0; i < count; i++) {
    if (p + 46 > len || v.getUint32(p, true) !== 0x02014b50) throw new Stop(400, 'Die Mod-Datei ist beschädigt.');
    const n = v.getUint16(p + 28, true), name = new TextDecoder().decode(dir.subarray(p + 46, p + 46 + n)).replace(/\\/g, '/');
    total += v.getUint32(p + 24, true);
    if ((v.getUint32(p + 38, true) >>> 28) === 10) throw new Stop(400, 'Verknüpfungen sind in Mods nicht erlaubt.');
    if (/^\/|(^|\/)\.\.(\/|$)|[:*?"<>|\u0000]/.test(name)) throw new Stop(400, `Unerlaubter Dateiname: ${clean(name, 80)}`);
    if (!/^(files\/.*|calcy\.json|cover\.(png|jpg))$/.test(name)) throw new Stop(400, 'Das ist kein Calcy-Paket.');
    if (seen.has(name.toLowerCase())) throw new Stop(400, 'Das Paket enthält eine Datei doppelt.'); seen.add(name.toLowerCase());
    if (BAD.test(name.replace(/[. ]+$/, ''))) throw new Stop(400, `Diese Dateiart ist nicht erlaubt: ${clean(name.split('/').pop(), 80)}`);
    if (name === 'calcy.json') meta = true; else if (name.startsWith('files/') && !name.endsWith('/')) files++;
    if (PROGRAM.test(name)) programs++;
    p += 46 + n + v.getUint16(p + 30, true) + v.getUint16(p + 32, true);
  }
  if (!meta || !files) throw new Stop(400, 'Das ist kein Calcy-Paket.');
  if (total > 2e9) throw new Stop(400, 'Entpackt ist der Mod zu groß.');
  return programs;
}
function details(b) {
  const title = clean(b.title, 60), text = clean(b.text, 1500), games = (Array.isArray(b.games) ? b.games : []).slice(0, 8).map((g) => ({ id: clean(g?.id, 90), name: clean(g?.name, 90) })).filter((g) => /^[a-z0-9-]+$/.test(g.id) && !g.id.startsWith('eigen-') && g.name);
  if (title.length < 2) throw new Stop(400, 'Gib deinem Mashup einen Namen.');
  if (text.length < 10) throw new Stop(400, 'Beschreib dein Mashup kurz.');
  const kind = b.kind === 'standalone' ? 'standalone' : 'files';
  if (kind === 'files' && !games.length) throw new Stop(400, 'Es fehlt ein Spiel, das andere auch haben können.');
  return { title, text, games: JSON.stringify(games), kind, multiplayer: b.multiplayer ? 1 : 0, remix: b.remix ? 1 : 0 };
}
const SELECT = `SELECT m.*, p.name AS owner_name, (SELECT COUNT(*) FROM uses u WHERE u.mashup=m.id) AS players, (SELECT COUNT(*) FROM uses u WHERE u.mashup=m.id AND u.at>?1) AS recent, (SELECT COUNT(*) FROM votes v WHERE v.mashup=m.id AND v.up=1) AS up, (SELECT COUNT(*) FROM votes v WHERE v.mashup=m.id) AS votes FROM mashups m JOIN people p ON p.id=m.owner`;
const view = (m, full) => ({ id: m.id, title: m.title, text: m.text, games: JSON.parse(m.games), kind: m.kind, multiplayer: !!m.multiplayer, remix: !!m.remix, basedOn: m.based_on, version: m.version, size: m.size, programs: m.programs, pictures: m.pictures, players: m.players, votes: m.votes, percent: m.votes ? Math.round((m.up / m.votes) * 100) : null, created: m.created, updated: m.updated, owner: { id: m.owner, name: m.owner_name }, ...(full ? { state: m.state, waiting: !!m.next, sha: m.sha } : {}) });

const routes = [
  ['POST', '/v1/people', async ({ req, env, body }) => {
    const ip = await sha(`${Math.floor(Date.now() / DAY)}|${req.headers.get('cf-connecting-ip') || ''}`); await limit(env, `ip:${ip}`, 5);
    const name = clean(body.name, 20); if (!/^[\p{L}\p{N}_.-]{3,20}$/u.test(name)) throw new Stop(400, 'Der Name braucht 3 bis 20 Buchstaben oder Zahlen, ohne Leerzeichen.');
    const token = rid(32), id = rid(8);
    try { await env.DB.prepare('INSERT INTO people (id,name,token,created) VALUES (?,?,?,?)').bind(id, name, await sha(token), Date.now()).run(); } catch (e) { if (/UNIQUE/.test(e.message)) throw new Stop(409, 'Der Name ist schon vergeben.'); throw e; }
    return { id, name, token };
  }],
  ['GET', '/v1/me', async ({ me }) => ({ id: me.id, name: me.name, bio: me.bio, admin: !!me.admin }), true],
  ['PATCH', '/v1/me', async ({ env, me, body }) => { await env.DB.prepare('UPDATE people SET bio=? WHERE id=?').bind(clean(body.bio, 200), me.id).run(); return {}; }, true],
  ['DELETE', '/v1/me', async ({ env, me }) => {
    for (const m of (await env.DB.prepare('SELECT id FROM mashups WHERE owner=?').bind(me.id).all()).results) await wipe(env, m.id);
    await env.DB.batch(['uses', 'votes', 'reports'].map((t) => env.DB.prepare(`DELETE FROM ${t} WHERE person=?`).bind(me.id)).concat(env.DB.prepare('DELETE FROM follows WHERE person=?1 OR target=?1').bind(me.id), env.DB.prepare('DELETE FROM people WHERE id=?').bind(me.id))); return {};
  }, true],
  ['GET', '/v1/mashups', async ({ env, url, meMaybe }) => {
    const q = url.searchParams, sort = q.get('sort') || 'new', page = Math.max(0, parseInt(q.get('page'), 10) || 0), args = [Date.now() - 7 * DAY], where = ["m.state='live'", 'p.blocked=0'];
    const add = (v) => { args.push(v); return `?${args.length}`; };
    const s = clean(q.get('q'), 60); if (s) { const k = add(`%${s.replace(/[\\%_]/g, '\\$&')}%`); where.push(`(m.title LIKE ${k} ESCAPE '\\' OR m.games LIKE ${k} ESCAPE '\\' OR p.name LIKE ${k} ESCAPE '\\')`); }
    if (q.get('game')) where.push(`m.games LIKE ${add(`%"id":"${clean(q.get('game'), 90).replace(/[^a-z0-9-]/g, '')}"%`)}`);
    if (q.get('with')) where.push(`m.games LIKE ${add(`%"id":"${clean(q.get('with'), 90).replace(/[^a-z0-9-]/g, '')}"%`)}`);
    if (q.get('owner')) where.push(`m.owner=${add(clean(q.get('owner'), 40))}`);
    if (q.get('multi')) where.push('m.multiplayer=1'); if (q.get('kind') === 'mashup') where.push("json_array_length(m.games)>1"); if (q.get('kind') === 'original') where.push("m.kind='standalone'"); if (q.get('kind') === 'mod') where.push('json_array_length(m.games)<2');
    if (sort === 'picked') where.push('m.picked>0');
    if (sort === 'followed') { if (!meMaybe) return { items: [], more: false }; where.push(`m.owner IN (SELECT target FROM follows WHERE person=${add(meMaybe.id)})`); }
    // Wenige Stimmen zählen vorsichtig, sonst steht eine einzelne Stimme ganz oben.
    const order = { hot: 'recent DESC, m.updated DESC', top: '(up+2.0)/(votes+4.0) DESC, votes DESC, m.updated DESC', picked: 'm.picked DESC' }[sort] || 'm.updated DESC';
    const r = (await env.DB.prepare(`SELECT * FROM (${SELECT} WHERE ${where.join(' AND ')}) m ORDER BY ${order} LIMIT 25 OFFSET ${page * 24}`).bind(...args).all()).results;
    return { items: r.slice(0, 24).map((m) => view(m)), more: r.length > 24 };
  }],
  // Spiele mit der Zahl ihrer Mashups. "with" zählt nur Mashups, in denen auch dieses Spiel steckt.
  ['GET', '/v1/games', async ({ env, url }) => {
    const args = [], where = ["m.state='live'", 'p.blocked=0'], s = clean(url.searchParams.get('q'), 60), w = clean(url.searchParams.get('with'), 90).replace(/[^a-z0-9-]/g, '');
    if (s) { args.push(`%${s.replace(/[\\%_]/g, '\\$&')}%`); where.push(`json_extract(j.value,'$.name') LIKE ?${args.length} ESCAPE '\\'`); } if (w) { args.push(`%"id":"${w}"%`); where.push(`m.games LIKE ?${args.length}`); }
    return { items: (await env.DB.prepare(`SELECT json_extract(j.value,'$.id') AS id, MAX(json_extract(j.value,'$.name')) AS name, COUNT(DISTINCT m.id) AS n FROM mashups m JOIN people p ON p.id=m.owner, json_each(m.games) j WHERE ${where.join(' AND ')} GROUP BY 1 ORDER BY n DESC, name LIMIT 40`).bind(...args).all()).results };
  }],
  ['GET', '/v1/people', async ({ env, url }) => {
    const s = clean(url.searchParams.get('q'), 30); if (!s) return { items: [] };
    return { items: (await env.DB.prepare("SELECT id,name,(SELECT COUNT(*) FROM mashups m WHERE m.owner=people.id AND m.state='live') AS n FROM people WHERE blocked=0 AND name LIKE ? ESCAPE '\\' ORDER BY n DESC, name LIMIT 20").bind(`%${s.replace(/[\\%_]/g, '\\$&')}%`).all()).results };
  }],
  ['GET', '/v1/mine', async ({ env, me }) => ({ items: (await env.DB.prepare(`${SELECT} WHERE m.owner=?2 ORDER BY m.updated DESC`).bind(Date.now() - 7 * DAY, me.id).all()).results.map((m) => view(m, true)) }), true],
  ['GET', '/v1/people/:id', async ({ env, id, meMaybe }) => {
    const p = await env.DB.prepare('SELECT id,name,bio,created,(SELECT COUNT(*) FROM follows WHERE target=people.id) AS followers FROM people WHERE id=? AND blocked=0').bind(id).first(); if (!p) throw new Stop(404, 'Dieses Profil gibt es nicht.');
    return { ...p, following: !!(meMaybe && await env.DB.prepare('SELECT 1 FROM follows WHERE person=? AND target=?').bind(meMaybe.id, id).first()) };
  }],
  ['PUT', '/v1/people/:id/follow', async ({ env, me, id, body }) => {
    if (id === me.id) throw new Stop(400, 'Dir selbst kannst du nicht folgen.');
    if (body.on) { if (!await env.DB.prepare('SELECT 1 FROM people WHERE id=?').bind(id).first()) throw new Stop(404, 'Dieses Profil gibt es nicht.'); await env.DB.prepare('INSERT OR IGNORE INTO follows VALUES (?,?)').bind(me.id, id).run(); } else await env.DB.prepare('DELETE FROM follows WHERE person=? AND target=?').bind(me.id, id).run(); return {};
  }, true],
  ['POST', '/v1/mashups', async ({ env, me, body }) => {
    await limit(env, `neu:${me.id}`, 10); const d = details(body); let base = null;
    if (body.basedOn) { base = await env.DB.prepare('SELECT id,owner,remix FROM mashups WHERE id=?').bind(clean(body.basedOn, 40)).first(); if (base && !base.remix && base.owner !== me.id) throw new Stop(403, 'Der Ersteller erlaubt keine veränderten Fassungen.'); }
    const id = rid(6), now = Date.now(); await env.DB.prepare("INSERT INTO mashups (id,owner,title,text,games,kind,multiplayer,remix,based_on,state,created,updated) VALUES (?,?,?,?,?,?,?,?,?,'draft',?,?)").bind(id, me.id, d.title, d.text, d.games, d.kind, d.multiplayer, d.remix, base?.id || null, now, now).run(); return { id };
  }, true],
  ['GET', '/v1/mashups/:id', async ({ env, id, meMaybe }) => {
    const m = await env.DB.prepare(`${SELECT} WHERE m.id=?2`).bind(Date.now() - 7 * DAY, id).first(), mine = m && (m.owner === meMaybe?.id || meMaybe?.admin);
    if (!m || (m.state !== 'live' && !mine)) throw new Stop(404, 'Dieses Mashup gibt es nicht mehr.');
    const v = meMaybe && await env.DB.prepare('SELECT up FROM votes WHERE mashup=? AND person=?').bind(id, meMaybe.id).first(), b = m.based_on && await env.DB.prepare("SELECT title FROM mashups WHERE id=? AND state='live'").bind(m.based_on).first();
    return { ...view(m, true), waiting: !!(mine && m.next), myVote: v ? !!v.up : null, basedOnTitle: b?.title || null, mine: m.owner === meMaybe?.id };
  }],
  ['DELETE', '/v1/mashups/:id', async ({ env, me, id }) => { await own(env, me, id); await wipe(env, id); return {}; }, true],
  ['PUT', '/v1/mashups/:id/picture/:n', async ({ req, env, me, id, n }) => {
    const m = await own(env, me, id); if (!/^[0-4]$/.test(n)) throw new Stop(400, 'Höchstens fünf Bilder.'); await limit(env, `bild:${me.id}`, 60);
    if (Number(req.headers.get('content-length')) > PIC) throw new Stop(413, 'Das Bild ist zu groß.');
    const b = new Uint8Array(await req.arrayBuffer()); if (b.length > PIC || b[0] !== 0xff || b[1] !== 0xd8) throw new Stop(400, 'Das Bild lässt sich nicht lesen.');
    // Neue Bilder machen eine wartende Fassung ungültig, damit nach der Prüfung nichts mehr getauscht werden kann.
    await env.DB.prepare("UPDATE mashups SET next=NULL, state=CASE WHEN state='waiting' THEN 'draft' ELSE state END WHERE id=?").bind(id).run();
    await env.FILES.put(`neu/${m.id}/${n}.jpg`, b); return {};
  }, true],
  ['PUT', '/v1/mashups/:id/file', async ({ req, env, me, id, url }) => {
    const m = await own(env, me, id), size = Number(req.headers.get('content-length')), sum = req.headers.get('x-sha256') || ''; await limit(env, `datei:${me.id}`, 10);
    if (!size || size > MAX) throw new Stop(413, 'Der Mod ist zu groß. Höchstens 95 MB gehen.'); if (!/^[0-9a-f]{64}$/.test(sum)) throw new Stop(400, 'Die Prüfsumme fehlt.');
    const d = details(JSON.parse(decodeURIComponent(req.headers.get('x-details') || '{}'))), pictures = Math.min(5, Math.max(0, parseInt(url.searchParams.get('pictures'), 10) || 0)), key = `neu/${m.id}/mod.zip`;
    await env.DB.prepare('UPDATE mashups SET next=NULL WHERE id=?').bind(id).run();
    try { await env.FILES.put(key, req.body, { sha256: sum }); } catch { throw new Stop(400, 'Beim Hochladen ist etwas kaputtgegangen. Versuch es noch mal.'); }
    let programs; try { programs = await inspectZip(env.FILES, key, (await env.FILES.head(key)).size); } catch (e) { await env.FILES.delete(key); throw e; }
    await env.DB.prepare("UPDATE mashups SET next=?, state=CASE WHEN state='live' THEN 'live' ELSE 'waiting' END WHERE id=?").bind(JSON.stringify({ ...d, sha: sum, size, programs, pictures, at: Date.now() }), id).run();
    if (me.admin) { await release(env, id, sum); return { live: true }; } return { live: false };
  }, true],
  ['PUT', '/v1/mashups/:id/vote', async ({ env, me, id, body }) => {
    const m = await live(env, id); if (m.owner === me.id) throw new Stop(400, 'Dein eigenes Mashup kannst du nicht bewerten.');
    if (body.up === null) await env.DB.prepare('DELETE FROM votes WHERE mashup=? AND person=?').bind(id, me.id).run();
    else { if (!await env.DB.prepare('SELECT 1 FROM uses WHERE mashup=? AND person=?').bind(id, me.id).first()) throw new Stop(400, 'Spiel es erst, dann kannst du es bewerten.'); await env.DB.prepare('INSERT INTO votes VALUES (?1,?2,?3) ON CONFLICT DO UPDATE SET up=?3').bind(id, me.id, body.up ? 1 : 0).run(); } return {};
  }, true],
  ['POST', '/v1/mashups/:id/played', async ({ env, me, id }) => { const m = await live(env, id); if (m.owner !== me.id) await env.DB.prepare('INSERT INTO uses VALUES (?1,?2,?3) ON CONFLICT DO UPDATE SET at=?3').bind(id, me.id, Date.now()).run(); return {}; }, true],
  ['POST', '/v1/mashups/:id/report', async ({ env, me, id, body }) => { await live(env, id); await limit(env, `meldung:${me.id}`, 20); const reason = clean(body.reason, 500); if (reason.length < 3) throw new Stop(400, 'Schreib kurz, was nicht stimmt.'); await env.DB.prepare('INSERT INTO reports VALUES (?1,?2,?3,?4) ON CONFLICT DO UPDATE SET reason=?3, at=?4').bind(id, me.id, reason, Date.now()).run(); return {}; }, true],
  ['GET', '/v1/check', async ({ env, me }) => { admin(me);
    const w = (await env.DB.prepare(`${SELECT} WHERE m.next IS NOT NULL ORDER BY m.updated`).bind(0).all()).results.map((m) => { const n = JSON.parse(m.next); return { ...view(m, true), next: { ...n, games: JSON.parse(n.games) } }; });
    const r = (await env.DB.prepare("SELECT r.mashup,r.reason,r.at,m.title,p.name FROM reports r JOIN mashups m ON m.id=r.mashup JOIN people p ON p.id=r.person ORDER BY r.at DESC LIMIT 100").all()).results; return { waiting: w, reports: r }; }, true],
  ['POST', '/v1/check/:id', async ({ env, me, id, body }) => { admin(me);
    if (body.do === 'release') await release(env, id, body.sha);
    else if (body.do === 'reject') { await dropNew(env, id); await env.DB.prepare("UPDATE mashups SET next=NULL, state=CASE WHEN state='live' THEN 'live' ELSE 'rejected' END WHERE id=?").bind(id).run(); }
    else if (body.do === 'hide') await env.DB.prepare("UPDATE mashups SET state='hidden' WHERE id=?").bind(id).run();
    else if (body.do === 'pick') await env.DB.prepare('UPDATE mashups SET picked=CASE WHEN picked>0 THEN 0 ELSE ? END WHERE id=?').bind(Date.now(), id).run();
    else if (body.do === 'clear') await env.DB.prepare('DELETE FROM reports WHERE mashup=?').bind(id).run(); else throw new Stop(400, 'Unbekannt'); return {}; }, true],
];
const admin = (me) => { if (!me.admin) throw new Stop(403, 'Das darf nur der Betreiber.'); };
async function own(env, me, id) { const m = await env.DB.prepare('SELECT * FROM mashups WHERE id=?').bind(id).first(); if (!m || (m.owner !== me.id && !me.admin)) throw new Stop(404, 'Dieses Mashup gehört dir nicht.'); if (m.state === 'hidden' && !me.admin) throw new Stop(403, 'Dieses Mashup wurde vom Betreiber gesperrt.'); return m; }
async function live(env, id) { const m = await env.DB.prepare("SELECT * FROM mashups WHERE id=? AND state='live'").bind(id).first(); if (!m) throw new Stop(404, 'Dieses Mashup gibt es nicht mehr.'); return m; }
async function dropNew(env, id) { await env.FILES.delete([`neu/${id}/mod.zip`, ...[0, 1, 2, 3, 4].map((n) => `neu/${id}/${n}.jpg`)]); }
async function wipe(env, id) { let c; do { const l = await env.FILES.list({ prefix: `da/${id}/`, cursor: c }); if (l.objects.length) await env.FILES.delete(l.objects.map((o) => o.key)); c = l.truncated ? l.cursor : null; } while (c); await dropNew(env, id); await env.DB.batch(['uses', 'votes', 'reports'].map((t) => env.DB.prepare(`DELETE FROM ${t} WHERE mashup=?`).bind(id)).concat(env.DB.prepare('DELETE FROM mashups WHERE id=?').bind(id))); }
async function release(env, id, sum) {
  const m = await env.DB.prepare('SELECT * FROM mashups WHERE id=?').bind(id).first(), n = m?.next && JSON.parse(m.next); if (!n || n.sha !== sum) throw new Stop(409, 'Inzwischen gibt es eine andere Fassung. Lade die Liste neu.');
  const v = m.version + 1, move = async (a, b, o) => { const f = await env.FILES.get(a); if (!f) return false; await env.FILES.put(b, f.body, o); return true; };
  if (!await move(`neu/${id}/mod.zip`, `da/${id}/${v}/mod.zip`, { sha256: n.sha })) throw new Stop(409, 'Die Datei fehlt.');
  let pics = 0; for (let i = 0; i < n.pictures; i++) if (await move(`neu/${id}/${i}.jpg`, `da/${id}/${v}/${pics}.jpg`)) pics++;
  await env.DB.prepare("UPDATE mashups SET title=?,text=?,games=?,kind=?,multiplayer=?,remix=?,sha=?,size=?,programs=?,pictures=?,version=?,next=NULL,state='live',updated=? WHERE id=?").bind(n.title, n.text, n.games, n.kind, n.multiplayer, n.remix, n.sha, n.size, n.programs, pics, v, Date.now(), id).run();
  await dropNew(env, id); if (m.version) await env.FILES.delete([`da/${id}/${m.version}/mod.zip`, ...[0, 1, 2, 3, 4].map((i) => `da/${id}/${m.version}/${i}.jpg`)]);
}
async function files(req, env, path) {
  let x = /^\/f\/([0-9a-f]+)\/(\d+)\/(mod\.zip|[0-4]\.jpg)$/.exec(path);
  if (x) { await live(env, x[1]); const f = await env.FILES.get(`da/${x[1]}/${x[2]}/${x[3]}`); if (!f) throw new Stop(404, 'Nicht gefunden'); return new Response(f.body, { headers: { 'content-type': x[3] === 'mod.zip' ? 'application/zip' : 'image/jpeg', 'content-length': f.size, 'x-content-type-options': 'nosniff', 'cache-control': x[3] === 'mod.zip' ? 'no-store' : 'public, max-age=3600', ...(x[3] === 'mod.zip' ? { 'content-disposition': 'attachment; filename="mashup.calcy"' } : {}) } }); }
  x = /^\/neu\/([0-9a-f]+)\/(mod\.zip|[0-4]\.jpg)$/.exec(path);
  if (x) { admin(await who(req, env)); const f = await env.FILES.get(`neu/${x[1]}/${x[2]}`); if (!f) throw new Stop(404, 'Nicht gefunden'); return new Response(f.body, { headers: { 'content-type': 'application/octet-stream', 'content-length': f.size, 'cache-control': 'no-store' } }); }
  x = /^\/m\/([0-9a-f]+)$/.exec(path);
  if (x) { const m = await live(env, x[1]); return new Response(`<!doctype html><html lang="de"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${html(m.title)} · Calcy</title><meta property="og:title" content="${html(m.title)}"><meta property="og:description" content="${html(m.text.slice(0, 160))}">${m.pictures ? `<meta property="og:image" content="${new URL(`/f/${m.id}/${m.version}/0.jpg`, req.url)}">` : ''}<style>body{margin:0;min-height:100vh;display:grid;place-items:center;background:#100e17;color:#f2effa;font:16px/1.5 system-ui}main{max-width:560px;padding:24px;display:grid;gap:14px}img{width:100%;border-radius:14px}h1{margin:0;font-size:32px;line-height:1.1}p{margin:0;color:#c3bcd6;white-space:pre-wrap}a{background:#c8f560;color:#17200a;font-weight:700;text-decoration:none;border-radius:11px;padding:13px 20px;text-align:center}</style><main>${m.pictures ? `<img alt="" src="/f/${m.id}/${m.version}/0.jpg">` : ''}<h1>${html(m.title)}</h1><p>${html(JSON.parse(m.games).map((g) => g.name).join(' + '))}</p><p>${html(m.text)}</p><a href="calcy://m/${m.id}">In Calcy öffnen</a></main></html>`, { headers: { 'content-type': 'text/html; charset=utf-8', 'content-security-policy': "default-src 'none'; img-src 'self'; style-src 'unsafe-inline'; frame-ancestors 'none'; base-uri 'none'", 'x-content-type-options': 'nosniff' } }); }
  return null;
}
export default {
  async fetch(req, env) {
    const url = new URL(req.url);
    try {
      if (req.method === 'GET') { const f = await files(req, env, url.pathname); if (f) return f; }
      for (const [method, pattern, run, need] of routes) {
        if (method !== req.method) continue; const names = [], x = new RegExp(`^${pattern.replace(/:(\w+)/g, (_, n) => { names.push(n); return '([0-9a-f]+)'; })}$`).exec(url.pathname); if (!x) continue;
        const me = await who(req, env, !!need), raw = method !== 'GET' && !/\/(file|picture\/\w+)$/.test(url.pathname) ? await req.text() : '';
        if (raw.length > 20000) throw new Stop(413, 'Zu viel Text.'); let body = {}; try { body = raw ? JSON.parse(raw) : {}; } catch { throw new Stop(400, 'Ungültige Anfrage.'); }
        if (!body || typeof body !== 'object') throw new Stop(400, 'Ungültige Anfrage.');
        return json(await run({ req, env, url, me, meMaybe: me, body, ...Object.fromEntries(names.map((n, i) => [n, x[i + 1]])) }));
      }
      throw new Stop(404, 'Nicht gefunden');
    } catch (e) { if (!(e instanceof Stop)) console.error(e); return json({ error: e instanceof Stop ? e.message : 'Der Server hat gerade ein Problem.' }, e instanceof Stop ? e.status : 500); }
  },
};
