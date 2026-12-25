// The play area: a risograph-print renderer for Core Sample. It only draws; the game
// hands it its state (setGame) and its events (handle).
//
// Scene API (the page codes against this):
//   export const VIEW_W = 480, VIEW_H = 270;            // logical size of the play area
//   const scene = new Scene(canvas, floatersEl);         // floatersEl: a div laid exactly over the canvas
//                                                        // (position:absolute; inset:0; pointer-events:none; overflow:hidden)
//   scene.resize(cssW, cssH, dpr)  // call on load and window resize with the canvas's CSS size (16:9);
//                                  // sets the backing store to cssW*dpr (capped) and draws crisp vectors
//   scene.setGame(game)            // keeps a reference; reads game.phase / game.dive / game.meta each draw
//   scene.handle(events)           // feed game.events after every step (particles, shake, flashes, floaters)
//   scene.update(dt); scene.draw() // once per animation frame
//   scene.cssScale                 // CSS px per logical px (for anything the page positions over the canvas)
//
// Look: cream paper, the planet's two inks (PLANETS[i].inks a/b) + dark, halftone screens,
// multiply overprint, one ink slightly off register, paper grain. Ground is rendered in cached
// 8-row chunks (re-rendered only when cells change); live things are drawn on top each frame.
import * as DATA from './data.js';
import {
  palette, halftone, hatch, ANGLE, iconPath, withIcon, drawIconPrint, drawIcon, printText, blobPath,
  hash2, grainTile, speckTile, coverageNoiseRows, makeCanvas, rgba, mixHex, loadFonts, FONT_HEAD, FONT_MONO, hasIcon,
} from './ink.js';

export const VIEW_W = 480;
export const VIEW_H = 270;

const { WORLD, TILES, TILE_IDS, PLANETS } = DATA;
const C = WORLD.cell || 20;
const SURF = WORLD.surfaceRows ?? 3;
const MPR = WORLD.metresPerRow || 2;
const CH = 8; // rows per cached chunk
const EDGE_PAN = 30; // logical px the view slides right when the pod hugs the left wall (HUD gauge)
const DOT = 3.6; // halftone cell of the dirt screens (coarse and light: the ground is calm background)
const MIS = [0.75, 0.55]; // misregistration of ink b, logical px
const HIDDEN = new Set(['ore', 'gas', 'lava', 'fuel', 'crate', 'fossil', 'artifact']);
const TAU = Math.PI * 2;
const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
const tileId = (v) => (typeof v === 'number' ? TILE_IDS[v] : v);
const tileOf = (v) => TILES[tileId(v)] || null;
// Default icons (named here so the importer picks them up).
const ICON = {
  pod: 'drill', drone: 'delivery-drone', dome: 'base-dome', rig: 'oil-rig', dish: 'radar-dish', tank: 'fuel-tank',
  core: 'planet-core', worm: 'earth-worm', gas: 'poison-gas', lava: 'lava', ore: 'ore', rock: 'rock', spark: 'sparkles',
};

export class Scene {
  constructor(canvas, floatersEl) {
    this.canvas = canvas;
    this.ctx = canvas.getContext('2d');
    this.floatersEl = floatersEl || null;
    this.k = Math.max(1, canvas.width / VIEW_W);
    this.cssScale = 1;
    this.game = null;
    this.t = 0;
    this.particles = [];
    this.pickups = [];
    this.floaters = [];
    this.shake = 0;
    this.hurt = 0;
    this.white = 0;
    this.camY = 0;
    this.camX = 0;          // logical px the world is pushed right, to keep the pod clear of the HUD gauge on the left
    this.camInit = false;
    this.blockAt = null;    // { x, y, reason, t }: the cell the pod is pushing into and cannot drill
    this.blockMsgT = -9;    // last time a 'blocked' floater went up (rate limit)
    this.blockMsg = '';
    this.lastHurt = null;   // { label, dmg, f, t }: merges quick repeated hits into one floater
    this.chunks = new Map();
    this.diveRef = null;
    this.trail = [];
    this.startX = 11;
    this.core = null;
    this.vib = 0;
    this.lastDrill = 0;
    this.heatCool = 0;
    this.coreCool = 0;
    this.coreHitT = 0;      // seconds since the last core hit (tremor)
    this.crack = null;      // the core crack sequence (startCrack), drawn over the last dive
    this.crackHold = null;  // () => bool: keep showing the cracked chamber after the sequence (a modal is up)
    this.palKey = -1;
    this.pal = palette();
    this.caches = {};
    this.textures();
    loadFonts().then(() => { this.caches = {}; this.chunks.clear(); });
  }

  // ---------- setup ----------
  resize(cssW, cssH, dpr = (typeof window !== 'undefined' && window.devicePixelRatio) || 1) {
    let k = (cssW * dpr) / VIEW_W;
    k = clamp(k, 1, 4);
    this.canvas.width = Math.round(VIEW_W * k);
    this.canvas.height = Math.round(VIEW_H * k);
    this.cssScale = cssW / VIEW_W;
    if (Math.abs(k - this.k) > 1e-3) { this.k = k; this.chunks.clear(); this.caches = {}; this.layers = null; this.textures(); }
  }

  textures() {
    this.grain = this.ctx.createPattern(grainTile(256, 5), 'repeat');
    this.speck = this.ctx.createPattern(speckTile(256, 9), 'repeat');
  }

  setGame(game) { this.game = game; }

  planet() {
    const i = this.game?.dive?.planet ?? this.game?.meta?.planet ?? 0;
    return PLANETS[clamp(i, 0, PLANETS.length - 1)] || PLANETS[0];
  }

  palette() {
    const i = this.game?.dive?.planet ?? this.game?.meta?.planet ?? 0;
    if (i !== this.palKey) {
      this.palKey = i;
      this.pal = palette(this.planet().inks);
      this.chunks.clear();
      this.caches = {};
    }
    return this.pal;
  }

  // ---------- events ----------
  handle(events) {
    if (!events || !events.length) return;
    const P = this.palette();
    const cx = (x) => x * C + C / 2;
    for (const e of events) {
      switch (e.type) {
        case 'dive-start': this.newDive(); this.beatN = 0; break;
        case 'drill': {
          this.vib = 0.12;
          if (this.t - this.lastDrill > 0.05) {
            this.lastDrill = this.t;
            const pod = this.game?.dive?.pod;
            const ink = this.inkAt(e.x, e.y);
            const ex = pod ? (cx(e.x) + cx(pod.x)) / 2 : cx(e.x);
            const ey = pod ? (cx(e.y) + cx(pod.y)) / 2 : cx(e.y);
            this.chip(ex, ey, Math.random() < 0.7 ? P[ink] : P.dark, 1.2, 0.6);
            if (Math.random() < 0.4) this.puff(ex, ey, 3, P[ink], 0.25);
          }
          break;
        }
        case 'dug': {
          const t = tileOf(e.tile);
          const ink = this.inkAt(e.x, e.y);
          const n = t?.kind === 'rock' || t?.kind === 'bedrock' ? 14 : 9;
          for (let i = 0; i < n; i++) this.chip(cx(e.x), cx(e.y), i % 3 === 0 ? P.dark : i % 2 ? P[ink] : P.ab, 2.2, 1);
          this.puff(cx(e.x), cx(e.y), 7, P[ink], 0.3);
          if (t?.kind === 'rock' || t?.kind === 'bedrock') this.shake = Math.max(this.shake, 1.5);
          break;
        }
        case 'ore': {
          const t = tileOf(e.ore) || tileOf(e.tile);
          this.float(cx(e.x), cx(e.y) - 6, `+$${Math.round(e.value ?? t?.value ?? 0)}`, 'ore', P[t?.ink || 'a']);
          this.pickup(cx(e.x), cx(e.y), t?.icon || ICON.ore, P[t?.ink || 'a']);
          for (let i = 0; i < 6; i++) this.spark(cx(e.x), cx(e.y), i % 2 ? P.a : P.b, 1.2);
          break;
        }
        case 'cargo-full': this.podFloat('CARGO FULL', 'warn', P.dark); break;
        case 'fuel-cell':
          this.float(cx(e.x), cx(e.y) - 6, `+${Math.round(e.amount ?? 0)} FUEL`, 'fuel', P.b);
          this.ring(cx(e.x), cx(e.y), P.b, 60, 0.5, 2);
          break;
        case 'crate':
          this.float(cx(e.x), cx(e.y) - 6, `+$${Math.round(e.credits ?? 0)}`, 'crate', P.a);
          for (let i = 0; i < 10; i++) this.chip(cx(e.x), cx(e.y), i % 2 ? P.dark : P.a, 2, 1);
          break;
        case 'fossil':
          this.float(cx(e.x), cx(e.y) - 6, 'FOSSIL', 'find', P.b);
          this.ring(cx(e.x), cx(e.y), P.a, 70, 0.6, 2);
          break;
        case 'artifact':
          this.float(cx(e.x), cx(e.y) - 8, 'ARTIFACT!', 'find big', P.a);
          this.ring(cx(e.x), cx(e.y), P.a, 120, 0.8, 3);
          this.ring(cx(e.x), cx(e.y), P.b, 80, 0.6, 2);
          for (let i = 0; i < 22; i++) this.spark(cx(e.x), cx(e.y), i % 2 ? P.a : P.b, 2);
          this.white = Math.max(this.white, 0.35);
          break;
        case 'gas':
          this.ring(cx(e.x), cx(e.y), P.b, 140, 0.55, 4);
          this.ring(cx(e.x), cx(e.y), P.a, 90, 0.45, 2.5);
          for (let i = 0; i < 9; i++) this.puff(cx(e.x) + (Math.random() - 0.5) * 24, cx(e.y) + (Math.random() - 0.5) * 24, 10 + Math.random() * 8, P.b, 0.9);
          for (let i = 0; i < 14; i++) this.chip(cx(e.x), cx(e.y), i % 2 ? P.b : P.dark, 3, 1);
          this.shake = Math.max(this.shake, 6);
          break;
        case 'heat':
          this.hurtFloat('LAVA', e.dmg || 0, 1.2);
          this.hurt = Math.max(this.hurt, 0.25);
          break;
        case 'hurt':
          this.hurt = Math.max(this.hurt, 0.7);
          this.shake = Math.max(this.shake, 4);
          if (e.source !== 'heat') this.hurtFloat(hurtLabel(e), e.dmg || 0, 0.6);
          break;
        case 'critter-hit':
          for (let i = 0; i < 6; i++) this.chip(cx(e.x), cx(e.y), i % 2 ? P.a : P.dark, 1.8, 0.8);
          break;
        case 'critter-kill':
          for (let i = 0; i < 16; i++) this.chip(cx(e.x), cx(e.y), i % 3 ? P.a : P.dark, 2.6, 1);
          this.ring(cx(e.x), cx(e.y), P.a, 70, 0.4, 2);
          if (e.bounty) this.float(cx(e.x), cx(e.y) - 6, `+$${Math.round(e.bounty)}`, 'ore', P.a);
          break;
        case 'bomb':
          this.ring(cx(e.x), cx(e.y), P.dark, 170, 0.5, 5);
          this.ring(cx(e.x), cx(e.y), P.a, 110, 0.6, 3);
          for (let i = 0; i < 30; i++) this.chip(cx(e.x), cx(e.y), [P.a, P.b, P.dark][i % 3], 4, 1.2);
          for (let i = 0; i < 6; i++) this.puff(cx(e.x) + (Math.random() - 0.5) * 30, cx(e.y) + (Math.random() - 0.5) * 30, 12, P.dark, 0.7);
          this.shake = Math.max(this.shake, 8);
          this.white = Math.max(this.white, 0.5);
          break;
        case 'land':
          this.shake = Math.max(this.shake, 1.2);
          for (let i = 0; i < 4; i++) this.puff(cx(e.x) + (i - 1.5) * 5, cx(e.y) + 8, 3, this.pal.a, 0.4);
          break;
        case 'blocked': this.onBlocked(e); break;
        case 'drill-start': case 'move': this.blockAt = null; break;
        case 'depth-record': this.podFloat(`RECORD ${Math.round(e.depth)} m`, 'record', P.b); break;
        case 'core-hit': {
          if (this.coreCool <= 0) {
            this.coreCool = 0.08;
            const pod = this.game?.dive?.pod;
            const d = pod?.drilling;
            const x = d ? (cx(d.x) + cx(pod.x)) / 2 : this.core ? this.core.cx : 240;
            const y = d ? (cx(d.y) + cx(pod.y)) / 2 : this.core ? this.core.cy : 0;
            this.spark(x, y, P.a, 1.6); this.spark(x, y, P.paper, 1.6);
            this.shake = Math.max(this.shake, 1.2);
            // build-up: the more damaged the core, the more it sheds and trembles
            const dmg = e.max ? clamp(1 - e.hp / e.max, 0, 1) : 0;
            const c = this.core;
            if (c) {
              const R = coreRadius(c);
              const n = Math.round(1 + dmg * 4);
              for (let i = 0; i < n; i++) {
                const a = -Math.PI * (0.1 + Math.random() * 0.8);
                this.chip(c.cx + Math.cos(a) * R, c.cy + Math.sin(a) * R, i % 2 ? P.a : P.dark, 0.8 + dmg, 0.7);
              }
              if (dmg > 0.6 && Math.random() < dmg - 0.4) this.puff(c.cx + (Math.random() - 0.5) * R, c.cy - R * 0.8, 4 + dmg * 4, P.a, 0.5);
              this.shake = Math.max(this.shake, 0.8 + dmg * 2.2);
            }
            this.coreHitT = 0;
          }
          break;
        }
        case 'core-crack': this.startCrack(); break;
        case 'core-warn':
          this.beatN = (this.beatN || 0) + 1;
          if (this.beatN <= 3 && this.game?.touchingCore?.()) this.podFloat('HEAT PULSE: BACK OFF', 'block', P.a);
          break;
        case 'core-pulse': {
          const c = this.core;
          if (c) {
            const R = coreRadius(c);
            this.ring(c.cx, c.cy, P.a, 260, 0.55, 6);
            this.ring(c.cx, c.cy, P.dark, 200, 0.5, 2.5);
            for (let i = 0; i < 18; i++) { const a = Math.random() * TAU; this.chip(c.cx + Math.cos(a) * R, c.cy + Math.sin(a) * R, i % 2 ? P.a : P.paper, 3, 0.8); }
          }
          this.shake = Math.max(this.shake, e.hit ? 9 : 4);
          this.white = Math.max(this.white, e.hit ? 0.45 : 0.2);
          break;
        }
        case 'core-open':
          if ((this.beatN || 0) <= 3) this.podFloat(`SEAMS OPEN: x${e.mult} DAMAGE`, 'record', P.b);
          break;
        case 'launch': case 'win': this.white = 1; this.caches = {}; break;
        case 'buy': this.caches.baseKey = null; break;
        case 'drone-income':
          if (this.game?.phase !== 'dive' && e.credits >= 1 && Math.random() < 0.5) {
            const d = this.droneSpots?.[Math.floor(Math.random() * (this.droneSpots?.length || 1))];
            if (d) this.float(d[0], d[1] - 8, `+$${Math.round(e.credits)}`, 'drone', this.pal.b);
          }
          break;
        default: break;
      }
    }
  }

  // ---------- the core crack sequence ----------
  // t 0..FREEZE: hit-stop (the world holds, the core swells white-hot, a paper then ink flash);
  // then the burst: shockwave rings in both inks, the core splits into shards that fly out with
  // spin and gravity, light rays wheel out of the exposed heart, the shake decays and the camera
  // pushes in slowly. At DUR the chamber is calm, ready for the CORE CRACKED modal.
  startCrack() {
    const c = this.core, d = this.game?.dive || this.game?.lastDive;
    const x = c ? c.cx : VIEW_W / 2, y = c ? c.cy : this.camY + VIEW_H * 0.6;
    const R = c ? coreRadius(c) : 28;
    this.crack = { t: 0, x, y, R, burst: false, shards: [], seed: (d?.seed || 7) % 997, cam: this.camY };
    this.particles = this.particles.filter((p) => p.k !== 'spark');
  }
  crackActive() { return !!this.crack && this.crack.t < CRACK.dur; }
  crackMs() { return Math.round(CRACK.dur * 1000); }

  burstCrack() {
    const k = this.crack, P = this.pal;
    k.burst = true;
    const { x, y, R } = k;
    // the shards: wedges of the sphere cut along jittered angles, with a jagged rim
    const n = 22;
    const cuts = [];
    for (let i = 0; i < n; i++) cuts.push((i / n) * TAU + (hash2(i, k.seed, 3) - 0.5) * 0.25);
    for (let i = 0; i < n; i++) {
      const a0 = cuts[i], a1 = i === n - 1 ? cuts[0] + TAU : cuts[i + 1];
      const am = (a0 + a1) / 2;
      const rin = R * (0.12 + hash2(i, k.seed, 4) * 0.3);
      const pts = [[Math.cos(am) * rin, Math.sin(am) * rin]];
      for (let j = 0; j <= 3; j++) {
        const a = a0 + ((a1 - a0) * j) / 3;
        const rr = R * (0.9 + hash2(i, j, k.seed) * 0.14);
        pts.push([Math.cos(a) * rr, Math.sin(a) * rr]);
      }
      let mx = 0, my = 0;
      for (const [px, py] of pts) { mx += px; my += py; }
      mx /= pts.length; my /= pts.length;
      const sp = 170 + hash2(i, k.seed, 6) * 230;
      k.shards.push({
        x: x + mx, y: y + my, pts: pts.map(([px, py]) => [px - mx, py - my]),
        vx: Math.cos(am) * sp, vy: Math.sin(am) * sp - 120 - hash2(i, k.seed, 7) * 60,
        r: 0, vr: (hash2(i, k.seed, 8) - 0.5) * 9, ink: i % 3 === 0 ? 'b' : 'a', life: 1.5 + hash2(i, k.seed, 9) * 0.5,
      });
    }
    // small inner fragments
    for (let i = 0; i < 30; i++) {
      const a = hash2(i, k.seed, 11) * TAU, s = R * (0.08 + hash2(i, k.seed, 12) * 0.1), sp = 160 + hash2(i, k.seed, 13) * 200;
      k.shards.push({ x, y, pts: [[-s, -s * 0.6], [s, -s * 0.8], [s * 0.4, s]], vx: Math.cos(a) * sp, vy: Math.sin(a) * sp - 90, r: a, vr: (hash2(i, k.seed, 14) - 0.5) * 16, ink: i % 2 ? 'b' : 'dark', life: 1 + hash2(i, k.seed, 15) * 0.6 });
    }
    this.ring(x, y, P.a, 430, 0.95, 9);
    this.ring(x + MIS[0] * 3, y + MIS[1] * 3, P.b, 300, 0.85, 6);
    this.ring(x, y, P.dark, 620, 0.45, 2.5);
    this.particles.push({ k: 'ring', x, y, r: R, vr: 150, color: P.a, life: 1.2, max: 1.2, w: 3 });
    for (let i = 0; i < 90; i++) this.chip(x + (Math.random() - 0.5) * R, y + (Math.random() - 0.5) * R, [P.a, P.b, P.dark, P.ab][i % 4], 4.5, 1.4);
    for (let i = 0; i < 18; i++) this.puff(x + (Math.random() - 0.5) * R * 2.4, y + (Math.random() - 0.3) * R * 1.4, 10 + Math.random() * 10, i % 2 ? P.a : P.b, 1.1);
    this.white = 0;
  }

  updateCrack(dt) {
    const k = this.crack;
    k.t += dt;
    if (!k.burst && k.t >= CRACK.freeze) this.burstCrack();
    for (const s of k.shards) {
      s.vy += 420 * dt; s.vx *= 1 - dt * 0.6;
      s.x += s.vx * dt; s.y += s.vy * dt; s.r += s.vr * dt;
      s.life -= dt;
    }
    k.shards = k.shards.filter((s) => s.life > -0.4);
    if (k.t >= CRACK.dur && !(this.crackHold?.())) this.crack = null;
  }

