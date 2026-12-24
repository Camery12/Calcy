// Schaut grob auf ein Bild vom Spiel: ist überhaupt etwas zu sehen, und bewegt sich etwas?
// Erwartet kleine Rohbilder mit 4 Byte pro Punkt (Blau, Grün, Rot, Deckkraft).
const lum = (b, i) => 0.114 * b[i] + 0.587 * b[i + 1] + 0.299 * b[i + 2];
function plain(b) {
  const n = b.length >> 2; if (!n) return true; let s = 0, q = 0;
  for (let i = 0; i < b.length; i += 4) { const l = lum(b, i); s += l; q += l * l; }
  return Math.sqrt(Math.max(0, q / n - (s / n) ** 2)) < 2;
}
function same(a, b) {
  if (a.length !== b.length || !a.length) return false; let d = 0, most = 0;
  for (let i = 0; i < a.length; i += 4) { const x = Math.abs(lum(a, i) - lum(b, i)); d += x; if (x > most) most = x; }
  return d / (a.length >> 2) < 0.6 && most < 12;
}
// Gleichmäßig verteilte Auswahl, das neueste Bild ist immer dabei.
const spread = (list, n) => (list.length <= n ? [...list] : n < 2 ? list.slice(-1) : Array.from({ length: n }, (_, i) => list[Math.round(i * (list.length - 1) / (n - 1))]));
module.exports = { plain, same, spread };
