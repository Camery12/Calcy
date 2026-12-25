// Dranbleiben: Will Claude aufhören, schaut Calcy nach, ob der Mix wirklich getestet ist und in PLAN.md nichts mehr offen steht.
const fs = require('node:fs'); const path = require('node:path');
const MAX = 6;
// Zeilen wie "- [offen] Faust trifft Gegner".
function plan(dir) { try { return [...fs.readFileSync(path.join(dir, 'PLAN.md'), 'utf8').matchAll(/^\s*(?:[-*]|\d+\.)\s*\[(offen|gebaut|gesehen|braucht dich)\]\s*(.+)$/gim)].map((m) => ({ state: m[1].toLowerCase(), text: m[2].trim().slice(0, 120) })); } catch { return []; } }
// w: was Claude in diesem Lauf getan hat. Liefert, was noch fehlt.
function missing(w, items) {
  const out = [], need = items.some((i) => i.state === 'braucht dich');
  if (!w.pack && !w.edit) return out; // nur geredet oder nachgesehen
  if (w.pack && !(w.play > w.pack) && !need) out.push('Die letzte verpackte Version wurde noch nicht gestartet. Ruf play auf und schau hin.');
  else if (w.pack && w.play > w.pack && !(w.look > w.play) && !need) out.push('Du hast das Spiel gestartet, aber noch kein Bild davon gesehen. Nimm look_at_game, auch mit recent: true.');
  if (w.play && w.link === false && !need) out.push(`Die Spiele sind noch nicht verbunden: ${w.why || 'link_check meldet ein Problem.'}`);
  if (w.crash && !need) out.push('Beim letzten Test ist das Spiel nicht gestartet oder abgestürzt. Lies game_log und behebe die Ursache.');
  const open = items.filter((i) => ['offen', 'gebaut'].includes(i.state));
  if (open.length) out.push(`In PLAN.md ist noch nicht im Spiel gesehen: ${open.slice(0, 6).map((i) => `${i.text} (${i.state})`).join('; ')}${open.length > 6 ? ` und ${open.length - 6} weitere` : ''}.`);
  return out;
}
// Entscheidet, ob Claude weitermachen soll. Ohne neuen Versuch wird er nur zweimal erinnert, insgesamt höchstens sechsmal.
function decide(w, items) {
  const out = missing(w, items); if (!out.length || w.denied) return null;
  const key = [w.pack, w.play, w.look].join(); w.same = key === w.key ? (w.same || 0) + 1 : 1; w.key = key; w.push = (w.push || 0) + 1;
  if (w.push > MAX || w.same > 2) return { stop: true, out };
  return { reason: `Hinweis von Calcy: Noch nicht aufhören.\n- ${out.join('\n- ')}\nMach selbst weiter: Ursache suchen, ändern, neu verpacken, starten, ansehen. Hat derselbe Weg zweimal nicht geklappt, nimm einen anderen. Setz einen Punkt nur auf [gesehen], wenn du ihn auf einem Bild oder in link_check gesehen hast. Kann etwas wirklich nur die Person tun, zum Beispiel das Headset aufsetzen oder etwas erlauben, dann schreib [braucht dich] und den Grund in PLAN.md und sag es ihr. Wollte die Person ausdrücklich nur einen Teil oder eine Pause, dann hör auf und sag kurz, was noch offen ist. Erwähne diesen Hinweis nicht.` };
}
module.exports = { plan, missing, decide };
