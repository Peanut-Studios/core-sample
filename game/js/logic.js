// The rules of one game. Pure logic: no DOM, runs in Node for the playtest.
// SAMPLE GAME "Slime Smack": a slime pops up in one of 5 lanes; smack that lane
// before it escapes. A wrong lane or an escape costs a heart. It speeds up.
import { RULES } from './data.js';
import { makeRng } from './rng.js';

export class Game {
  constructor(seed = 0) {
    this.rng = makeRng(seed);
    this.score = 0;
    this.hearts = RULES.hearts;
    this.window = RULES.startWindow;
    this.lane = -1; // where the slime is, -1 = none
    this.timer = RULES.gap; // time left in the current window or gap
    this.elapsed = 0;
    this.over = false;
    this.events = []; // what happened this step, for the scene: {type, lane}
  }

  step(dt) {
    this.events = [];
    if (this.over) return;
    this.elapsed += dt;
    this.timer -= dt;
    if (this.timer > 0) return;
    if (this.lane >= 0) {
      this.events.push({ type: 'escape', lane: this.lane });
      this.lane = -1;
      this.loseHeart();
      this.timer = RULES.gap;
    } else {
      this.lane = this.rng.int(0, RULES.lanes - 1);
      this.timer = this.window;
      this.events.push({ type: 'spawn', lane: this.lane });
    }
  }

  // The one verb. Returns true on a hit.
  smack(lane) {
    if (this.over || this.lane < 0) return false;
    if (lane === this.lane) {
      this.score += 1;
      this.events.push({ type: 'hit', lane });
      this.lane = -1;
      this.window = Math.max(RULES.minWindow, this.window * RULES.speedUp);
      this.timer = RULES.gap;
      return true;
    }
    this.events.push({ type: 'miss', lane });
    this.loseHeart();
    return false;
  }

  loseHeart() {
    this.hearts -= 1;
    if (this.hearts <= 0) { this.over = true; this.events.push({ type: 'over' }); }
  }
}
