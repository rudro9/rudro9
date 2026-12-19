// Draws every profile card twice (light + dark) into profile/cards/ and writes README.md.
// Config lives in profile/config.json, real numbers come from profile/data/github.json (see fetch.mjs).
// Cards are plain SVG: only CSS keyframes inside each file, no scripts, no hover, no outside files.
import fs from 'node:fs/promises';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import sharp from 'sharp';
import * as icons from 'simple-icons';
import subsetFont from 'subset-font';

const here = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(here, '..');
const cfg = JSON.parse(await fs.readFile(path.join(here, 'config.json'), 'utf8'));
const MODES = ['light', 'dark'];
const CHAR = 0.6; // JetBrains Mono advance width, in em

// ───────────────────────── small helpers ─────────────────────────
const f = (n) => String(Math.round(n * 100) / 100);
const esc = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
const cap = (s) => s.charAt(0).toUpperCase() + s.slice(1);
const slug = (s) => s.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
const clamp = (v, a, b) => Math.min(b, Math.max(a, v));
const fmtNum = (v) => (v >= 10000 ? `${(v / 1000).toFixed(1).replace(/\.0$/, '')}k` : v.toLocaleString('en-US'));
const hash32 = (s) => {
  let h = 2166136261;
  for (const ch of String(s)) { h ^= ch.codePointAt(0); h = Math.imul(h, 16777619); }
  return h >>> 0;
};
function rng(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
const hex2rgb = (h) => [1, 3, 5].map((i) => parseInt(h.slice(i, i + 2), 16));
const rgb2hex = (r) => '#' + r.map((v) => Math.round(v).toString(16).padStart(2, '0')).join('');
const mix = (a, b, t) => { const A = hex2rgb(a), B = hex2rgb(b); return rgb2hex(A.map((v, i) => v + (B[i] - v) * t)); };
function ramp(levels, n) {
  return Array.from({ length: n }, (_, i) => {
    const p = ((i + 1) / n) * (levels.length - 1);
    const a = Math.floor(p);
    return mix(levels[a], levels[Math.min(a + 1, levels.length - 1)], p - a);
  });
}
const clampP = (p) => clamp(p, cfg.animation?.minSeconds ?? 10, cfg.animation?.maxSeconds ?? 14);

// ───────────────────────── fonts ─────────────────────────
const fontDir = path.join(ROOT, 'node_modules/@fontsource/jetbrains-mono/files');
const FONT = {
  400: await fs.readFile(path.join(fontDir, 'jetbrains-mono-latin-400-normal.woff2')),
  700: await fs.readFile(path.join(fontDir, 'jetbrains-mono-latin-700-normal.woff2')),
};

// ───────────────────────── card context ─────────────────────────
function makeCard(id, W, H, mode, P, alt) {
  return { id, W, H, mode, t: cfg.theme[mode], P: clampP(P), alt, parts: [], defs: [], css: [], kf: new Map(), chars: new Set(), bold: false };
}

// Every animated element loops: build, hold, clear. All timings are absolute seconds inside one
// cycle of c.P seconds, so squares can ripple in with different delays and still clear together.
const STEP = 0.05;
const STATES = {
  pop: { h: 'opacity:0;transform:scale(.2)', o: 'opacity:1;transform:scale(1.2)', s: 'opacity:1;transform:scale(1)' },
  drop: { h: 'opacity:0;transform:translateY(-26px)', o: 'opacity:1;transform:translateY(3px)', s: 'opacity:1;transform:translateY(0)' },
  flip: { h: 'opacity:0;transform:scaleX(0)', o: 'opacity:1;transform:scaleX(1.08)', s: 'opacity:1;transform:scaleX(1)' },
  fade: { h: 'opacity:0', s: 'opacity:1' },
  growy: { h: 'transform:scaleY(0)', s: 'transform:scaleY(1)' },
};
function anim(c, type, delay = 0, o = {}) {
  const q = Math.round(delay / STEP);
  const dur = o.dur ?? 0.5;
  const ease = o.ease ?? 'cubic-bezier(.2,.9,.3,1)';
  const key = `a_${type}${q}${o.dur ? 'd' + Math.round(dur * 100) : ''}${o.ease ? 'l' : ''}`;
  if (!c.kf.has(key)) {
    const st = STATES[type];
    const tin = q * STEP;
    const tout = 0.88 * c.P + 0.08 * tin;
    const pc = (t) => `${((t / c.P) * 100).toFixed(3)}%`;
    let k = `0%{${st.h}}`;
    if (tin > 0) k += `${pc(tin)}{${st.h}}`;
    if (st.o) k += `${pc(tin + dur * 0.6)}{${st.o}}`;
    k += `${pc(tin + dur)}{${st.s}}${pc(tout)}{${st.s}}${pc(tout + 0.5)}{${st.h}}100%{${st.h}}`;
    c.kf.set(key, `@keyframes ${key}{${k}}.${key}{animation:${key} ${c.P}s ${ease} infinite}`);
  }
  return key;
}

function txt(c, x, y, s, { size = 16, cls = 't', bold = false, anchor = 'start', anim: a } = {}) {
  for (const ch of s) c.chars.add(ch);
  if (bold) c.bold = true;
  return `<text x="${f(x)}" y="${f(y)}" font-size="${f(size)}" class="${cls}${bold ? ' b' : ''}${a ? ' ' + a : ''}"${anchor !== 'start' ? ` text-anchor="${anchor}"` : ''}>${esc(s)}</text>`;
}
function runs(c, x, y, list, { size = 16, anim: a, anchor = 'start' } = {}) {
  const inner = list
    .map(({ s, cls = 't', bold = false }) => {
      for (const ch of s) c.chars.add(ch);
      if (bold) c.bold = true;
      return `<tspan class="${cls}${bold ? ' b' : ''}">${esc(s)}</tspan>`;
    })
    .join('');
  return `<text x="${f(x)}" y="${f(y)}" font-size="${f(size)}" class="pre${a ? ' ' + a : ''}"${anchor !== 'start' ? ` text-anchor="${anchor}"` : ''}>${inner}</text>`;
}
const fit = (len, avail, max) => Math.min(max, avail / (CHAR * Math.max(len, 1)));

function frame(c) {
  c.parts.push(`<rect class="bg" x="1" y="1" width="${c.W - 2}" height="${c.H - 2}" rx="14"/>`);
}
function titleBar(c, cmd, sample) {
  let s = '';
  [1, 2, 3].forEach((l, i) => { s += `<rect class="l${l}" x="${28 + i * 16}" y="24" width="10" height="10" rx="2.5"/>`; });
  s += runs(c, 92, 35, [{ s: '$ ', cls: 'ac', bold: true }, { s: cmd, cls: 'm' }], { size: 16 });
  if (sample) {
    const w = 'Sample data'.length * CHAR * 13 + 18;
    s += `<rect class="dash" x="${f(c.W - 28 - w)}" y="21" width="${f(w)}" height="22" rx="5"/>`;
    s += txt(c, c.W - 28 - w / 2, 36, 'Sample data', { size: 13, cls: 'm', anchor: 'middle' });
  }
  s += `<rect class="bd" x="28" y="52" width="${c.W - 56}" height="1.5"/>`;
  c.parts.push(`<g class="${anim(c, 'fade', 0)}">${s}</g>`);
}

async function finish(c) {
  const t = c.t;
  const text = [...c.chars].join('') + ' ';
  const faces = [];
  for (const w of c.bold ? [400, 700] : [400]) {
    const buf = await subsetFont(FONT[w], text, { targetFormat: 'woff2' });
    faces.push(`@font-face{font-family:"JetBrains Mono";font-style:normal;font-weight:${w};src:url(data:font/woff2;base64,${buf.toString('base64')}) format("woff2")}`);
  }
  const css = [
    ...faces,
    '[class*="a_"],.sweep{transform-box:fill-box;transform-origin:center}',
    '[class*="a_growy"]{transform-origin:50% 0}',
    'text{font-family:"JetBrains Mono",ui-monospace,SFMono-Regular,Menlo,Consolas,monospace}',
    '.b{font-weight:700}.pre{white-space:pre}',
    `.bg{fill:${t.card};stroke:${t.border};stroke-width:2}.bd{fill:${t.border}}`,
    `.t{fill:${t.text}}.m{fill:${t.muted}}.ac{fill:${t.accent}}`,
    t.levels.map((v, i) => `.l${i}{fill:${v}}`).join(''),
    `.tile{fill:${t.levels[0]};stroke:${t.border};stroke-width:1.5}.pill{fill:none;stroke:${t.border};stroke-width:1.5}`,
    `.dash{fill:none;stroke:${t.muted};stroke-width:1;stroke-dasharray:3 3}.ot{fill:${t.muted};opacity:.45}`,
    `.sk{fill:${t.levels[4]};stroke:${t.text};stroke-width:1.6}.ln{fill:none;stroke:${t.accent};stroke-width:1.8;stroke-linecap:round;stroke-linejoin:round}`,
    ...c.css,
    ...c.kf.values(),
    '@media (prefers-reduced-motion:reduce){[class*="a_"],.sweep,.blink{animation:none!important}}',
  ].join('\n');
  const defs = c.defs.length ? `<defs>${c.defs.join('')}</defs>` : '';
  return (
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${c.W} ${c.H}" width="${c.W}" height="${c.H}" role="img" aria-label="${esc(c.alt)}">` +
    `<title>${esc(c.alt)}</title><style>${css}</style>${defs}${c.parts.join('')}</svg>\n`
  );
}

// ───────────────────────── logos ─────────────────────────
const lineIcon = (inner) => `<g class="ln">${inner}</g>`;
const CUSTOM = {
  ps: (c, x, y, k) => `<g transform="translate(${f(x)} ${f(y)}) scale(${f(k)})">${lineIcon('<rect x="3" y="3" width="18" height="18" rx="4"/>')}${txt(c, 12, 15.4, 'Ps', { size: 9.5, cls: 'ac', bold: true, anchor: 'middle' })}</g>`,
  pr: (c, x, y, k) => `<g transform="translate(${f(x)} ${f(y)}) scale(${f(k)})">${lineIcon('<rect x="3" y="3" width="18" height="18" rx="4"/>')}${txt(c, 12, 15.4, 'Pr', { size: 9.5, cls: 'ac', bold: true, anchor: 'middle' })}</g>`,
  music: (c, x, y, k) => `<g transform="translate(${f(x)} ${f(y)}) scale(${f(k)})">${lineIcon('<path d="M9 18V5l12-2v13"/><circle cx="6" cy="18" r="3"/><circle cx="18" cy="16" r="3"/>')}</g>`,
  globe: (c, x, y, k) => `<g transform="translate(${f(x)} ${f(y)}) scale(${f(k)})">${lineIcon('<circle cx="12" cy="12" r="9"/><path d="M3 12h18M12 3c3.2 3 3.2 15 0 18M12 3c-3.2 3-3.2 15 0 18"/>')}</g>`,
  box: (c, x, y, k, label = '?') => `<g transform="translate(${f(x)} ${f(y)}) scale(${f(k)})">${lineIcon('<rect x="3" y="3" width="18" height="18" rx="4"/>')}${txt(c, 12, 15.4, label.slice(0, 2), { size: 9.5, cls: 'ac', bold: true, anchor: 'middle' })}</g>`,
};
function logo(c, spec, cx, cy, size) {
  const k = size / 24, x = cx - size / 2, y = cy - size / 2;
  if (spec.startsWith('custom:')) return (CUSTOM[spec.slice(7)] ?? CUSTOM.box)(c, x, y, k, spec.slice(7));
  const ic = icons['si' + cap(spec)];
  if (!ic) { console.warn(`simple-icons has no "${spec}", drawing a line icon instead.`); return CUSTOM.box(c, x, y, k, spec); }
  return `<path class="ac" d="${ic.path}" transform="translate(${f(x)} ${f(y)}) scale(${f(k)})"/>`;
}

// ───────────────────────── 5x7 pixel font ─────────────────────────
const GLYPHS = Object.fromEntries(
  Object.entries({
    A: '01110/10001/10001/11111/10001/10001/10001', B: '11110/10001/10001/11110/10001/10001/11110',
    C: '01110/10001/10000/10000/10000/10001/01110', D: '11110/10001/10001/10001/10001/10001/11110',
    E: '11111/10000/10000/11110/10000/10000/11111', F: '11111/10000/10000/11110/10000/10000/10000',
    G: '01110/10001/10000/10111/10001/10001/01111', H: '10001/10001/10001/11111/10001/10001/10001',
    I: '01110/00100/00100/00100/00100/00100/01110', J: '00111/00010/00010/00010/00010/10010/01100',
    K: '10001/10010/10100/11000/10100/10010/10001', L: '10000/10000/10000/10000/10000/10000/11111',
    M: '10001/11011/10101/10101/10001/10001/10001', N: '10001/11001/10101/10011/10001/10001/10001',
    O: '01110/10001/10001/10001/10001/10001/01110', P: '11110/10001/10001/11110/10000/10000/10000',
    Q: '01110/10001/10001/10001/10101/10010/01101', R: '11110/10001/10001/11110/10100/10010/10001',
    S: '01111/10000/10000/01110/00001/00001/11110', T: '11111/00100/00100/00100/00100/00100/00100',
    U: '10001/10001/10001/10001/10001/10001/01110', V: '10001/10001/10001/10001/10001/01010/00100',
    W: '10001/10001/10001/10101/10101/11011/10001', X: '10001/10001/01010/00100/01010/10001/10001',
    Y: '10001/10001/01010/00100/00100/00100/00100', Z: '11111/00001/00010/00100/01000/10000/11111',
    0: '01110/10001/10011/10101/11001/10001/01110', 1: '00100/01100/00100/00100/00100/00100/01110',
    2: '01110/10001/00001/00010/00100/01000/11111', 3: '11110/00001/00001/01110/00001/00001/11110',
    4: '00010/00110/01010/10010/11111/00010/00010', 5: '11111/10000/11110/00001/00001/10001/01110',
    6: '00110/01000/10000/11110/10001/10001/01110', 7: '11111/00001/00010/00100/01000/01000/01000',
    8: '01110/10001/10001/01110/10001/10001/01110', 9: '01110/10001/10001/01111/00001/00010/01100',
    '-': '00000/00000/00000/11111/00000/00000/00000', '.': '00000/00000/00000/00000/00000/00000/00100',
    _: '00000/00000/00000/00000/00000/00000/11111', ' ': '00000/00000/00000/00000/00000/00000/00000',
  }).map(([k, v]) => [k, v.split('/')]),
);

// ───────────────────────── face → 40x40 grid ─────────────────────────
const PLACEHOLDER = `<svg xmlns="http://www.w3.org/2000/svg" width="400" height="400" viewBox="0 0 400 400"><rect width="400" height="400" fill="#dcdcdc"/><path d="M30 400C40 320 110 292 200 292S360 320 370 400Z" fill="#5c3a3a"/><rect x="170" y="240" width="60" height="70" fill="#b98c6e"/><ellipse cx="200" cy="170" rx="86" ry="104" fill="#d9ad8c"/><path d="M112 168C104 70 168 52 200 52S300 70 288 168C270 128 238 112 200 112S130 128 112 168Z" fill="#2a1a16"/><ellipse cx="166" cy="186" rx="11" ry="6" fill="#2a1a16"/><ellipse cx="234" cy="186" rx="11" ry="6" fill="#2a1a16"/><path d="M148 166Q166 156 184 166M216 166Q234 156 252 166" stroke="#2a1a16" stroke-width="6" fill="none" stroke-linecap="round"/><path d="M200 190L194 226Q200 232 208 226" stroke="#a9795c" stroke-width="5" fill="none"/><path d="M170 252Q200 272 230 252" stroke="#7a3b32" stroke-width="7" fill="none" stroke-linecap="round"/></svg>`;

async function loadFace() {
  const N = 40;
  const photoPath = path.resolve(ROOT, cfg.photo);
  let src, placeholder = false;
  try { await fs.access(photoPath); src = await fs.readFile(photoPath); }
  catch { placeholder = true; src = Buffer.from(PLACEHOLDER); console.warn(`! ${cfg.photo} not found, drawing a placeholder face. Put your photo there and run npm run render.`); }
  const upright = await sharp(src).rotate().flatten({ background: '#ffffff' }).toBuffer();
  // 1. crop (given or automatic) to a 320x320 working image
  const W = 320;
  let img = sharp(upright);
  const crop = cfg.photoCrop;
  if (crop) {
    const { width, height } = await sharp(upright).metadata();
    img = img.extract({ left: Math.round(crop.left * width), top: Math.round(crop.top * height), width: Math.round(crop.width * width), height: Math.round(crop.height * height) }).resize(W, W, { fit: 'fill' });
  } else {
    img = img.resize(W, W, { fit: 'cover', position: sharp.strategy.attention });
  }
  // 2. local contrast (detail minus a heavy blur) makes eyes, glasses and mouth survive the drop to 40x40,
  //    which matters most on flat or black-and-white photos. photoLocalContrast: 0 turns it off.
  const k = cfg.photoLocalContrast ?? 2.2, keep = cfg.photoKeepTone ?? 0.35;
  const base = await img.removeAlpha().png().toBuffer();
  let prepared;
  if (k > 0) {
    const a = await sharp(base).greyscale().raw().toBuffer();
    const bl = await sharp(base).greyscale().blur(30).raw().toBuffer();
    const out = Buffer.alloc(W * W * 3);
    for (let i = 0; i < W * W; i++) {
      const v = clamp(128 + (a[i] - bl[i]) * k + (bl[i] - 128) * keep, 0, 255);
      out[i * 3] = out[i * 3 + 1] = out[i * 3 + 2] = v;
    }
    prepared = await sharp(out, { raw: { width: W, height: W, channels: 3 } }).resize(N, N, { kernel: 'lanczos3' }).png().toBuffer();
  } else {
    prepared = await sharp(base).resize(N, N, { kernel: 'lanczos3' }).png().toBuffer();
  }
  const rgb = await sharp(prepared).raw().toBuffer();
  const lumOf = (i) => (0.2126 * rgb[i * 3] + 0.7152 * rgb[i * 3 + 1] + 0.0722 * rgb[i * 3 + 2]) / 255;
  const empty = new Uint8Array(N * N);
  const poly = cfg.photoPolygon; // silhouette as [x, y] fractions of the WHOLE photo: cells outside it stay empty
  const inside = (px, py) => { let ins = false; for (let a = 0, b = poly.length - 1; a < poly.length; b = a++) { const [xa, ya] = poly[a], [xb, yb] = poly[b]; if (ya > py !== yb > py && px < ((xb - xa) * (py - ya)) / (yb - ya) + xa) ins = !ins; } return ins; };
  const mask = cfg.photoMask; // {cx, cy, rx, ry} as fractions of the cropped photo: cells outside the ellipse stay empty
  if (poly && crop) {
    for (let y = 0; y < N; y++) for (let x = 0; x < N; x++) {
      const px = crop.left + ((x + 0.5) / N) * crop.width, py = crop.top + ((y + 0.5) / N) * crop.height;
      if (!inside(px, py)) empty[y * N + x] = 1;
    }
  } else if (mask) {
    for (let y = 0; y < N; y++) for (let x = 0; x < N; x++) {
      const dx = ((x + 0.5) / N - mask.cx) / mask.rx, dy = ((y + 0.5) / N - mask.cy) / mask.ry;
      if (dx * dx + dy * dy > 1) empty[y * N + x] = 1;
    }
  } else {
    // plain background = cells close to the border colour that connect to the border
    const border = [];
    for (let i = 0; i < N; i++) border.push(i, (N - 1) * N + i, i * N, i * N + N - 1);
    const med = (ch) => { const a = border.map((p) => rgb[p * 3 + ch]).sort((x, y) => x - y); return a[a.length >> 1]; };
    const bg = [med(0), med(1), med(2)];
    const dist = (i) => Math.hypot(rgb[i * 3] - bg[0], rgb[i * 3 + 1] - bg[1], rgb[i * 3 + 2] - bg[2]);
    const T = cfg.photoBackgroundThreshold ?? 42;
    const stack = [];
    for (const p of border) if (!empty[p] && dist(p) < T) { empty[p] = 1; stack.push(p); }
    while (stack.length) {
      const p = stack.pop(), x = p % N, y = (p / N) | 0;
      for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
        const nx = x + dx, ny = y + dy;
        if (nx < 0 || ny < 0 || nx >= N || ny >= N) continue;
        const q = ny * N + nx;
        if (!empty[q] && dist(q) < T) { empty[q] = 1; stack.push(q); }
      }
    }
  }
  // spread the tones evenly over the shades (histogram equalisation) so low-contrast photos still read as a face
  const idx = [];
  for (let i = 0; i < N * N; i++) if (!empty[i]) idx.push(i);
  idx.sort((p, q) => lumOf(p) - lumOf(q));
  const lum = new Float32Array(N * N);
  const eq = cfg.photoEqualize ?? 0.85;
  idx.forEach((cell, rank) => {
    const lin = lumOf(cell);
    lum[cell] = eq * (rank / Math.max(idx.length - 1, 1)) + (1 - eq) * lin;
  });
  return { N, empty, lum, placeholder };
}