  // Camera push and shake for the sequence (applied to the whole dive view).
  crackView() {
    const k = this.crack;
    if (!k) return null;
    const u = clamp((k.t - CRACK.freeze) / (CRACK.dur - CRACK.freeze), 0, 1);
    const zoom = 1 + 0.12 * (1 - Math.pow(1 - u, 3));
    const st = Math.max(0, k.t - CRACK.freeze);
    const amp = k.burst ? 16 * Math.exp(-st * 3) : 2 + 2 * clamp(k.t / CRACK.freeze, 0, 1);
    const sx = amp * (Math.sin(this.t * 71) * 0.6 + Math.sin(this.t * 43 + 1) * 0.4);
    const sy = amp * (Math.sin(this.t * 59 + 2) * 0.6 + Math.sin(this.t * 37) * 0.4);
    return { zoom, sx, sy, fx: k.x + this.camX, fy: k.y - this.camY };
  }

  drawCrackFx(ctx) {
    const k = this.crack, P = this.pal, kk = this.k;
    if (!k) return;
    const { x, y, R } = k;
    const F = CRACK.freeze, D = CRACK.dur;
    ctx.save();
    if (!k.burst) {
      // hit-stop: the core swells, white-hot, its outline doubled in both inks
      const u = clamp(k.t / F, 0, 1);
      const r = R * (1 + 0.1 * u);
      ctx.globalCompositeOperation = 'source-over';
      ctx.fillStyle = P.paper;
      ctx.beginPath(); ctx.arc(x, y, r, 0, TAU); ctx.fill();
      ctx.globalCompositeOperation = 'multiply';
      ctx.fillStyle = halftone(ctx, P.a, 0.35, kk, ANGLE.a, 2.2);
      ctx.beginPath(); ctx.arc(x, y, r, 0, TAU); ctx.fill();
      ctx.lineWidth = 3;
      ctx.strokeStyle = P.a; ctx.beginPath(); ctx.arc(x + MIS[0] * 2, y + MIS[1] * 2, r + 2, 0, TAU); ctx.stroke();
      ctx.strokeStyle = P.b; ctx.beginPath(); ctx.arc(x - MIS[0] * 2, y - MIS[1] * 2, r + 4, 0, TAU); ctx.stroke();
      ctx.restore();
      return;
    }
    const st = k.t - F;
    const fade = 1 - clamp((k.t - (D - 0.7)) / 0.7, 0, 1);
    // the empty socket the core sat in
    ctx.globalCompositeOperation = 'multiply';
    ctx.fillStyle = halftone(ctx, P.dark, 0.4, kk, ANGLE.dark, 2.4);
    ctx.beginPath(); ctx.arc(x, y, R + 5, 0, TAU); ctx.fill();
    // the blast: a white fireball that swells past the screen edges, then burns out
    const fb = clamp(st / 0.45, 0, 1);
    if (fb < 1) {
      const fr = R * (1.2 + 9 * (1 - Math.pow(1 - fb, 3)));
      const fa = 1 - fb;
      const lightC = mixHex(P.paper, '#ffffff', 0.9);
      const g = ctx.createRadialGradient(x, y, 0, x, y, fr);
      g.addColorStop(0, rgba(lightC, fa));
      g.addColorStop(0.6, rgba(lightC, fa * 0.75));
      g.addColorStop(1, rgba(lightC, 0));
      ctx.globalCompositeOperation = 'source-over';
      ctx.fillStyle = g;
      ctx.beginPath(); ctx.arc(x, y, fr, 0, TAU); ctx.fill();
      ctx.globalCompositeOperation = 'multiply';
      ctx.lineWidth = 6 * fa + 1;
      ctx.strokeStyle = P.a; ctx.beginPath(); ctx.arc(x + MIS[0] * 3, y + MIS[1] * 3, fr * 0.92, 0, TAU); ctx.stroke();
      ctx.strokeStyle = P.b; ctx.beginPath(); ctx.arc(x - MIS[0] * 3, y - MIS[1] * 3, fr * 0.8, 0, TAU); ctx.stroke();
    }
    // light rays wheeling out of the heart: alternating ink wedges, halftone
    const rayA = clamp(st / 0.12, 0, 1) * fade;
    if (rayA > 0.02) {
      ctx.globalCompositeOperation = 'multiply';
      const n = 14, rot = st * 0.35 + k.seed;
      for (let i = 0; i < n; i++) {
        const a = rot + (i / n) * TAU, w = 0.07 + 0.05 * hash2(i, k.seed, 21);
        const len = (160 + 140 * hash2(i, k.seed, 22)) * (0.6 + 0.4 * clamp(st / 0.3, 0, 1));
        const ink = i % 2 ? 'b' : 'a';
        ctx.fillStyle = halftone(ctx, P[ink], 0.5 * rayA, kk, ANGLE[ink], 2.6);
        ctx.beginPath(); ctx.moveTo(x, y);
        ctx.lineTo(x + Math.cos(a - w) * len, y + Math.sin(a - w) * len);
        ctx.lineTo(x + Math.cos(a + w) * len, y + Math.sin(a + w) * len);
        ctx.closePath(); ctx.fill();
      }
    }
    // the exposed heart: a white-hot ember in rings of both inks that flares, breathes and settles
    const hr = R * (0.34 + 0.3 * Math.exp(-st * 5) + 0.03 * Math.sin(st * 11)) * (0.6 + 0.4 * fade);
    const wob = k.seed + Math.floor(st * 10);
    ctx.globalCompositeOperation = 'multiply';
    ctx.fillStyle = halftone(ctx, P.a, 0.5 * (0.5 + 0.5 * fade), kk, ANGLE.a, 2.2);
    ctx.beginPath(); ctx.arc(x, y, hr * 2.1, 0, TAU); ctx.fill();
    ctx.fillStyle = halftone(ctx, P.b, 0.45 * (0.5 + 0.5 * fade), kk, ANGLE.b, 2.2);
    ctx.beginPath(); ctx.arc(x + MIS[0] * 2, y + MIS[1] * 2, hr * 1.5, 0, TAU); ctx.fill();
    ctx.globalCompositeOperation = 'source-over';
    ctx.fillStyle = P.paper;
    ctx.fill(blobPath(x, y, hr, 10, wob, 0.14));
    ctx.globalCompositeOperation = 'multiply';
    ctx.fillStyle = halftone(ctx, P.a, 0.2, kk, ANGLE.a, 1.8);
    ctx.fill(blobPath(x + hr * 0.18, y + hr * 0.2, hr * 0.72, 10, wob + 3, 0.14));
    ctx.strokeStyle = P.a; ctx.lineWidth = 1.6;
    ctx.stroke(blobPath(x + MIS[0], y + MIS[1], hr, 10, wob, 0.14));
    ctx.globalCompositeOperation = 'source-over';
    ctx.fillStyle = P.paper;
    star(ctx, x - hr * 0.25, y - hr * 0.25, hr * (0.35 + 0.15 * Math.sin(st * 13)));
    // the shards
    ctx.lineJoin = 'round';
    for (const s of k.shards) {
      const a = clamp(s.life / 0.4 + 1, 0, 1);
      if (a <= 0) continue;
      ctx.save();
      ctx.globalAlpha = a;
      ctx.translate(s.x, s.y); ctx.rotate(s.r);
      const path = new Path2D();
      s.pts.forEach(([px, py], i) => (i ? path.lineTo(px, py) : path.moveTo(px, py)));
      path.closePath();
      ctx.globalCompositeOperation = 'source-over';
      ctx.strokeStyle = P.paper; ctx.lineWidth = 2.4; ctx.stroke(path);
      ctx.fillStyle = P.paper; ctx.fill(path);
      ctx.globalCompositeOperation = 'multiply';
      ctx.fillStyle = s.ink === 'dark' ? P.dark : P[s.ink]; ctx.fill(path);
      if (s.ink !== 'dark') {
        ctx.save(); ctx.clip(path);
        const o = s.ink === 'a' ? 'b' : 'a';
        ctx.fillStyle = halftone(ctx, P[o], 0.6, kk, ANGLE[o], 2.2);
        ctx.fillRect(0, -30, 30, 60);
        ctx.restore();
      }
      ctx.strokeStyle = P.dark; ctx.lineWidth = 0.9; ctx.stroke(path);
      ctx.restore();
    }
    ctx.restore();
  }

  inkAt(x, y) {
    const d = this.game?.dive;
    const dirt = this.bandDirt(y);
    const t = d ? tileOf(d.grid[y * d.cols + x]) : null;
    if (t && t.kind === 'dirt' && t.ink) return t.ink;
    return TILES[dirt]?.ink || 'a';
  }

  // ---------- particles ----------
  chip(x, y, color, power = 1, life = 0.8) {
    const a = Math.random() * TAU;
    const sp = (15 + Math.random() * 45) * power;
    this.particles.push({ k: 'chip', x, y, vx: Math.cos(a) * sp, vy: Math.sin(a) * sp - 25 * power, r: Math.random() * TAU, vr: (Math.random() - 0.5) * 18,
      s: 0.9 + Math.random() * 1.6, color, life: life * (0.6 + Math.random() * 0.6), max: life, seed: Math.random() * 1000 | 0 });
  }
  spark(x, y, color, power = 1) {
    const a = Math.random() * TAU;
    const sp = (50 + Math.random() * 90) * power;
    this.particles.push({ k: 'spark', x, y, vx: Math.cos(a) * sp, vy: Math.sin(a) * sp, color, life: 0.25 + Math.random() * 0.25, max: 0.5 });
  }
  puff(x, y, r, color, life = 0.6) {
    this.particles.push({ k: 'puff', x, y, vx: (Math.random() - 0.5) * 10, vy: -6 - Math.random() * 8, r, color, life, max: life });
  }
  ring(x, y, color, speed, life, w) {
    this.particles.push({ k: 'ring', x, y, r: 2, vr: speed, color, life, max: life, w });
  }
  pickup(wx, wy, icon, color) {
    this.pickups.push({ x: wx + this.camX, y: wy - this.camY, icon, color, t: 0, dur: 0.75 + Math.random() * 0.15, bend: (Math.random() - 0.5) * 80 });
  }

  // ---------- floaters (crisp DOM text over the canvas) ----------
  float(wx, wy, text, kind, color) {
    if (!this.floatersEl || typeof document === 'undefined') return null;
    const lines = text.split('\n').length;
    let align = 'c', fh = 10 * lines;
    [wx, wy, align, fh = 10 * lines] = this.clearSpot(wx, wy, lines);
    if (this.floaters.length > 14) { const old = this.floaters.shift(); old.el.remove(); }
    const el = document.createElement('div');
    el.className = `floater ${kind}`;
    el.textContent = text;
    const big = kind.includes('big');
    Object.assign(el.style, {
      // animation none: scene.js moves floaters itself (a stylesheet animation on transform would pin them to the corner)
      position: 'absolute', left: '0', top: '0', pointerEvents: 'none', zIndex: '3', animation: 'none',
      fontFamily: FONT_HEAD, fontSize: `${Math.round((big ? 16 : 9) * this.cssScale)}px`, lineHeight: '1.05', letterSpacing: '0.02em',
      textAlign: 'center', whiteSpace: text.includes('\n') ? 'pre' : 'nowrap',
      color: color || this.pal.dark, textShadow: `${Math.max(1, this.cssScale * 0.7)}px ${Math.max(1, this.cssScale * 0.7)}px 0 ${this.pal.paper}, -1px -1px 0 ${this.pal.paper}, 1px -1px 0 ${this.pal.paper}, -1px 1px 0 ${this.pal.paper}`,
      willChange: 'transform, opacity',
    });
    this.floatersEl.appendChild(el);
    if (align !== 'c') el.style.textAlign = align === 'l' ? 'left' : 'right';
    const f = { el, x: wx, y: wy, age: 0, life: big ? 1.8 : kind.includes('block') ? 1.6 : kind.includes('hurt') ? 1.3 : 1.0, align, lines, side: align === 'c' ? null : align, h: fh };
    this.floaters.push(f);
    return f;
  }
  // Floaters never sit on the pod or the rock it is about to drill: anything that would land
  // near the pod goes beside it, its near edge just clear of the pod, on the side with room
  // (behind the pod when it drills sideways), and stacks under the ones already there.
  clearSpot(wx, wy, lines = 1) {
    const d = this.game?.phase === 'dive' ? this.game.dive : null;
    if (!d) return [wx, wy, 'c'];
    const p = d.pod;
    const px = (p.fx ?? p.x) * C + C / 2, py = (p.fy ?? p.y) * C + C / 2;
    if (Math.abs(wx - px) > C * 2.5 || Math.abs(wy - py) > C * 2) return [wx, wy, 'c'];
    let right = p.dir === 'left' ? true : p.dir === 'right' ? false : px < VIEW_W * 0.5;
    if (px > VIEW_W - C * 5) right = false;
    if (px < C * 5) right = true;
    const x = px + (right ? 1 : -1) * C * 0.95;
    const h = 10 * lines + 2;
    let y = py - 2;
    const side = right ? 'l' : 'r';
    const busy = this.floaters.filter((f) => f.side && f.age < f.life * 0.8 && f.side === side && Math.abs(f.x - x) < 4).sort((a, b) => a.y - b.y);
    for (const f of busy) if (y + h > f.y - f.h && y < f.y + 2) y = f.y + 2 + h;
    return [x, y, side, h];
  }
  podFloat(text, kind, color) {
    const p = this.game?.dive?.pod;
    if (p) return this.float((p.fx ?? p.x) * C + C / 2, (p.fy ?? p.y) * C - 4, text, kind, color);
    return null;
  }
  // What hurt you, at the pod: "GAS -22", "BURROW WORM -8", "LAVA -3". Hits from the same cause
  // within `merge` seconds add up in one floater instead of stacking.
  hurtFloat(label, dmg, merge) {
    const h = this.lastHurt;
    if (h && h.label === label && this.t - h.t < merge && this.floaters.includes(h.f)) {
      h.dmg += dmg; h.t = this.t;
      h.f.el.textContent = `${label} -${Math.max(1, Math.round(h.dmg))}`;
      h.f.age = Math.min(h.f.age, 0.25);
      return;
    }
    const f = this.podFloat(`${label} -${Math.max(1, Math.round(dmg))}`, 'hurt', this.pal.a);
    if (f) this.lastHurt = { label, dmg, f, t: this.t };
  }
  // The drill cannot take this cell: clank (sparks, a dull ring, a jolt) and say why, rate limited.
  onBlocked(e) {
    const P = this.pal, d = this.game?.dive;
    const t = tileOf(e.tile);
    const inside = d && e.x >= 0 && e.x < d.cols && e.y >= 0 && e.y < d.rows;
    const reason = e.reason || (t?.kind === 'bedrock' ? 'tier' : t?.kind === 'lava' ? 'lava' : !inside ? 'edge' : t && t.kind !== 'empty' && d?.pod?.dir === 'up' ? 'up' : 'floor');
    const pod = d?.pod;
    const X = e.x * C + C / 2, Y = e.y * C + C / 2;
    const ex = pod ? (X + (pod.x * C + C / 2)) / 2 : X, ey = pod ? (Y + (pod.y * C + C / 2)) / 2 : Y;
    for (let i = 0; i < 7; i++) this.spark(ex, ey, i % 2 ? P.paper : P.dark, 1.1);
    for (let i = 0; i < 3; i++) this.chip(ex, ey, P.dark, 0.8, 0.5);
    this.ring(ex, ey, P.dark, 50, 0.3, 1.6);
    this.shake = Math.max(this.shake, 2.2);
    this.vib = 0.15;
    this.blockAt = inside ? { x: e.x, y: e.y, reason, t: this.t } : null;
    const need = e.need;
    const needTxt = need == null ? '' : typeof need === 'number' ? `TIER ${need} DRILL` : String(need).toUpperCase();
    const msg = { tier: needTxt ? `BEDROCK\nNEEDS ${needTxt}` : 'BEDROCK\nTOO HARD', lava: e.byBomb ? 'LAVA\nBOMB-PROOF' : 'LAVA\nNEVER BREAKS', up: 'CAN\'T DRILL UP', floor: 'SOLID FLOOR' }[reason];
    if (!msg) return;
    if (msg === this.blockMsg && this.t - this.blockMsgT < 2.5) return;
    if (this.t - this.blockMsgT < 0.9) return;
    this.blockMsg = msg; this.blockMsgT = this.t;
    this.podFloat(msg, 'warn block', P.dark);
  }

  // ---------- update ----------
  update(dt) {
    dt = Math.min(dt, 0.05);
    this.coreHitT += dt;
    if (this.crack) {
      this.updateCrack(dt);
      if (this.crack && this.crack.t < CRACK.freeze) { this.placeFloaters(); return; } // hit-stop: the world holds
    }
    this.t += dt;
    this.shake = Math.max(0, this.shake - dt * 22);
    this.hurt = Math.max(0, this.hurt - dt * 2.5);
    this.white = Math.max(0, this.white - dt * 2.2);
    this.vib = Math.max(0, this.vib - dt);
    this.heatCool -= dt; this.coreCool -= dt;
    for (const p of this.particles) {
      p.life -= dt;
      if (p.k === 'ring') { p.r += p.vr * dt; continue; }
      p.x += p.vx * dt; p.y += p.vy * dt;
      if (p.k === 'chip') { p.vy += 260 * dt; p.r += p.vr * dt; p.vx *= 0.98; }
      else if (p.k === 'spark') { p.vx *= 0.9; p.vy *= 0.9; }
      else if (p.k === 'puff') { p.r += dt * 10; p.vx *= 0.95; }
    }
    this.particles = this.particles.filter((p) => p.life > 0);
    if (this.particles.length > 500) this.particles.splice(0, this.particles.length - 500);
    for (const p of this.pickups) p.t += dt;
    this.pickups = this.pickups.filter((p) => p.t < p.dur);
    const g = this.game;
    const d = g?.dive;
    if (d && g.phase === 'dive') {
      if (d !== this.diveRef) this.newDive();
      this.trackTrail(d.pod);
      const pod = d.pod;
      const py = (pod.fy ?? pod.y) * C + C / 2;
      const look = pod.dir === 'down' ? 36 : pod.dir === 'up' ? -30 : 10;
      const maxCam = Math.max(0, d.rows * C - VIEW_H);
      const target = clamp(py - VIEW_H * 0.42 + look, 0, maxCam);
      // near the left wall the HUD depth gauge would cover the pod: push the world right
      const pxc = pod.fx ?? pod.x;
      const tx = clamp((2.6 - pxc) / 2.6, 0, 1) * EDGE_PAN;
      if (!this.camInit) { this.camY = target; this.camX = tx; this.camInit = true; }
      this.camY += (target - this.camY) * Math.min(1, dt * 5);
      this.camX += (tx - this.camX) * Math.min(1, dt * 6);
      if (pod.blocked !== undefined) {
        // logic keeps pod.blocked while the pod pushes into a cell it cannot drill
        const b = pod.blocked;
        if (!b || !(b.x >= 0 && b.x < d.cols && b.y >= 0 && b.y < d.rows)) this.blockAt = null;
        else if (!this.blockAt || this.blockAt.x !== b.x || this.blockAt.y !== b.y) this.blockAt = { x: b.x, y: b.y, reason: b.reason, t: this.t };
      } else if (this.blockAt && (pod.drilling || pod.move || this.t - this.blockAt.t > 0.4 && !this.pushing(d))) this.blockAt = null;
    }
    for (const f of this.floaters) f.age += dt;
    const keep = [];
    for (const f of this.floaters) { if (f.age < f.life) keep.push(f); else f.el.remove(); }
    this.floaters = keep;
  }

  pushing(d) {
    const b = this.blockAt, inp = this.game?.input, p = d.pod;
    if (!b || !inp) return false;
    const v = { up: [0, -1], down: [0, 1], left: [-1, 0], right: [1, 0] }[inp];
    return !!v && p.x + v[0] === b.x && p.y + v[1] === b.y;
  }

  newDive() {
    const d = this.game?.dive;
    this.diveRef = d;
    this.chunks.clear();
    this.camInit = false;
    this.particles = [];
    this.trail = [];
    this.core = null;
    this.crack = null;
    this.blockAt = null;
    this.lastHurt = null;
    if (!d) return;
    this.startX = d.pod.x;
    this.trail = [{ x: d.pod.x, y: d.pod.y }];
    // locate the core block
    const coreIdx = TILE_IDS.indexOf('core');
    let x0 = 1e9, x1 = -1, y0 = 1e9, y1 = -1;
    if (coreIdx > 0) {
      for (let i = d.grid.length - 1; i >= 0; i--) {
        if (d.grid[i] !== coreIdx) continue;
        const x = i % d.cols, y = (i / d.cols) | 0;
        x0 = Math.min(x0, x); x1 = Math.max(x1, x); y0 = Math.min(y0, y); y1 = Math.max(y1, y);
      }
    }
    if (x1 >= 0) {
      this.core = { x0, x1, y0, y1, cx: ((x0 + x1 + 1) / 2) * C, cy: ((y0 + y1 + 1) / 2) * C, w: (x1 - x0 + 1) * C, h: (y1 - y0 + 1) * C, cracks: makeCracks(d.seed || 7) };
    }
  }

