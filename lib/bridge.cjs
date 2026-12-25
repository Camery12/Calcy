// Verbindet den MCP-Server mit der laufenden App. Nur auf diesem PC und nur mit Schlüssel erreichbar.
const http = require('node:http');
const crypto = require('node:crypto');
function startBridge(handle, hook = () => ({})) {
  const main = crypto.randomBytes(32).toString('hex'), chatKeys = new Map();
  const server = http.createServer((req, res) => {
    const reply = (code, body) => { res.writeHead(code, { 'content-type': 'application/json' }); res.end(JSON.stringify(body)); };
    const key = (req.headers.authorization || '').replace(/^Bearer /, '');
    const chatId = chatKeys.get(key) || null;
    if (req.method !== 'POST' || req.headers.origin || !/^127\.0\.0\.1:\d+$/.test(req.headers.host || '') || (key !== main && !chatId)) return reply(403, { error: 'Nicht erlaubt' });
    let body = ''; req.setEncoding('utf8');
    req.on('data', (d) => { body += d; if (body.length > 20e6) req.destroy(); });
    req.on('end', async () => { try { const j = JSON.parse(body); if (req.url === '/hook') return chatId ? reply(200, hook(chatId, j) || {}) : reply(403, {}); const { method, args } = j; reply(200, { result: await handle(method, args || {}, chatId) }); } catch (e) { reply(req.url === '/hook' ? 500 : 200, { error: e.message }); } });
  });
  server.requestTimeout = 60000;
  return new Promise((ok, no) => { server.once('error', no); server.listen(0, '127.0.0.1', () => ok({ port: server.address().port, key: main, keyOf: (id) => [...chatKeys].find(([, c]) => c === id)?.[0], close: () => server.close(), chatKey: (id) => { const k = crypto.randomBytes(32).toString('hex'); for (const [o, c] of chatKeys) if (c === id) chatKeys.delete(o); chatKeys.set(k, id); return k; } })); });
}
module.exports = { startBridge };