// ───────────────────────── data (real or sample) ─────────────────────────
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const dayNum = (d) => { const [y, m, dd] = d.split('-').map(Number); return Date.UTC(y, m - 1, dd) / 864e5; };
const fmtDate = (d) => { const [y, m, dd] = d.split('-').map(Number); return `${MONTHS[m - 1]} ${dd}, ${y}`; };
const isoOf = (n) => new Date(n * 864e5).toISOString().slice(0, 10);

function sampleData() {
  const R = rng(hash32(cfg.username) ^ 0x9e3779b9);
  const today = Math.floor(Date.now() / 864e5);
  const start = today - 364 - new Date(today * 864e5).getUTCDay();
  const weeks = [];
  let active = true;
  for (let d = start; d <= today; d++) {
    const wi = Math.floor((d - start) / 7);
    if (!weeks[wi]) weeks[wi] = [];
    active = R() < (active ? 0.82 : 0.4);
    const count = active ? 1 + Math.floor(R() * R() * 14) : 0;
    const level = count === 0 ? 0 : count <= 2 ? 1 : count <= 5 ? 2 : count <= 9 ? 3 : 4;
    weeks[wi].push({ date: isoOf(d), count, level, weekday: (d - start) % 7 });
  }
  const total = weeks.flat().reduce((a, d) => a + d.count, 0);
  return {
    sample: true,
    totals: { commits: 842, pullRequests: 57, issues: 23, stars: 34, repos: 18 },
    calendar: { total, weeks },
    languages: [['TypeScript', 5200], ['Dart', 3900], ['Rust', 2300], ['JavaScript', 1500], ['Python', 900], ['HTML', 500], ['CSS', 300]].map(([name, size]) => ({ name, size })),
    repos: [],
  };
}
async function loadData() {
  try { return { ...JSON.parse(await fs.readFile(path.join(here, 'data', 'github.json'), 'utf8')), sample: false }; }
  catch { console.warn('! profile/data/github.json not found, using sample data (cards will say "Sample data").'); return sampleData(); }
}