  trackTrail(pod) {
    const last = this.trail[this.trail.length - 1];
    if (last && last.x === pod.x && last.y === pod.y) return;
    const i = this.trail.findIndex((p) => p.x === pod.x && p.y === pod.y);
    if (i >= 0) this.trail.length = i + 1;
    else this.trail.push({ x: pod.x, y: pod.y });
  }

  // ---------- world helpers ----------
  bandDirt(y) {
    const pl = this.planet();
    const g = y - SURF;
    const bands = pl.bands || [];
    for (const b of bands) if (g >= b.from && g < b.to) return b.dirt;
    return bands.length ? bands[bands.length - 1].dirt : TILE_IDS.find((id) => TILES[id].kind === 'dirt');
  }
  bandIndex(y) {
    const bands = this.planet().bands || [];
    const g = y - SURF;
    for (let i = 0; i < bands.length; i++) if (g >= bands[i].from && g < bands[i].to) return i;
    return bands.length - 1;
  }

  // ---------- drawing ----------
  draw() {
    const ctx = this.ctx;
    const k = this.k;
    const P = this.palette();
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.globalCompositeOperation = 'source-over';
    ctx.globalAlpha = 1;
    ctx.fillStyle = P.paper;
    ctx.fillRect(0, 0, this.canvas.width, this.canvas.height);
    let sx = this.shake ? (Math.random() - 0.5) * this.shake : 0;
    let sy = this.shake ? (Math.random() - 0.5) * this.shake : 0;
    const g = this.game;
    const cv = this.crack && g?.lastDive ? this.crackView() : null;
    if (cv) {
      // the crack sequence: shake from the sequence, a slow push toward the core
      sx = cv.sx; sy = cv.sy;
      const z = cv.zoom;
      ctx.setTransform(k * z, 0, 0, k * z, (cv.fx * (1 - z) + sx) * k, (cv.fy * (1 - z) + sy) * k);
    } else ctx.setTransform(k, 0, 0, k, sx * k, sy * k);
    if (g && g.phase === 'dive' && g.dive) this.drawDive(ctx, g.dive);
    else if (cv) this.drawDive(ctx, g.lastDive);
    else this.drawBase(ctx);
    // screen-space effects
    ctx.setTransform(k, 0, 0, k, 0, 0);
    this.drawPickups(ctx);
    this.drawEffects(ctx);
    this.finishPrint(ctx);
    this.placeFloaters();
  }

  finishPrint(ctx) {
    const P = this.pal;
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.globalCompositeOperation = 'multiply';
    ctx.fillStyle = this.grain;
    ctx.fillRect(0, 0, this.canvas.width, this.canvas.height);
    ctx.globalCompositeOperation = 'screen';
    ctx.globalAlpha = 0.38;
    ctx.fillStyle = this.speck;
    ctx.fillRect(0, 0, this.canvas.width, this.canvas.height);
    ctx.globalAlpha = 1;
    // soft printed edge: the ink fades a touch at the sheet border
    ctx.globalCompositeOperation = 'source-over';
    const w = this.canvas.width, h = this.canvas.height;
    const e = 3 * this.k;
    ctx.fillStyle = rgba(P.paper, 0.5);
    ctx.fillRect(0, 0, w, e * 0.5); ctx.fillRect(0, h - e * 0.5, w, e * 0.5); ctx.fillRect(0, 0, e * 0.5, h); ctx.fillRect(w - e * 0.5, 0, e * 0.5, h);
  }

  placeFloaters() {
    const s = this.cssScale;
    const inDive = this.game?.phase === 'dive';
    for (const f of this.floaters) {
      const u = f.age / f.life;
      const rise = (f.side ? 8 : 26) * (1 - Math.pow(1 - Math.min(1, u * 1.6), 3));
      const x = (f.x + (inDive ? this.camX : 0)) * s;
      const y = (f.y - (inDive ? this.camY : 0) - rise) * s;
      const pop = u < 0.12 ? 0.6 + (u / 0.12) * 0.55 : u < 0.22 ? 1.15 - ((u - 0.12) / 0.1) * 0.15 : 1;
      const ax = f.align === 'l' ? '0%' : f.align === 'r' ? '-100%' : '-50%';
      f.el.style.transformOrigin = f.align === 'l' ? 'left bottom' : f.align === 'r' ? 'right bottom' : 'center bottom';
      f.el.style.transform = `translate(${x.toFixed(1)}px, ${y.toFixed(1)}px) translate(${ax}, -100%) scale(${pop.toFixed(3)})`;
      f.el.style.opacity = u > 0.7 ? ((1 - u) / 0.3).toFixed(3) : '1';
    }
  }

  // ===== DIVE =====
  drawDive(ctx, d) {
    const P = this.pal;
    const cam = Math.round(this.camY * this.k) / this.k;
    const r0 = Math.max(0, Math.floor(cam / C) - 1);
    const r1 = Math.min(d.rows - 1, Math.ceil((cam + VIEW_H) / C) + 1);
    // sky + surface
    const cx0 = Math.round(this.camX * this.k) / this.k;
    if (cam < SURF * C + 40) this.drawSky(ctx, cam);
    // ground chunks
    const c0 = Math.floor(r0 / CH), c1 = Math.floor(r1 / CH);
    this.rendered = 0;
    for (let ci = c0; ci <= c1; ci++) {
      const ch = this.chunk(d, ci);
      ctx.drawImage(ch, cx0, ci * CH * C - cam, VIEW_W, CH * C);
    }
    if (cx0 > 0.5) this.drawWall(ctx, cx0, cam);
    // warm the next chunk below (or above) on quiet frames so scrolling never hitches
    if (!this.rendered) {
      for (const ci of [c1 + 1, c0 - 1]) {
        if (ci >= 0 && ci * CH < d.rows && !this.chunks.has(ci)) { this.chunk(d, ci); break; }
      }
    }
    ctx.save();
    ctx.translate(cx0, -cam);
    if (cam < SURF * C + 40) this.drawSurfaceProps(ctx, d);
    this.drawLive(ctx, d, r0, r1);
    this.drawBlocked(ctx, d);
    ctx.save(); ctx.translate(-cx0, 0); this.drawDepthMarks(ctx, d, r0, r1); ctx.restore();
    this.drawCable(ctx, d);
    this.drawCritters(ctx, d);
    this.drawPod(ctx, d);
    if (this.crack) this.drawCrackFx(ctx);
    this.drawParticles(ctx);
    ctx.restore();
    this.drawMotes(ctx, cam, d);
    // depth: the sheet darkens at the edges the deeper you go (cached per level)
    const depthFrac = clamp((cam - SURF * C) / Math.max(1, (d.rows - SURF) * C - VIEW_H), 0, 1);
    const lvl = Math.round(depthFrac * 5);
    if (lvl > 0) ctx.drawImage(this.depthShade(lvl), 0, 0, VIEW_W, VIEW_H);
    // low fuel vignette
    const fuelFrac = d.fuelMax ? d.fuel / d.fuelMax : 1;
    if (fuelFrac < 0.25 && !d.over) {
      const pulse = (0.5 + 0.5 * Math.sin(this.t * (fuelFrac < 0.1 ? 9 : 5))) * (1 - fuelFrac / 0.25 * 0.6);
      this.vignette(ctx, P.dark, 0.55 * pulse);
    }
    const hullFrac = d.hullMax ? d.hull / d.hullMax : 1;
    if (hullFrac < 0.3 && !d.over) this.vignette(ctx, P.a, 0.35 * (0.5 + 0.5 * Math.sin(this.t * 6)));
  }

  depthShade(lvl) {
    const key = `deep${this.palKey}|${lvl}`;
    if (!this.caches[key]) {
      const k = this.k;
      const cv = makeCanvas(VIEW_W * k, VIEW_H * k);
      const c = cv.getContext('2d');
      c.setTransform(k, 0, 0, k, 0, 0);
      this.vignette(c, this.pal.dark, 0.06 + lvl * 0.045, 'source-over');
      this.caches[key] = cv;
    }
    return this.caches[key];
  }

  // Drifting specks in front of the rock, with parallax: dust on Ferrum, snow on Glacies,
  // spores on Verdance, embers on Pyre. Cheap: computed from a hash each frame.
  drawMotes(ctx, cam, d) {
    const P = this.pal, t = this.t;
    const pi = d.planet ?? 0;
    const n = 26;
    ctx.save();
    ctx.globalCompositeOperation = 'multiply';
    for (let i = 0; i < n; i++) {
      const par = 0.35 + hash2(i, 1, 71) * 0.5; // parallax: nearer motes move more
      const vy = pi === 1 ? 6 + hash2(i, 2, 71) * 6 : pi >= 2 ? -(4 + hash2(i, 2, 71) * 7) : (hash2(i, 2, 71) - 0.5) * 4;
      const H = VIEW_H + 20;
      let y = (hash2(i, 3, 71) * H - cam * par + vy * t) % H; if (y < 0) y += H; y -= 10;
      let x = hash2(i, 4, 71) * VIEW_W + Math.sin(t * (0.4 + par) + i) * 6 * par;
      x = ((x % VIEW_W) + VIEW_W) % VIEW_W;
      const r = (0.5 + par * 1.3) * (pi === 2 ? 1.4 : 1);
      const tw = pi === 3 ? 0.5 + 0.5 * Math.sin(t * 5 + i * 2) : 1;
      const col = i % 3 === 0 ? P.dark : i % 2 ? P.a : P.b;
      ctx.globalAlpha = (pi === 0 ? 0.5 : 0.75) * tw;
      ctx.fillStyle = col;
      if (pi === 1) { star(ctx, x, y, r * 1.5); }
      else if (pi === 3) { ctx.beginPath(); ctx.moveTo(x, y - r * 1.8); ctx.lineTo(x + r * 0.7, y); ctx.lineTo(x, y + r); ctx.lineTo(x - r * 0.7, y); ctx.closePath(); ctx.fill(); }
      else { ctx.beginPath(); ctx.arc(x, y, r, 0, TAU); ctx.fill(); }
    }
    ctx.restore();
  }

  vignette(ctx, color, a, op = 'multiply') {
    // stepped halftone rings, like a printed gradient
    ctx.save();
    ctx.globalCompositeOperation = op;
    const steps = 4;
    for (let i = 0; i < steps; i++) {
      const f = 1 - i * 0.07;
      ctx.fillStyle = halftone(ctx, color, clamp(a * (0.35 + i * 0.22), 0, 1), this.k, ANGLE.dark, 3);
      ctx.beginPath();
      ctx.rect(-10, -10, VIEW_W + 20, VIEW_H + 20);
      ctx.ellipse(VIEW_W / 2, VIEW_H / 2, VIEW_W * 0.7 * f, VIEW_H * 0.86 * f, 0, 0, TAU);
      ctx.fill('evenodd');
      if (i === 0) ctx.globalAlpha = 1;
    }
    ctx.restore();
  }

  // --- sky (cached per planet) ---
  drawSky(ctx, cam) {
    const key = `sky${this.palKey}`;
    if (!this.caches[key]) this.caches[key] = this.paintSky(SURF * C);
    ctx.drawImage(this.caches[key], 0, -cam, VIEW_W, SURF * C);
  }

  paintSky(h) {
    const k = this.k, P = this.pal;
    const cv = makeCanvas(VIEW_W * k, h * k);
    const c = cv.getContext('2d');
    c.setTransform(k, 0, 0, k, 0, 0);
    c.fillStyle = P.paper; c.fillRect(0, 0, VIEW_W, h);
    c.globalCompositeOperation = 'multiply';
    // banded halftone gradient (riso sky)
    const steps = 6;
    for (let i = 0; i < steps; i++) {
      c.fillStyle = halftone(c, P.b, 0.34 - i * 0.05, k, ANGLE.b, 3);
      c.fillRect(0, (i / steps) * h, VIEW_W, h / steps + 0.5);
    }
    // big planet/moon low in the sky
    c.fillStyle = halftone(c, P.a, 0.55, k, ANGLE.a, 3);
    c.beginPath(); c.arc(388, h * 0.62, 34, 0, TAU); c.fill();
    c.fillStyle = P.a; c.globalAlpha = 0.85;
    c.beginPath(); c.arc(388, h * 0.62, 34, Math.PI * 0.6, Math.PI * 1.6, false); c.arc(398, h * 0.62 - 6, 34, Math.PI * 1.55, Math.PI * 0.65, true); c.fill();
    c.globalAlpha = 1;
    // far ridge (b) and near ridge (a): overprint
    ridge(c, h, h - 18, 12, 31, halftone(c, P.b, 0.6, k, ANGLE.b, 3));
    ridge(c, h, h - 8, 8, 57, halftone(c, P.a, 0.45, k, ANGLE.a, 3));
    // stars (paper)
    c.globalCompositeOperation = 'source-over';
    c.fillStyle = P.paper;
    for (let i = 0; i < 18; i++) star(c, hash2(i, 1, 3) * VIEW_W, hash2(i, 2, 3) * h * 0.45, 0.8 + hash2(i, 3, 3) * 1.4);
    return cv;
  }

  drawSurfaceProps(ctx, d) {
    const P = this.pal;
    const gy = SURF * C;
    const sx = this.startX * C + C / 2;
    // ground line
    ctx.save();
    ctx.globalCompositeOperation = 'multiply';
    ctx.strokeStyle = P.dark; ctx.lineWidth = 1.2;
    ctx.beginPath();
    for (let x = 0; x <= VIEW_W; x += 6) {
      const yy = gy + Math.sin(x * 0.31) * 0.5 + (hash2(x, 9, 2) - 0.5) * 0.8;
      if (x === 0) ctx.moveTo(x, yy); else ctx.lineTo(x, yy);
    }
    ctx.stroke();
    ctx.restore();
    // rig over the shaft, base dome to the side
    const domeX = sx > VIEW_W / 2 ? sx - 74 : sx + 74;
    drawIconPrint(ctx, ICON.dome, domeX, gy - 15, 34, { paper: P.paper, main: P.b, shadow: P.a, halo: 1.4, off: [1.2, 0.8] });
    drawIconPrint(ctx, ICON.dish, domeX + (domeX > sx ? 30 : -30), gy - 10, 20, { paper: P.paper, main: P.dark, shadow: P.a, halo: 1.2 });
    drawIconPrint(ctx, ICON.tank, domeX + (domeX > sx ? -28 : 28), gy - 7, 14, { paper: P.paper, main: P.a, shadow: P.b, halo: 1.2 });
    drawIconPrint(ctx, ICON.rig, sx, gy - 21, 44, { paper: P.paper, main: P.dark, shadow: P.a, halo: 1.2, off: [1.2, 0.6] });
    // blinking beacon on the rig
    if (Math.sin(this.t * 4) > 0) {
      ctx.save(); ctx.globalCompositeOperation = 'multiply';
      ctx.fillStyle = halftone(ctx, P.a, 0.5, this.k, ANGLE.a, 2);
      ctx.beginPath(); ctx.arc(sx + 1, gy - 42, 5, 0, TAU); ctx.fill();
      ctx.fillStyle = P.a; ctx.beginPath(); ctx.arc(sx + 1, gy - 42, 1.6, 0, TAU); ctx.fill();
      ctx.restore();
    }
  }

  // --- the ground: cached chunks ---
  chunk(d, ci) {
    let ch = this.chunks.get(ci);
    const yA = Math.max(0, ci * CH - 1), yB = Math.min(d.rows, ci * CH + CH + 1);
    const a = yA * d.cols, b = yB * d.cols;
    let rA = ci * CH, rB = ci * CH + CH - 1;
    if (ch) {
      let lo = 1e9, hi = -1;
      for (let i = a; i < b; i++) {
        if (ch.grid[i - a] !== d.grid[i] || ch.seen[i - a] !== (d.seen ? d.seen[i] : 1)) {
          const r = (i / d.cols) | 0;
          if (r < lo) lo = r;
          hi = r;
        }
      }
      if (hi < 0) return ch.canvas;
      rA = Math.max(rA, lo - 1); rB = Math.min(rB, hi + 1);
    } else {
      if (this.chunks.size > 10) {
        const far = [...this.chunks.keys()].sort((p, q) => Math.abs(q - ci) - Math.abs(p - ci))[0];
        this.chunks.delete(far);
      }
      const canvas = makeCanvas(VIEW_W * this.k, CH * C * this.k);
      ch = { canvas, grid: new Uint16Array(b - a), seen: new Uint8Array(b - a), noise: coverageNoiseRows(canvas.width, canvas.height, 16, 5, ci * 5, 1, 0.5) };
      this.chunks.set(ci, ch);
    }
    for (let i = a; i < b; i++) { ch.grid[i - a] = d.grid[i]; ch.seen[i - a] = d.seen ? d.seen[i] : 1; }
    this.renderChunk(d, ci, ch.canvas, rA, rB, ch.noise);
    this.rendered = (this.rendered || 0) + 1;
    return ch.canvas;
  }

  layerSet() {
    if (!this.layers) {
      const w = Math.ceil(VIEW_W * this.k), h = Math.ceil(CH * C * this.k);
      this.layers = { a: makeCanvas(w, h), b: makeCanvas(w, h), dark: makeCanvas(w, h) };
    }
    return this.layers;
  }

