// MCP-Server über stdio: gibt Claude Zugriff auf Calcy.
const http = require('node:http');
const fs = require('node:fs');
const readline = require('node:readline');
const os = require('node:os');
const path = require('node:path');
const inChat = !!process.env.CALCY_CHAT_KEY;
const str = (description) => ({ type: 'string', description });
const tool = (name, description, properties = {}, required = [], readOnlyHint = false) => ({ name, description, inputSchema: { type: 'object', properties, required }, annotations: { readOnlyHint } });
const tools = [
  tool('calcy_status', 'Shows whether Calcy is running, which games are being played and which mods are switched on.', {}, [], true),
  tool('list_games', 'Lists the games installed on this PC, found across all launchers, with id, engine, anti-cheat and folder.', { query: str('Part of a name (optional)') }, [], true),
  tool('inspect_game', 'Details about one game: engine, exe, mod loaders, anti-cheat, top-level folder entries and installed mods.', { game_id: str('id from list_games') }, ['game_id'], true),
  tool('list_mods', 'Lists the mods and mashups in the Calcy library.', {}, [], true),
  tool('package_mod', 'Packs a finished build folder into the Calcy library. Pass mod_id to publish a new version of an existing mod. The game itself is not changed until the mod is played or switched on.', {
    files_dir: str('Absolute path of the folder whose contents mirror the base game folder'), title: str('Short, original title'), description: str('One or two sentences for the player'), base_game: str('Game id the files are installed into (not needed for standalone)'),
    games: { type: 'array', items: { type: 'string' }, description: 'All game ids that are part of the mashup' }, kind: { type: 'string', enum: ['files', 'standalone'] }, exe: str('For standalone: exe relative to files_dir'), cover: str('Optional absolute path to a self-made PNG or JPG cover, 16:9'), multiplayer: { type: 'boolean' }, mod_id: str('Existing mod to update'),
    guests: { type: 'array', maxItems: 3, description: 'For a passthrough: every further game that must run at the same time. Each gets its own copy with its own files and is started before the main game, and closed with it. Left out on an update, the guests stay as they are.', items: { type: 'object', properties: { game_id: str('Game id'), files_dir: str('Absolute path of the folder whose contents mirror the folder of this game. Leave out to run it unmodified') }, required: ['game_id'] } } }, ['files_dir', 'title', 'description']),
  tool('set_mod_enabled', 'Prepares the separate game copy of a mod (on) or deletes that copy (off). The original game is never changed. play does the preparing by itself.', { mod_id: str('id from list_mods'), enabled: { type: 'boolean' } }, ['mod_id', 'enabled']),
  tool('look_at_game', 'Shows you the running game window as a picture. count takes several pictures in a row, so you can see movement and animation. recent shows the pictures Calcy took by itself every ten seconds during the test, also after the game has closed or crashed. Only for mashups started through Calcy.', { mod_id: str('The mashup that is running. Left out: the one of this chat'), game_id: str('Only for a guest game of the mashup: its game id. Without it the main game is used'), wait_seconds: { type: 'number', description: 'Waits up to this long for the window, 60 at most' }, count: { type: 'number', description: 'How many pictures in a row, 1 to 6. Default 1' }, every_ms: { type: 'number', description: 'Time between the pictures, 200 to 5000. Default 700' }, recent: { type: 'boolean', description: 'Show up to 6 pictures from the last two minutes of the test instead' } }, [], true),
  tool('game_input', 'Plays: presses keys, clicks and moves the mouse in the running mashup. Brings its window to the front. Stops at once when the person switches to another window. Returns a picture of the game right after the last step.', { mod_id: str('The mashup that is running. Left out: the one of this chat'), game_id: str('Only for a guest game of the mashup: its game id. Without it the main game is used'), steps: { type: 'array', maxItems: 40, description: 'In order. {keys:["w","shift"],ms:800} holds keys together, {click:[x,y],button:"left",ms:80} clicks at a fraction 0 to 1 of the picture, {look:[dx,dy]} moves the mouse relatively, {ms:500} waits. 30 seconds at most.', items: { type: 'object', properties: { keys: { type: 'array', items: { type: 'string' } }, click: { type: 'array', items: { type: 'number' } }, button: { type: 'string', enum: ['left', 'right'] }, look: { type: 'array', items: { type: 'number' } }, ms: { type: 'number' } } } }, picture: { type: 'boolean', description: 'false leaves out the picture afterwards' } }, ['steps']),
  tool('game_log', 'Newest log lines of a mashup (BepInEx, MelonLoader, UE4SS, Unity, Unreal, own logs) and whether it is still running.', { game_id: str('Only for a guest game of the mashup: its game id. Without it the main game is used'), mod_id: str('id from list_mods') }, [], true),
  tool('play', 'Starts a mashup in its own copy of the game, or a game without mods. Guest games of a passthrough start too. Every started process gets CALCY_INDEX (0 main game, 1 to 3 guests), CALCY_STATE and CALCY_INPUT (files used by CalcyLink), CALCY_LINK (random name, new on each start, for shared memory or pipe names and as the secret of the connection) and CALCY_GAMES (JSON: game id to name, dir of the original installation, copy, role host or guest) as environment variables. Only one of the two ids. Returns when the game is running, with a first picture of it, or when it has failed to start.', { mod_id: str('Mod to play'), test_minutes: { type: 'number', description: 'How long you want to test, 1 to 60 minutes. You choose it from what has to be checked. The person sees the countdown in an overlay; the game closes when it is over. Default 5' }, game_id: str('Game to start unmodded') }),
  tool('link_check', 'Measures whether the games of a running passthrough really talk to each other: is every game alive, does it send, and does the other side actually read it. Also shows the values the mods report with link.Say. Needs CalcyLink in the mods.', { mod_id: str('The mashup that is running. Left out: the one of this chat'), seconds: { type: 'number', description: 'How long to measure, 1 to 10. Default 2' } }, [], true),
  tool('link_simulate', 'Moves head, hands or any other CalcyLink value artificially, so you can test VR without a headset. The mod of game_id sends your points instead of the real ones, evenly spread over ms. Returns pictures of the watched game during the movement and a link_check.', { mod_id: str('The mashup that is running. Left out: the one of this chat'), game_id: str('The game that sends these values, usually the VR game. Left out: the one that sends this name now'), watch_game_id: str('Game to take pictures of. Without it the main game'), moves: { type: 'array', minItems: 1, maxItems: 16, description: 'All start together', items: { type: 'object', properties: { name: str('Name used in Set, for example hand.r'), ms: { type: 'number', description: 'Duration, 50 to 20000' }, points: { type: 'array', maxItems: 50, description: 'Rows of numbers in the order the mod uses, for example [px,py,pz,qx,qy,qz,qw]', items: { type: 'array', items: { type: 'number' } } } }, required: ['name', 'points'] } } }, ['moves']),
  tool('test_time', 'Changes how many minutes are left in the running test, 1 to 60. Use it when you need more time or less than planned.', { mod_id: str('The mashup that is running. Left out: the one of this chat'), minutes: { type: 'number' } }, ['minutes']),
  tool('stop_game', 'Closes the running mashup with all its games, or one game that was started through Calcy.', { mod_id: str('The mashup that is running. Left out: the one of this chat'), game_id: str('Only to close a single game') }),
  ...(inChat ? [tool('ask_person', 'Asks the person one question in the Calcy chat and waits for the answer. Only for decisions you cannot make yourself: the answer changes what you build, and a wrong guess would waste a lot of work. Never for details, confirmations or progress reports.', { question: str('One short question in the language of the person'), options: { type: 'array', items: { type: 'string' }, minItems: 2, maxItems: 4, description: 'Short answers to click, your recommendation first. The person can also type an own answer.' } }, ['question', 'options'], true), tool('ask_permission', 'Internal: asks the person for permission.', { tool_name: { type: 'string' }, input: { type: 'object' }, tool_use_id: { type: 'string' } }, ['tool_name', 'input'])] : []),
];
function call(method, args) {
  let info;
  try { info = JSON.parse(fs.readFileSync(process.env.CALCY_BRIDGE || path.join(os.homedir(), 'Calcy', 'data', 'bridge.json'), 'utf8')); } catch { return Promise.reject(new Error('Calcy is not running. Ask the person to open Calcy and try again.')); }
  const body = JSON.stringify({ method, args });
  return new Promise((ok, no) => {
    const req = http.request({ host: '127.0.0.1', port: info.port, method: 'POST', headers: { authorization: `Bearer ${process.env.CALCY_CHAT_KEY || info.key}`, 'content-type': 'application/json', 'content-length': Buffer.byteLength(body) } }, (res) => {
      let t = ''; res.setEncoding('utf8'); res.on('data', (d) => (t += d)); res.on('end', () => { try { const r = JSON.parse(t); r.error ? no(new Error(r.error)) : ok(r.result); } catch (e) { no(e); } });
    });
    req.on('error', () => no(new Error('Calcy is not running. Ask the person to open Calcy and try again.'))); req.end(body);
  });
}
// Name und Logo, wie Claude sie anzeigen soll.
const icons = () => { for (const f of ['build/icon-128.png', '../icon.png']) try { return [{ src: `data:image/png;base64,${fs.readFileSync(path.join(__dirname, f)).toString('base64')}`, mimeType: 'image/png', sizes: [f.startsWith('build') ? '128x128' : '512x512'] }]; } catch {} };
const send = (m) => process.stdout.write(`${JSON.stringify({ jsonrpc: '2.0', ...m })}\n`);
readline.createInterface({ input: process.stdin }).on('line', async (line) => {
  let m; try { m = JSON.parse(line); } catch { return; }
  if (m.id === undefined) return;
  if (m.method === 'initialize') return send({ id: m.id, result: { protocolVersion: m.params?.protocolVersion || '2025-06-18', capabilities: { tools: {} }, serverInfo: { name: 'calcy', title: 'Calcy', version: '0.8.0', description: 'Game mashups and mods with Calcy', websiteUrl: 'https://github.com/Camery12/Calcy', icons: icons() }, instructions: 'Calcy is a local launcher for game mashups and mods. Never write into a game folder yourself: build into a project folder, call package_mod, then play. Never touch online games with anti-cheat.' } });
  if (m.method === 'ping') return send({ id: m.id, result: {} });
  if (m.method === 'tools/list') return send({ id: m.id, result: { tools } });
  if (m.method === 'tools/call') {
    try {
      if (!tools.some((t) => t.name === m.params.name)) throw new Error('Unknown tool');
      const r = await call(m.params.name, m.params.arguments);
      send({ id: m.id, result: { content: [...(r?.images || (r?.image ? [r.image] : [])).map((data) => ({ type: 'image', data, mimeType: 'image/jpeg' })), { type: 'text', text: r?.image ? r.note : typeof r === 'string' ? r : JSON.stringify(r) }] } });
    } catch (e) { send({ id: m.id, result: { isError: true, content: [{ type: 'text', text: e.message }] } }); }
    return;
  }
  send({ id: m.id, error: { code: -32601, message: 'Method not found' } });
});