function streaks(days) {
  let best = { len: 0, start: -1, end: -1 }, run = 0, rs = 0;
  days.forEach((d, i) => {
    if (d.count > 0) { if (run === 0) rs = i; run++; if (run > best.len) best = { len: run, start: rs, end: i }; } else run = 0;
  });
  let i = days.length - 1;
  if (i >= 0 && days[i].count === 0) i--; // today may simply not have happened yet
  const end = i;
  let len = 0;
  while (i >= 0 && days[i].count > 0) { len++; i--; }
  return { best, cur: { len, start: i + 1, end } };
}

// ───────────────────────── 1. header ─────────────────────────
async function headerCard(mode, face) {
  const name = cfg.name.toUpperCase();
  const c = makeCard('header', 1280, 420, mode, 12, `${cfg.name}. ${cfg.role}. ${cfg.location}.`);
  frame(c);
  const t = c.t;
  // face: 40x40 rounded squares, 7 shades; shades flip with the theme so it reads as a face in both
  const { N } = face, cell = 9, fx = 30, fy = 30;
  const shades = ramp(t.levels, 7);
  c.css.push(shades.map((v, i) => `.f${i}{fill:${v}}`).join(''));
  c.defs.push(`<pattern id="pf" x="${fx}" y="${fy}" width="${cell}" height="${cell}" patternUnits="userSpaceOnUse"><rect x=".9" y=".9" width="7.2" height="7.2" rx="1.8" class="l0"/></pattern>`);
  c.parts.push(`<rect x="${fx}" y="${fy}" width="${N * cell}" height="${N * cell}" fill="url(#pf)"/>`);
  for (let y = 0; y < N; y++) {
    for (let x = 0; x < N; x++) {
      const i = y * N + x;
      if (face.empty[i]) continue;
      const L = face.lum[i];
      const s = mode === 'light' ? Math.round((1 - L) * 6) : Math.round(L * 6);
      const d = 0.1 + Math.hypot(x - 19.5, y - 19.5) * 0.035;
      c.parts.push(`<rect class="f${s} ${anim(c, 'pop', d)}" x="${f(fx + x * cell + 0.9)}" y="${f(fy + y * cell + 0.9)}" width="7.2" height="7.2" rx="1.8"/>`);
    }
  }
  // name: 5x7 pixel letters on a random contribution graph
  const glyphs = [...name].map((ch) => GLYPHS[ch] ?? GLYPHS[' ']);
  const nameCols = glyphs.length * 6 - 1;
  const gx0 = 448, gy0 = 56, gw = 792, rows = 9;
  const cols = Math.max(33, nameCols + 4);
  const pitch = gw / cols, sq = pitch * 0.82, off = (pitch - sq) / 2, rx = Math.min(4, sq * 0.2);
  const col0 = Math.floor((cols - nameCols) / 2), row0 = 1;
  const on = new Set();
  glyphs.forEach((g, gi) => g.forEach((row, y) => [...row].forEach((v, x) => { if (v === '1') on.add(`${col0 + gi * 6 + x},${row0 + y}`); })));
  c.defs.push(`<pattern id="pg" x="${gx0}" y="${gy0}" width="${f(pitch)}" height="${f(pitch)}" patternUnits="userSpaceOnUse"><rect x="${f(off)}" y="${f(off)}" width="${f(sq)}" height="${f(sq)}" rx="${f(rx)}" class="l0"/></pattern>`);
  c.parts.push(`<rect x="${gx0}" y="${gy0}" width="${f(cols * pitch)}" height="${f(rows * pitch)}" fill="url(#pg)"/>`);
  const cellRect = (cx, cy, cls) => `<rect class="${cls}" x="${f(gx0 + cx * pitch + off)}" y="${f(gy0 + cy * pitch + off)}" width="${f(sq)}" height="${f(sq)}" rx="${f(rx)}"/>`;
  const R = rng(hash32(cfg.username));
  for (let r = 0; r < rows; r++) {
    for (let cc = 0; cc < cols; cc++) {
      const v = R();
      if (on.has(`${cc},${r}`)) continue;
      let lvl = v < 0.45 ? 0 : v < 0.75 ? 1 : v < 0.93 ? 2 : 3;
      const near = r >= row0 - 1 && r <= row0 + 7 && cc >= col0 - 1 && cc <= col0 + nameCols;
      if (near) lvl = v < 0.6 ? 0 : 1; // keep the area around the letters quiet so the name reads
      else lvl = Math.min(lvl, 2);
      if (lvl === 0) continue;
      c.parts.push(cellRect(cc, r, `l${lvl} ${anim(c, 'pop', 0.1 + cc * 0.02 + r * 0.015)}`));
    }
  }
  for (const k of on) {
    const [cc, r] = k.split(',').map(Number);
    c.parts.push(cellRect(cc, r, `l4 ${anim(c, 'pop', 0.9 + (cc - col0) * 0.06)}`));
  }
  // soft light sweeping over the lit name squares
  c.defs.push(`<clipPath id="nc">${[...on].map((k) => { const [cc, r] = k.split(',').map(Number); return `<rect x="${f(gx0 + cc * pitch + off)}" y="${f(gy0 + r * pitch + off)}" width="${f(sq)}" height="${f(sq)}" rx="${f(rx)}"/>`; }).join('')}</clipPath>`);
  c.defs.push('<linearGradient id="sw" x1="0" y1="0" x2="1" y2="0"><stop offset="0" stop-color="#fff" stop-opacity="0"/><stop offset=".5" stop-color="#fff" stop-opacity=".8"/><stop offset="1" stop-color="#fff" stop-opacity="0"/></linearGradient>');
  const nx0 = gx0 + col0 * pitch, nx1 = gx0 + (col0 + nameCols) * pitch, tr = nx1 - nx0 + 220;
  c.parts.push(`<g clip-path="url(#nc)"><rect class="sweep" x="${f(nx0 - 200)}" y="${f(gy0)}" width="140" height="${f(rows * pitch)}" fill="url(#sw)"/></g>`);
  const sp = (s) => `${((s / c.P) * 100).toFixed(3)}%`, mk = (x) => `transform:translateX(${f(x)}px) skewX(-18deg)`;
  const s1 = 3.8, s2 = 7.6;
  c.css.push(`@keyframes sweep{0%,${sp(s1)}{${mk(0)}}${sp(s1 + 1.7)}{${mk(tr)}}${sp(s1 + 1.71)}{${mk(0)}}${sp(s2)}{${mk(0)}}${sp(s2 + 1.7)}{${mk(tr)}}${sp(s2 + 1.71)}{${mk(0)}}100%{${mk(0)}}}.sweep{animation:sweep ${c.P}s ease-in-out infinite}@keyframes blink{50%{opacity:0}}.blink{animation:blink 1.1s steps(1) infinite}`);
  // role + location
  const rsize = fit(cfg.role.length, gw - 30, 26);
  c.parts.push(txt(c, gx0, 330, cfg.role, { size: rsize, anim: anim(c, 'fade', 2.9) }));
  c.parts.push(`<g class="${anim(c, 'fade', 3.0)}"><rect class="ac blink" x="${f(gx0 + cfg.role.length * CHAR * rsize + 8)}" y="${f(330 - rsize * 0.78)}" width="${f(rsize * 0.5)}" height="${f(rsize * 0.95)}" rx="2"/></g>`);
  c.parts.push(`<rect class="ac ${anim(c, 'pop', 3.2)}" x="${gx0}" y="358" width="12" height="12" rx="3"/>`);
  c.parts.push(txt(c, gx0 + 26, 370, cfg.location, { size: 18, cls: 'm', anim: anim(c, 'fade', 3.3) }));
  return finish(c).then((svg) => ({ svg, alt: c.alt }));
}

