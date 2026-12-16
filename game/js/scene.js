// The play area: a 320x180 pixel-art canvas, scaled up by whole numbers.
// It only draws. The game hands it its state and events.
// Reusable parts: loadSprites (with white hit-flash copies), particles, shake,
// DOM floaters (crisp numbers over the canvas), a painted backdrop.
import { RULES, THEME, FACING, mustFlip } from './data.js';
import { makeRng } from './rng.js';

export const W = 320;
export const H = 180;

export async function loadSprites(ids, base = 'assets/sprites/') {
  const out = {};
  await Promise.all(ids.map((id) => new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => {
      const white = document.createElement('canvas');
      white.width = img.width; white.height = img.height;
      const c = white.getContext('2d');
      c.drawImage(img, 0, 0);
      c.globalCompositeOperation = 'source-in';
      c.fillStyle = '#ffffff';
      c.fillRect(0, 0, img.width, img.height);
      out[id] = { img, white };
      resolve();
    };
    img.onerror = () => reject(new Error(`missing sprite ${id}`));
    img.src = `${base}${id}.png`;
  })));
  return out;
}

// Draws a sprite, mirrored when it has to look the other way.
// want: 'left' | 'right' | '' (as the PNG is). Use for every character so it faces its target.
export function drawSprite(c, img, id, x, y, size, want = '') {
  if (want && mustFlip(FACING[id], want)) {
    c.save();
    c.translate(x + size, y);
    c.scale(-1, 1);
    c.drawImage(img, 0, 0, size, size);
    c.restore();
  } else {
    c.drawImage(img, x, y, size, size);
  }
}

export const laneX = (i) => Math.round(W / 2 + (i - (RULES.lanes - 1) / 2) * 56);
const HOLE_Y = 140;

export class Scene {
  constructor(canvas, sprites, floatersEl) {
    this.ctx = canvas.getContext('2d');
    this.ctx.imageSmoothingEnabled = false;
    this.sp = sprites;
    this.floatersEl = floatersEl;
    this.scale = 2;
    this.t = 0;
    this.particles = [];
    this.shake = 0;
    this.pop = 0; // 0..1 how far the slime is out of its hole
    this.flash = 0;
    this.lane = -1;
    this.backdrop = this.paintBackdrop();
  }

  handle(events) {
    for (const e of events) {
      const x = laneX(e.lane ?? 2);
      if (e.type === 'spawn') { this.lane = e.lane; this.pop = 0; }
      else if (e.type === 'hit') {
        this.flash = 1;
        this.float(x, HOLE_Y - 30, '+1', 'crit');
        for (let i = 0; i < 18; i++) this.spark(x, HOLE_Y - 12, i % 2 ? '#7aea5a' : '#ffffff', 1.3);
        this.shake = 2;
        this.lane = -1;
      } else if (e.type === 'miss') {
        this.float(x, HOLE_Y - 20, 'MISS', 'hurt');
        this.shake = 4;
      } else if (e.type === 'escape') {
        this.float(x, HOLE_Y - 30, 'ESCAPED', 'hurt');
        this.lane = -1;
      } else if (e.type === 'over') {
        this.shake = 6;
      }
    }
  }

  spark(x, y, color, power) {
    const a = Math.random() * Math.PI * 2;
    const sp = (20 + Math.random() * 50) * power;
    this.particles.push({ x, y, vx: Math.cos(a) * sp, vy: Math.sin(a) * sp - 30, life: 0.4 + Math.random() * 0.4, color });
  }

  float(x, y, text, kind) {
    const el = document.createElement('div');
    el.className = `floater ${kind}`;
    el.textContent = text;
    el.style.left = `${x * this.scale}px`;
    el.style.top = `${y * this.scale}px`;
    this.floatersEl.appendChild(el);
    setTimeout(() => el.remove(), 900);
  }

  update(dt) {
    this.t += dt;
    this.pop = Math.min(1, this.pop + dt * 8);
    this.flash = Math.max(0, this.flash - dt * 6);
    this.shake = Math.max(0, this.shake - dt * 18);
    for (const p of this.particles) { p.life -= dt; p.x += p.vx * dt; p.y += p.vy * dt; p.vy += 160 * dt; }
    this.particles = this.particles.filter((p) => p.life > 0);
  }

  draw() {
    const c = this.ctx;
    c.setTransform(1, 0, 0, 1, 0, 0);
    if (this.shake) c.translate(Math.round((Math.random() - 0.5) * this.shake), Math.round((Math.random() - 0.5) * this.shake));
    c.drawImage(this.backdrop, 0, 0);
    for (let i = 0; i < RULES.lanes; i++) {
      const x = laneX(i);
      if (i === this.lane) {
        const s = this.sp.slime;
        const rise = Math.round((1 - this.pop) * 20);
        const bob = Math.round(Math.sin(this.t * 10) * 1);
        c.save();
        c.beginPath(); c.rect(x - 20, 0, 40, HOLE_Y + 2); c.clip();
        drawSprite(c, s.img, 'slime', x - 16, HOLE_Y - 30 + rise + bob, 32);
        c.restore();
      }
      // hole rim in front
      c.fillStyle = '#120c08';
      c.fillRect(x - 16, HOLE_Y, 32, 4);
      c.fillStyle = '#5a4a32';
      c.fillRect(x - 18, HOLE_Y + 3, 36, 3);
    }
    for (const p of this.particles) {
      c.globalAlpha = Math.min(1, p.life / 0.3);
      c.fillStyle = p.color;
      c.fillRect(Math.round(p.x), Math.round(p.y), 1, 1);
    }
    c.globalAlpha = 1;
    if (this.flash) { c.fillStyle = `rgba(255,255,255,${this.flash * 0.15})`; c.fillRect(0, 0, W, H); }
  }

  paintBackdrop() {
    const cv = document.createElement('canvas');
    cv.width = W; cv.height = H;
    const c = cv.getContext('2d');
    const rng = makeRng(7);
    const horizon = 112;
    THEME.sky.forEach((col, b) => {
      const y0 = Math.round((b / THEME.sky.length) * horizon);
      c.fillStyle = col;
      c.fillRect(0, y0, W, horizon - y0);
    });
    c.fillStyle = '#ffd27a';
    for (let y = -14; y <= 14; y++) { const w = Math.round(Math.sqrt(196 - y * y)); c.fillRect(236 - w, 70 + y, w * 2, 1); }
    const ridge = (color, base, amp, step) => {
      c.fillStyle = color;
      let h = base - rng.next() * amp;
      for (let x = 0; x < W; x += step) {
        const nh = base - rng.next() * amp;
        for (let i = 0; i < step; i++) { const yy = Math.round(h + ((nh - h) * i) / step); c.fillRect(x + i, yy, 1, H - yy); }
        h = nh;
      }
    };
    ridge(THEME.far, 100, 46, 16);
    ridge(THEME.mid, 114, 22, 8);
    c.fillStyle = THEME.ground;
    c.fillRect(0, 118, W, H - 118);
    c.fillStyle = THEME.ground2;
    for (let i = 0; i < 700; i++) c.fillRect(rng.int(0, W), rng.int(119, H), rng.int(1, 3), 1);
    if (this.sp.grass) for (let x = 0; x < W; x += 18 + rng.int(0, 22)) c.drawImage(this.sp.grass.img, x, 116 + rng.int(0, 2), 16, 16);
    if (this.sp.tree) { c.drawImage(this.sp.tree.img, 2, 86, 32, 32); c.drawImage(this.sp.tree.img, 288, 84, 32, 32); }
    return cv;
  }
}