  renderChunk(d, ci, out, rA, rB, noise) {
    const k = this.k, P = this.pal;
    const L = this.layerSet();
    const y0 = ci * CH;
    const oy = y0 * C;
    const cols = d.cols;
    const L2 = {};
    const clipY = Math.floor((rA * C - oy) * k) - 1, clipH = Math.ceil((rB - rA + 1) * C * k) + 2;
    for (const n of ['a', 'b', 'dark']) {
      const c = L[n].getContext('2d');
      c.setTransform(1, 0, 0, 1, 0, 0);
      c.globalCompositeOperation = 'source-over';
      c.globalAlpha = 1;
      c.save();
      c.beginPath(); c.rect(0, clipY, L[n].width, clipH); c.clip();
      c.clearRect(0, clipY, L[n].width, clipH);
      // ink b is printed slightly off register (shifted here, so chunk edges stay covered)
      if (n === 'b') c.setTransform(k, 0, 0, k, MIS[0] * k, (MIS[1] - oy) * k);
      else c.setTransform(k, 0, 0, k, 0, -oy * k);
      L2[n] = c;
    }
    const A = L2.a, B = L2.b, D = L2.dark;
    const ink = { a: A, b: B };
    const other = { a: 'b', b: 'a' };
    const open = (x, y) => {
      if (x < 0 || x >= cols) return false;
      if (y < SURF) return true;
      if (y >= d.rows) return false;
      return d.grid[y * cols + x] === 0;
    };
    const ya = Math.max(SURF, rA - 1), yb = Math.min(d.rows - 1, rB + 1);
    const groundTop = SURF * C;

    // 1) dirt: halftone in the band ink, a lighter screen of the other ink, clumps, strata
    for (let y = ya; y <= yb; y++) {
      const dirtId = this.bandDirt(y);
      const dt = TILES[dirtId] || { ink: 'a', shade: 0.25 };
      const bi = this.bandIndex(y);
      const ik = dt.ink || 'a';
      const shade = dt.shade ?? 0.25;
      for (let x = 0; x < cols; x++) {
        const tid = d.grid[y * cols + x];
        if (tid === 0) continue;
        const t = TILES[TILE_IDS[tid]];
        let useDirt = dt, useInk = ik, useShade = shade;
        if (t.kind === 'dirt') { useDirt = t; useInk = t.ink || ik; useShade = t.shade ?? shade; }
        const v = (hash2(x >> 1, y >> 1, 41) - 0.5) * 0.08;
        // a fine screen reads as a flat tint on screen: calm ground, the finds carry the dots
        ink[useInk].fillStyle = rgba(P[useInk], clamp(useShade * 0.7 + v * 0.5, 0.05, 0.6));
        ink[useInk].fillRect(x * C, y * C, C, C);
        const o = other[useInk];
        ink[o].fillStyle = rgba(P[o], 0.03 + bi * 0.03);
        ink[o].fillRect(x * C, y * C, C, C);
        void useDirt;
      }
    }
    // texture: each band has its own motif (soil clumps, clay strata, shale plates, crystal
    // veins), darker with depth; pebbles everywhere. Carved away later where tunnels are.
    for (let y = ya; y <= yb; y++) {
      const dt = TILES[this.bandDirt(y)] || { ink: 'a', shade: 0.25 };
      const ik = dt.ink || 'a';
      const ok = other[ik];
      const bi = this.bandIndex(y);
      const motif = bi % 4;
      const base = dt.shade ?? 0.25;
      // depth: a dark screen that thickens band by band
      D.fillStyle = rgba(P.dark, 0.015 + bi * 0.03);
      for (let x = 0; x < cols; x++) if (d.grid[y * cols + x] !== 0) D.fillRect(x * C, y * C, C, C);
      if (motif === 1) {
        // clay: continuous sediment layers across the row (world coords, so rows join)
        for (let j = 0; j < 3; j++) {
          const ly = y * C + 3 + j * 6.5 + hash2(y, j, 5) * 2;
          const thick = 2.2 + hash2(y, j, 6) * 2.4;
          const lay = new Path2D();
          let on = false;
          for (let X = 0; X <= VIEW_W; X += 5) {
            const cx = Math.floor(X / C);
            const solid = cx < cols && d.grid[y * cols + cx] !== 0;
            const gap = hash2(Math.floor(X / 60), y * 3 + j, 7) < 0.14;
            const yy = ly + Math.sin(X * 0.045 + y * 1.3 + j) * 1.6;
            if (solid && !gap) { if (!on) { lay.moveTo(X, yy); on = true; } else lay.lineTo(X, yy); } else on = false;
          }
          const L = j === 1 ? ink[ok] : ink[ik];
          L.strokeStyle = halftone(L, P[j === 1 ? ok : ik], j === 1 ? 0.18 : Math.min(0.55, base + 0.14), k, ANGLE[j === 1 ? ok : ik], DOT);
          L.lineWidth = thick; L.lineCap = 'round'; L.stroke(lay);
          if (j === 2) { D.strokeStyle = rgba(P.dark, 0.28); D.lineWidth = 0.5; D.stroke(lay); }
        }
      }
      for (let x = 0; x < cols; x++) {
        if (d.grid[y * cols + x] === 0) continue;
        const h = hash2(x, y, 17);
        const X = x * C, Y = y * C;
        if (motif === 0) {
          if (h < 0.26) {
            const r = 4 + hash2(x, y, 18) * 5;
            const bx = X + hash2(x, y, 19) * C, by = Y + hash2(x, y, 20) * C;
            ink[ik].fillStyle = halftone(ink[ik], P[ik], base * 0.8 + 0.1, k, ANGLE[ik], DOT);
            ink[ik].fill(blobPath(bx, by, r, 7, x * 31 + y, 0.3));
          }
          if (hash2(x, y, 23) < 0.1) {
            // fine roots / fibres
            const rx = X + hash2(x, y, 24) * C, ry = Y + hash2(x, y, 25) * C * 0.5;
            D.strokeStyle = rgba(P.dark, 0.3); D.lineWidth = 0.55; D.lineCap = 'round';
            D.beginPath(); D.moveTo(rx, ry);
            D.bezierCurveTo(rx + 3, ry + 4, rx - 3, ry + 7, rx + 1 + hash2(x, y, 26) * 3, ry + 11);
            D.moveTo(rx + 0.5, ry + 5); D.lineTo(rx + 4, ry + 7.5);
            D.stroke();
          }
        } else if (motif === 2) {
          if (h < 0.34) {
            // shale: thin lens-shaped flakes lying flat, a dark shadow under each
            const n = 1 + (h < 0.25 ? 1 : 0);
            for (let j = 0; j < n; j++) {
              const w = 10 + hash2(x, y, 29 + j) * 12, th = 1.6 + hash2(x, y, 30 + j) * 1.6;
              const px = X - 2 + hash2(x, y, 27 + j) * (C - 4), py = Y + 4 + j * 8 + hash2(x, y, 28 + j) * 6;
              const tilt = (hash2(x, y, 38 + j) - 0.5) * 0.16;
              const fl = new Path2D();
              const cs = Math.cos(tilt), sn = Math.sin(tilt);
              const P2 = (u, v) => [px + u * cs - v * sn, py + u * sn + v * cs];
              fl.moveTo(...P2(0, 0)); fl.quadraticCurveTo(...P2(w / 2, -th * 1.4), ...P2(w, 0)); fl.quadraticCurveTo(...P2(w / 2, th * 1.2), ...P2(0, 0)); fl.closePath();
              const L = j ? ink[ok] : ink[ik];
              L.fillStyle = halftone(L, P[j ? ok : ik], j ? 0.22 : Math.min(0.6, base + 0.16), k, ANGLE[j ? ok : ik], DOT);
              L.fill(fl);
              D.strokeStyle = rgba(P.dark, 0.3); D.lineWidth = 0.55;
              D.beginPath(); D.moveTo(...P2(1, th * 0.5)); D.quadraticCurveTo(...P2(w / 2, th * 1.4), ...P2(w - 1, th * 0.5)); D.stroke();
            }
          }
        } else if (motif === 3) {
          if (h < 0.18) {
            // crystal veins in the other ink
            const vx = X + hash2(x, y, 31) * C, vy = Y + hash2(x, y, 32) * C;
            const a = -0.6 + hash2(x, y, 33) * 0.5;
            const l = 8 + hash2(x, y, 34) * 12;
            ink[ok].strokeStyle = halftone(ink[ok], P[ok], 0.55, k, ANGLE[ok], 2.2); ink[ok].lineWidth = 0.9; ink[ok].lineCap = 'round';
            ink[ok].beginPath(); ink[ok].moveTo(vx, vy);
            ink[ok].lineTo(vx + Math.cos(a) * l * 0.5, vy + Math.sin(a) * l * 0.5 + 1.5);
            ink[ok].lineTo(vx + Math.cos(a) * l, vy + Math.sin(a) * l);
            ink[ok].stroke();
          }
          if (h > 0.45 && h < 0.6) {
            const r = 3 + hash2(x, y, 18) * 4;
            ink[ik].fillStyle = halftone(ink[ik], P[ik], base * 0.8 + 0.12, k, ANGLE[ik], DOT);
            ink[ik].fill(blobPath(X + hash2(x, y, 19) * C, Y + hash2(x, y, 20) * C, r, 6, x * 31 + y, 0.35));
          }
        }
        if (h > 0.86) {
          const n = 1 + Math.floor(hash2(x, y, 21) * 2);
          for (let j = 0; j < n; j++) {
            const px = X + 2 + hash2(x, y, 22 + j) * (C - 4), py = Y + 2 + hash2(x, y, 30 + j) * (C - 4);
            const pr = 0.6 + hash2(x, y, 40 + j) * 1.3;
            const pc = hash2(x, y, 50 + j) < 0.5 ? D : ink[ok];
            pc.fillStyle = pc === D ? rgba(P.dark, 0.45) : halftone(pc, P[ok], 0.6, k, ANGLE[ok], 2.2);
            pc.fill(blobPath(px, py, pr, 5, x * 7 + y * 3 + j, 0.3));
          }
        }
        if (motif !== 1 && hash2(x, y, 60) < 0.1) {
          const sx = X + hash2(x, y, 61) * 8, sy = Y + 3 + hash2(x, y, 62) * (C - 6), len = 6 + hash2(x, y, 63) * 10;
          D.strokeStyle = rgba(P.dark, 0.3); D.lineWidth = 0.6;
          D.beginPath(); D.moveTo(sx, sy); D.quadraticCurveTo(sx + len / 2, sy + (hash2(x, y, 64) - 0.5) * 3, sx + len, sy); D.stroke();
        }
      }
    }
    // band boundaries: a wavy printed rule plus a dense seam
    const bands = this.planet().bands || [];
    for (const band of bands) {
      const by = (band.from + SURF) * C;
      if (by < ya * C - C || by > (yb + 1) * C + C) continue;
      const path = new Path2D();
      for (let x = 0; x <= VIEW_W; x += 4) {
        const yy = by + Math.sin(x * 0.07 + band.from) * 2.2 + Math.sin(x * 0.23) * 0.8;
        if (x === 0) path.moveTo(x, yy); else path.lineTo(x, yy);
      }
      if (band.from) { D.strokeStyle = rgba(P.dark, 0.85); D.lineWidth = 1.1; D.stroke(path); }
      const seam = new Path2D(path); seam.lineTo(VIEW_W, by + 7); seam.lineTo(0, by + 7); seam.closePath();
      const ik = TILES[band.dirt]?.ink || 'a';
      ink[ik].fillStyle = halftone(ink[ik], P[ik], 0.5, k, ANGLE[ik], DOT);
      ink[ik].fill(seam);
    }

    // 2) tunnels: rounded where rock surrounds them
    const R = 6.5;
    const tun = new Path2D();
    const fillets = new Path2D();
    let anyTunnel = false;
    for (let y = ya; y <= yb; y++) {
      for (let x = 0; x < cols; x++) {
        if (d.grid[y * cols + x] !== 0) continue;
        anyTunnel = true;
        const u = open(x, y - 1), dn = open(x, y + 1), l = open(x - 1, y), r = open(x + 1, y);
        const X = x * C, Y = y * C;
        tun.roundRect(X - 0.01, Y - 0.01, C + 0.02, C + 0.02, [!u && !l ? R : 0, !u && !r ? R : 0, !dn && !r ? R : 0, !dn && !l ? R : 0]);
        // rock corners that poke into the tunnel get rounded off
        const corner = (ox, oy, cxn, cyn) => {
          const px = X + ox * C, py = Y + oy * C; // the shared corner point
          const sxn = cxn > 0 ? 1 : -1, syn = cyn > 0 ? 1 : -1;
          const f = new Path2D();
          f.moveTo(px, py);
          f.lineTo(px + sxn * R, py);
          f.arc(px + sxn * R, py + syn * R, R, syn > 0 ? -Math.PI / 2 : Math.PI / 2, sxn > 0 ? Math.PI : 0, (sxn > 0) === (syn > 0));
          f.closePath();
          fillets.addPath(f);
        };
        if (u && l && !open(x - 1, y - 1) && y - 1 >= SURF) corner(0, 0, -1, -1);
        if (u && r && !open(x + 1, y - 1) && y - 1 >= SURF) corner(1, 0, 1, -1);
        if (dn && l && !open(x - 1, y + 1)) corner(0, 1, -1, 1);
        if (dn && r && !open(x + 1, y + 1)) corner(1, 1, 1, 1);
      }
    }
    tun.addPath(fillets);
    if (anyTunnel) {
      // ground clip so tunnels never cut into the sky band
      const clipG = (c) => { c.save(); c.beginPath(); c.rect(0, groundTop, VIEW_W, 1e5); c.clip(); };
      // dense rim in the band ink and a dark dotted lip
      for (const n of ['a', 'b']) {
        clipG(ink[n]);
        ink[n].strokeStyle = halftone(ink[n], P[n], 0.5, k, ANGLE[n], 2.6);
        ink[n].lineWidth = 6.5; ink[n].lineJoin = 'round';
        ink[n].stroke(tun);
        ink[n].restore();
      }
      clipG(D);
      D.strokeStyle = rgba(P.dark, 0.9); D.lineWidth = 2.6; D.lineJoin = 'round'; D.stroke(tun);
      D.restore();
      for (const c of [A, B, D]) { clipG(c); c.globalCompositeOperation = 'destination-out'; c.fill(tun); c.globalCompositeOperation = 'source-over'; c.restore(); }
      // back wall: dense dark screen, a blue wash, a solid shadow under the ceiling
      clipG(D);
      D.fillStyle = rgba(P.dark, 0.85);
      D.fill(tun);
      D.save(); D.clip(tun); D.translate(2.2, 3.2);
      D.globalCompositeOperation = 'destination-out';
      D.fillStyle = '#000'; D.fill(tun);
      D.globalCompositeOperation = 'source-over';
      D.fillStyle = halftone(D, P.dark, 0.6, k, ANGLE.dark, 2.4);
      D.fill(tun);
      D.restore();
      D.restore();
      clipG(B);
      B.fillStyle = halftone(B, P.b, 0.75, k, ANGLE.b, 2.4);
      B.fill(tun);
      B.restore();
      // back wall: the strata carry on behind the tunnel as lighter streaks, rubble on the floors
      clipG(D);
      D.save(); D.clip(tun);
      D.globalCompositeOperation = 'destination-out';
      D.strokeStyle = 'rgba(0,0,0,0.38)'; D.lineCap = 'round';
      for (let y = ya; y <= yb; y++) {
        for (let j = 0; j < 3; j++) {
          const ly = y * C + 4 + j * 6 + hash2(y, j, 81) * 2;
          D.lineWidth = 0.5 + hash2(y, j, 82) * 0.8;
          D.beginPath();
          for (let X = 0; X <= VIEW_W; X += 6) { const yy = ly + Math.sin(X * 0.05 + y + j * 2) * 1.2; if (X === 0) D.moveTo(X, yy); else D.lineTo(X, yy); }
          D.stroke();
        }
      }
      D.restore();
      D.restore();
      for (let y = ya; y <= yb; y++) {
        const fk = TILES[this.bandDirt(y)]?.ink || 'a';
        for (let x = 0; x < cols; x++) {
          if (d.grid[y * cols + x] !== 0 || y < SURF || open(x, y + 1)) continue;
          const n = 2 + Math.floor(hash2(x, y, 83) * 3);
          for (let j = 0; j < n; j++) {
            const rx = x * C + 3 + hash2(x, y, 84 + j) * (C - 6), rr = 0.9 + hash2(x, y, 90 + j) * 1.5;
            const ry = y * C + C - rr * 0.6 - 0.5;
            const pb = blobPath(rx, ry, rr, 5, x * 11 + y * 5 + j, 0.3);
            this.knock(L2, (c) => c.fill(pb));
            ink[fk].fillStyle = halftone(ink[fk], P[fk], 0.7, k, ANGLE[fk], 2); ink[fk].fill(pb);
            D.fillStyle = rgba(P.dark, 0.55); D.fill(blobPath(rx + 0.4, ry + 0.4, rr * 0.7, 5, x + y + j, 0.3));
          }
        }
      }
    }

    // 3) cell contents
    for (let y = ya; y <= yb; y++) {
      for (let x = 0; x < cols; x++) {
        const i = y * cols + x;
        const tid = d.grid[i];
        if (!tid) continue;
        const id = TILE_IDS[tid];
        const t = TILES[id];
        if (!t || t.kind === 'dirt') continue;
        const seen = d.seen ? d.seen[i] : 1;
        if (HIDDEN.has(t.kind) && !seen) continue;
        const cx = x * C + C / 2, cy = y * C + C / 2;
        if (t.kind === 'rock') this.chunkRock(L2, x, y, cx, cy, P, k);
        else if (t.kind === 'bedrock') this.chunkBedrock(L2, x, y, cx, cy, P, k, (d.stats?.drillTier ?? 1) < (t.tier ?? 2));
        else if (t.kind === 'ice') this.chunkIce(L2, t, x, y, P, k);
        else if (t.kind === 'core') continue;
        else if (t.kind === 'lava') this.knock(L2, (c) => { c.beginPath(); c.roundRect(x * C + 0.5, y * C + 0.5, C - 1, C - 1, 5); c.fill(); });
        else if (t.kind === 'gas') {
          this.knock(L2, (c) => { c.beginPath(); c.arc(cx, cy, 10.2, 0, TAU); c.fill(); });
        } else this.chunkIcon(L2, t, cx, cy, P, k, i);
      }
    }

    // 4) compose: paper, inks multiplied, ink b off register, uneven coverage
    for (const n of ['a', 'b']) {
      const c = L2[n];
      c.setTransform(1, 0, 0, 1, 0, 0);
      c.globalCompositeOperation = 'destination-out';
      c.drawImage(noise, n === 'a' ? 0 : -out.width * 0.37, 0, out.width * (n === 'a' ? 1 : 1.6), out.height);
      c.globalCompositeOperation = 'source-over';
    }
    for (const c of Object.values(L2)) c.restore();
    const oc = out.getContext('2d');
    oc.setTransform(1, 0, 0, 1, 0, 0);
    oc.globalCompositeOperation = 'source-over';
    oc.save();
    oc.beginPath(); oc.rect(0, clipY, out.width, clipH); oc.clip();
    oc.clearRect(0, clipY, out.width, clipH);
    const paperTop = Math.max(0, (groundTop - oy) * k);
    oc.fillStyle = P.paper;
    oc.fillRect(0, paperTop, out.width, out.height - paperTop);
    oc.globalCompositeOperation = 'multiply';
    oc.drawImage(L.a, 0, 0);
    oc.drawImage(L.b, 0, 0);
    oc.drawImage(L.dark, 0, 0);
    oc.restore();
  }

  knock(L2, fn) {
    for (const c of Object.values(L2)) {
      c.save();
      c.globalCompositeOperation = 'destination-out';
      c.fillStyle = '#000';
      fn(c);
      c.restore();
    }
  }

  // Hard rock: a matte grey boulder in dark ink, a faint tint of the dirt, one crack. No paper
  // highlight and no outline in colour: it must read as "just stone", never as a find.
  chunkRock(L2, x, y, cx, cy, P, k) {
    const s = x * 13 + y * 7;
    const rr = 8.2 + hash2(x, y, 90) * 1.2;
    const ox = cx + (hash2(x, y, 91) - 0.5) * 1.2, oy = cy + (hash2(x, y, 92) - 0.5) * 1.2;
    const shape = blobPath(ox, oy, rr, 6 + Math.floor(hash2(x, y, 93) * 3), s, 0.16);
    this.knock(L2, (c) => { c.fill(shape); });
    const ik = this.inkAt(x, y);
    const I = L2[ik], D = L2.dark;
    I.fillStyle = halftone(I, P[ik], 0.14, k, ANGLE[ik], 2.4); I.fill(shape);
    D.fillStyle = halftone(D, P.dark, 0.32, k, ANGLE.dark, 2); D.fill(shape);
    // shaded lower half, slightly denser
    D.save(); D.clip(shape);
    D.fillStyle = halftone(D, P.dark, 0.5, k, ANGLE.dark, 2);
    D.beginPath(); D.arc(ox + 3.5, oy + 4.5, rr * 0.95, 0, TAU); D.fill();
    D.restore();
    D.save();
    D.strokeStyle = rgba(P.dark, 0.75); D.lineWidth = 0.9; D.stroke(shape);
    D.lineWidth = 0.6; D.strokeStyle = rgba(P.dark, 0.8); D.beginPath();
    D.translate(cx, cy); D.rotate(hash2(x, y, 94) * TAU); D.translate(-cx, -cy);
    D.moveTo(cx - 4 + hash2(x, y, 3) * 3, cy - 5); D.lineTo(cx - 1, cy - 1); D.lineTo(cx + 3.5, cy + 1 + hash2(x, y, 4) * 2.5);
    D.stroke();
    D.restore();
  }

  chunkIce(L2, t, x, y, P, k) {
    const X = x * C, Y = y * C;
    const box = new Path2D(); box.roundRect(X + 1, Y + 1, C - 2, C - 2, 3.5);
    this.knock(L2, (c) => c.fill(box));
    const ik = t.ink || 'a';
    const I = L2[ik];
    I.fillStyle = halftone(I, P[ik], t.shade ?? 0.55, k, ANGLE[ik], 2.2); I.fill(box);
    const o = ik === 'a' ? 'b' : 'a';
    L2[o].save(); L2[o].clip(box);
    L2[o].fillStyle = halftone(L2[o], P[o], 0.3, k, ANGLE[o], 2.2);
    L2[o].beginPath(); L2[o].moveTo(X + C, Y + 4); L2[o].lineTo(X + C, Y + C); L2[o].lineTo(X + 4, Y + C); L2[o].closePath(); L2[o].fill();
    L2[o].restore();
    // glassy streaks knocked back to paper
    this.knock({ [ik]: I, [o]: L2[o] }, (c) => {
      c.save(); c.clip(box);
      c.lineWidth = 1.6; c.strokeStyle = '#000'; c.lineCap = 'round';
      const h = hash2(x, y, 70) * 4;
      c.beginPath(); c.moveTo(X + 3 + h, Y + 9); c.lineTo(X + 9 + h, Y + 3); c.moveTo(X + 4 + h, Y + 14); c.lineTo(X + 14 + h, Y + 4); c.stroke();
      c.restore();
    });
    L2.dark.strokeStyle = rgba(P.dark, 0.8); L2.dark.lineWidth = 0.8; L2.dark.stroke(box);
  }