// ───────────────────────── 2. about (git log --graph) ─────────────────────────
async function aboutCard(mode) {
  const items = cfg.about, n = items.length;
  const rowH = 66, top = 52, H = top + 22 + n * rowH + 26;
  const c = makeCard('about', 1280, H, mode, 11, `About, as a git log: ${items.map((i) => `${i.message} (${i.when})`).join('; ')}.`);
  frame(c);
  titleBar(c, 'git log --graph --oneline --decorate');
  const x0 = 60, cy = (i) => top + 22 + rowH / 2 + i * rowH, step = 0.55, t0 = 0.4;
  if (n > 1) c.parts.push(`<rect class="l2 ${anim(c, 'growy', t0, { dur: (n - 1) * step + 0.2, ease: 'linear' })}" x="${x0 - 1.5}" y="${cy(0)}" width="3" height="${(n - 1) * rowH}" rx="1.5"/>`);
  items.forEach((it, i) => {
    const y = cy(i), d = t0 + i * step, head = i === 0;
    const hash = crypto.createHash('sha1').update(it.message).digest('hex').slice(0, 7);
    const ns = head ? 22 : 18;
    c.parts.push(`<rect class="${head ? 'ac' : 'l3'} ${anim(c, 'pop', d)}" x="${f(x0 - ns / 2)}" y="${f(y - ns / 2)}" width="${ns}" height="${ns}" rx="4.5"/>`);
    const dateSize = 18, dateW = it.when.length * CHAR * dateSize;
    const list = [{ s: hash + ' ', cls: 'ac' }];
    if (head) list.push({ s: '(', cls: 'ac' }, { s: 'HEAD', cls: 'ac', bold: true }, { s: ' -> ', cls: 'm' }, { s: 'main', cls: 'ac', bold: true }, { s: ') ', cls: 'ac' });
    list.push({ s: it.message, cls: 't' });
    const len = list.reduce((a, r) => a + r.s.length, 0);
    const size = fit(len, 1240 - dateW - 30 - 96, 22);
    c.parts.push(`<g class="${anim(c, 'fade', d + 0.1)}">${runs(c, 96, y + 7, list, { size })}${txt(c, 1240, y + 6, it.when, { size: dateSize, cls: 'm', anchor: 'end' })}</g>`);
  });
  return finish(c).then((svg) => ({ svg, alt: c.alt }));
}

