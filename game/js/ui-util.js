// Small helpers shared by the interface modules (ui.js, ui-shop.js, ui-modals.js).
import { ICONS } from './icons.js';
import { PLANETS, TILES } from './data.js';

export const $ = (id) => document.getElementById(id);
export const esc = (s) => String(s ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
export const clamp = (v, a, b) => Math.max(a, Math.min(b, v));

// An inline game-icons.net silhouette (512x512 box). Unknown names draw a plain dot.
export function iconSvg(name, cls = '') {
  const d = ICONS[name];
  if (!d) return `<svg class="ico ${cls}" viewBox="0 0 512 512" aria-hidden="true"><circle cx="256" cy="256" r="150"/></svg>`;
  return `<svg class="ico ${cls}" viewBox="0 0 512 512" aria-hidden="true"><path d="${d}"/></svg>`;
}
// <span class="ci"> wrapper used everywhere in the page.
export const ci = (name, cls = '') => `<span class="ci ${cls}">${iconSvg(name)}</span>`;

// Fills every [data-icon] element under root with its icon (once).
export function hydrateIcons(root = document) {
  for (const el of root.querySelectorAll('[data-icon]')) {
    if (el.dataset.iconDone === el.dataset.icon) continue;
    el.innerHTML = iconSvg(el.dataset.icon);
    el.dataset.iconDone = el.dataset.icon;
  }
}

// 1,234 / 123.4K / 12.34M / 1.23B
export function fmt(n) {
  n = Math.floor(Number(n) || 0);
  const a = Math.abs(n);
  if (a < 100000) return n.toLocaleString('en-US');
  if (a < 1e6) return `${(n / 1e3).toFixed(1)}K`;
  if (a < 1e9) return `${(n / 1e6).toFixed(2)}M`;
  return `${(n / 1e9).toFixed(2)}B`;
}
export const money = (n) => `$${fmt(n)}`;
export function clock(s) {
  s = Math.max(0, Math.floor(s));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
}

// Ore ink class: 'a' or 'b' from the tile, dark for specials.
export const inkCls = (tileId) => (TILES[tileId]?.ink === 'b' ? 'b' : TILES[tileId]?.ink === 'a' ? 'a' : 'd');

// Multiply two hex colors (what two overprinted inks make).
function hexRgb(h) { const n = parseInt(h.slice(1), 16); return [(n >> 16) & 255, (n >> 8) & 255, n & 255]; }
export function multiplyHex(a, b) {
  const A = hexRgb(a), B = hexRgb(b);
  return `#${A.map((v, i) => Math.round((v * B[i]) / 255).toString(16).padStart(2, '0')).join('')}`;
}

// Relative luminance (0..1) of a #rrggbb colour.
export function luma(h) {
  const [r, g, b] = hexRgb(h).map((v) => { v /= 255; return v <= 0.03928 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4); });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}
function mixInk(a, b, t) {
  const A = hexRgb(a), B = hexRgb(b);
  return '#' + A.map((v, i) => Math.round(v + (B[i] - v) * t).toString(16).padStart(2, '0')).join('');
}

// Switches the page inks to a planet.
export function applyTheme(planetIndex) {
  const p = PLANETS[planetIndex] || PLANETS[0];
  const r = document.documentElement.style;
  r.setProperty('--ink-a', p.inks.a);
  r.setProperty('--ink-b', p.inks.b);
  // A light ink b (Pyre's yellow) can't carry text on paper: text uses it darkened, and text on it is dark.
  const light = luma(p.inks.b) > 0.6;
  r.setProperty('--ink-b-t', light ? mixInk(p.inks.b, p.inks.dark, 0.5) : p.inks.b);
  r.setProperty('--on-b', light ? p.inks.dark : p.inks.paper);
  r.setProperty('--paper', p.inks.paper);
  r.setProperty('--dark', p.inks.dark);
  r.setProperty('--mix', multiplyHex(p.inks.a, p.inks.b));
  document.querySelector('meta[name="theme-color"]')?.setAttribute('content', p.inks.paper);
  document.body.dataset.planet = p.id;
}