  // Bedrock: a heavy plate of dark ink with a hazard-striped border and, while the drill is
  // too weak for it, a paper padlock. Unmistakably not "slow rock".
  chunkBedrock(L2, x, y, cx, cy, P, k, locked = true) {
    const X = x * C, Y = y * C;
    const plate = new Path2D(); plate.roundRect(X + 0.4, Y + 0.4, C - 0.8, C - 0.8, 2);
    this.knock(L2, (c) => c.fill(plate));
    const D = L2.dark, A = L2.a;
    D.fillStyle = P.dark; D.fill(plate);
    // hazard border: diagonal bands knocked out of the dark and printed in ink a
    const inner = new Path2D(); inner.roundRect(X + 3.6, Y + 3.6, C - 7.2, C - 7.2, 1);
    const band = new Path2D(plate); band.addPath(inner);
    const stripes = new Path2D();
    for (let j = -C; j < C * 2; j += 5) { stripes.moveTo(X + j, Y); stripes.lineTo(X + j + 2.5, Y); stripes.lineTo(X + j + 2.5 - C, Y + C); stripes.lineTo(X + j - C, Y + C); stripes.closePath(); }
    for (const c of [D, A]) {
      c.save(); c.clip(band, 'evenodd'); c.clip(stripes);
      if (c === D) { c.globalCompositeOperation = 'destination-out'; c.fillStyle = '#000'; } else c.fillStyle = P.a;
      c.fillRect(X, Y, C, C);
      c.restore();
    }
    if (locked) {
      // padlock knocked to paper: shackle arc + body with a dark keyhole
      const lx = cx, ly = cy + 1;
      this.knock({ dark: D }, (c) => {
        c.beginPath(); c.roundRect(lx - 3.4, ly - 1.4, 6.8, 5, 1); c.fill();
        c.lineWidth = 1.4; c.strokeStyle = '#000'; c.beginPath(); c.arc(lx, ly - 1.6, 2.2, Math.PI, 0); c.stroke();
      });
      D.fillStyle = P.dark; D.beginPath(); D.arc(lx, ly + 0.6, 0.85, 0, TAU); D.fill(); D.fillRect(lx - 0.4, ly + 0.6, 0.8, 1.9);
    } else {
      // within reach of the bit: the same plate, a lighter centre and no lock
      this.knock({ dark: D }, (c) => c.fill(inner));
      D.fillStyle = halftone(D, P.dark, 0.7, k, ANGLE.dark, 2); D.fill(inner);
    }
  }

  chunkIcon(L2, t, cx, cy, P, k, i) {
    const name = t.icon || ICON.ore;
    const p = iconPath(name);
    if (t.kind === 'ore') {
      // Ore is the brightest thing in the ground: a solid coin of its own ink (the colour of its
      // cargo slot) on a paper halo, the icon knocked out in paper, a crisp dark rim.
      const ik = t.ink || 'a', ok = ik === 'a' ? 'b' : 'a';
      const disc = new Path2D(); disc.arc(cx, cy, 8.8, 0, TAU);
      this.knock(L2, (c) => { c.beginPath(); c.arc(cx, cy, 10.4, 0, TAU); c.fill(); });
      const I = L2[ik], O = L2[ok], D = L2.dark;
      I.fillStyle = P[ik]; I.fill(disc);
      // a thin rim of the other ink, off register, so the coin pops on its own colour of dirt
      O.lineWidth = 1.2; O.strokeStyle = P[ok]; O.beginPath(); O.arc(cx + 0.5, cy + 0.6, 9.4, 0, TAU); O.stroke();
      D.lineWidth = 0.8; D.strokeStyle = P.dark; D.stroke(disc);
      // icon: dark drop shadow inside the coin, then paper
      D.save(); D.clip(disc);
      withIcon(D, cx + 0.8, cy + 0.9, 12.5, 0, false, () => { D.fillStyle = rgba(P.dark, 0.85); D.fill(p); });
      D.restore();
      this.knock(L2, (c) => withIcon(c, cx, cy, 12.5, 0, false, () => c.fill(p)));
      return;
    }
    const size = 16;
    let main = t.ink || 'a', shadow = 'dark';
    if (t.kind === 'fuel') { main = 'b'; shadow = 'a'; }
    if (t.kind === 'crate') { main = 'dark'; shadow = 'a'; }
    if (t.kind === 'fossil') { main = 'dark'; shadow = 'b'; }
    if (t.kind === 'artifact') { main = 'a'; shadow = 'b'; }
    // paper halo (knock out every ink)
    this.knock(L2, (c) => withIcon(c, cx, cy, size, 0, false, (s) => {
      c.lineJoin = 'round'; c.lineWidth = 4.4 / s; c.strokeStyle = '#000'; c.stroke(p); c.fill(p);
    }));
    if (t.kind === 'fossil' || t.kind === 'artifact') {
      // finds sit on a paper plate with a dotted ring (light, never a dark blob like gas)
      this.knock(L2, (c) => { c.beginPath(); c.arc(cx, cy, 10, 0, TAU); c.fill(); });
      const c = L2[shadow];
      c.lineWidth = 1.1; c.setLineDash([1.6, 1.4]); c.strokeStyle = P[shadow];
      c.beginPath(); c.arc(cx, cy, 9.4, 0, TAU); c.stroke(); c.setLineDash([]);
    }
    const S = L2[shadow];
    withIcon(S, cx + 0.9, cy + 0.9, size, 0, false, () => { S.fillStyle = shadow === 'dark' ? P.dark : P[shadow]; S.fill(p); });
    const M = L2[main];
    withIcon(M, cx, cy, size, 0, false, () => { M.fillStyle = main === 'dark' ? P.dark : P[main]; M.fill(p); });
    void i;
  }

  // --- live things in cells: gas, lava, core, sparkles, the drill crack ---
  drawLive(ctx, d, r0, r1) {
    const P = this.pal, k = this.k, t = this.t;
    const cols = d.cols;
    ctx.save();
    ctx.globalCompositeOperation = 'multiply';
    for (let y = Math.max(r0, SURF); y <= r1; y++) {
      for (let x = 0; x < cols; x++) {
        const i = y * cols + x;
        const tid = d.grid[i];
        if (!tid) continue;
        const tt = TILES[TILE_IDS[tid]];
        if (!tt) continue;
        const seen = d.seen ? d.seen[i] : 1;
        const cx = x * C + C / 2, cy = y * C + C / 2;
        if (tt.kind === 'lava' && seen) {
          const pulse = 0.5 + 0.5 * Math.sin(t * 2.2 + x + y * 1.7);
          const li = tt.ink || 'a', lo = li === 'a' ? 'b' : 'a';
          ctx.fillStyle = halftone(ctx, P[li], 0.22 + pulse * 0.14, k, ANGLE[li], 3);
          ctx.beginPath(); ctx.arc(cx, cy, 17 + pulse * 3, 0, TAU); ctx.fill();
          ctx.save();
          ctx.beginPath(); ctx.roundRect(x * C + 0.5, y * C + 0.5, C - 1, C - 1, 5); ctx.clip();
          // molten: the hot ink glowing through cracks between drifting crust plates of the other ink
          ctx.fillStyle = P[lo]; ctx.fillRect(x * C, y * C, C, C);
          ctx.fillStyle = halftone(ctx, P[li], 0.12 + pulse * 0.14, k, ANGLE[li], 2.4); ctx.fillRect(x * C, y * C, C, C);
          ctx.fillStyle = P[li];
          for (let j = 0; j < 4; j++) {
            const ph = t * 0.35 + hash2(x, y, 120 + j) * TAU;
            const bx = x * C + 4 + (j % 2) * 11 + Math.sin(ph) * 1.4, by = y * C + 4 + (j >> 1) * 11 + Math.cos(ph * 0.8) * 1.4;
            ctx.fill(blobPath(bx, by, 4.2 + hash2(x, y, 130 + j) * 1.4, 6, x * 9 + y * 5 + j, 0.3));
          }
          ctx.restore();
          // bubbles: paper
          ctx.save();
          ctx.globalCompositeOperation = 'source-over';
          ctx.fillStyle = rgba(P.paper, 0.9);
          for (let j = 0; j < 3; j++) {
            const ph = (t * 0.6 + hash2(x, y, j)) % 1;
            const bx = x * C + 4 + hash2(x, y, j + 5) * (C - 8);
            const by = y * C + C - 3 - ph * (C - 6);
            ctx.beginPath(); ctx.arc(bx, by, 0.8 + ph * 1.6, 0, TAU); ctx.fill();
          }
          ctx.restore();
          ctx.strokeStyle = P.dark; ctx.lineWidth = 1.4;
          ctx.beginPath(); ctx.roundRect(x * C + 0.5, y * C + 0.5, C - 1, C - 1, 5); ctx.stroke();
          // flames licking up from the top edge when open above, and a wavy heat shimmer
          const up = y > 0 ? d.grid[i - cols] : 1;
          if (!up || TILES[TILE_IDS[up]]?.kind !== 'lava') {
            ctx.fillStyle = P[li];
            for (let j = 0; j < 3; j++) {
              const fx = x * C + 4 + j * 6, fh = 3 + 3 * (0.5 + 0.5 * Math.sin(t * 9 + j * 2.1 + x));
              ctx.beginPath(); ctx.moveTo(fx - 2.6, y * C + 2); ctx.quadraticCurveTo(fx - 1, y * C - fh * 0.4, fx + Math.sin(t * 7 + j) * 1.2, y * C + 1 - fh); ctx.quadraticCurveTo(fx + 1, y * C - fh * 0.4, fx + 2.6, y * C + 2); ctx.fill();
            }
            if (!up) {
              ctx.strokeStyle = halftone(ctx, P[li], 0.6, k, ANGLE[li], 2); ctx.lineWidth = 0.9;
              for (let j = 0; j < 2; j++) {
                const ph = (t * 0.8 + j * 0.5 + hash2(x, y, 9)) % 1;
                const yy = y * C - 4 - ph * 14;
                ctx.globalAlpha = 1 - ph;
                ctx.beginPath();
                for (let X = 0; X <= 16; X += 2) { const px = x * C + 2 + X, py = yy + Math.sin(X * 0.8 + t * 6) * 1.2; if (X) ctx.lineTo(px, py); else ctx.moveTo(px, py); }
                ctx.stroke();
              }
              ctx.globalAlpha = 1;
            }
          }
        } else if (tt.kind === 'gas' && seen) {
          this.drawGas(ctx, cx, cy, i, tt);
        } else if ((tt.kind === 'ore' || tt.kind === 'artifact') && seen) {
          const ph = (t * 0.55 + hash2(x, y, 77)) % 1;
          const win = 0.34;
          if (ph < win) {
            // glint: a four-point paper star with a dark core, at the coin's upper right
            const s = Math.sin((ph / win) * Math.PI) * 4.2;
            const gx = cx + 5 + hash2(x, y, 78) * 2, gy = cy - 5.5;
            ctx.save(); ctx.globalCompositeOperation = 'source-over'; ctx.fillStyle = P.paper;
            star(ctx, gx, gy, s + 1);
            ctx.restore();
            ctx.fillStyle = P.dark; star(ctx, gx, gy, s * 0.5);
          }
          if (tt.kind === 'artifact') {
            ctx.save(); ctx.translate(cx, cy); ctx.rotate(t * 0.6);
            ctx.fillStyle = halftone(ctx, P.a, 0.3, k, ANGLE.a, 2.4);
            for (let j = 0; j < 6; j++) { ctx.rotate(TAU / 6); ctx.beginPath(); ctx.moveTo(0, 0); ctx.lineTo(18, -3); ctx.lineTo(18, 3); ctx.closePath(); ctx.fill(); }
            ctx.restore();
          }
        }
      }
    }
    ctx.restore();
    if (this.core && this.core.y1 >= r0 - 4 && this.core.y0 <= r1 + 4 && !this.crack?.burst) this.drawCore(ctx, d);
    // crack overlay on the cell being drilled
    const dr = d.pod?.drilling;
    if (dr) {
      const tt = tileOf(d.grid[dr.y * cols + dr.x]);
      if (tt && tt.kind !== 'core') {
        const prog = clamp(dr.total ? dr.t / dr.total : 0, 0, 1);
        this.drawCrack(ctx, dr.x, dr.y, prog, d.pod);
      }
    }
  }

  // Gas: a dark lumpy cloud that breathes and wobbles, a dashed warning ring in ink a that
  // turns, and a paper hazard triangle. Nothing else in the ground looks like it.
  drawGas(ctx, cx, cy, i, tt) {
    const P = this.pal, k = this.k, t = this.t;
    const br = Math.sin(t * 2.4 + i) * 0.7;
    ctx.save();
    ctx.translate(cx, cy);
    ctx.rotate(Math.sin(t * 1.7 + i) * 0.08);
    const cloud = new Path2D();
    const lobes = [[-5, 1.6, 5], [0, -3.4, 5.8], [5, 0.9, 5], [0.5, 3.8, 4.8], [-1.6, -0.4, 4.4]];
    for (const [lx, ly, lr] of lobes) {
      const w = Math.sin(t * 3.1 + lx + i) * 0.45;
      cloud.moveTo(lx + lr + br * 0.4 + w, ly); cloud.arc(lx + w, ly, lr + br * 0.4, 0, TAU);
    }
    ctx.globalCompositeOperation = 'multiply';
    ctx.fillStyle = halftone(ctx, P.dark, 0.78, k, ANGLE.dark, 2);
    ctx.fill(cloud);
    ctx.fillStyle = halftone(ctx, P.b, 0.55, k, ANGLE.b, 2.2);
    ctx.save(); ctx.translate(MIS[0], MIS[1]); ctx.fill(cloud); ctx.restore();
    // warning ring
    ctx.rotate(t * 0.9);
    const rr = 10.6 + Math.max(0, Math.sin(t * 4 + i)) * 1.2;
    ctx.globalCompositeOperation = 'source-over';
    ctx.lineWidth = 3.2; ctx.strokeStyle = rgba(P.paper, 0.85);
    ctx.beginPath(); ctx.arc(0, 0, rr, 0, TAU); ctx.stroke();
    ctx.globalCompositeOperation = 'multiply';
    ctx.lineWidth = 1.8; ctx.setLineDash([3, 2.2]);
    ctx.strokeStyle = P.a; ctx.beginPath(); ctx.arc(0, 0, rr, 0, TAU); ctx.stroke();
    ctx.lineDashOffset = 2.6; ctx.setLineDash([2.4, 2.8]);
    ctx.strokeStyle = P.dark; ctx.lineWidth = 1.8; ctx.beginPath(); ctx.arc(0, 0, rr, 0, TAU); ctx.stroke();
    ctx.setLineDash([]); ctx.lineDashOffset = 0;
    ctx.rotate(-t * 0.9);
    // hazard triangle in paper with a dark bang
    ctx.globalCompositeOperation = 'source-over';
    ctx.fillStyle = P.paper; ctx.strokeStyle = P.dark; ctx.lineWidth = 0.7; ctx.lineJoin = 'round';
    ctx.beginPath(); ctx.moveTo(0, -4.4); ctx.lineTo(4.4, 3.2); ctx.lineTo(-4.4, 3.2); ctx.closePath(); ctx.fill(); ctx.stroke();
    ctx.fillStyle = P.dark;
    ctx.fillRect(-0.55, -1.9, 1.1, 2.9); ctx.fillRect(-0.55, 1.6, 1.1, 1);
    ctx.restore();
    void tt;
  }

  drawCrack(ctx, x, y, prog, pod) {
    const P = this.pal;
    const X = x * C, Y = y * C;
    // entry point: the edge facing the pod
    const ex = X + C / 2 + clamp(pod.x - x, -1, 1) * C / 2;
    const ey = Y + C / 2 + clamp(pod.y - y, -1, 1) * C / 2;
    ctx.save();
    ctx.beginPath(); ctx.rect(X, Y, C, C); ctx.clip();
    ctx.globalCompositeOperation = 'multiply';
    ctx.fillStyle = halftone(ctx, P.dark, prog * 0.35, this.k, ANGLE.dark, 2.4);
    ctx.fillRect(X, Y, C, C);
    ctx.strokeStyle = P.dark; ctx.lineCap = 'round'; ctx.lineJoin = 'round';
    const n = 6;
    for (let j = 0; j < n; j++) {
      const show = clamp(prog * n * 1.3 - j * 0.9, 0, 1);
      if (show <= 0) continue;
      ctx.lineWidth = 1.3 - j * 0.12;
      ctx.beginPath();
      let px = ex, py = ey;
      ctx.moveTo(px, py);
      const a0 = Math.atan2(Y + C / 2 - ey, X + C / 2 - ex) + (hash2(x, y, j) - 0.5) * 2.4;
      const segs = 4;
      for (let s = 0; s < segs * show; s++) {
        const a = a0 + (hash2(x * 5 + s, y, j + 9) - 0.5) * 1.2;
        const l = 3 + hash2(x, y * 3 + s, j) * 3;
        px += Math.cos(a) * l; py += Math.sin(a) * l;
        ctx.lineTo(px, py);
      }
      ctx.stroke();
    }
    ctx.restore();
  }

  // The core, with its build-up: it trembles while you drill it (more as it weakens), and past
  // half damage its glow swells and its cracks spit paper sparks.
  drawCore(ctx, d) {
    const meta = this.game?.meta, pi = d.planet ?? meta?.planet ?? 0;
    const max = d.coreMax || meta?.coreMax?.[pi] || this.planet().core?.hp || 1;
    const dmg = clamp(1 - (meta?.coreHp?.[pi] ?? max) / max, 0, 1);
    const live = this.coreHitT < 0.2 ? 1 - this.coreHitT / 0.2 : 0;
    const amp = live * (0.3 + dmg * 1.4);
    const c = this.core;
    ctx.save();
    ctx.translate(Math.sin(this.t * 83) * amp, Math.cos(this.t * 67) * amp * 0.6);
    if (dmg > 0.35) {
      // a widening halo in both inks
      const R = coreRadius(c), g = (dmg - 0.35) / 0.65, pulse = 0.5 + 0.5 * Math.sin(this.t * (4 + dmg * 8));
      ctx.save(); ctx.globalCompositeOperation = 'multiply';
      ctx.fillStyle = halftone(ctx, this.pal.a, 0.1 + g * 0.25 * pulse, this.k, ANGLE.a, 2.6);
      ctx.beginPath(); ctx.arc(c.cx, c.cy, R + 46 + g * 18 + pulse * 6, 0, TAU); ctx.fill();
      ctx.restore();
    }
    this.drawCoreBody(ctx, d);
    this.drawCoreLight(ctx, dmg);
    this.drawCoreBeat(ctx, d.coreBeat);
    if (dmg > 0.5 && live > 0 && Math.random() < dmg * 0.5) {
      const R = coreRadius(c), cr = c.cracks[(Math.random() * c.cracks.length) | 0];
      const [u, v] = cr[cr.length - 1];
      this.spark(c.cx + u * R, c.cy + v * R, Math.random() < 0.5 ? this.pal.paper : this.pal.a, 0.5 + dmg * 0.6);
    }
    ctx.restore();
  }