// ───────────────────────── 3. stack ─────────────────────────
function wrapWords(s, max) {
  const lines = [];
  for (const w of s.split(/\s+/)) {
    if (lines.length && (lines[lines.length - 1] + ' ' + w).length <= max) lines[lines.length - 1] += ' ' + w;
    else lines.push(w);
  }
  return lines;
}
async function stackCard(mode) {
  const items = cfg.stack, per = 8, tile = 136, gap = 16, rows = Math.ceil(items.length / per);
  const H = 52 + 20 + rows * tile + (rows - 1) * gap + 28;
  const c = makeCard('stack', 1280, H, mode, 13, `Tech stack: ${items.map((i) => i.name).join(', ')}.`);
  frame(c);
  titleBar(c, 'cat stack.txt');
  items.forEach((it, i) => {
    const col = i % per, row = Math.floor(i / per);
    const x = 40 + col * (tile + gap), y = 72 + row * (tile + gap);
    const lines = wrapWords(it.name, 14);
    const base = lines.length > 1 ? y + 100 : y + 111;
    let g = `<rect class="tile" x="${x}" y="${y}" width="${tile}" height="${tile}" rx="12"/>`;
    g += logo(c, it.icon, x + tile / 2, y + (lines.length > 1 ? 44 : 48), 52);
    lines.forEach((ln, li) => { g += txt(c, x + tile / 2, base + li * 18, ln, { size: 14, anchor: 'middle', bold: true }); });
    c.parts.push(`<g class="${anim(c, 'flip', 0.2 + i * 0.1)}">${g}</g>`);
  });
  return finish(c).then((svg) => ({ svg, alt: c.alt }));
}

