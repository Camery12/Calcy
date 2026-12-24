// Zeichnet alle Bilder von Calcy selbst: Logo, Cover und Spielkacheln.
const Art = (() => {
  const hash = (s) => { let h = 2166136261; for (const c of String(s)) { h ^= c.codePointAt(0); h = Math.imul(h, 16777619); } return h >>> 0; };
  const rng = (seed) => { let a = hash(seed); return () => { a = (a + 0x6d2b79f5) | 0; let t = Math.imul(a ^ (a >>> 15), 1 | a); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; }; };
  const X = (s) => String(s).replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
  const moods = [ // Himmel oben, Himmel unten, Licht, fern, mittel, nah
    ['#2b1055', '#ff7a8a', '#ffd9a0', '#7a3b86', '#4a2468', '#1d0f33'], ['#062743', '#38b6a5', '#f3ffc2', '#1d7a80', '#125066', '#071d33'],
    ['#3a1c14', '#ffa143', '#fff0b8', '#b8552f', '#7d3223', '#2c110f'], ['#0b1033', '#5a6bff', '#e6ddff', '#3b45a8', '#262c74', '#0c0f2e'],
    ['#123524', '#b5dd6b', '#fffbd0', '#4f9a55', '#2d6b42', '#0f2a1f'], ['#33071f', '#ff4f6d', '#ffe08f', '#a31f4c', '#6b1238', '#21051a'],
    ['#1a2a3a', '#9fc6d8', '#ffffff', '#6a93a8', '#416479', '#162531'], ['#20123f', '#c06bff', '#a8fff0', '#7038b0', '#472078', '#160a30']];
  function scene(r, m, w, h, id) {
    const [top, bot, sun, far, mid, near] = m, kind = Math.floor(r() * 5), sx = w * (0.2 + r() * 0.6), sy = h * (0.25 + r() * 0.2), sr = h * (0.1 + r() * 0.12);
    let s = `<defs><linearGradient id="s${id}" x2="0" y2="1"><stop stop-color="${top}"/><stop offset=".8" stop-color="${bot}"/></linearGradient><radialGradient id="g${id}"><stop stop-color="${sun}" stop-opacity=".75"/><stop offset="1" stop-color="${sun}" stop-opacity="0"/></radialGradient><linearGradient id="d${id}" x2="0" y2="1"><stop offset=".35" stop-color="${near}" stop-opacity="0"/><stop offset="1" stop-color="${near}" stop-opacity=".95"/></linearGradient></defs><rect width="${w}" height="${h}" fill="url(#s${id})"/>`;
    for (let i = 0; i < 26; i++) s += `<circle cx="${(r() * w).toFixed(1)}" cy="${(r() * h * 0.5).toFixed(1)}" r="${(0.4 + r() * 1.1).toFixed(1)}" fill="${sun}" opacity="${(0.2 + r() * 0.6).toFixed(2)}"/>`;
    s += `<circle cx="${sx}" cy="${sy}" r="${sr * 3}" fill="url(#g${id})"/><circle cx="${sx}" cy="${sy}" r="${sr}" fill="${sun}"/>`;
    const layer = (base, amp, color, n) => {
      let d = `M0 ${h}`;
      for (let i = 0; i <= n; i++) {
        const x = (w / n) * i, y = base - r() * amp;
        if (kind === 0) d += ` L${x.toFixed(1)} ${y.toFixed(1)}`; // Berge
        else if (kind === 1) d += ` V${y.toFixed(1)} H${(x + w / n).toFixed(1)}`; // Stadt oder Klötze
        else if (kind === 2) d += ` L${(x - w / n * 0.5).toFixed(1)} ${base.toFixed(1)} L${x.toFixed(1)} ${(base - amp * (0.3 + r())).toFixed(1)} L${(x + w / n * 0.12).toFixed(1)} ${base.toFixed(1)}`; // Kristalle
        else if (kind === 3) d += ` Q${(x - w / n / 2).toFixed(1)} ${(y - amp * 0.4).toFixed(1)} ${x.toFixed(1)} ${base.toFixed(1)}`; // Hügel
        else d += ` L${(x - 9).toFixed(1)} ${base.toFixed(1)} L${x.toFixed(1)} ${(base - amp * 1.1 * r() - 8).toFixed(1)} L${(x + 9).toFixed(1)} ${base.toFixed(1)}`; // Tannen
      }
      return `<path d="${d} L${w} ${h}Z" fill="${color}"/>`;
    };
    s += layer(h * 0.68, h * 0.36, far, 8) + layer(h * 0.8, h * 0.26, mid, 12) + layer(h * 0.95, h * 0.18, near, kind === 4 ? 26 : 16);
    return s;
  }
  const crystal = (x, y, k, a, b, c) => `<g transform="translate(${x} ${y}) scale(${k})"><path d="M0-30 17-10 10 26-10 26-17-10Z" fill="${a}"/><path d="M0-30 17-10 0-2Z" fill="${b}"/><path d="M0-2 17-10 10 26Z" fill="${c}"/><path d="M0-30-17-10 0-2Z" fill="#fff" opacity=".45"/></g>`;
  let uid = 0;
  function lines(t, max) { const out = ['']; for (const w of String(t).split(/\s+/)) { if (out.at(-1) && (`${out.at(-1)} ${w}`).length > max && out.length < 3) out.push(w); else out[out.length - 1] = `${out.at(-1)} ${w}`.trim(); } return out.map((l) => (l.length > max + 6 ? `${l.slice(0, max + 4)}…` : l)); }
  function cover(seed, title) {
    const r = rng(seed), m = moods[hash(`${seed}m`) % moods.length], w = 320, h = 180, id = `c${uid++}`;
    let s = scene(r, m, w, h, id);
    const cx = w * (0.3 + r() * 0.4);
    s += crystal(cx - 16, h * 0.5, 1.15 + r() * 0.4, m[2], m[1], m[3]) + crystal(cx + 17, h * 0.54, 0.85 + r() * 0.4, m[1], m[2], m[4]);
    s += `<rect width="${w}" height="${h}" fill="url(#d${id})"/>`;
    const ls = lines(title, 17), size = ls.some((l) => l.length > 15) ? 21 : 26;
    ls.forEach((l, i) => { const y = h - 14 - (ls.length - 1 - i) * size * 0.98; s += `<text x="16" y="${y}" font-family="Bahnschrift,Segoe UI,sans-serif" font-stretch="condensed" font-size="${size}" font-weight="700" fill="#fff">${X(l)}</text>`; });
    return `<svg viewBox="0 0 ${w} ${h}" preserveAspectRatio="xMidYMid slice" aria-hidden="true">${s}</svg>`;
  }
  function tile(name) {
    const r = rng(name), m = moods[hash(name) % moods.length], id = `t${uid++}`, w = 120, h = 160;
    let s = scene(r, m, w, h, id) + `<rect width="${w}" height="${h}" fill="url(#d${id})"/>`;
    const ls = lines(name, 11); ls.forEach((l, i) => { s += `<text x="9" y="${h - 11 - (ls.length - 1 - i) * 15}" font-family="Bahnschrift,Segoe UI,sans-serif" font-stretch="condensed" font-size="15" font-weight="700" fill="#fff">${X(l)}</text>`; });
    return `<svg viewBox="0 0 ${w} ${h}" preserveAspectRatio="xMidYMid slice" aria-hidden="true">${s}</svg>`;
  }
  const logo = (size = 28) => `<svg width="${size}" height="${size}" viewBox="0 0 64 64" aria-hidden="true"><path d="M32 3 56 17 45 27 32 19 20 27V38L32 46 45 38 56 48 32 61 8 47V17Z" fill="#c8f560"/><path d="M32 3 8 17 20 27 32 19Z" fill="#f0ffc4"/><path d="M8 47 20 38 32 46V61Z" fill="#8fc42e"/><path d="M41 32 50 24 59 32 50 41Z" fill="#ff7d6b"/><path d="M41 32 50 24V41Z" fill="#ffb3a3"/></svg>`;
  // Kleine eigene Pixelfiguren für den Neu-Knopf, jeden Tag andere.
  let strip = ''; const sprites = () => { if (strip) return strip; const r = rng(new Date().toDateString()), cols = ['#c8f560', '#ff7d6b', '#f0ffc4', '#8fc42e', '#ffb3a3']; let out = '';
    for (let n = 0; n < 5; n++) { const c = cols[n], x0 = n * 11; for (let y = 0; y < 8; y++) for (let x = 0; x < 4; x++) if (r() < (y === 0 || y === 7 ? 0.35 : 0.62)) { const eye = y === 3 && x === 2, f = eye ? '#17200a' : c; out += `<path d="M${x0 + x} ${y}h1v1h-1zM${x0 + 7 - x} ${y}h1v1h-1z" fill="${f}"/>`; } }
    return (strip = `<svg viewBox="0 0 52 8" shape-rendering="crispEdges" aria-hidden="true">${out}</svg>`); };
  return { sprites, cover, tile, logo, rng, hash };
})();