// Value shown for a stat in tooltips (drill power as x, fractions as %, ...).
const PCT = new Set(['heatShield', 'gasFilter', 'armor', 'wreckKeep', 'shopDiscount']);
const MULT = new Set(['drillPower', 'oreMult', 'coreDmg', 'bounty', 'fuelCellBonus', 'crateBonus', 'fossilBonus']);
export function statText(stat, v) {
  if (v == null || Number.isNaN(v)) return '-';
  if (PCT.has(stat)) return `${Math.round(v * 100)}%`;
  if (MULT.has(stat)) return `x${(Math.round(v * 100) / 100).toFixed(2)}`;
  if (stat === 'moveTime') return `${v.toFixed(3)} s/cell`;
  // fuel is units, not seconds: idle burn is 1/s and drilling burns more
  if (stat === 'fuelMax' || stat === 'reserveFuel') return `${Math.round(v)} fuel`;
  if (stat === 'drillFuel' || stat === 'fuelDrain') return `${v.toFixed(2)}/s`;
  if (stat === 'hullRegen') return `${v.toFixed(1)}/s`;
  if (stat === 'droneRate') return `$${(v * 1000).toFixed(2)}/km`;
  if (stat === 'idleCap') return `${Math.round(v)} h`;
  if (stat === 'drillTier') return `tier ${Math.round(v)}`;
  if (stat === 'bombRadius') { const s = Math.round(v) * 2 + 1; return `${s}x${s}`; }
  if (stat === 'oreSense' || stat === 'artifactSense' || stat === 'radar') return `${Math.round(v)} cells`;
  return Number.isInteger(v) ? `${v}` : `${Math.round(v * 100) / 100}`;
}

// One rounding rule for the core everywhere (HUD, dive panel, haul card): the floor of the remaining
// percentage, but never 0% while any HP is left (0% means cracked).
export function corePct(hp, max) {
  if (!(max > 0)) return 0;
  const f = Math.max(0, Math.min(1, hp / max));
  const p = Math.floor(f * 100 + 1e-9);
  return hp > 0 && p < 1 ? 1 : p;
}

// A stat in the units the player feels (tooltips): seconds per dirt cell, fuel units, slots, credits/s.
// ctx: { dirtHard, droneRate(stats) }. Falls back to statText for anything else.
export function unitText(stat, v, ctx = {}) {
  if (v == null || Number.isNaN(v)) return '-';
  const r2 = (n) => (Math.round(n * 100) / 100).toFixed(2);
  switch (stat) {
    case 'drillPower': return `${r2((ctx.dirtHard || 1) / v)} s per dirt cell`;
    case 'fuelMax': return `${Math.round(v)} fuel`;
    case 'reserveFuel': return `+${Math.round(v)} fuel once`;
    case 'drillFuel': return `+${r2(v)} fuel/s drilling`;
    case 'fuelDrain': return `${r2(v)} fuel/s`;
    case 'hullMax': return `${Math.round(v)} hull`;
    case 'cargoMax': return `${Math.floor(v + 1e-9)} slots`;
    case 'bombs': return `${Math.round(v)} bomb${Math.round(v) === 1 ? '' : 's'}/dive`;
    case 'drones': return `${Math.round(v)} drone${Math.round(v) === 1 ? '' : 's'}`;
    case 'hullRegen': return `${r2(v)} hull/s`;
    case 'moveTime': return `${r2(v)} s per open cell`;
    case 'wreckKeep': return `keep ${Math.round(v * 100)}%`;
    case 'oreMult': return `x${r2(v)} ore price`;
    default: return statText(stat, v);
  }
}
// Credits per second, short: 0.04/s, 0.4/s, 12/s, 1,234/s.
export function rateText(r) {
  r = Number(r) || 0;
  if (r >= 10) return `${fmt(r)}/s`;
  if (r >= 1) return `${r.toFixed(1)}/s`;
  return `${r.toFixed(2)}/s`;
}