// ───────────────────────── 4. stats (towers of blocks, log scale) ─────────────────────────
async function statsCard(mode, data) {
  const T = data.totals;
  const cols = [['commits', T.commits], ['PRs', T.pullRequests], ['issues', T.issues], ['stars', T.stars], ['repos', T.repos]];
  const c = makeCard('stats', 630, 388, mode, 12, `GitHub stats${data.sample ? ' (sample data)' : ''}: ${cols.map(([l, v]) => `${v ?? 0} ${l}`).join(', ')}.`);
  frame(c);
  titleBar(c, `git stats @${cfg.username}`, data.sample);
  const MAXB = 10, bh = 17, bp = 20, bw = 60, base = 322, colW = (630 - 64) / cols.length;
  const maxV = Math.max(...cols.map(([, v]) => v ?? 0), 1), ref = Math.max(maxV, 100);
  const nb = (v) => (v > 0 ? clamp(Math.round((MAXB * Math.log1p(v)) / Math.log1p(ref)), 1, MAXB) : 0);
  cols.forEach(([label, raw], i) => {
    const v = raw ?? 0, n = nb(v), cx = 32 + colW * (i + 0.5), x = cx - bw / 2, d0 = 0.3 + i * 0.18;
    for (let j = 0; j < MAXB; j++) c.parts.push(`<rect class="l0" x="${f(x)}" y="${base - (j + 1) * bp + 1.5}" width="${bw}" height="${bh}" rx="3"/>`);
    for (let j = 0; j < n; j++) {
      const lvl = Math.min(4, 1 + Math.floor((j * 4) / Math.max(n, 1)));
      c.parts.push(`<rect class="l${lvl} ${anim(c, 'drop', d0 + j * 0.06)}" x="${f(x)}" y="${base - (j + 1) * bp + 1.5}" width="${bw}" height="${bh}" rx="3"/>`);
    }
    c.parts.push(txt(c, cx, base - n * bp - 8, fmtNum(v), { size: 22, bold: true, anchor: 'middle', anim: anim(c, 'fade', d0 + n * 0.06 + 0.15) }));
    c.parts.push(txt(c, cx, base + 28, label, { size: 15, cls: 'm', anchor: 'middle', anim: anim(c, 'fade', d0) }));
  });
  return finish(c).then((svg) => ({ svg, alt: c.alt }));
}

// ───────────────────────── 5. languages (10x10, 1 square = 1%) ─────────────────────────
function breakdown(langs) {
  const total = langs.reduce((a, l) => a + l.size, 0);
  if (!total) return [];
  const top = langs.slice(0, 5);
  const rows = top.map((l) => ({ name: l.name, size: l.size }));
  const other = total - top.reduce((a, l) => a + l.size, 0);
  if (other > 0) rows.push({ name: 'Other', size: other, other: true });
  rows.forEach((r) => { r.pct = (r.size / total) * 100; });
  const fl = rows.map((r) => Math.floor(r.pct));
  const order = rows.map((r, i) => [r.pct - Math.floor(r.pct), i]).sort((a, b) => b[0] - a[0]);
  for (let k = 0, rem = 100 - fl.reduce((a, b) => a + b, 0); k < rem; k++) fl[order[k % order.length][1]]++;
  rows.forEach((r, i) => { r.squares = fl[i]; });
  return rows;
}
async function languagesCard(mode, data) {
  const rows = breakdown(data.languages ?? []);
  const c = makeCard('languages', 630, 388, mode, 13, `Top languages${data.sample ? ' (sample data)' : ''}: ${rows.map((r) => `${r.name} ${r.pct.toFixed(1)}%`).join(', ') || 'none yet'}.`);
  frame(c);
  titleBar(c, 'linguist --breakdown', data.sample);
  const sq = 24, pt = 28, gx = 32, gy = 76;
  c.defs.push(`<pattern id="lg" x="${gx}" y="${gy}" width="${pt}" height="${pt}" patternUnits="userSpaceOnUse"><rect width="${sq}" height="${sq}" rx="4" class="l0"/></pattern>`);
  c.parts.push(`<rect x="${gx}" y="${gy}" width="${pt * 10 - 4}" height="${pt * 10 - 4}" fill="url(#lg)"/>`);
  const cls = (r, i) => (r.other ? 'ot' : ['l4', 'l3', 'l2', 'l1', 'm'][i]);
  let k = 0;
  rows.forEach((r, i) => {
    const start = k;
    for (let s = 0; s < r.squares; s++, k++) {
      c.parts.push(`<rect class="${cls(r, i)} ${anim(c, 'pop', 0.3 + k * 0.022)}" x="${gx + (k % 10) * pt}" y="${gy + Math.floor(k / 10) * pt}" width="${sq}" height="${sq}" rx="4"/>`);
    }
    const y = 100 + i * 40, name = r.name.length > 12 ? r.name.slice(0, 11) + '…' : r.name;
    c.parts.push(`<g class="${anim(c, 'fade', 0.3 + start * 0.022)}"><rect class="${cls(r, i)}" x="352" y="${y - 14}" width="18" height="18" rx="4"/>${txt(c, 382, y, name, { size: 17 })}${txt(c, 602, y, r.pct.toFixed(1) + '%', { size: 17, cls: 'm', anchor: 'end' })}</g>`);
  });
  if (!rows.length) c.parts.push(txt(c, 352, 114, 'No language data yet', { size: 16, cls: 'm', anim: anim(c, 'fade', 0.4) }));
  return finish(c).then((svg) => ({ svg, alt: c.alt }));
}

