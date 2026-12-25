// First-dive field notes: small printed cards in the corner of the stage that teach what the testers
// missed (hold Down, drill sideways, letting go of Up sinks you, the way back). Each shows once (kept in
// localStorage, not in the game save), closes with its X, by doing the thing, or after a while.
import { $, ci } from './ui-util.js';

const KEY = 'core-sample.hints';
const SHOW_MS = 11000;

export const HINTS = {
  drill: { icon: 'drill', title: 'HOLD TO DRILL', html: 'Hold <kbd>&darr;</kbd> or <kbd>S</kbd> to drill down. Let go to stop.' },
  sideways: { icon: 'mining', title: 'ANY DIRECTION', html: '<kbd>&larr;</kbd> <kbd>&rarr;</kbd> drill sideways for ore. <kbd>&uarr;</kbd> flies up open tunnels, or drills up (slower).' },
  hover: { icon: 'falling', title: 'YOU HOVER', html: 'Let go of <kbd>&uarr;</kbd> and the pod stays where it is. Steer sideways, or <kbd>&darr;</kbd> to drop.' },
  critter: { icon: 'leeching-worm', title: 'IT BITES', html: 'Critters keep biting and won\'t let go. Turn toward it and hold that direction: the drill kills it, and it pays a bounty.' },
  core: { icon: 'planet-core', title: 'THE CORE FIGHTS BACK', html: 'When it glows red, back off one cell. Right after the heat pulse its seams are open: drill for double damage.' },
  surface: { icon: 'return-arrow', title: 'THE WAY BACK', html: '<kbd>E</kbd> surfaces with everything. Run dry and the winch hauls you up, but part of the cargo is lost.' },
  bedrock: { icon: 'stone-block', title: 'BEDROCK', html: 'Dark hatched blocks will not drill yet. Go around, or blast them with a bomb (<kbd>SPACE</kbd>).' },
};

export class Hints {
  constructor(ui, { fresh = false } = {}) {
    this.ui = ui;
    this.fresh = fresh;
    this.seen = fresh ? {} : load();
    this.cur = null;
    this.timer = 0;
    this.queue = [];
    const box = $('hints');
    box?.addEventListener('click', (ev) => { if (ev.target.closest('[data-hint-close]')) this.hide(); });
    box?.addEventListener('pointerdown', (ev) => ev.stopPropagation());
  }

  // Shows a hint once ever. Returns true if it is (or will be) shown.
  show(id, { delay = 0 } = {}) {
    if (this.seen[id] || !HINTS[id] || this.cur === id || this.queue.includes(id)) return false;
    if (this.cur || delay) { this.queue.push(id); if (!this.cur) setTimeout(() => this.next(), delay); return true; }
    this.render(id);
    return true;
  }
  next() {
    if (this.cur) return;
    const id = this.queue.shift();
    if (id && !this.seen[id]) this.render(id);
    else if (this.queue.length) this.next();
  }
  render(id) {
    const h = HINTS[id], box = $('hints');
    if (!box || this.ui.game?.phase !== 'dive') { this.queue.unshift(id); return; }
    this.cur = id;
    this.seen[id] = 1;
    save(this.seen, this.fresh);
    box.innerHTML = `<div class="hint-card" data-hint="${id}">${ci(h.icon)}<div><b>${h.title}</b><span>${h.html}</span></div><button class="hint-x" data-hint-close aria-label="Close hint" tabindex="-1">&times;</button></div>`;
    box.classList.add('on');
    clearTimeout(this.timer);
    this.timer = setTimeout(() => this.hide(id), SHOW_MS / Math.max(1, this.ui.speed || 1));
  }
  // Hides the current hint (or only `id` if given); the next queued one follows.
  hide(id) {
    if (!this.cur || (id && id !== this.cur)) return;
    this.cur = null;
    clearTimeout(this.timer);
    const box = $('hints');
    box?.classList.remove('on');
    if (box) box.innerHTML = '';
    if (this.ui.game?.phase === 'dive') setTimeout(() => this.next(), 700);
  }
  // The dive ended: drop what is showing, keep the queue for the next dive.
  reset() {
    if (this.cur) { const id = this.cur; this.hide(); this.seen[id] = 1; }
    this.queue = this.queue.filter((q) => !this.seen[q]);
  }
}

function load() {
  try { return JSON.parse(localStorage.getItem(KEY) || '{}') || {}; } catch { return {}; }
}
function save(seen, fresh) {
  if (fresh) return;
  try { localStorage.setItem(KEY, JSON.stringify(seen)); } catch { /* private mode */ }
}