  // Light slipping out of the core: beams from every crack that has reached the rim, longer,
  // wider and brighter as the core weakens, flickering with each hit, plus a bloom over the sphere.
  drawCoreLight(ctx, dmg) {
    const c = this.core, P = this.pal, t = this.t;
    if (!c || dmg <= 0.02) return;
    const R = coreRadius(c), SR = R * 0.95, n = c.cracks.length;
    const prog = Math.pow(dmg, 0.8) * n * 1.08;
    const hit = this.coreHitT < 0.18 ? 1 - this.coreHitT / 0.18 : 0;
    const light = mixHex(P.paper, '#ffffff', 0.85);
    ctx.save();
    ctx.globalCompositeOperation = 'source-over';
    for (let j = 0; j < n; j++) {
      const part = clamp(prog - j, 0, 1);
      if (part < 0.75) continue; // the crack has to reach the rim before light gets out
      const cr = c.cracks[j], [u, v] = cr[cr.length - 1];
      const a = Math.atan2(v, u);
      const flick = 0.75 + 0.25 * Math.sin(t * (9 + j) + j * 2.1) + hit * 0.5;
      const len = SR * (0.5 + 2.6 * dmg * dmg) * flick * ((part - 0.75) / 0.25);
      const w = 0.07 + 0.16 * dmg;
      const x0 = c.cx + Math.cos(a) * SR * 0.9, y0 = c.cy + Math.sin(a) * SR * 0.9;
      const g = ctx.createLinearGradient(x0, y0, x0 + Math.cos(a) * len, y0 + Math.sin(a) * len);
      g.addColorStop(0, rgba(light, 0.9));
      g.addColorStop(0.35, rgba(light, 0.45 * (0.6 + dmg * 0.4)));
      g.addColorStop(1, rgba(light, 0));
      ctx.fillStyle = g;
      ctx.beginPath();
      ctx.moveTo(c.cx + Math.cos(a - w * 0.5) * SR * 0.85, c.cy + Math.sin(a - w * 0.5) * SR * 0.85);
      ctx.lineTo(c.cx + Math.cos(a - w) * (SR + len), c.cy + Math.sin(a - w) * (SR + len));
      ctx.lineTo(c.cx + Math.cos(a + w) * (SR + len), c.cy + Math.sin(a + w) * (SR + len));
      ctx.lineTo(c.cx + Math.cos(a + w * 0.5) * SR * 0.85, c.cy + Math.sin(a + w * 0.5) * SR * 0.85);
      ctx.closePath(); ctx.fill();
      // an ink fringe on each beam, so it prints instead of glowing like a screen
      ctx.globalCompositeOperation = 'multiply';
      ctx.fillStyle = halftone(ctx, P.a, 0.18 * dmg, this.k, ANGLE.a, 2.4);
      ctx.fill();
      ctx.globalCompositeOperation = 'source-over';
    }
    // bloom: the whole core brightens toward white as it nears breaking
    const bloom = Math.pow(dmg, 2) * (0.55 + 0.2 * Math.sin(t * (5 + dmg * 10))) + hit * 0.25 * dmg;
    const rg = ctx.createRadialGradient(c.cx, c.cy, SR * 0.1, c.cx, c.cy, SR * (1.2 + dmg * 0.8));
    rg.addColorStop(0, rgba(light, Math.min(0.85, bloom)));
    rg.addColorStop(0.55, rgba(light, Math.min(0.5, bloom * 0.5)));
    rg.addColorStop(1, rgba(light, 0));
    ctx.fillStyle = rg;
    ctx.beginPath(); ctx.arc(c.cx, c.cy, SR * (1.2 + dmg * 0.8), 0, TAU); ctx.fill();
    ctx.restore();
  }

  // The heartbeat: a warning ring that closes in on the core and a halftone flush that deepens,
  // then (after the pulse) open seams: a bright rim that flickers while drilling does double damage.
  drawCoreBeat(ctx, b) {
    const c = this.core, P = this.pal;
    if (!c || !b) return;
    const R = coreRadius(c);
    ctx.save();
    if (b.phase === 'warn') {
      const k = b.k, beat = 0.5 + 0.5 * Math.sin(this.t * (10 + k * 26));
      ctx.globalCompositeOperation = 'multiply';
      ctx.fillStyle = halftone(ctx, P.a, 0.2 + 0.55 * k * (0.6 + 0.4 * beat), this.k, ANGLE.a, 2.2);
      ctx.beginPath(); ctx.arc(c.cx, c.cy, R * 1.02, 0, TAU); ctx.fill();
      ctx.strokeStyle = P.a; ctx.lineWidth = 2 + k * 4;
      ctx.setLineDash([6, 5]); ctx.lineDashOffset = -this.t * 40;
      ctx.beginPath(); ctx.arc(c.cx, c.cy, R + 8 + (1 - k) * 70, 0, TAU); ctx.stroke();
      ctx.setLineDash([]);
      ctx.strokeStyle = P.dark; ctx.lineWidth = 1.5;
      ctx.beginPath(); ctx.arc(c.cx, c.cy, R + 8 + (1 - k) * 70 + 4, 0, TAU); ctx.stroke();
    } else if (b.phase === 'open') {
      const fade = 1 - b.k, flick = 0.7 + 0.3 * Math.sin(this.t * 31);
      const light = mixHex(P.paper, '#ffffff', 0.85);
      ctx.globalCompositeOperation = 'source-over';
      ctx.strokeStyle = rgba(light, 0.85 * fade * flick); ctx.lineWidth = 5;
      ctx.beginPath(); ctx.arc(c.cx, c.cy, R * 0.98, 0, TAU); ctx.stroke();
      ctx.globalCompositeOperation = 'multiply';
      ctx.strokeStyle = P.b; ctx.lineWidth = 2;
      ctx.setLineDash([3, 4]); ctx.lineDashOffset = this.t * 30;
      ctx.beginPath(); ctx.arc(c.cx, c.cy, R + 5, 0, TAU); ctx.stroke();
      ctx.setLineDash([]);
    }
    ctx.restore();
  }

  drawCoreBody(ctx, d) {
    const P = this.pal, k = this.k, c = this.core;
    const meta = this.game?.meta;
    const pl = this.planet();
    const pi = d.planet ?? meta?.planet ?? 0;
    const max = pl.core?.hp || 1;
    const hp = meta?.coreHp?.[pi] ?? max;
    const cracked = meta?.cracked?.[pi] || hp <= 0;
    const dmg = cracked ? 1 : clamp(1 - hp / max, 0, 1);
    const t = this.t;
    const R = Math.min(Math.max(c.w, c.h) * 0.42, c.h * 0.5 + 18);
    const pulse = 0.5 + 0.5 * Math.sin(t * (2 + dmg * 4));
    ctx.save();
    ctx.globalCompositeOperation = 'multiply';
    // halftone glow rings radiating out
    for (let i = 3; i >= 1; i--) {
      ctx.fillStyle = halftone(ctx, i % 2 ? P.a : P.b, 0.12 + (3 - i) * 0.08 + pulse * 0.06, k, i % 2 ? ANGLE.a : ANGLE.b, 3);
      ctx.beginPath(); ctx.ellipse(c.cx, c.cy, R + i * 12 + pulse * 3, (R + i * 12) * 0.82 + pulse * 3, 0, 0, TAU); ctx.fill();
    }
    ctx.restore();
    // a dark socket the core sits in
    ctx.save();
    ctx.globalCompositeOperation = 'multiply';
    ctx.fillStyle = halftone(ctx, P.dark, 0.55, k, ANGLE.dark, 2.4);
    ctx.beginPath(); ctx.arc(c.cx, c.cy, R + 5, 0, TAU); ctx.fill();
    ctx.restore();
    // The core breaks apart as it loses HP: cracks grow out from the heart one by one, each finished
    // crack splits the sphere into plates that drift apart, and molten light shows through the gaps.
    const SR = R * 0.95;
    const cracks = c.cracks, n = cracks.length;
    const prog = cracked ? n : Math.pow(dmg, 0.8) * n * 1.08; // cracks are fully grown at ~93% damage
    const kick = this.coreHitT < 0.15 ? 1 - this.coreHitT / 0.15 : 0;
    const full = [];
    for (let j = 0; j < n; j++) if (prog >= j + 1) full.push(j);
    // 1. the molten interior, seen through every gap
    ctx.save();
    ctx.globalCompositeOperation = 'source-over';
    ctx.fillStyle = P.paper;
    ctx.beginPath(); ctx.arc(c.cx, c.cy, SR + 1.5, 0, TAU); ctx.fill();
    ctx.fillStyle = mixHex(P.paper, '#ffffff', 0.6 + 0.3 * pulse);
    ctx.beginPath(); ctx.arc(c.cx, c.cy, SR, 0, TAU); ctx.fill();
    ctx.globalCompositeOperation = 'multiply';
    ctx.fillStyle = halftone(ctx, P.a, 0.35 - dmg * 0.2, k, ANGLE.a, 2);
    ctx.beginPath(); ctx.arc(c.cx, c.cy, SR, 0, TAU); ctx.fill();
    ctx.restore();
    // 2. the plates (one whole sphere until the first crack reaches the rim)
    const ang = (j) => { const e = cracks[j][cracks[j].length - 1]; return Math.atan2(e[1], e[0]); };
    full.sort((a, b) => ang(a) - ang(b));
    const sep = full.length >= 2 ? SR * (0.05 + 0.2 * Math.pow(cracked ? 1 : dmg, 1.3)) + kick * 2.2 : 0;
    const plates = [];
    if (full.length < 2) plates.push({ path: null, dx: 0, dy: 0, rot: 0 });
    else {
      for (let i = 0; i < full.length; i++) {
        const A = cracks[full[i]], B = cracks[full[(i + 1) % full.length]];
        const a0 = ang(full[i]); let a1 = ang(full[(i + 1) % full.length]);
        if (a1 <= a0) a1 += TAU;
        const path = new Path2D();
        path.moveTo(c.cx, c.cy);
        for (const [u, v] of A) path.lineTo(c.cx + u * SR, c.cy + v * SR);
        path.arc(c.cx, c.cy, SR, a0, a1);
        for (let q = B.length - 1; q >= 0; q--) path.lineTo(c.cx + B[q][0] * SR, c.cy + B[q][1] * SR);
        path.closePath();
        const mid = (a0 + a1) / 2;
        const wob = 0.6 + 0.4 * hash2(full[i], 5, 11);
        plates.push({ path, dx: Math.cos(mid) * sep * wob, dy: Math.sin(mid) * sep * wob, rot: (hash2(full[i], 9, 3) - 0.5) * 0.06 * dmg });
      }
    }
    const shade = () => {
      ctx.globalCompositeOperation = 'source-over';
      ctx.fillStyle = P.paper;
      ctx.beginPath(); ctx.arc(c.cx, c.cy, SR, 0, TAU); ctx.fill();
      ctx.globalCompositeOperation = 'multiply';
      ctx.fillStyle = P.a;
      ctx.beginPath(); ctx.arc(c.cx, c.cy, SR, 0, TAU); ctx.fill();
      ctx.fillStyle = halftone(ctx, P.b, 0.75, k, ANGLE.b, 3);
      ctx.beginPath(); ctx.arc(c.cx + R * 0.45, c.cy + R * 0.4, SR, 0, TAU); ctx.fill();
      ctx.fillStyle = halftone(ctx, P.b, 0.3, k, ANGLE.b, 3);
      ctx.beginPath(); ctx.arc(c.cx + R * 0.25, c.cy + R * 0.2, SR, 0, TAU); ctx.fill();
      ctx.strokeStyle = rgba(P.dark, 0.5); ctx.lineWidth = 0.8;
      for (let i = 1; i <= 3; i++) { ctx.beginPath(); ctx.arc(c.cx, c.cy, SR * (i / 4) + pulse * 0.6, 0, TAU); ctx.stroke(); }
      // the white-hot heart, swelling as the core weakens
      const hr = R * (0.3 + 0.05 * pulse + dmg * 0.12);
      ctx.globalCompositeOperation = 'source-over';
      ctx.fillStyle = P.paper;
      ctx.fill(blobPath(c.cx - R * 0.12, c.cy - R * 0.12, hr, 9, 3, 0.12));
      ctx.globalCompositeOperation = 'multiply';
      ctx.fillStyle = halftone(ctx, P.a, 0.25, k, ANGLE.a, 2.2);
      ctx.fill(blobPath(c.cx - R * 0.12, c.cy - R * 0.12, hr, 9, 3, 0.12));
    };
    for (const pl of plates) {
      ctx.save();
      ctx.translate(c.cx + pl.dx, c.cy + pl.dy); ctx.rotate(pl.rot); ctx.translate(-c.cx, -c.cy);
      ctx.save();
      if (pl.path) ctx.clip(pl.path); else { ctx.beginPath(); ctx.arc(c.cx, c.cy, SR, 0, TAU); ctx.clip(); }
      shade();
      ctx.restore();
      // a heavy ink edge on every plate, so the split reads at a glance
      ctx.globalCompositeOperation = 'multiply';
      ctx.strokeStyle = P.dark; ctx.lineWidth = pl.path ? 1.8 : 1.4; ctx.lineJoin = 'round';
      if (pl.path) ctx.stroke(pl.path); else { ctx.beginPath(); ctx.arc(c.cx, c.cy, SR, 0, TAU); ctx.stroke(); }
      ctx.restore();
    }
    // 3. cracks still growing: wide, jagged, lit from inside, with side branches
    ctx.save();
    ctx.lineCap = 'round'; ctx.lineJoin = 'round';
    for (let j = 0; j < n; j++) {
      const part = clamp(prog - j, 0, 1);
      if (part <= 0 || part >= 1) continue;
      const cr = cracks[j];
      const m = Math.max(2, Math.ceil(cr.length * part));
      const path = new Path2D();
      for (let q = 0; q < m; q++) {
        const [u, v] = cr[q];
        if (q === 0) path.moveTo(c.cx + u * SR, c.cy + v * SR); else path.lineTo(c.cx + u * SR, c.cy + v * SR);
        if (q > 0 && q < m - 1 && hash2(j, q, 21) > 0.45) { // a branch
          const a = Math.atan2(v, u) + (hash2(j, q, 22) > 0.5 ? 0.9 : -0.9);
          const L = SR * (0.12 + 0.12 * hash2(j, q, 23)) * part;
          path.lineTo(c.cx + u * SR + Math.cos(a) * L, c.cy + v * SR + Math.sin(a) * L);
          path.moveTo(c.cx + u * SR, c.cy + v * SR);
        }
      }
      // a wedge: wide at the heart, tapering to the tip (all the ink first, then the light)
      ctx.globalCompositeOperation = 'multiply';
      ctx.strokeStyle = P.dark; ctx.lineWidth = 2; ctx.stroke(path); // the branches
      for (const pass of [0, 1]) {
        for (let q = 1; q < m; q++) {
          const [u0, v0] = cr[q - 1], [u1, v1] = cr[q];
          const w = 1 - (q - 1) / m;
          ctx.beginPath(); ctx.moveTo(c.cx + u0 * SR, c.cy + v0 * SR); ctx.lineTo(c.cx + u1 * SR, c.cy + v1 * SR);
          if (!pass) { ctx.globalCompositeOperation = 'multiply'; ctx.strokeStyle = P.dark; ctx.lineWidth = 3 + w * (4 + dmg * 3); }
          else { ctx.globalCompositeOperation = 'source-over'; ctx.strokeStyle = mixHex(P.paper, '#ffffff', 0.7); ctx.lineWidth = 1 + w * (2.2 + pulse) + kick; }
          ctx.stroke();
        }
      }
      ctx.globalCompositeOperation = 'source-over';
      ctx.strokeStyle = mixHex(P.paper, '#ffffff', 0.7); ctx.lineWidth = 0.9; ctx.stroke(path);
    }
    // glowing seams along the open gaps
    if (full.length >= 2) {
      ctx.globalCompositeOperation = 'source-over';
      ctx.strokeStyle = rgba('#ffffff', 0.6 + 0.35 * pulse); ctx.lineWidth = 1 + sep * 0.35;
      for (const j of full) {
        ctx.beginPath();
        cracks[j].forEach(([u, v], q) => (q ? ctx.lineTo(c.cx + u * SR, c.cy + v * SR) : ctx.moveTo(c.cx, c.cy)));
        ctx.stroke();
      }
    }
    ctx.restore();
    // HP label
    if (!cracked) {
      const label = `CORE ${Math.max(0, Math.ceil(hp))}/${Math.ceil(max)}`;
      ctx.save();
      ctx.font = `700 7px ${FONT_MONO}`;
      ctx.textAlign = 'center';
      const w = ctx.measureText(label).width + 8;
      ctx.fillStyle = P.paper;
      const lx = c.cx + R + 8 + w / 2, ly = c.cy - R * 0.55;
      ctx.fillRect(lx - w / 2, ly - 5, w, 10);
      ctx.strokeStyle = P.dark; ctx.lineWidth = 1; ctx.strokeRect(lx - w / 2, ly - 5, w, 10);
      ctx.fillStyle = P.dark; ctx.fillText(label, lx, ly + 2.5);
      ctx.restore();
    }
  }

  // The planet's side wall, shown when the view slides right at the left edge: a cut face in
  // dark ink with a heavy hatch (the same "you cannot go here" language as bedrock).
  drawWall(ctx, w, cam) {
    const P = this.pal;
    const top = Math.max(0, SURF * C - cam);
    if (top >= VIEW_H) return;
    ctx.save();
    ctx.globalCompositeOperation = 'multiply';
    ctx.fillStyle = halftone(ctx, P.dark, 0.7, this.k, ANGLE.dark, 2.2);
    ctx.fillRect(0, top, w, VIEW_H - top);
    ctx.fillStyle = hatch(ctx, P.dark, this.k, 4, 1.4, 45);
    ctx.fillRect(0, top, w, VIEW_H - top);
    ctx.fillStyle = P.dark; ctx.fillRect(w - 1.6, top, 1.6, VIEW_H - top);
    ctx.restore();
  }

  // While the pod pushes into a cell it cannot drill: the cell rings in ink a and, for bedrock,
  // its padlock flashes. Nothing else changes on the cell (no crack, no paler screen).
  drawBlocked(ctx, d) {
    const b = this.blockAt;
    if (!b || d.pod.drilling) return;
    const P = this.pal;
    const u = this.t - b.t;
    const pulse = 0.5 + 0.5 * Math.cos(u * 10);
    const X = b.x * C, Y = b.y * C;
    ctx.save();
    ctx.strokeStyle = P.a; ctx.lineWidth = 1.8 + pulse * 1.4;
    ctx.beginPath(); ctx.roundRect(X - 1, Y - 1, C + 2, C + 2, 3); ctx.stroke();
    if (b.reason !== 'tier') {
      // a "no" sign on the cell (bedrock already shows its padlock)
      const mx = X + C / 2, my = Y + C / 2;
      ctx.fillStyle = P.paper; ctx.beginPath(); ctx.arc(mx, my, 5, 0, TAU); ctx.fill();
      ctx.strokeStyle = P.dark; ctx.lineWidth = 1.5; ctx.beginPath(); ctx.arc(mx, my, 4.2, 0, TAU); ctx.moveTo(mx - 3, my - 3); ctx.lineTo(mx + 3, my + 3); ctx.stroke();
    }
    ctx.restore();
  }

  drawDepthMarks(ctx, d, r0, r1) {
    const P = this.pal;
    ctx.save();
    ctx.font = `700 7px ${FONT_MONO}`;
    ctx.textAlign = 'right';
    ctx.textBaseline = 'middle';
    const step = Math.max(1, Math.round(10 / MPR));
    for (let y = Math.max(SURF + step, Math.ceil(r0 / step) * step); y <= r1; y++) {
      if ((y - SURF) % step) continue;
      const Y = y * C;
      const label = `${(y - SURF) * MPR}m`;
      const w = ctx.measureText(label).width + 6;
      ctx.globalCompositeOperation = 'source-over';
      ctx.fillStyle = rgba(P.paper, 0.92);
      ctx.beginPath(); ctx.roundRect(VIEW_W - w - 8, Y - 5, w, 10, 2); ctx.fill();
      ctx.globalCompositeOperation = 'multiply';
      ctx.fillStyle = P.dark;
      ctx.fillRect(VIEW_W - 7, Y - 0.6, 7, 1.2);
      ctx.fillText(label, VIEW_W - 11, Y + 0.5);
    }
    ctx.restore();
  }

  drawCable(ctx, d) {
    const P = this.pal;
    const pod = d.pod;
    const pts = [[this.startX * C + C / 2 + 1, SURF * C - 40]];
    for (const p of this.trail) pts.push([p.x * C + C / 2, p.y * C + C / 2]);
    pts[pts.length - 1] = [(pod.fx ?? pod.x) * C + C / 2, (pod.fy ?? pod.y) * C + C / 2 - 6];
    ctx.save();
    ctx.globalCompositeOperation = 'source-over';
    ctx.lineJoin = 'round'; ctx.lineCap = 'round';
    ctx.strokeStyle = rgba(P.paper, 0.7); ctx.lineWidth = 2.4;
    const path = new Path2D();
    pts.forEach(([x, y], i) => (i ? path.lineTo(x, y) : path.moveTo(x, y)));
    ctx.stroke(path);
    ctx.globalCompositeOperation = 'multiply';
    ctx.strokeStyle = P.dark; ctx.lineWidth = 0.9;
    ctx.setLineDash([2.2, 1.2]);
    ctx.stroke(path);
    ctx.restore();
  }