// ───────────────────────── 6. streak ─────────────────────────
async function streakCard(mode, data) {
  const weeks = data.calendar.weeks, days = weeks.flat();
  const { best, cur } = streaks(days);
  const first = days[0]?.date, last = days[days.length - 1]?.date;
  const range = (s) => (s.len ? (s.len === 1 ? fmtDate(days[s.start].date) : `${fmtDate(days[s.start].date)} – ${fmtDate(days[s.end].date)}`) : 'No active streak');
  const unit = (n) => `${n} ${n === 1 ? 'day' : 'days'}`;
  const total = data.calendar.total ?? days.reduce((a, d) => a + d.count, 0);
  const c = makeCard('streak', 1280, 316, mode, 14, `Contributions${data.sample ? ' (sample data)' : ''}: ${total} in the last year. Current streak ${unit(cur.len)}. Longest streak ${unit(best.len)}.`);
  frame(c);
  titleBar(c, 'git log --since="1 year ago"', data.sample);
  const nW = weeks.length, pitch = Math.min(17, 900 / nW), sq = pitch - 3, gx = 40, gy = 112;
  const colOf = new Map();
  weeks.forEach((w, wi) => w.forEach((d) => colOf.set(d.date, [wi, d.weekday])));
  // month labels
  let prev = -1;
  weeks.forEach((w, wi) => {
    const m = Number(w[0].date.slice(5, 7));
    if (m !== prev) {
      if (!(wi === 0 && weeks[3] && Number(weeks[3][0].date.slice(5, 7)) !== m)) c.parts.push(txt(c, gx + wi * pitch, 102, MONTHS[m - 1], { size: 12, cls: 'm', anim: anim(c, 'fade', wi * 0.02) }));
      prev = m;
    }
  });
  days.forEach((d) => {
    const [wi, wd] = colOf.get(d.date);
    c.parts.push(`<rect class="l${d.level} ${anim(c, 'pop', 0.1 + wi * 0.02 + wd * 0.01)}" x="${f(gx + wi * pitch)}" y="${f(gy + wd * pitch)}" width="${f(sq)}" height="${f(sq)}" rx="3"/>`);
  });
  const run = best.len ? days.slice(best.start, best.end + 1) : [];
  const stepT = Math.min(0.09, 3.2 / Math.max(run.length, 1));
  run.forEach((d, k) => {
    const [wi, wd] = colOf.get(d.date);
    c.parts.push(`<rect class="sk ${anim(c, 'pop', 1.6 + k * stepT)}" x="${f(gx + wi * pitch - 0.8)}" y="${f(gy + wd * pitch - 0.8)}" width="${f(sq + 1.6)}" height="${f(sq + 1.6)}" rx="3.5"/>`);
  });
  // legend
  const gEnd = gx + nW * pitch - (pitch - sq), ly = 270;
  let lg = `<rect class="sk" x="${gx}" y="${ly - 11}" width="12" height="12" rx="3"/>` + txt(c, gx + 20, ly, 'longest streak', { size: 13, cls: 'm' });
  const lx = gEnd - (4 * CHAR * 13 + 8 + 5 * 17 + 8 + 4 * CHAR * 13);
  lg += txt(c, lx, ly, 'Less', { size: 13, cls: 'm' });
  for (let l = 0; l < 5; l++) lg += `<rect class="l${l}" x="${f(lx + 4 * CHAR * 13 + 8 + l * 17)}" y="${ly - 12}" width="14" height="14" rx="3"/>`;
  lg += txt(c, lx + 4 * CHAR * 13 + 8 + 5 * 17 + 8, ly, 'More', { size: 13, cls: 'm' });
  c.parts.push(`<g class="${anim(c, 'fade', 0.6)}">${lg}</g>`);
  // totals beside the graph
  const dx = gEnd + 30, sx = dx + 32;
  c.parts.push(`<rect class="bd" x="${f(dx)}" y="76" width="1.5" height="212"/>`);
  const blocks = [
    ['Total contributions', fmtNum(total), first && last ? `${fmtDate(first)} – ${fmtDate(last)}` : ''],
    ['Current streak', unit(cur.len), range(cur)],
    ['Longest streak', unit(best.len), range(best)],
  ];
  blocks.forEach(([label, value, sub], i) => {
    const y = 92 + i * 74, d = 0.5 + i * 0.25;
    const avail = 1252 - sx;
    c.parts.push(`<g class="${anim(c, 'fade', d)}">${txt(c, sx, y, label, { size: 13, cls: 'm' })}${txt(c, sx, y + 32, value, { size: fit(value.length, avail, 32), cls: 'ac', bold: true })}${txt(c, sx, y + 52, sub, { size: fit(sub.length, avail, 13), cls: 'm' })}</g>`);
  });
  return finish(c).then((svg) => ({ svg, alt: c.alt }));
}

// ───────────────────────── 7. projects ─────────────────────────
async function projectsHeadingCard(mode) {
  const c = makeCard('projects', 1280, 110, mode, 10, `Projects. ${cfg.projectsIntro}`);
  frame(c);
  titleBar(c, 'ls ~/projects');
  c.parts.push(txt(c, 40, 90, cfg.projectsIntro, { size: 22, anim: anim(c, 'fade', 0.4) }));
  const n = cfg.projects.length, w = `${n} ${n === 1 ? 'project' : 'projects'}`.length * CHAR * 16;
  c.parts.push(txt(c, 1240, 90, `${n} ${n === 1 ? 'project' : 'projects'}`, { size: 16, cls: 'm', anchor: 'end', anim: anim(c, 'fade', 0.6) }));
  void w;
  return finish(c).then((svg) => ({ svg, alt: c.alt }));
}
function starPoints(cx, cy, r) {
  return Array.from({ length: 10 }, (_, i) => { const a = -Math.PI / 2 + (i * Math.PI) / 5, rr = i % 2 ? r * 0.45 : r; return `${f(cx + rr * Math.cos(a))},${f(cy + rr * Math.sin(a))}`; }).join(' ');
}
async function projectCard(mode, p, idx, data) {
  const H = 200;
  const c = makeCard(`project-${slug(p.name)}`, 630, H, mode, 11 + (idx % 2), `${p.name}: ${p.description}${p.language ? ' Language: ' + p.language + '.' : ''} Tags: ${p.tags.join(', ')}.`);
  frame(c);
  // little 3x3 square avatar derived from the repo name
  const R = rng(hash32(p.name));
  for (let r = 0; r < 3; r++) for (let q = 0; q < 3; q++) {
    const lvl = 1 + Math.floor(R() * 4);
    c.parts.push(`<rect class="l${lvl} ${anim(c, 'pop', 0.1 + (r + q) * 0.08)}" x="${32 + q * 14}" y="${28 + r * 14}" width="12" height="12" rx="3"/>`);
  }
  c.parts.push(txt(c, 88, 58, p.name, { size: fit(p.name.length, 380, 26), bold: true, anim: anim(c, 'fade', 0.3) }));
  const repo = (data.repos ?? []).find((r) => r.name.toLowerCase() === p.name.toLowerCase());
  if (repo && repo.stars > 0) {
    const s = String(repo.stars), sw = s.length * CHAR * 15;
    c.parts.push(`<g class="${anim(c, 'fade', 0.5)}"><polygon class="ac" points="${starPoints(630 - 32 - sw - 14, 49, 8)}"/>${txt(c, 630 - 32, 55, s, { size: 15, cls: 'm', anchor: 'end' })}</g>`);
  }
  let lines = wrapWords(p.description, 58);
  if (lines.length > 2) { lines = lines.slice(0, 2); lines[1] = lines[1].slice(0, 57) + '…'; }
  lines.forEach((ln, i) => c.parts.push(txt(c, 32, 102 + i * 24, ln, { size: 16, cls: 'm', anim: anim(c, 'fade', 0.5) })));
  let x = 32;
  const rowY = H - 48;
  if (p.language) {
    c.parts.push(`<g class="${anim(c, 'fade', 0.6)}"><rect class="ac" x="32" y="${rowY + 7}" width="12" height="12" rx="3"/>${txt(c, 52, rowY + 18, p.language, { size: 14, cls: 't' })}</g>`);
    x = 52 + p.language.length * CHAR * 14 + 22;
  }
  p.tags.forEach((tag, i) => {
    const w = tag.length * CHAR * 13 + 20;
    if (x + w > 630 - 32) return;
    c.parts.push(`<g class="${anim(c, 'pop', 0.7 + i * 0.1)}"><rect class="pill" x="${f(x)}" y="${rowY}" width="${f(w)}" height="26" rx="6"/>${txt(c, x + w / 2, rowY + 18, tag, { size: 13, cls: 'm', anchor: 'middle' })}</g>`);
    x += w + 8;
  });
  return finish(c).then((svg) => ({ svg, alt: c.alt }));
}

