// Nutzungslimit des Claude-Kontos, so wie Claude Code es selbst anzeigt. Die Abfrage "/usage" verbraucht keine Tokens.
const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];
const LABEL = (s) => (/^session$/i.test(s) ? ['five_hour', '5 Stunden'] : /^week( \(all models\))?$/i.test(s) ? ['seven_day', 'Woche'] : [`x_${s.toLowerCase().replace(/[^a-z0-9]+/g, '_')}`, `Woche ${s.replace(/^week\s*\(?|\)?$/gi, '').replace(/ only$/i, '')}`.trim()]);
// "Dec 25, 12:50am (Europe/Berlin)", "Dec 29, 3am" oder nur "7:50pm". Claude Code nennt die Zeit in der Zeitzone dieses PCs.
function when(text, now = Date.now()) {
  const m = String(text || '').match(/^(?:([A-Za-z]{3})[a-z]* (\d{1,2})(?:, (\d{4}))?,? (?:at )?)?(\d{1,2})(?::(\d{2}))?\s*(am|pm)/i); if (!m) return null;
  const n = new Date(now), h = (+m[4] % 12) + (/pm/i.test(m[6]) ? 12 : 0), mon = m[1] ? MONTHS.indexOf(m[1].toLowerCase()) : n.getMonth(); if (mon < 0) return null;
  const d = new Date(m[3] ? +m[3] : n.getFullYear(), mon, m[2] ? +m[2] : n.getDate(), h, +(m[5] || 0));
  if (d.getTime() < now - 36e5) { if (!m[1]) d.setDate(d.getDate() + 1); else if (!m[3]) d.setFullYear(d.getFullYear() + 1); }
  return d.getTime();
}
function parse(text, now) {
  return [...String(text).matchAll(/^Current ([^:\n]+): (\d+(?:\.\d+)?)% used(?:[^\S\n]*·[^\S\n]*resets ([^\n]+))?/gim)].map((m) => { const [id, label] = LABEL(m[1].trim()); return { id, label, percent: Math.min(100, Math.round(+m[2])), resetsAt: when(m[3], now) }; });
}
// Während Claude arbeitet, kommen die Werte von selbst mit.
function fromEvent(info, old = []) {
  const w = { ...(info?.unifiedWindows || {}) }; if (!Object.keys(w).length && info?.rateLimitType && Number.isFinite(info.utilization)) w[info.rateLimitType] = info;
  const out = new Map(old.map((x) => [x.id, x]));
  for (const [id, label] of [['five_hour', '5 Stunden'], ['seven_day', 'Woche']]) if (Number.isFinite(w[id]?.utilization)) out.set(id, { id, label, percent: Math.min(100, Math.round(w[id].utilization * 100)), resetsAt: w[id].resetsAt ? w[id].resetsAt * 1000 : null });
  return [...out.values()];
}
module.exports = { parse, when, fromEvent };
