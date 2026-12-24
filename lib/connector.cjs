// Baut Calcy als Erweiterung für die Claude-App: eigener Name, eigenes Logo, dieselben Werkzeuge.
const fs = require('node:fs');
const path = require('node:path');
const { spawn } = require('node:child_process');
function buildConnector({ root, out, bridge, version, tools }) {
  const dir = `${out}-bau`; fs.rmSync(dir, { recursive: true, force: true }); fs.mkdirSync(path.join(dir, 'server'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'server', 'mcp.cjs'), fs.readFileSync(path.join(root, 'mcp.cjs')));
  fs.writeFileSync(path.join(dir, 'icon.png'), fs.readFileSync(path.join(root, 'build', 'icon.png')));
  fs.writeFileSync(path.join(dir, 'manifest.json'), JSON.stringify({
    manifest_version: '0.3', name: 'calcy', display_name: 'Calcy', version, description: 'Claude sieht deine Spiele, baut daraus Mashups und testet sie in einer eigenen Spielkopie.',
    author: { name: 'Calcy' }, icon: 'icon.png',
    server: { type: 'node', entry_point: 'server/mcp.cjs', mcp_config: { command: 'node', args: ['${__dirname}/server/mcp.cjs'], env: { CALCY_BRIDGE: bridge } } },
    tools, compatibility: { platforms: ['win32'] },
  }, null, 2));
  return new Promise((ok, no) => {
    const tmp = `${out}.zip`; let err = '';
    const p = spawn(path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'tar.exe'), ['-a', '-cf', tmp, 'manifest.json', 'icon.png', 'server'], { cwd: dir, windowsHide: true });
    p.stderr.on('data', (d) => { err += d; }); p.once('error', no);
    p.once('close', (c) => { fs.rmSync(dir, { recursive: true, force: true }); if (c) return no(new Error(`Der Connector ließ sich nicht bauen. ${err.slice(0, 200)}`)); fs.renameSync(tmp, out); ok(out); });
  });
}
module.exports = { buildConnector };
