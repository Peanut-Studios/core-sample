// Risograph print helpers for the canvas: paper grain, halftone screens per ink,
// uneven ink coverage, icon silhouettes with misregistration, multiply overprint.
// No game rules here. Used by scene.js and tools/cover.html.
import { ICONS, ICON_BOX } from './icons.js';

export const FONT_HEAD = "'Archivo Black', 'Arial Black', sans-serif";
export const FONT_MONO = "'Space Mono', ui-monospace, monospace";

// Loads the print fonts into document.fonts so canvas text and DOM floaters can use them.
let fontsPromise = null;
export function loadFonts() {
  if (fontsPromise) return fontsPromise;
  if (typeof document === 'undefined' || typeof FontFace === 'undefined') return (fontsPromise = Promise.resolve());
  const list = [
    ['Archivo Black', 'ArchivoBlack-Regular.ttf', '400'],
    ['Space Mono', 'SpaceMono-Regular.ttf', '400'],
    ['Space Mono', 'SpaceMono-Bold.ttf', '700'],
  ];
  fontsPromise = Promise.all(list.map(([fam, file, weight]) => {
    const f = new FontFace(fam, `url(${new URL(`../assets/fonts/${file}`, import.meta.url)})`, { weight });
    return f.load().then((ff) => { document.fonts.add(ff); }).catch(() => {});
  }));
  return fontsPromise;
}