  drawCritters(ctx, d) {
    const P = this.pal;
    const pod = d.pod;
    const px = pod.fx ?? pod.x, py = pod.fy ?? pod.y;
    for (const cr of d.critters || []) {
      const x = cr.fx ?? cr.x, y = cr.fy ?? cr.y;
      const i = Math.round(cr.y) * d.cols + Math.round(cr.x);
      if (d.seen && !d.seen[i]) continue;
      const def = DATA.CRITTERS?.[cr.type] || {};
      const icon = def.icon || ICON.worm;
      const facing = DATA.FACING?.[icon] || 'left';
      const dx = px - x, dy = py - y;
      const want = Math.abs(dx) >= Math.abs(dy) ? (dx < 0 ? 'left' : 'right') : (dy < 0 ? 'up' : 'down');
      let rot = 0, flip = false;
      if ((facing === 'left' || facing === 'right')) {
        if (want === 'left' || want === 'right') flip = DATA.mustFlip ? DATA.mustFlip(facing, want) : facing !== want;
        else rot = DATA.turnAngle ? DATA.turnAngle(facing, want) : 0;
      } else if (facing === 'up' || facing === 'down') rot = DATA.turnAngle ? DATA.turnAngle(facing, want) : 0;
      const wig = Math.sin(this.t * 10 + cr.id * 3) * 0.08;
      const cx = x * C + C / 2, cy = y * C + C / 2;
      ctx.save();
      ctx.translate(cx, cy);
      ctx.scale(1 + wig, 1 - wig);
      drawIconPrint(ctx, icon, 0, 0, 18, { paper: P.paper, main: P.a, shadow: P.dark, halo: 1.3, off: [1, 1], rot, flip });
      ctx.restore();
    }
  }

  drawPod(ctx, d) {
    const pod = d.pod;
    const P = this.pal;
    const POD = DATA.POD || {};
    let x = (pod.fx ?? pod.x) * C + C / 2, y = (pod.fy ?? pod.y) * C + C / 2;
    const drilling = !!pod.drilling;
    if (drilling || this.vib > 0) { x += (Math.random() - 0.5) * 1.1; y += (Math.random() - 0.5) * 1.1; }
    const dir = pod.dir || 'down';
    if (POD.draw === 'icon' && POD.icon) {
      const rot = DATA.turnAngle ? DATA.turnAngle(POD.facing || 'down', dir) : 0;
      drawIconPrint(ctx, POD.icon, x, y, 20, { paper: P.paper, main: P.b, shadow: P.a, halo: 1.5, rot });
      return;
    }
    const ANG = { down: 0, left: Math.PI / 2, up: Math.PI, right: -Math.PI / 2 };
    // headlight beam ahead (paper light on the dark wall)
    ctx.save();
    ctx.translate(x, y);
    ctx.rotate(ANG[dir] ?? 0);
    if (y > SURF * C && !this.blockAt) {
      // faint, and starting past the cell ahead: a paler cell must never look like drilling
      const gr = ctx.createLinearGradient(0, 22, 0, 50);
      gr.addColorStop(0, rgba(P.paper, 0.22)); gr.addColorStop(1, rgba(P.paper, 0));
      ctx.fillStyle = gr;
      ctx.beginPath(); ctx.moveTo(-8, 22); ctx.lineTo(8, 22); ctx.lineTo(16, 50); ctx.lineTo(-16, 50); ctx.closePath(); ctx.fill();
    }
    const tilt = pod.falling ? Math.sin(this.t * 20) * 0.05 : 0;
    ctx.rotate(tilt);
    ctx.scale(1.18, 1.18);
    drawPodShape(ctx, P, this.k, this.t, drilling);
    ctx.restore();
  }

  drawParticles(ctx) {
    const P = this.pal, k = this.k;
    ctx.save();
    for (const p of this.particles) {
      const u = clamp(p.life / p.max, 0, 1);
      if (p.k === 'chip') {
        ctx.globalCompositeOperation = 'multiply';
        ctx.globalAlpha = Math.min(1, u * 2.5);
        ctx.fillStyle = p.color;
        ctx.save(); ctx.translate(p.x, p.y); ctx.rotate(p.r);
        ctx.beginPath(); ctx.moveTo(-p.s, -p.s * 0.6); ctx.lineTo(p.s, -p.s * 0.8); ctx.lineTo(p.s * 0.4, p.s * 0.9); ctx.closePath(); ctx.fill();
        ctx.restore();
      } else if (p.k === 'spark') {
        ctx.globalCompositeOperation = p.color === P.paper ? 'source-over' : 'multiply';
        ctx.globalAlpha = Math.min(1, u * 2);
        ctx.strokeStyle = p.color; ctx.lineWidth = 1; ctx.lineCap = 'round';
        ctx.beginPath(); ctx.moveTo(p.x, p.y); ctx.lineTo(p.x - p.vx * 0.04, p.y - p.vy * 0.04); ctx.stroke();
      } else if (p.k === 'puff') {
        ctx.globalCompositeOperation = 'multiply';
        ctx.globalAlpha = 1;
        ctx.fillStyle = halftone(ctx, p.color, 0.5 * u, k, ANGLE.b, 2.4);
        ctx.beginPath(); ctx.arc(p.x, p.y, p.r, 0, TAU); ctx.fill();
      } else if (p.k === 'ring') {
        ctx.globalCompositeOperation = 'multiply';
        ctx.globalAlpha = 1;
        ctx.strokeStyle = halftone(ctx, p.color, clamp(u * 1.1, 0.1, 1), k, ANGLE.a, 2.2);
        ctx.lineWidth = p.w * (0.4 + u);
        ctx.beginPath(); ctx.arc(p.x, p.y, p.r, 0, TAU); ctx.stroke();
      }
    }
    ctx.restore();
  }

  drawPickups(ctx) {
    const P = this.pal;
    const tx = VIEW_W - 22, ty = 14;
    for (const p of this.pickups) {
      const u = clamp(p.t / p.dur, 0, 1);
      const e = u * u * (3 - 2 * u);
      const mx = (p.x + tx) / 2 + p.bend, my = Math.min(p.y, ty) - 40;
      const x = (1 - e) * (1 - e) * p.x + 2 * (1 - e) * e * mx + e * e * tx;
      const y = (1 - e) * (1 - e) * p.y + 2 * (1 - e) * e * my + e * e * ty;
      const s = 12 * (1 - u * 0.45);
      drawIconPrint(ctx, p.icon, x, y, s, { paper: P.paper, main: p.color, shadow: P.dark, halo: 1, rot: u * 3 });
    }
  }

  drawEffects(ctx) {
    const P = this.pal;
    if (this.hurt > 0) {
      ctx.save();
      ctx.globalCompositeOperation = 'multiply';
      ctx.fillStyle = halftone(ctx, P.a, clamp(this.hurt * 0.7, 0, 1), this.k, ANGLE.a, 3);
      ctx.fillRect(0, 0, VIEW_W, VIEW_H);
      ctx.globalAlpha = this.hurt * 0.35;
      ctx.fillStyle = P.a; ctx.fillRect(0, 0, VIEW_W, VIEW_H);
      ctx.restore();
    }
    if (this.white > 0) {
      ctx.save();
      ctx.globalAlpha = clamp(this.white, 0, 1) * 0.85;
      ctx.fillStyle = P.paper; ctx.fillRect(0, 0, VIEW_W, VIEW_H);
      ctx.restore();
    }
    const cr = this.crack;
    if (cr) {
      // crack flash: paper white on the first frames of the hit-stop, an ink-a overprint on the
      // last ones, then a paper flash at the burst that fades fast
      const t = cr.t, F = CRACK.freeze;
      ctx.save();
      if (t < F * 0.5) { ctx.globalAlpha = 0.9; ctx.fillStyle = P.paper; ctx.fillRect(0, 0, VIEW_W, VIEW_H); }
      else if (t < F) {
        ctx.globalCompositeOperation = 'multiply';
        ctx.fillStyle = halftone(ctx, P.a, 0.55, this.k, ANGLE.a, 3); ctx.fillRect(0, 0, VIEW_W, VIEW_H);
        // the core stays white-hot against the ink: a paper disc, outlined in both inks off register
        const r = cr.R * 1.1, x = cr.x + this.camX, y = cr.y - this.camY;
        ctx.globalCompositeOperation = 'source-over';
        ctx.fillStyle = P.paper; ctx.beginPath(); ctx.arc(x, y, r, 0, TAU); ctx.fill();
        ctx.globalCompositeOperation = 'multiply';
        ctx.lineWidth = 3;
        ctx.strokeStyle = P.b; ctx.beginPath(); ctx.arc(x - MIS[0] * 3, y - MIS[1] * 3, r + 3, 0, TAU); ctx.stroke();
        ctx.strokeStyle = P.dark; ctx.lineWidth = 1.5; ctx.beginPath(); ctx.arc(x, y, r, 0, TAU); ctx.stroke();
        const cracks = this.core?.cracks;
        if (cracks) {
          ctx.strokeStyle = P.a; ctx.lineWidth = 2; ctx.lineCap = 'round';
          for (const crk of cracks) { ctx.beginPath(); crk.forEach(([u, v], i) => (i ? ctx.lineTo(x + u * r, y + v * r) : ctx.moveTo(x + u * r, y + v * r))); ctx.stroke(); }
        }
      } else {
        const u = clamp((t - F) / 0.35, 0, 1);
        if (u < 1) { ctx.globalAlpha = 0.8 * (1 - u) * (1 - u); ctx.fillStyle = P.paper; ctx.fillRect(0, 0, VIEW_W, VIEW_H); }
      }
      ctx.restore();
    }
  }

  // ===== BASE (idle view behind the upgrade panel) =====
  drawBase(ctx) {
    const P = this.pal;
    const meta = this.game?.meta;
    const pi = meta?.planet ?? 0;
    const best = meta?.bestDepth?.[pi] || 0;
    const cracked = !!meta?.cracked?.[pi];
    const g = this.game;
    const key = `base|${pi}|${best}|${cracked}|${this.k}|${g?.meta?.dug?.[pi]?.length ?? 0}|${g?.dugVer ?? 0}|${g?.lastDive?.seed ?? 0}`;
    if (this.caches.baseKey !== key) { this.caches.base = this.paintBase(best, cracked); this.caches.baseKey = key; }
    ctx.drawImage(this.caches.base, 0, 0, VIEW_W, VIEW_H);
    const t = this.t;
    // core pulse at the bottom
    const pl = this.planet();
    const max = pl.core?.hp || 1;
    const hp = meta?.coreHp?.[pi] ?? max;
    const dmg = cracked ? 1 : clamp(1 - hp / max, 0, 1);
    const pulse = 0.5 + 0.5 * Math.sin(t * 2.2);
    ctx.save();
    ctx.globalCompositeOperation = 'multiply';
    ctx.fillStyle = halftone(ctx, P.a, 0.12 + pulse * 0.12, this.k, ANGLE.a, 3);
    ctx.beginPath(); ctx.arc(BASE.coreX, BASE.coreY, BASE.coreR + 14 + pulse * 5, Math.PI, TAU); ctx.fill();
    ctx.restore();
    void dmg;
    // smoke from the rig
    ctx.save();
    ctx.globalCompositeOperation = 'multiply';
    for (let i = 0; i < 5; i++) {
      const ph = (t * 0.25 + i / 5) % 1;
      ctx.fillStyle = halftone(ctx, P.dark, 0.35 * (1 - ph), this.k, ANGLE.dark, 2.4);
      ctx.beginPath(); ctx.arc(BASE.rigX + 14 + ph * 22, BASE.ground - 46 - ph * 30, 2 + ph * 6, 0, TAU); ctx.fill();
    }
    ctx.restore();
    // drones
    const stats = this.safeStats();
    const n = clamp(Math.round(stats?.drones ?? meta?.upgrades?.drones ?? 0), 0, 10);
    this.droneSpots = [];
    for (let i = 0; i < n; i++) {
      const ph = (t * (0.05 + (i % 3) * 0.012) + i / Math.max(1, n)) % 1;
      const a = ph * TAU;
      const x = BASE.rigX + Math.cos(a) * (130 + (i % 4) * 22);
      const y = 62 + Math.sin(a * 2) * 12 - (i % 3) * 9 + Math.sin(t * 3 + i) * 1.5;
      const vx = -Math.sin(a);
      const tilt = vx * 0.18;
      // tether a little cargo crate when flying toward the rig
      if (Math.cos(a) * vx < 0) {
        ctx.save(); ctx.globalCompositeOperation = 'multiply'; ctx.strokeStyle = P.dark; ctx.lineWidth = 0.6;
        ctx.beginPath(); ctx.moveTo(x, y + 4); ctx.lineTo(x, y + 9); ctx.stroke();
        ctx.fillStyle = P.a; ctx.fillRect(x - 2.5, y + 9, 5, 4); ctx.restore();
      }
      drawIconPrint(ctx, ICON.drone, x, y, 17, { paper: P.paper, main: P.b, shadow: P.dark, halo: 1.2, rot: tilt });
      this.droneSpots.push([x, y]);
    }
    // beacon
    if (Math.sin(t * 4) > 0) {
      ctx.save(); ctx.globalCompositeOperation = 'multiply';
      ctx.fillStyle = P.a; ctx.beginPath(); ctx.arc(BASE.rigX + 1, BASE.ground - 46, 1.8, 0, TAU); ctx.fill();
      ctx.fillStyle = halftone(ctx, P.a, 0.4, this.k, ANGLE.a, 2);
      ctx.beginPath(); ctx.arc(BASE.rigX + 1, BASE.ground - 46, 6, 0, TAU); ctx.fill();
      ctx.restore();
    }
  }

  safeStats() {
    try { return typeof this.game?.stats === 'function' ? this.game.stats() : null; } catch { return null; }
  }

  // The survey cutaway: every ground cell ever dug on this planet (game.dugMap) as carved tunnels,
  // 24 columns x BASE.mapCell px centred on the rig, rows squeezed to the section's depth scale.
  // Older tunnels print as pale knocked-out paper with a dark screen; the last dive's cells (when
  // the scene still has game.lastDive) print solid in ink b with an off-register ink-a edge.
  paintDugMap(c, yOf, depth, bottom) {
    const g = this.game, P = this.pal, k = this.k;
    const pi = g?.meta?.planet ?? 0;
    const cols = WORLD.cols || 24, cw = BASE.mapCell;
    const x0 = BASE.rigX - (Math.floor(cols / 2) + 0.5) * cw;
    let bits = null;
    try { bits = typeof g?.dugMap === 'function' ? g.dugMap(pi) : null; } catch { bits = null; }
    const last = g?.lastDive && g.lastDive.planet === pi && g.lastDive.dugNow ? g.lastDive.dugNow : null;
    const rowsTotal = Math.max(depth + 8, bits ? Math.ceil((bits.length * 8) / cols) : 0, last ? Math.ceil(last.length / cols) : 0);
    const has = (x, r) => {
      if (x < 0 || x >= cols || r < 0) return false;
      const i = r * cols + x;
      return !!((bits && (i >> 3) < bits.length && bits[i >> 3] & (1 << (i & 7))) || (last && last[i]));
    };
    const now = (x, r) => !!(last && x >= 0 && x < cols && r >= 0 && last[r * cols + x]);
    const rh = (bottom - G0(yOf)) / Math.max(1, depth);
    const yc = (r) => (r < depth ? yOf(r + 0.5) : bottom + (r - depth + 0.5) * Math.max(rh, 1.2));
    const tw = 5; // tunnel width in logical px
    const all = new Path2D(), cur = new Path2D();
    let any = false, anyNow = false, deepest = -1;
    const add = (path, x, r, test) => {
      const cx = x0 + x * cw + cw / 2, cy = yc(r);
      path.rect(cx - tw / 2, cy - tw / 2, tw, tw);
      if (test(x + 1, r)) path.rect(cx, cy - tw / 2, cw, tw);
      if (test(x, r + 1)) path.rect(cx - tw / 2, cy, tw, yc(r + 1) - cy);
    };
    for (let r = 0; r < rowsTotal; r++) {
      for (let x = 0; x < cols; x++) {
        if (!has(x, r)) continue;
        any = true; deepest = Math.max(deepest, r);
        add(all, x, r, has);
        if (now(x, r)) { anyNow = true; add(cur, x, r, now); }
      }
    }
    // the claim: a faint dashed survey frame around the 24 columns, with depth ticks every 20 m
    c.save();
    c.globalCompositeOperation = 'multiply';
    c.strokeStyle = rgba(P.dark, 0.45); c.lineWidth = 0.8; c.setLineDash([3, 3]);
    for (const xx of [x0 - 3, x0 + cols * cw + 3]) { c.beginPath(); c.moveTo(xx, G0(yOf) + 3); c.lineTo(xx, bottom - 2); c.stroke(); }
    c.setLineDash([]);
    c.font = `700 6px ${FONT_MONO}`; c.textBaseline = 'middle'; c.textAlign = 'right';
    const stepM = depth * MPR > 300 ? 60 : 40;
    for (let m = stepM; m < depth * MPR; m += stepM) {
      const yy = yOf(m / MPR);
      c.strokeStyle = rgba(P.dark, 0.7); c.lineWidth = 0.8;
      c.beginPath(); c.moveTo(x0 - 6, yy); c.lineTo(x0 - 1, yy); c.stroke();
      c.beginPath(); c.moveTo(x0 + cols * cw + 1, yy); c.lineTo(x0 + cols * cw + 6, yy); c.stroke();
      c.fillStyle = rgba(P.dark, 0.75); c.fillText(`${m}`, x0 - 8, yy + 0.5);
    }
    c.restore();
    // the entry hole under the rig, always there
    const entry = new Path2D(); entry.rect(BASE.rigX - tw / 2, G0(yOf) - 3, tw, 5);
    all.addPath(entry);
    // older tunnels: dark outline (stroke under the paper knockout), pale screen inside
    c.save();
    c.globalCompositeOperation = 'multiply';
    c.strokeStyle = P.dark; c.lineWidth = 2.2; c.lineJoin = 'round'; c.stroke(all);
    c.globalCompositeOperation = 'source-over';
    c.fillStyle = P.paper; c.fill(all);
    c.globalCompositeOperation = 'multiply';
    c.fillStyle = halftone(c, P.dark, 0.36, k, ANGLE.dark, 2); c.fill(all);
    c.fillStyle = halftone(c, P.a, 0.22, k, ANGLE.a, 2.2); c.fill(all);
    c.restore();
    if (anyNow) {
      // this dive: ink b, solid, its ink-a twin printed a hair off register
      c.save();
      c.globalCompositeOperation = 'multiply';
      c.translate(MIS[0] * 1.2, MIS[1] * 1.2);
      c.fillStyle = halftone(c, P.a, 0.55, k, ANGLE.a, 2); c.fill(cur);
      c.translate(-MIS[0] * 1.2, -MIS[1] * 1.2);
      c.fillStyle = P.b; c.fill(cur);
      c.fillStyle = halftone(c, P.dark, 0.25, k, ANGLE.dark, 1.8); c.fill(cur);
      c.restore();
    }
    // where the last dive ended: a small pod mark at its lowest cell
    if (last) {
      let bx = -1, br = -1;
      for (let r = rowsTotal - 1; r >= 0 && br < 0; r--) for (let x = 0; x < cols; x++) if (now(x, r)) { bx = x; br = r; break; }
      if (br >= 0) {
        const px = x0 + bx * cw + cw / 2, py = yc(br);
        c.save();
        c.translate(px, py - 1); c.scale(0.45, 0.45);
        drawPodShape(c, P, k * 0.45, 0, false);
        c.restore();
      }
    }
    this.dugInfo = { any, anyNow, deepest, x0, cw };
  }

