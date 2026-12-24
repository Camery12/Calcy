// Kleine JSON-Ablage. Schreibt erst in eine Nebendatei und tauscht dann, damit ein Absturz nichts zerstört.
const fs = require('node:fs');
const path = require('node:path');

function readJson(file, fallback) {
  let text;
  try { text = fs.readFileSync(file, 'utf8'); } catch { return fallback; }
  try { return JSON.parse(text); } catch {
    try { fs.copyFileSync(file, `${file}.defekt-${Date.now()}`); } catch {}
    return fallback;
  }
}
function writeJson(file, value) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(value, null, 2));
  fs.renameSync(tmp, file);
}
module.exports = { readJson, writeJson };