// ---------- colour ----------
export function hexToRgb(hex) {
  const h = hex.replace('#', '');
  const n = parseInt(h.length === 3 ? h.split('').map((c) => c + c).join('') : h, 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}
export const rgbToHex = (r, g, b) => `#${[r, g, b].map((v) => Math.max(0, Math.min(255, Math.round(v))).toString(16).padStart(2, '0')).join('')}`;
// The colour two inks make when printed on top of each other.
export function multiplyHex(a, b) {
  const x = hexToRgb(a), y = hexToRgb(b);
  return rgbToHex((x[0] * y[0]) / 255, (x[1] * y[1]) / 255, (x[2] * y[2]) / 255);
}
export function mixHex(a, b, t) {
  const x = hexToRgb(a), y = hexToRgb(b);
  return rgbToHex(x[0] + (y[0] - x[0]) * t, x[1] + (y[1] - x[1]) * t, x[2] + (y[2] - x[2]) * t);
}
export function rgba(hex, alpha) {
  const [r, g, b] = hexToRgb(hex);
  return `rgba(${r},${g},${b},${alpha})`;
}
// Full palette for a planet: the two inks, paper, dark, and their overprints.
export function palette(inks = {}) {
  const p = { a: inks.a || '#ff48b0', b: inks.b || '#0078bf', paper: inks.paper || '#f4ead6', dark: inks.dark || '#1d1a24' };
  p.ab = multiplyHex(p.a, p.b);
  p.paperDeep = mixHex(p.paper, p.dark, 0.08);
  return p;
}

// ---------- hashing / noise ----------
export function hash2(x, y, s = 0) {
  let h = (x * 374761393 + y * 668265263 + s * 2147483647) | 0;
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  h ^= h >>> 16;
  return (h >>> 0) / 4294967296;
}

const mk = (w, h) => {
  const c = document.createElement('canvas');
  c.width = Math.max(1, Math.ceil(w)); c.height = Math.max(1, Math.ceil(h));
  return c;
};
export const makeCanvas = mk;

// Paper grain tile (device pixels): warm fibres, specks, tone variation. Drawn with multiply.
export function grainTile(size = 256, seed = 1) {
  const c = mk(size, size);
  const g = c.getContext('2d');
  const img = g.createImageData(size, size);
  let s = seed * 9301 + 49297;
  const rnd = () => { s = (s * 16807) % 2147483647; return s / 2147483647; };
  for (let i = 0; i < size * size; i++) {
    const n = rnd();
    let v = 255 - n * n * 26; // mostly light, a few darker grains
    if (n > 0.995) v -= 40;
    img.data[i * 4] = v; img.data[i * 4 + 1] = v - 2; img.data[i * 4 + 2] = v - 7; img.data[i * 4 + 3] = 255;
  }
  g.putImageData(img, 0, 0);
  // fibres
  g.globalCompositeOperation = 'multiply';
  for (let i = 0; i < size / 6; i++) {
    const x = rnd() * size, y = rnd() * size, a = rnd() * Math.PI, l = 3 + rnd() * 10;
    g.strokeStyle = `rgba(120,100,70,${0.05 + rnd() * 0.08})`;
    g.lineWidth = 0.6;
    g.beginPath(); g.moveTo(x, y); g.quadraticCurveTo(x + Math.cos(a) * l * 0.5 + rnd() * 2, y + Math.sin(a) * l * 0.5, x + Math.cos(a) * l, y + Math.sin(a) * l); g.stroke();
  }
  return c;
}

// White specks where ink did not take (drawn with 'screen' over inked areas).
export function speckTile(size = 256, seed = 2) {
  const c = mk(size, size);
  const g = c.getContext('2d');
  let s = seed * 7919 + 13;
  const rnd = () => { s = (s * 16807) % 2147483647; return s / 2147483647; };
  for (let i = 0; i < size * 0.9; i++) {
    g.fillStyle = `rgba(255,255,255,${0.25 + rnd() * 0.5})`;
    const r = 0.4 + rnd() * 1.1;
    g.beginPath(); g.arc(rnd() * size, rnd() * size, r, 0, Math.PI * 2); g.fill();
  }
  return c;
}

// Soft low-frequency noise (alpha) for uneven ink coverage. w/h in device px.
export function coverageNoise(w, h, cells = 18, seed = 3, strength = 0.35) {
  const small = mk(cells, Math.max(2, Math.round((cells * h) / w)));
  const g = small.getContext('2d');
  const img = g.createImageData(small.width, small.height);
  for (let i = 0; i < small.width * small.height; i++) {
    const n = hash2(i, seed, 11);
    const v = Math.max(0, n - 0.35) / 0.65;
    img.data[i * 4 + 3] = Math.round(v * v * 255 * strength);
  }
  g.putImageData(img, 0, 0);
  const c = mk(w, h);
  const cg = c.getContext('2d');
  cg.imageSmoothingEnabled = true;
  cg.imageSmoothingQuality = 'high';
  cg.drawImage(small, 0, 0, w, h);
  return c;
}

// Coverage noise for one horizontal strip of a tall sheet: rows are hashed by their global
// index so strips rendered separately (cached ground chunks) join without a seam.
// w/h in device px; rows = noise rows inside the strip; row0 = global index of the first.
export function coverageNoiseRows(w, h, cells, rows, row0, seed = 3, strength = 0.35) {
  const small = mk(cells, rows + 1);
  const g = small.getContext('2d');
  const img = g.createImageData(cells, rows + 1);
  for (let j = 0; j <= rows; j++) {
    for (let i = 0; i < cells; i++) {
      const n = hash2(i, row0 + j, seed * 31 + 11);
      const v = Math.max(0, n - 0.35) / 0.65;
      img.data[(j * cells + i) * 4 + 3] = Math.round(v * v * 255 * strength);
    }
  }
  g.putImageData(img, 0, 0);
  const c = mk(w, h);
  const cg = c.getContext('2d');
  cg.imageSmoothingEnabled = true;
  cg.imageSmoothingQuality = 'high';
  const ch = h / rows, cw = w / (cells - 1);
  // pixel centres land on row boundaries: the strip's first and last rows match its neighbours
  cg.drawImage(small, -cw / 2, -ch / 2, w + cw, h + ch);
  return c;
}

// ---------- halftone screens ----------
// A pattern of ink dots: density 0..1 = share of the area inked. spacing in logical px.
// The pattern is anchored to the user-space origin at fill time (draw in world coords for seamless fills).
const patCache = new Map();
export function halftone(ctx, color, density, k = 1, angle = 15, spacing = 3) {
  const d = Math.max(0, Math.min(1, Math.round(density * 20) / 20));
  const key = `${color}|${d}|${angle}|${spacing}|${k.toFixed(2)}`;
  let p = patCache.get(key);
  if (p) return p;
  const S = Math.max(4, Math.round(spacing * k * 1.4142));
  const c = mk(S, S);
  const g = c.getContext('2d');
  g.fillStyle = color;
  if (d >= 0.98) g.fillRect(0, 0, S, S);
  else if (d > 0) {
    if (d <= 0.62) {
      const r = S * Math.sqrt(d / (2 * Math.PI));
      for (const [x, y] of [[S / 2, S / 2], [0, 0], [S, 0], [0, S], [S, S]]) { g.beginPath(); g.arc(x, y, r, 0, Math.PI * 2); g.fill(); }
    } else {
      g.fillRect(0, 0, S, S);
      g.globalCompositeOperation = 'destination-out';
      const r = S * Math.sqrt((1 - d) / (2 * Math.PI)) * 1.08;
      for (const [x, y] of [[S / 2, 0], [0, S / 2], [S, S / 2], [S / 2, S]]) { g.beginPath(); g.arc(x, y, r, 0, Math.PI * 2); g.fill(); }
    }
  }
  p = ctx.createPattern(c, 'repeat');
  const scale = (spacing * 1.4142) / S;
  p.setTransform(new DOMMatrix().rotateSelf(angle + 45).scaleSelf(scale, scale));
  patCache.set(key, p);
  return p;
}
// Screen angles like a real two-drum print.
export const ANGLE = { a: 15, b: 75, dark: 45, ab: 30 };

// Diagonal line screen (for bedrock and hatching).
export function hatch(ctx, color, k = 1, gap = 3, width = 1, angle = 45) {
  const key = `h|${color}|${gap}|${width}|${angle}|${k.toFixed(2)}`;
  let p = patCache.get(key);
  if (p) return p;
  const S = Math.max(3, Math.round(gap * k));
  const c = mk(S, S);
  const g = c.getContext('2d');
  g.fillStyle = color;
  g.fillRect(0, 0, S, Math.max(1, Math.round(width * k)));
  p = ctx.createPattern(c, 'repeat');
  p.setTransform(new DOMMatrix().rotateSelf(angle).scaleSelf(gap / S, gap / S));
  patCache.set(key, p);
  return p;
}

// ---------- icons ----------
const pathCache = new Map();
export function iconPath(name) {
  let p = pathCache.get(name);
  if (!p) {
    const d = ICONS[name] || ICONS.ore || '';
    p = new Path2D(d);
    pathCache.set(name, p);
  }
  return p;
}
export const hasIcon = (name) => !!ICONS[name];

// Runs fn with the context set up so an icon of `size` logical px is centred on (cx, cy),
// rotated by rot radians and mirrored when flip. Path coords are the 512 icon box.
export function withIcon(ctx, cx, cy, size, rot, flip, fn) {
  const s = size / ICON_BOX;
  ctx.save();
  ctx.translate(cx, cy);
  if (rot) ctx.rotate(rot);
  ctx.scale(flip ? -s : s, s);
  ctx.translate(-ICON_BOX / 2, -ICON_BOX / 2);
  fn(s);
  ctx.restore();
}

// Flat icon in one colour.
export function drawIcon(ctx, name, cx, cy, size, color, rot = 0, flip = false) {
  const p = iconPath(name);
  withIcon(ctx, cx, cy, size, rot, flip, () => { ctx.fillStyle = color; ctx.fill(p); });
}

// A printed icon: paper knockout halo, a second-ink shadow slightly off register,
// then the main ink, both multiplied so the overlap makes the third colour.
// opts: { main, shadow, paper, halo (logical px), off: [dx, dy], rot, flip, alpha }
export function drawIconPrint(ctx, name, cx, cy, size, opts) {
  const p = iconPath(name);
  const s = size / ICON_BOX;
  const off = opts.off || [0.9, 0.9];
  const rot = opts.rot || 0, flip = !!opts.flip;
  const prevA = ctx.globalAlpha;
  const prevOp = ctx.globalCompositeOperation;
  if (opts.alpha != null) ctx.globalAlpha = opts.alpha;
  if (opts.paper) {
    withIcon(ctx, cx, cy, size, rot, flip, () => {
      ctx.globalCompositeOperation = 'source-over';
      ctx.fillStyle = opts.paper; ctx.strokeStyle = opts.paper;
      ctx.lineJoin = 'round';
      ctx.lineWidth = ((opts.halo ?? 1.6) * 2) / s;
      ctx.stroke(p); ctx.fill(p);
    });
  }
  ctx.globalCompositeOperation = 'multiply';
  if (opts.shadow) withIcon(ctx, cx + off[0], cy + off[1], size, rot, flip, () => { ctx.fillStyle = opts.shadow; ctx.fill(p); });
  if (opts.main) withIcon(ctx, cx, cy, size, rot, flip, () => { ctx.fillStyle = opts.main; ctx.fill(p); });
  ctx.globalCompositeOperation = prevOp;
  ctx.globalAlpha = prevA;
}

// Hand-printed text: second ink off register under the first.
export function printText(ctx, text, x, y, font, main, shadow, off = [1, 1], align = 'left') {
  ctx.save();
  ctx.font = font;
  ctx.textAlign = align;
  ctx.textBaseline = 'alphabetic';
  ctx.globalCompositeOperation = 'multiply';
  if (shadow) { ctx.fillStyle = shadow; ctx.fillText(text, x + off[0], y + off[1]); }
  ctx.fillStyle = main; ctx.fillText(text, x, y);
  ctx.restore();
}

// A wobbly closed blob (pebbles, boulders, puffs): n points around (cx, cy).
export function blobPath(cx, cy, r, n, seed, wobble = 0.25, path = new Path2D()) {
  const pts = [];
  for (let i = 0; i < n; i++) {
    const a = (i / n) * Math.PI * 2 + hash2(i, seed, 5) * 0.4;
    const rr = r * (1 - wobble + hash2(i, seed, 7) * wobble * 2);
    pts.push([cx + Math.cos(a) * rr, cy + Math.sin(a) * rr]);
  }
  for (let i = 0; i < n; i++) {
    const p0 = pts[i], p1 = pts[(i + 1) % n];
    const mx = (p0[0] + p1[0]) / 2, my = (p0[1] + p1[1]) / 2;
    if (i === 0) path.moveTo(mx, my);
    else path.quadraticCurveTo(p0[0], p0[1], mx, my);
  }
  const p0 = pts[0], p1 = pts[1];
  path.quadraticCurveTo(p0[0], p0[1], (p0[0] + p1[0]) / 2, (p0[1] + p1[1]) / 2);
  path.closePath();
  return path;
}