  paintBase(best, cracked) {
    const k = this.k, P = this.pal;
    const pl = this.planet();
    const cv = makeCanvas(VIEW_W * k, VIEW_H * k);
    const c = cv.getContext('2d');
    c.setTransform(k, 0, 0, k, 0, 0);
    c.fillStyle = P.paper; c.fillRect(0, 0, VIEW_W, VIEW_H);
    const G = BASE.ground;
    c.globalCompositeOperation = 'multiply';
    // sky: banded halftone
    const steps = 8;
    for (let i = 0; i < steps; i++) {
      c.fillStyle = halftone(c, P.b, 0.36 - i * 0.045, k, ANGLE.b, 3);
      c.fillRect(0, (i / steps) * G, VIEW_W, G / steps + 0.5);
    }
    // a big ringed sibling world
    const mx = 92, my = 46, mr = 30;
    c.fillStyle = P.a; c.beginPath(); c.arc(mx, my, mr, 0, TAU); c.fill();
    c.save(); c.beginPath(); c.arc(mx, my, mr, 0, TAU); c.clip();
    c.fillStyle = halftone(c, P.b, 0.7, k, ANGLE.b, 3);
    c.beginPath(); c.arc(mx + 16, my + 12, mr, 0, TAU); c.fill();
    c.strokeStyle = rgba(P.dark, 0.35); c.lineWidth = 2;
    for (let i = -2; i <= 2; i++) { c.beginPath(); c.moveTo(mx - mr, my + i * 9 + 4); c.quadraticCurveTo(mx, my + i * 9 - 2, mx + mr, my + i * 9 + 6); c.stroke(); }
    c.restore();
    c.save(); c.translate(mx, my); c.rotate(-0.35);
    c.globalCompositeOperation = 'source-over';
    c.strokeStyle = P.paper; c.lineWidth = 5;
    c.beginPath(); c.ellipse(0, 0, mr * 1.7, mr * 0.42, 0, Math.PI * 0.02, Math.PI * 0.98); c.stroke();
    c.globalCompositeOperation = 'multiply';
    c.strokeStyle = P.dark; c.lineWidth = 1.6;
    c.beginPath(); c.ellipse(0, 0, mr * 1.7, mr * 0.42, 0, Math.PI * 0.02, Math.PI * 0.98); c.stroke();
    c.strokeStyle = halftone(c, P.a, 0.8, k, ANGLE.a, 2.2); c.lineWidth = 3;
    c.beginPath(); c.ellipse(0, 0, mr * 1.55, mr * 0.36, 0, Math.PI * 0.02, Math.PI * 0.98); c.stroke();
    c.restore();
    // stars
    c.globalCompositeOperation = 'source-over';
    c.fillStyle = P.paper;
    for (let i = 0; i < 34; i++) {
      const sx = hash2(i, 4, 8) * VIEW_W, sy = hash2(i, 5, 8) * G * 0.6;
      if (Math.hypot(sx - mx, sy - my) < mr + 6) continue;
      star(c, sx, sy, 0.7 + hash2(i, 6, 8) * 1.8);
    }
    c.globalCompositeOperation = 'multiply';
    // ridges
    ridge(c, G + 1, G - 30, 18, 11, halftone(c, P.b, 0.55, k, ANGLE.b, 3), 22);
    ridge(c, G + 1, G - 16, 10, 23, halftone(c, P.a, 0.5, k, ANGLE.a, 3), 14);
    // cross-section of the ground: bands
    const bands = pl.bands || [];
    const depth = pl.depth || 120;
    const bottom = BASE.mantle;
    const yOf = (row) => G + (row / depth) * (bottom - G);
    const tops = [];
    bands.forEach((b, i) => {
      const t = TILES[b.dirt] || { ink: 'a', shade: 0.25 };
      const ik = t.ink || 'a', o = ik === 'a' ? 'b' : 'a';
      const y0 = yOf(b.from), y1 = i === bands.length - 1 ? bottom + 4 : yOf(b.to);
      const top = new Path2D();
      for (let x = 0; x <= VIEW_W; x += 4) {
        const yy = y0 + (i ? Math.sin(x * 0.05 + i * 2) * 2.5 + Math.sin(x * 0.17 + i) * 1 : 0);
        if (x === 0) top.moveTo(x, yy); else top.lineTo(x, yy);
      }
      const area = new Path2D(top); area.lineTo(VIEW_W, y1 + 4); area.lineTo(0, y1 + 4); area.closePath();
      c.fillStyle = halftone(c, P[ik], Math.min(0.85, (t.shade ?? 0.25) + 0.12), k, ANGLE[ik], 2.6);
      c.fill(area);
      c.fillStyle = halftone(c, P[o], 0.08 + i * 0.07, k, ANGLE[o], 2.6);
      c.fill(area);
      tops.push([top, b, y0]);
    });
    // pebbles across the section
    for (let i = 0; i < 160; i++) {
      const px = hash2(i, 1, 99) * VIEW_W, py = G + 4 + hash2(i, 2, 99) * (bottom - G - 6);
      c.fillStyle = hash2(i, 3, 99) < 0.5 ? rgba(P.dark, 0.7) : P[hash2(i, 4, 99) < 0.5 ? 'a' : 'b'];
      c.fill(blobPath(px, py, 0.6 + hash2(i, 5, 99) * 1.8, 5, i, 0.3));
    }
    // the core chamber: a dark mantle strip under the last band, glowing toward the core
    const mantle = new Path2D();
    for (let x = 0; x <= VIEW_W; x += 4) {
      const yy = bottom + Math.sin(x * 0.06 + 1.3) * 2.2 + Math.sin(x * 0.19) * 0.9;
      if (x === 0) mantle.moveTo(x, yy); else mantle.lineTo(x, yy);
    }
    const mArea = new Path2D(mantle); mArea.lineTo(VIEW_W, VIEW_H + 2); mArea.lineTo(0, VIEW_H + 2); mArea.closePath();
    c.fillStyle = halftone(c, P.dark, 0.62, k, ANGLE.dark, 2.6); c.fill(mArea);
    c.fillStyle = halftone(c, P.b, 0.5, k, ANGLE.b, 2.6); c.fill(mArea);
    for (let i = 0; i < 4; i++) {
      c.fillStyle = halftone(c, P.a, 0.18 + i * 0.12, k, ANGLE.a, 2.6);
      c.save(); c.clip(mArea);
      c.beginPath(); c.ellipse(BASE.coreX, BASE.coreY, BASE.coreR + 120 - i * 28, BASE.coreR + 60 - i * 14, 0, 0, TAU); c.fill();
      c.restore();
    }
    // magma veins radiating from the core through the mantle
    c.save(); c.clip(mArea);
    c.strokeStyle = P.a; c.lineCap = 'round';
    for (let i = 0; i < 9; i++) {
      const a = Math.PI + (i + 0.5) / 9 * Math.PI;
      let vx = BASE.coreX + Math.cos(a) * (BASE.coreR + 4), vy = BASE.coreY + Math.sin(a) * (BASE.coreR + 4);
      c.lineWidth = 1.6; c.beginPath(); c.moveTo(vx, vy);
      for (let j = 0; j < 6; j++) {
        const aa = a + (hash2(i, j, 13) - 0.5) * 0.9;
        vx += Math.cos(aa) * 14; vy += Math.sin(aa) * 9;
        c.lineTo(vx, vy);
      }
      c.stroke();
    }
    c.restore();
    for (const [top, , y0] of tops) {
      c.strokeStyle = rgba(P.dark, y0 === G ? 1 : 0.8); c.lineWidth = y0 === G ? 1.4 : 1;
      c.stroke(top);
    }
    c.strokeStyle = P.dark; c.lineWidth = 1.2; c.stroke(mantle);
    // the planet's real dig history (meta.dug) as a survey cutaway, this dive's cells in ink b
    const sx = BASE.rigX;
    const bestRow = clamp((best || 0) / MPR, 0, depth);
    const shaftBot = best > 0 ? yOf(bestRow) : G + 4;
    this.paintDugMap(c, yOf, depth, bottom);
    // core at the bottom
    const cr = BASE.coreR, ccx = BASE.coreX, ccy = BASE.coreY;
    c.globalCompositeOperation = 'source-over';
    c.fillStyle = P.paper; c.beginPath(); c.arc(ccx, ccy, cr + 3, 0, TAU); c.fill();
    c.globalCompositeOperation = 'multiply';
    c.fillStyle = P.a; c.beginPath(); c.arc(ccx, ccy, cr, 0, TAU); c.fill();
    c.save(); c.beginPath(); c.arc(ccx, ccy, cr, 0, TAU); c.clip();
    c.fillStyle = halftone(c, P.b, 0.7, k, ANGLE.b, 3); c.beginPath(); c.arc(ccx + cr * 0.4, ccy + cr * 0.5, cr, 0, TAU); c.fill();
    c.restore();
    c.strokeStyle = P.dark; c.lineWidth = 1.4; c.beginPath(); c.arc(ccx, ccy, cr, 0, TAU); c.stroke();
    c.strokeStyle = rgba(P.dark, 0.5); c.lineWidth = 0.8;
    for (let i = 1; i <= 3; i++) { c.beginPath(); c.arc(ccx, ccy, cr * i / 4, 0, TAU); c.stroke(); }
    if (cracked) {
      const cracks = makeCracks(3);
      for (const crk of cracks) {
        const p = new Path2D();
        crk.forEach(([u, v], i) => (i ? p.lineTo(ccx + u * cr, ccy + v * cr) : p.moveTo(ccx + u * cr, ccy + v * cr)));
        c.globalCompositeOperation = 'multiply'; c.strokeStyle = P.dark; c.lineWidth = 3; c.stroke(p);
        c.globalCompositeOperation = 'source-over'; c.strokeStyle = P.paper; c.lineWidth = 1.2; c.stroke(p);
      }
    }
    // labels: band names on paper tags, best depth marker
    c.globalCompositeOperation = 'source-over';
    c.font = `700 7px ${FONT_MONO}`;
    c.textBaseline = 'middle';
    tops.forEach(([, b, y0], i) => {
      const y1 = i === tops.length - 1 ? bottom : tops[i + 1][2];
      const ly = (y0 + y1) / 2;
      const label = (b.name || '').toUpperCase();
      const w = c.measureText(label).width + 8;
      c.fillStyle = P.paper; c.fillRect(8, ly - 5.5, w, 11);
      c.strokeStyle = P.dark; c.lineWidth = 1; c.strokeRect(8, ly - 5.5, w, 11);
      c.fillStyle = P.dark; c.fillText(label, 12, ly + 0.5);
      if (b.from) {
        const dl = `${b.from * MPR} m`;
        const dw = c.measureText(dl).width + 6;
        c.fillStyle = P.dark; c.fillRect(VIEW_W - dw - 6, y0 - 5, dw, 10);
        c.fillStyle = P.paper; c.fillText(dl, VIEW_W - dw - 3, y0 + 0.5);
      }
    });
    {
      const dl = `CORE ${depth * MPR} m`;
      const dw = c.measureText(dl).width + 8;
      c.fillStyle = P.a; c.fillRect(VIEW_W - dw - 6, bottom - 5, dw, 10);
      c.strokeStyle = P.dark; c.lineWidth = 1; c.strokeRect(VIEW_W - dw - 6, bottom - 5, dw, 10);
      c.fillStyle = P.paper; c.fillText(dl, VIEW_W - dw - 2, bottom + 0.5);
    }
    if (best > 0) {
      const label = `BEST ${Math.round(best)} m`;
      const w = c.measureText(label).width + 10;
      const mapR = BASE.rigX + (Math.ceil((WORLD.cols || 24) / 2) - 0.5) * BASE.mapCell;
      const lx = mapR + 12, ly = shaftBot;
      c.strokeStyle = P.dark; c.lineWidth = 1; c.setLineDash([2, 1.5]);
      c.beginPath(); c.moveTo(sx, ly); c.lineTo(lx, ly); c.stroke(); c.setLineDash([]);
      c.fillStyle = P.dark; c.fillRect(lx, ly - 6, w, 12);
      c.fillStyle = P.paper; c.fillText(label, lx + 5, ly + 0.5);
    }
    // buildings on the surface
    drawIconPrint(c, ICON.dome, BASE.rigX - 70, G - 18, 40, { paper: P.paper, main: P.b, shadow: P.a, halo: 1.4, off: [1.2, 0.9] });
    drawIconPrint(c, ICON.dish, BASE.rigX - 112, G - 11, 22, { paper: P.paper, main: P.dark, shadow: P.a, halo: 1.2 });
    drawIconPrint(c, ICON.tank, BASE.rigX + 46, G - 8, 17, { paper: P.paper, main: P.a, shadow: P.b, halo: 1.2 });
    drawIconPrint(c, ICON.tank, BASE.rigX + 62, G - 7, 14, { paper: P.paper, main: P.b, shadow: P.a, halo: 1.2 });
    drawIconPrint(c, ICON.rig, BASE.rigX, G - 24, 50, { paper: P.paper, main: P.dark, shadow: P.a, halo: 1.3, off: [1.3, 0.7] });
    // drone pad
    c.globalCompositeOperation = 'multiply';
    c.fillStyle = P.dark; c.fillRect(BASE.rigX + 84, G - 3, 30, 3);
    c.fillStyle = halftone(c, P.a, 0.6, k, ANGLE.a, 2); c.fillRect(BASE.rigX + 86, G - 6, 26, 3);
    return cv;
  }
}

// The core crack sequence timing (seconds): hit-stop, then the whole sequence until the modal.
const CRACK = { freeze: 0.16, dur: 2.3 };
// The drawn radius of the core sphere for a core block (same formula as drawCore).
const coreRadius = (c) => Math.min(Math.max(c.w, c.h) * 0.42, c.h * 0.5 + 18);

// The y of the ground line from a section's yOf(row) mapping.
const G0 = (yOf) => yOf(0);

// Base layout constants (logical px)
const BASE = { ground: 104, rigX: 250, coreX: 250, coreY: 298, coreR: 54, mantle: 224, mapCell: 10 };

// A blocky ridge silhouette filled with `fill` from `base` up.
function ridge(c, base, top, amp, seed, fill, step = 16) {
  c.fillStyle = fill;
  c.beginPath();
  c.moveTo(0, base);
  for (let x = 0; x <= VIEW_W + step; x += step) {
    const h = top - hash2(Math.floor(x / step), seed, 1) * amp;
    c.lineTo(x, h);
  }
  c.lineTo(VIEW_W, base); c.closePath(); c.fill();
}

function star(c, x, y, r) {
  c.beginPath();
  c.moveTo(x, y - r);
  c.quadraticCurveTo(x, y, x + r, y);
  c.quadraticCurveTo(x, y, x, y + r);
  c.quadraticCurveTo(x, y, x - r, y);
  c.quadraticCurveTo(x, y, x, y - r);
  c.fill();
}

// Jagged crack polylines from the centre outward on a unit circle.
function makeCracks(seed) {
  const out = [];
  const n = 9;
  for (let j = 0; j < n; j++) {
    let a = (j / n) * TAU + hash2(j, seed, 1) * 0.5;
    let r = 0.05 + hash2(j, seed, 2) * 0.15;
    const pts = [[Math.cos(a) * r, Math.sin(a) * r]];
    while (r < 0.98) {
      r += 0.12 + hash2(j, pts.length, seed) * 0.12;
      a += (hash2(pts.length, j, seed + 3) - 0.5) * 0.32;
      pts.push([Math.cos(a) * Math.min(r, 1), Math.sin(a) * Math.min(r, 1)]);
    }
    out.push(pts);
  }
  return out;
}

// The drill pod, drawn in local space with the drill pointing down (+y). About 22 px tall.
// The cause of a 'hurt' event, as one short word for the floater.
function hurtLabel(e) {
  const src = e.source;
  if (src === 'critter' || e.critter) return (DATA.CRITTERS?.[e.critter]?.name || 'Worm').split(' ').pop().toUpperCase();
  if (src === 'heat' || src === 'lava') return 'LAVA';
  const t = tileOf(src);
  if (src === 'gas' || t?.kind === 'gas') return t && t.name && src !== 'gas' ? (t.name.split(' ')[0] || 'GAS').toUpperCase() : 'GAS';
  if (t?.kind === 'lava') return (t.name || 'LAVA').split(' ')[0].toUpperCase();
  return typeof src === 'string' && src ? src.toUpperCase() : 'HIT';
}

export function drawPodShape(ctx, P, k, t, drilling) {
  const body = new Path2D(); body.roundRect(-8, -11, 16, 14, 5);
  const cone = new Path2D(); cone.moveTo(-6.5, 2); cone.lineTo(6.5, 2); cone.lineTo(0.5, 12.5); cone.lineTo(-0.5, 12.5); cone.closePath();
  const treads = new Path2D(); treads.roundRect(-10.5, -9, 3.5, 12, 1.5); treads.roundRect(7, -9, 3.5, 12, 1.5);
  // paper knockout
  ctx.globalCompositeOperation = 'source-over';
  ctx.fillStyle = P.paper; ctx.strokeStyle = P.paper; ctx.lineWidth = 3; ctx.lineJoin = 'round';
  for (const p of [body, cone, treads]) { ctx.stroke(p); ctx.fill(p); }
  ctx.globalCompositeOperation = 'multiply';
  // treads
  ctx.fillStyle = P.dark; ctx.fill(treads);
  ctx.fillStyle = P.paper;
  ctx.globalCompositeOperation = 'source-over';
  const tr = drilling ? (t * 30) % 3 : 0;
  for (let i = -9 + tr; i < 3; i += 3) { ctx.fillRect(-10, i, 2.5, 0.8); ctx.fillRect(7.5, i, 2.5, 0.8); }
  ctx.globalCompositeOperation = 'multiply';
  // body: ink b, shaded with ink a dots, ink a stripe off register
  ctx.fillStyle = P.b; ctx.fill(body);
  ctx.save(); ctx.clip(body);
  ctx.fillStyle = halftone(ctx, P.a, 0.55, k, ANGLE.a, 2);
  ctx.fillRect(1.5, -12, 9, 16);
  ctx.fillStyle = P.a; ctx.fillRect(-9, -2.2 + 0.6, 18, 2.4);
  ctx.restore();
  ctx.strokeStyle = P.dark; ctx.lineWidth = 0.9; ctx.stroke(body);
  // window
  ctx.globalCompositeOperation = 'source-over';
  ctx.fillStyle = P.paper; ctx.beginPath(); ctx.arc(-1, -5.5, 3.6, 0, TAU); ctx.fill();
  ctx.globalCompositeOperation = 'multiply';
  ctx.fillStyle = halftone(ctx, P.b, 0.4, k, ANGLE.b, 1.6); ctx.beginPath(); ctx.arc(-0.2, -4.7, 3.2, 0, TAU); ctx.fill();
  ctx.strokeStyle = P.dark; ctx.lineWidth = 1; ctx.beginPath(); ctx.arc(-1, -5.5, 3.6, 0, TAU); ctx.stroke();
  ctx.globalCompositeOperation = 'source-over';
  ctx.fillStyle = P.paper; ctx.beginPath(); ctx.arc(-2.2, -6.8, 1, 0, TAU); ctx.fill();
  // antenna
  ctx.globalCompositeOperation = 'multiply';
  ctx.strokeStyle = P.dark; ctx.lineWidth = 0.8;
  ctx.beginPath(); ctx.moveTo(4, -11); ctx.lineTo(5.5, -14.5); ctx.stroke();
  ctx.fillStyle = P.a; ctx.beginPath(); ctx.arc(5.5, -14.8, 1.1, 0, TAU); ctx.fill();
  // drill cone with spinning grooves
  ctx.fillStyle = P.a; ctx.fill(cone);
  ctx.save(); ctx.clip(cone);
  ctx.fillStyle = halftone(ctx, P.dark, 0.35, k, ANGLE.dark, 1.6);
  ctx.fillRect(0.5, 1, 7, 13);
  ctx.strokeStyle = P.dark; ctx.lineWidth = 0.9;
  const ph = drilling ? (t * 40) % 3.2 : 0;
  for (let yy = 1 + ph - 3.2; yy < 14; yy += 3.2) { ctx.beginPath(); ctx.moveTo(-7, yy); ctx.lineTo(7, yy + 2.6); ctx.stroke(); }
  ctx.restore();
  ctx.strokeStyle = P.dark; ctx.lineWidth = 0.9; ctx.stroke(cone);
  ctx.globalCompositeOperation = 'source-over';
}

export { ICON as SCENE_ICONS };
void drawIcon; void printText; void hasIcon;
