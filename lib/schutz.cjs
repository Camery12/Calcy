// Prüft jeden Schritt von Claude, bevor er läuft, auch bei vollem Zugriff. Lesen ist überall erlaubt.
// Gesperrt ist: Originalspiele, Spielkopien und Spielstände ändern, dorthin verknüpfen, Spiele direkt starten, die Registry ändern.
// Das fängt Versehen ab. Ein eigenes Programm, das Claude schreibt und startet, durchschaut es nicht.
const fs = require('node:fs');
const path = require('node:path');

const low = (p) => p.replace(/\//g, '\\').replace(/\\+$/, '').toLowerCase();
const inside = (p, root) => p === root || p.startsWith(`${root}\\`);
// Folgt Verknüpfungen, auch wenn das Ende des Pfads noch nicht da ist.
function real(p) {
  let at = p, rest = [];
  for (;;) { try { return low(path.join(fs.realpathSync.native(at), ...rest)); } catch { const up = path.dirname(at); if (up === at) return low(p); rest.unshift(path.basename(at)); at = up; } }
}
const winPath = (p) => p.replace(/^\/(?:mnt\/)?([a-z])(?=\/|$)/i, '$1:/').replace(/^([a-z]:)$/i, '$1/');

// Ordner, in denen Spiele ihre Spielstände ablegen.
const saveDirs = (env) => [env.USERPROFILE && path.join(env.USERPROFILE, 'Saved Games'), env.USERPROFILE && path.join(env.USERPROFILE, 'Documents', 'My Games'), env.USERPROFILE && path.join(env.USERPROFILE, 'AppData', 'LocalLow'), env.APPDATA && path.join(env.APPDATA, '.minecraft', 'saves')].filter(Boolean);

// Zerlegt eine Befehlszeile in einzelne Befehle mit ihren Wörtern. Anführungszeichen bleiben beachtet.
function split(cmd) {
  cmd = cmd.replace(/<<-?\s*(['"]?)(\w+)\1([^\n]*)\n[\s\S]*?\n\s*\2(?=\s|$)/g, '$3').replace(/@(['"])\r?\n[\s\S]*?\n\1@/g, "''").replace(/[`\\]\r?\n/g, ' ');
  const out = []; let words = [], word = null, quote = '', pipe = false;
  const push = () => { if (word !== null) words.push(word); word = null; }, end = (p) => { push(); if (words.length) out.push({ words, pipe }); words = []; pipe = p; };
  for (let i = 0; i < cmd.length; i++) {
    const c = cmd[i];
    if (quote) { if (c === quote) quote = ''; else word += c; continue; }
    if (c === '"' || c === "'") { quote = c; word ??= ''; } else if (c === '$' && cmd[i + 1] === '{') { const e = cmd.indexOf('}', i); if (e < 0) { word = (word ?? '') + c; continue; } word = (word ?? '') + cmd.slice(i, e + 1); i = e; } else if (/\s/.test(c)) { if (c === '\n') end(false); else push(); } else if (c === '>') { if (/^\d$/.test(word || '')) word = null; push(); while (cmd[i + 1] === '>') i++; if (cmd[i + 1] === '&') { i++; while (/\d/.test(cmd[i + 1] || '')) i++; } else words.push('>'); } else if (c === '|') { const two = cmd[i + 1] === '|'; if (two) i++; end(!two); } else if (c === '&' && cmd[i + 1] === '>') continue; else if (';&(){}'.includes(c)) end(false); else word = (word ?? '') + c;
  }
  end(false); return out;
}

const set = (s) => new Set(s.split(' '));
const CHANGE = set('rm del erase rd rmdir remove-item ri unlink shred mv move move-item mi ren rename rename-item rni clear-content clc new-item ni touch mkdir md truncate chmod icacls attrib takeown set-acl tee tee-object set-itemproperty sp ln mklink patch');
const WRITE = set('set-content sc add-content ac out-file export-csv'), COPY = set('cp copy copy-item cpi xcopy robocopy install rsync'), LINK = set('ln mklink'), START = set('start start-process saps invoke-item ii explorer cmd runas');
const SHELLS = set('bash sh powershell pwsh cmd'), SKIP = set('sudo time nohup exec command call xargs env then do else if while !');
const OUT = /^(-o|-O|--output|--output-dir|--directory-prefix|-outfile|-destinationpath|-destination|-outputpath)$/i;
const REG = /^(registry::|hk(lm|cu|cr|u|cc):|hkey_)/i;
const STORE = /^(steam|com\.epicgames\.launcher|uplay|origin2?|goggalaxy|battlenet|minecraft):\/\//i;
const WAY = 'Leg deine Dateien in den Projektordner und ruf package_mod auf, dann play. Calcy spielt sie in die eigene Kopie des Spiels ein.';
const NO = {
  edit: `Gesperrt von Calcy: Das würde ein Originalspiel, eine Spielkopie oder einen Spielstand ändern. ${WAY} Lesen und in den Projektordner kopieren darfst du. Such keinen Umweg, sondern nimm diesen Weg.`,
  link: `Gesperrt von Calcy: Eine Verknüpfung in einen Spielordner kann das Original verändern. Lies die Dateien direkt von dort oder kopier die nötigen in den Projektordner. ${WAY}`,
  start: 'Gesperrt von Calcy: Spiele startest du nur mit play, damit die Kopie läuft und nicht das Original. Beenden kannst du sie mit stop_game.',
  reg: 'Gesperrt von Calcy: Die Windows-Registry wird nicht geändert. Such eine Lösung mit Dateien im Mix, zum Beispiel einer Einstellungsdatei in deinem Paket.',
};

// roots: geschützte Ordner. project: der eigene Ordner des Chats, dort ist alles erlaubt.
function check({ tool, input = {}, cwd, project, roots = [], env = process.env }) {
  const own = real(project), all = [...roots, ...saveDirs(env)].filter((r) => r && path.dirname(path.resolve(r)) !== path.resolve(r)).map(real);
  const hit = (p) => !inside(p, own) && (all.some((r) => inside(p, r)) || /\\steamapps\\(common|workshop)(\\|$)/.test(p) || /\\steam\\userdata(\\|$)/.test(p));
  const over = (p) => hit(p) || (!inside(p, own) && all.some((r) => inside(r, p))); // ein Ordner, in dem Spiele liegen
  if (['Write', 'Edit', 'MultiEdit', 'NotebookEdit'].includes(tool)) { const f = input.file_path || input.notebook_path; return f && hit(real(path.resolve(cwd || project, winPath(String(f))))) ? NO.edit : null; }
  if (tool !== 'Bash' && tool !== 'PowerShell') return null;
  const vars = new Map(Object.entries(env).map(([k, v]) => [k.toLowerCase(), v])); vars.set('home', env.USERPROFILE || env.HOME || '');
  const fill = (w) => w.replace(/\$env:(\w+)|\$\{(?:env:)?(\w+)\}|\$(\w+)|%(\w+)%/gi, (m, a, b, c, d) => vars.get((a || b || c || d).toLowerCase()) ?? m).replace(/^~(?=[\\/]|$)/, vars.get('home'));
  const scan = (cmd, dir, deep) => {
    let prev = [];
    const at = (w) => real(path.resolve(dir, winPath(w)));
    for (const { words: raw, pipe } of split(cmd)) {
      const set1 = raw[0].match(/^(\w+)=(.*)$/s) || (raw[1] === '=' && raw[0].match(/^\$(\w+)$/) && [0, raw[0].slice(1), raw.slice(2).join(' ')]) || raw[0].match(/^\$(\w+)=(.*)$/s);
      if (set1) { vars.set(set1[1].toLowerCase(), fill(set1[2])); if (raw.length === 1 || raw[1] === '=') continue; raw.shift(); }
      const words = raw.map(fill); while (words.length > 1 && (SKIP.has(words[0].toLowerCase()) || words[0] === '.')) words.shift();
      for (let i = 0; i < words.length; i++) if (words[i] === '>') { if (words[i + 1] && !/^(\/dev\/null|nul|\$null)$/i.test(words[i + 1]) && hit(at(words[i + 1]))) return NO.edit; words.splice(i--, 2); }
      if (!words.length) { prev = []; continue; }
      const name = path.win32.basename(words[0].replace(/\//g, '\\')).toLowerCase().replace(/\.(exe|cmd|bat)$/, ''), args = words.slice(1);
      if (['cd', 'chdir', 'pushd', 'set-location', 'sl', 'push-location'].includes(name)) { const to = args.filter((a) => !/^(-|\/d$)/i.test(a))[0]; if (to) dir = path.resolve(dir, winPath(to)); prev = []; continue; }
      if (words.some((w) => STORE.test(w)) || name === 'steam') return NO.start;
      if (/[\\/]/.test(words[0]) && /\.(exe|bat|cmd|lnk)$/i.test(words[0]) && hit(at(words[0]))) return NO.start;
      if (START.has(name) && args.some((a) => /\.(exe|bat|cmd|lnk|url)$/i.test(a) && hit(at(a)))) return NO.start;
      if ((name === 'reg' && /^(add|delete|import|restore|load|unload|copy)$/i.test(args[0] || '')) || name === 'regedit' || ((CHANGE.has(name) || COPY.has(name) || ['new-itemproperty', 'remove-itemproperty'].includes(name)) && args.some((a) => REG.test(a)))) return NO.reg;
      if (SHELLS.has(name) && deep < 3) { const i = args.findIndex((a) => /^(-[a-z]*c|-command|\/[ck])$/i.test(a)); if (i >= 0) { const bad = scan(args.slice(i + 1).join(' '), dir, deep + 1); if (bad) return bad; } }
      const flags = ['xcopy', 'robocopy', 'del', 'rd', 'rmdir', 'mklink', 'copy', 'move', 'attrib', 'icacls'].includes(name) ? /^(-|\/[a-z]{1,7}(:.*)?$)/i : /^-/;
      const files = args.filter((a) => a && !flags.test(a)), paths = files.map(at), link = LINK.has(name) || (['new-item', 'ni'].includes(name) && args.some((a) => /^(junction|symboliclink|hardlink)$/i.test(a)));
      if (link) { if (paths.some(hit)) return NO.link; }
      else if (CHANGE.has(name)) { if ((paths.length ? paths : pipe ? prev : []).some(['mkdir', 'md', 'new-item', 'ni', 'touch', 'tee', 'tee-object'].includes(name) ? hit : over)) return NO.edit; }
      else if (WRITE.has(name)) { const i = args.findIndex((a) => /^-(path|literalpath|filepath)$/i.test(a)), f = i >= 0 ? args[i + 1] : files[0]; if (f && hit(at(f))) return NO.edit; }
      else if (COPY.has(name)) { const i = args.findIndex((a) => /^(-destination|-t|--target-directory)$/i.test(a)), to = i >= 0 ? args[i + 1] : name === 'robocopy' ? files[1] : files.length > 1 ? files.at(-1) : '.'; if (to && hit(at(to))) return NO.edit; if (name === 'robocopy' && args.some((a) => /^\/mov/i.test(a)) && paths[0] && over(paths[0])) return NO.edit; }
      else if (['sed', 'perl'].includes(name) ? args.some((a) => /^(-[a-z]*i|--in-place)/.test(a)) : name === 'find' && args.some((a) => a === '-delete' || CHANGE.has(a))) { if (paths.some(over)) return NO.edit; }
      else if (['tar', 'unzip', 'expand-archive', '7z', '7za'].includes(name) && (!/^tar$|^7z/.test(name) || /^-?[a-z]*x[a-z]*$/.test(args[0] || '') || args.some((a) => /^(-[a-z]*x[a-z]*|--extract)$/.test(a)))) { const i = args.findIndex((a) => /^(-c|--directory|-d|-destinationpath)$/i.test(a)), o = args.find((a) => /^-o./.test(a) && name.startsWith('7z')); if (hit(at(i >= 0 ? args[i + 1] || '.' : o ? o.slice(2) : name === 'expand-archive' && files[1] ? files[1] : '.'))) return NO.edit; }
      else for (let i = 0; i < args.length; i++) if (OUT.test(args[i]) && args[i + 1] && hit(at(args[i + 1]))) return NO.edit;
      prev = [...(pipe ? prev : []), ...paths];
    }
    return null;
  };
  const cmd = String(input.command || ''), bad = scan(cmd, cwd || project, 0); if (bad) return bad;
  // Kleine Programme direkt in der Befehlszeile: Steht ein geschützter Ordner drin und wird dort geschrieben, ist Schluss.
  if (/\b(python3?|py|node|perl|ruby|deno|bun)\b|\[(system\.)?(io|diagnostics|microsoft\.win32)\./i.test(cmd)) {
    const flat = fill(cmd).replace(/[\\/]+/g, '\\').replace(/(^|[\s'"(])\\([a-z])\\/gi, '$1$2:\\').toLowerCase();
    const named = all.some((r) => flat.includes(r)) || flat.includes('\\steamapps\\common\\');
    if (/microsoft\.win32\.registry\S*\]::setvalue|winreg\.(set|create|delete)/.test(flat)) return NO.reg;
    if (named && /process\]::start|popen\(|subprocess\.|startfile|execfile|spawn/.test(flat)) return NO.start;
    if (named && /writefile|appendfile|rmsync|unlink|rename|rmtree|shutil\.move|os\.(remove|replace)|write_text|write_bytes|open\([^)]*,\s*['"][wax]b?\+?['"]|writeall|appendall|\]::(move|delete|create|replace)|symlink|cop(y|yfile|ysync|yfilesync|ytree|y2)?\([^,\n]+,\s*r?['"][a-z]:/.test(flat)) return NO.edit;
  }
  return null;
}
module.exports = { check, split };
