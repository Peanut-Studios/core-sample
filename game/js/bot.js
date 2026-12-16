// Playtest bot. Decides one action at a time, the way a player would click.
// Used by tests/playtest.mjs (rules in Node) and tests/smoke.mjs (real clicks in a browser).
// SAMPLE: waits a human-like reaction time (0.22 to 0.42 s), then smacks the slime's lane.
import { makeRng } from './rng.js';

export class Bot {
  constructor({ playing = true, seed = 1 } = {}) {
    this.playing = playing; // false = the idle player, who never acts
    this.rng = makeRng(seed);
    this.seen = -1;
    this.wait = 0;
  }

  // Returns {type: 'smack', lane} or null. dt = time since the last call.
  decide(game, dt) {
    if (!this.playing || game.lane < 0) { this.seen = -1; return null; }
    if (this.seen !== game.lane) { this.seen = game.lane; this.wait = 0.22 + this.rng.next() * 0.2; }
    this.wait -= dt;
    if (this.wait > 0) return null;
    this.seen = -1;
    return { type: 'smack', lane: game.lane };
  }
}