// ───────────────────────── 8. link buttons ─────────────────────────
async function linkCard(mode, l, i) {
  const c = makeCard(`link-${slug(l.label)}`, 240, 96, mode, 10, `${l.label}: ${l.sub}`);
  frame(c);
  let g = `<rect class="tile" x="16" y="20" width="56" height="56" rx="12"/>` + logo(c, l.icon, 44, 48, 30);
  g += txt(c, 86, 47, l.label, { size: fit(l.label.length, 140, 22), bold: true });
  g += txt(c, 86, 69, l.sub, { size: fit(l.sub.length, 140, 14), cls: 'm' });
  c.parts.push(`<g class="${anim(c, 'flip', 0.1 + i * 0.12)}">${g}</g>`);
  return finish(c).then((svg) => ({ svg, alt: c.alt }));
}

// ───────────────────────── 9. footer ─────────────────────────
async function footerCard(mode) {
  const c = makeCard('footer', 1280, 170, mode, 12, 'git push origin main: Everything up-to-date.');
  frame(c);
  c.parts.push(runs(c, 40, 50, [{ s: '$ ', cls: 'ac', bold: true }, { s: 'git push origin main', cls: 't' }], { size: 22, anim: anim(c, 'fade', 0.2) }));
  const n = 52, pt = 20, bx = 40, by = 72;
  c.defs.push(`<pattern id="bar" x="${bx}" y="${by}" width="${pt}" height="${pt}" patternUnits="userSpaceOnUse"><rect width="16" height="16" rx="3.5" class="l0"/></pattern>`);
  c.parts.push(`<rect x="${bx}" y="${by}" width="${n * pt - 4}" height="16" fill="url(#bar)"/>`);
  for (let i = 0; i < n; i++) {
    c.parts.push(`<rect class="l${1 + Math.floor((i / n) * 4)} ${anim(c, 'pop', 0.7 + i * 0.045)}" x="${bx + i * pt}" y="${by}" width="16" height="16" rx="3.5"/>`);
  }
  c.parts.push(txt(c, 1240, by + 14, '100%', { size: 18, cls: 'm', anchor: 'end', anim: anim(c, 'fade', 0.7 + n * 0.045) }));
  c.parts.push(`<rect class="ac ${anim(c, 'pop', 0.9 + n * 0.045)}" x="40" y="118" width="16" height="16" rx="3.5"/>`);
  c.parts.push(txt(c, 70, 133, 'Everything up-to-date', { size: 22, bold: true, anim: anim(c, 'fade', 1.0 + n * 0.045) }));
  return finish(c).then((svg) => ({ svg, alt: c.alt }));
}

// ───────────────────────── run ─────────────────────────
const data = await loadData();
const face = await loadFace();

const specs = [
  { id: 'header', layout: 'full', build: (m) => headerCard(m, face) },
  { id: 'about', layout: 'full', build: aboutCard },
  { id: 'stack', layout: 'full', build: stackCard },
  { id: 'stats', layout: 'half', build: (m) => statsCard(m, data) },
  { id: 'languages', layout: 'half', build: (m) => languagesCard(m, data) },
  { id: 'streak', layout: 'full', build: (m) => streakCard(m, data) },
  { id: 'projects', layout: 'full', build: projectsHeadingCard },
  ...cfg.projects.map((p, i) => ({ id: `project-${slug(p.name)}`, layout: 'half', href: p.url, build: (m) => projectCard(m, p, i, data) })),
  ...cfg.links.map((l, i) => ({ id: `link-${slug(l.label)}`, layout: 'btn', href: l.url, build: (m) => linkCard(m, l, i) })),
  { id: 'footer', layout: 'full', build: footerCard },
];

const cardsDir = path.join(here, 'cards');
await fs.rm(cardsDir, { recursive: true, force: true });
await fs.mkdir(cardsDir, { recursive: true });
const alts = {};
let totalBytes = 0;
for (const spec of specs) {
  for (const mode of MODES) {
    const { svg, alt } = await spec.build(mode);
    await fs.writeFile(path.join(cardsDir, `${spec.id}-${mode}.svg`), svg);
    totalBytes += Buffer.byteLength(svg);
    alts[spec.id] ??= alt;
  }
}

// README.md: <picture> switches light/dark, every image has alt text
const rel = (id, mode) => `profile/cards/${id}-${mode}.svg`;
const pic = (spec, width) => {
  const alt = esc(alts[spec.id]);
  const p = `<picture><source media="(prefers-color-scheme: dark)" srcset="${rel(spec.id, 'dark')}"><img src="${rel(spec.id, 'light')}" alt="${alt}" width="${width}"></picture>`;
  return spec.href ? `<a href="${esc(spec.href)}">${p}</a>` : p;
};
const by = (pred) => specs.filter(pred);
const projects = by((s) => s.id.startsWith('project-'));
const links = by((s) => s.id.startsWith('link-'));
const btnWidth = Math.floor(92 / Math.max(links.length, 1)); // 4 buttons -> 23%, 5 buttons -> 18%
const lines = [];
for (const id of ['header', 'about', 'stack']) lines.push(pic(specs.find((s) => s.id === id), '100%'));
lines.push(['stats', 'languages'].map((id) => pic(specs.find((s) => s.id === id), '49%')).join(' '));
lines.push(pic(specs.find((s) => s.id === 'streak'), '100%'));
lines.push(pic(specs.find((s) => s.id === 'projects'), '100%'));
for (let i = 0; i < projects.length; i += 2) lines.push(projects.slice(i, i + 2).map((s) => pic(s, '49%')).join(' '));
lines.push(links.map((s) => pic(s, `${btnWidth}%`)).join(' '));
lines.push(pic(specs.find((s) => s.id === 'footer'), '100%'));
const readme = `<!-- Generated by profile/render.mjs. Edit profile/config.json, not this file. -->\n<div align="center">\n${lines.join('\n')}\n</div>\n`;
await fs.writeFile(path.join(ROOT, 'README.md'), readme);

console.log(`Rendered ${specs.length * 2} SVG cards (${(totalBytes / 1024).toFixed(0)} KB) and README.md${data.sample ? ' using SAMPLE data' : ' using fetched data'}${face.placeholder ? ' with a PLACEHOLDER face' : ''}.`);
