// Core Sample audio: everything is synthesized with WebAudio, no files.
// Warm analog / print-shop palette: filtered saws and triangles, FM bells, gritty
// waveshaped motors, a tape-ish feedback delay and a small room reverb, a slow drone per
// planet. Mastered like a modern indie game: every bus goes through a glue compressor, a
// brickwall-ish limiter and a soft clipper, so one-shots land around -3..-1 dBFS at the
// default volume and the mix never clips. Safe in Node (all no-ops) and never throws:
// every public method is wrapped.
import * as D from './data.js';

const SCALES = {
  minor: [0, 2, 3, 5, 7, 8, 10], aeolian: [0, 2, 3, 5, 7, 8, 10],
  major: [0, 2, 4, 5, 7, 9, 11], ionian: [0, 2, 4, 5, 7, 9, 11],
  dorian: [0, 2, 3, 5, 7, 9, 10], phrygian: [0, 1, 3, 5, 7, 8, 10],
  lydian: [0, 2, 4, 6, 7, 9, 11], mixolydian: [0, 2, 4, 5, 7, 9, 10],
  locrian: [0, 1, 3, 5, 6, 8, 10],
};
const DEFAULT_AMBIENT = [
  { root: 55, mode: 'minor' }, { root: 61.74, mode: 'dorian' },
  { root: 49, mode: 'mixolydian' }, { root: 46.25, mode: 'phrygian' },
];
// Minimum seconds between two plays of the same sound.
const RATE = {
  dug: 0.045, ore: 0.03, 'cargo-full': 0.8, 'fuel-cell': 0.12, crate: 0.12, fossil: 0.4, artifact: 0.6,
  gas: 0.12, heat: 0.4, hurt: 0.14, 'critter-hit': 0.09, 'critter-kill': 0.08, bomb: 0.12, fall: 0.25,
  land: 0.12, blocked: 0.45, 'low-fuel': 1.5, 'low-hull': 2.0, 'depth-record': 1.5, 'core-hit': 0.32,
  'core-crack': 2, 'dive-start': 0.8, 'dive-end': 0.8, buy: 0.08, perk: 0.1, launch: 1.5, win: 3,
  'drone-income': 5, wreck: 1,
  'ui-click': 0.03, 'ui-deny': 0.12, 'ui-open': 0.08, 'ui-close': 0.08, 'ui-tally': 0.035, 'ui-toast': 0.25,
};
// Per-sound trims (linear), applied to every voice a recipe makes. Tuned by rendering each
// sound through the master chain (see the level check in the PR) to peak around -3..-1 dBFS.
const TRIM = {
  dug: 1.5, ore: 2.2, 'cargo-full': 1.1, 'fuel-cell': 1.25, crate: 1.4, fossil: 1, artifact: 1, gas: 1.3, heat: 1.1,
  hurt: 1.7, 'critter-hit': 2.2, 'critter-kill': 1, bomb: 1.25, fall: 2.5, land: 1.4, blocked: 1.7, 'low-fuel': 0.9,
  'low-hull': 0.7, 'depth-record': 0.8, 'core-hit': 1.2, 'core-crack': 1.2, 'dive-start': 0.5, 'dive-end': 0.5,
  buy: 1.3, perk: 1.1, launch: 1, win: 1.25, 'drone-income': 5,
  click: 9, deny: 0.4, open: 1.05, close: 1.05, tally: 12, toast: 0.9,
};
const MAX_VOICES = 110;
const DEFAULT_VOLUME = 0.8;

const clamp = (v, a, b) => (v < a ? a : v > b ? b : v);
const rand = (a, b) => a + Math.random() * (b - a);
const mtof = (root, semis) => root * Math.pow(2, semis / 12);

function getCtor() {
  try {
    if (typeof window === 'undefined') return null;
    return window.AudioContext || window.webkitAudioContext || null;
  } catch { return null; }
}

function tileInfo(tile) {
  try {
    if (tile === 'critter') return { kind: 'critter', hard: 1 };
    const id = typeof tile === 'number' ? (D.TILE_IDS || [])[tile] : tile;
    return (D.TILES && D.TILES[id]) || { kind: String(id || 'dirt'), hard: 1 };
  } catch { return { kind: 'dirt', hard: 1 }; }
}

// tanh-style curve, unity slope near 0, asymptote `ceil`. Input range [-1,1] stands for [-span,span].
function softCurve(n, ceil, span) {
  const c = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    const x = (i / (n - 1)) * 2 - 1;
    c[i] = ceil * Math.tanh((x * span) / ceil);
  }
  return c;
}
// Asymmetric overdrive for grit (drill motor, hurt crunch).
function driveCurve(n, k) {
  const c = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    const x = (i / (n - 1)) * 2 - 1;
    const y = ((1 + k) * x) / (1 + k * Math.abs(x));
    c[i] = y + (x > 0 ? 0.08 * x * x : 0);
  }
  return c;
}

export class Audio {
  constructor(opts = {}) {
    this._opts = opts || {};
    this.ctx = null;
    this._muted = false;
    this._volume = DEFAULT_VOLUME;
    this.planet = -1;
    this.phase = 'base';
    this._last = {};
    this._voices = 0;
    this._k = 1;
    this._combo = 0; this._lastOre = -9;
    this._tallyN = 0; this._lastTally = -9;
    this._drill = null; this._lastDrill = -9;
    this._pad = null;
    this._timer = null;
    this._nextChord = 0; this._chordStep = 0;
    this._nextPhrase = 0; this._melNote = 0;
    this._muffleAt = -9; this._muffle = 1;
    if (opts.context) this._init(opts.context);
  }

  // ---------- public API ----------
  unlock() {
    try {
      if (!this.ctx) {
        const C = getCtor();
        if (!C) return;
        this._init(new C({ latencyHint: 'interactive' }));
      }
      if (this.ctx && this.ctx.state === 'suspended' && this.ctx.resume) this.ctx.resume().catch(() => {});
    } catch { /* no audio */ }
  }

  handle(events, game) {
    try {
      if (!this.ctx) return;
      const t = this.ctx.currentTime;
      if (game) {
        if (game.phase) this.phase = game.phase;
        const p = game.meta && game.meta.planet;
        if (typeof p === 'number' && p !== this.planet) this.setPlanet(p);
        this._updateMuffle(game, t);
      }
      let drilling = false;
      if (events && events.length) {
        const seen = {};
        for (const e of events) {
          if (!e || !e.type) continue;
          if (e.type === 'drill' || e.type === 'drill-start') { drilling = true; this._drillEvent(e, t); continue; }
          if (e.type === 'move' || e.type === 'critter-move') continue;
          const n = (seen[e.type] = (seen[e.type] || 0) + 1);
          if (n > (e.type === 'ore' ? 3 : 1)) continue; // no stacking within one step
          if (e.type === 'dive-end') this._stopDrill(t);
          if (!this._muted) this._event(e, t, game);
        }
      }
      if (this._drill && !drilling && t - this._lastDrill > 0.1) this._stopDrill(t);
    } catch { /* never throw into the game loop */ }
  }

  setPlanet(i) {
    try {
      const idx = Number.isFinite(i) ? i : 0;
      if (idx === this.planet && this._pad) return;
      this.planet = idx;
      if (!this.ctx) return;
      this._startPad();
    } catch { /* ignore */ }
  }

  setMuted(b) {
    try {
      this._muted = !!b;
      if (this._muted) this._stopDrill(this.ctx ? this.ctx.currentTime : 0);
      this._applyGain();
    } catch { /* ignore */ }
  }
  get muted() { return this._muted; }

  setVolume(v) {
    try { this._volume = clamp(Number(v) || 0, 0, 1); this._applyGain(); } catch { /* ignore */ }
  }
  get volume() { return this._volume; }

  ui(name) {
    try {
      if (!this.ctx || this._muted) return;
      const t = this.ctx.currentTime;
      this._play(name, t, null);
    } catch { /* ignore */ }
  }

  // ---------- graph ----------
  _init(ctx) {
    this.ctx = ctx;
    const c = ctx;
    // mix bus -> glue compressor -> limiter -> soft clip -> volume -> warm top -> out
    this.mix = c.createGain(); this.mix.gain.value = 1;
    this.glue = c.createDynamicsCompressor();
    this.glue.threshold.value = -20; this.glue.knee.value = 10; this.glue.ratio.value = 3;
    this.glue.attack.value = 0.005; this.glue.release.value = 0.18;
    this.makeup = c.createGain(); this.makeup.gain.value = 1.25;
    this.limiter = c.createDynamicsCompressor();
    this.limiter.threshold.value = -5; this.limiter.knee.value = 2; this.limiter.ratio.value = 20;
    this.limiter.attack.value = 0.001; this.limiter.release.value = 0.09;
    this.clipIn = c.createGain(); this.clipIn.gain.value = 0.5;      // shaper input [-1,1] = signal [-2,2]
    this.clip = c.createWaveShaper(); this.clip.curve = softCurve(2049, 0.88, 2); this.clip.oversample = '2x';
    this.master = c.createGain();   // user volume, after the limiter so the master is consistent
    this.warm = c.createBiquadFilter(); this.warm.type = 'lowpass'; this.warm.frequency.value = 15000; this.warm.Q.value = 0.5;
    this.mix.connect(this.glue); this.glue.connect(this.makeup); this.makeup.connect(this.limiter);
    this.limiter.connect(this.clipIn); this.clipIn.connect(this.clip); this.clip.connect(this.master);
    this.master.connect(this.warm); this.warm.connect(c.destination);

    this.sfx = c.createGain(); this.sfx.gain.value = 1; this.sfx.connect(this.mix);
    this.driveCurve = driveCurve(1025, 6);
    // tape-ish feedback delay + small room reverb, shared send
    this.send = c.createGain(); this.send.gain.value = 1;
    this.delay = c.createDelay(1.5); this.delay.delayTime.value = 0.31;
    this.fb = c.createGain(); this.fb.gain.value = 0.3;
    this.fbFilter = c.createBiquadFilter(); this.fbFilter.type = 'lowpass'; this.fbFilter.frequency.value = 2400;
    this.wet = c.createGain(); this.wet.gain.value = 0.3;
    this.send.connect(this.delay); this.delay.connect(this.fbFilter); this.fbFilter.connect(this.fb); this.fb.connect(this.delay);
    this.fbFilter.connect(this.wet); this.wet.connect(this.mix);
    try {
      this.verb = c.createConvolver();
      this.verb.buffer = this._impulse(1.9);
      this.verbG = c.createGain(); this.verbG.gain.value = 0.5;
      this.send.connect(this.verb); this.verb.connect(this.verbG); this.verbG.connect(this.mix);
    } catch { /* no convolver */ }
    // ambient bus, muffled with depth
    this.amb = c.createGain(); this.amb.gain.value = 0.0;
    this.ambFilter = c.createBiquadFilter(); this.ambFilter.type = 'lowpass'; this.ambFilter.frequency.value = 5000; this.ambFilter.Q.value = 0.4;
    this.amb.connect(this.ambFilter); this.ambFilter.connect(this.mix);
    this.mel = c.createGain(); this.mel.gain.value = 0.9; this.mel.connect(this.ambFilter);
    // noise buffer (white + a little brown)
    const len = Math.floor(c.sampleRate * 2);
    this.noiseBuf = c.createBuffer(1, len, c.sampleRate);
    const d = this.noiseBuf.getChannelData(0);
    let b = 0;
    for (let i = 0; i < len; i++) { const w = Math.random() * 2 - 1; b = 0.97 * b + 0.03 * w; d[i] = w * 0.6 + b * 2.2; }
    this._applyGain(true);
    if (this._opts.ambient !== false) {
      this.setPlanet(this.planet < 0 ? 0 : this.planet);
      if (!this._pad) this._startPad();
      if (typeof setInterval === 'function' && !this._timer) {
        this._timer = setInterval(() => { try { this._tick(); } catch { /* ignore */ } }, 200);
      }
    }
  }

  _impulse(sec) {
    const c = this.ctx, sr = c.sampleRate, n = Math.floor(sr * sec);
    const buf = c.createBuffer(2, n, sr);
    for (let ch = 0; ch < 2; ch++) {
      const d = buf.getChannelData(ch);
      let lp = 0;
      for (let i = 0; i < n; i++) {
        const x = i / n;
        lp = lp * 0.6 + (Math.random() * 2 - 1) * 0.4;   // darker tail, like a small wooden room
        d[i] = lp * Math.pow(1 - x, 2.6) * (i < sr * 0.01 ? i / (sr * 0.01) : 1) * 0.5;
      }
    }
    return buf;
  }

  _applyGain(instant) {
    if (!this.ctx) return;
    const v = this._volume;
    const lvl = this._muted || v <= 0 ? 0 : v <= DEFAULT_VOLUME ? Math.pow(v / DEFAULT_VOLUME, 1.7) : 1 + (v - DEFAULT_VOLUME) * 0.6;
    const g = this.master.gain;
    try {
      if (instant) g.value = lvl;
      else { g.cancelScheduledValues(this.ctx.currentTime); g.setTargetAtTime(lvl, this.ctx.currentTime, 0.04); }
    } catch { g.value = lvl; }
  }

  _ok(key, t) {
    const r = RATE[key] || 0;
    const l = this._last[key];
    if (l !== undefined && t - l < r) return false;
    if (this._voices > MAX_VOICES) return false;
    this._last[key] = t;
    return true;
  }

  _ambient() {
    const p = (D.PLANETS || [])[this.planet];
    const a = (p && p.ambient) || DEFAULT_AMBIENT[((this.planet % 4) + 4) % 4] || DEFAULT_AMBIENT[0];
    const root = Number(a.root) > 10 ? Number(a.root) : 55;
    const scale = SCALES[a.mode] || SCALES.minor;
    const penta = scale[2] === 3 ? [0, 3, 5, 7, 10] : [0, 2, 4, 7, 9];
    return { root, scale, penta, wave: a.wave || 'triangle', drift: Number(a.drift) || 0.08 };
  }

  // note n of the pentatonic in the planet key, octave offset from root*8
  _pent(n, oct = 3) {
    const { root, penta } = this._ambient();
    const o = Math.floor(n / penta.length), k = ((n % penta.length) + penta.length) % penta.length;
    return mtof(root, (oct + o) * 12 + penta[k]);
  }

  // ---------- voice helpers ----------
  _track(node, nodes) {
    this._voices++;
    node.onended = () => {
      this._voices = Math.max(0, this._voices - 1);
      for (const n of nodes) { try { n.disconnect(); } catch { /* ignore */ } }
    };
  }

  _pan(p, nodes) {
    if (!p || !this.ctx.createStereoPanner) return null;
    const pn = this.ctx.createStereoPanner(); pn.pan.value = clamp(p, -1, 1); nodes.push(pn);
    return pn;
  }

  // Oscillator voice. o: {t, f, f2, glide, type, dur, gain, a, hold, filter, ff, ff2, q, detune, send, dest, pan, drive}
  _tone(o) {
    const c = this.ctx;
    const t = o.t, dur = o.dur || 0.2, a = o.a ?? 0.005;
    const osc = c.createOscillator();
    osc.type = o.type || 'sine';
    osc.frequency.setValueAtTime(Math.max(1, o.f), t);
    if (o.f2) {
      const gt = o.glide ?? dur;
      if (o.lin) osc.frequency.linearRampToValueAtTime(Math.max(1, o.f2), t + gt);
      else osc.frequency.exponentialRampToValueAtTime(Math.max(1, o.f2), t + gt);
    }
    if (o.detune) osc.detune.value = o.detune;
    const g = c.createGain();
    const peak = (o.gain ?? 0.2) * this._k;
    g.gain.setValueAtTime(0.0001, t);
    g.gain.linearRampToValueAtTime(Math.max(0.0002, peak), t + a);
    if (o.hold) g.gain.setValueAtTime(Math.max(0.0002, peak), t + a + o.hold);
    g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
    const nodes = [osc, g];
    let last = osc;
    if (o.drive) {
      const ws = c.createWaveShaper(); ws.curve = this.driveCurve;
      const pre = c.createGain(); pre.gain.value = o.drive;
      last.connect(pre); pre.connect(ws); last = ws; nodes.push(ws, pre);
    }
    if (o.filter) {
      const f = c.createBiquadFilter();
      f.type = o.filter; f.frequency.setValueAtTime(o.ff || 1200, t); f.Q.value = o.q ?? 0.7;
      if (o.ff2) f.frequency.exponentialRampToValueAtTime(Math.max(20, o.ff2), t + (o.fglide ?? dur));
      last.connect(f); last = f; nodes.push(f);
    }
    last.connect(g);
    const pn = this._pan(o.pan, nodes);
    if (pn) { g.connect(pn); pn.connect(o.dest || this.sfx); } else g.connect(o.dest || this.sfx);
    if (o.send) {
      const s = c.createGain(); s.gain.value = o.send; g.connect(s); s.connect(this.send); nodes.push(s);
    }
    osc.start(t); osc.stop(t + dur + 0.05);
    this._track(osc, nodes);
    return osc;
  }

  // Noise voice. o: {t, dur, gain, a, hold, filter, ff, ff2, q, send, dest, rate, pan}
  _noise(o) {
    const c = this.ctx;
    const t = o.t, dur = o.dur || 0.2, a = o.a ?? 0.003;
    const src = c.createBufferSource();
    src.buffer = this.noiseBuf; src.loop = true;
    src.playbackRate.value = o.rate || 1;
    const f = c.createBiquadFilter();
    f.type = o.filter || 'bandpass'; f.frequency.setValueAtTime(o.ff || 1000, t); f.Q.value = o.q ?? 0.8;
    if (o.ff2) f.frequency.exponentialRampToValueAtTime(Math.max(20, o.ff2), t + (o.fglide ?? dur));
    const g = c.createGain();
    const peak = (o.gain ?? 0.2) * this._k;
    g.gain.setValueAtTime(0.0001, t);
    g.gain.linearRampToValueAtTime(Math.max(0.0002, peak), t + a);
    if (o.hold) g.gain.setValueAtTime(Math.max(0.0002, peak), t + a + o.hold);
    g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
    src.connect(f); f.connect(g);
    const nodes = [src, f, g];
    const pn = this._pan(o.pan, nodes);
    if (pn) { g.connect(pn); pn.connect(o.dest || this.sfx); } else g.connect(o.dest || this.sfx);
    if (o.send) { const s = c.createGain(); s.gain.value = o.send; g.connect(s); s.connect(this.send); nodes.push(s); }
    src.start(t, Math.random() * 1.5); src.stop(t + dur + 0.05);
    this._track(src, nodes);
    return src;
  }

  // Two-operator FM bell
  _bell(t, f, gain = 0.12, dur = 1.6, ratio = 3.5, send = 0.35, index = 2.2, pan = 0) {
    const c = this.ctx;
    const car = c.createOscillator(), mod = c.createOscillator(), mg = c.createGain(), g = c.createGain();
    car.frequency.value = f; mod.frequency.value = f * ratio;
    mg.gain.setValueAtTime(f * index, t); mg.gain.exponentialRampToValueAtTime(Math.max(0.01, f * 0.04), t + dur * 0.7);
    mod.connect(mg); mg.connect(car.frequency);
    const pk = Math.max(0.0002, gain * this._k);
    g.gain.setValueAtTime(0.0001, t); g.gain.linearRampToValueAtTime(pk, t + 0.003);
    g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
    car.connect(g);
    const nodes = [car, g];
    const pn = this._pan(pan, nodes);
    if (pn) { g.connect(pn); pn.connect(this.sfx); } else g.connect(this.sfx);
    const s = c.createGain(); s.gain.value = send; g.connect(s); s.connect(this.send); nodes.push(s);
    mod.start(t); car.start(t); mod.stop(t + dur + 0.05); car.stop(t + dur + 0.05);
    mod.onended = () => { try { mod.disconnect(); mg.disconnect(); } catch { /* ignore */ } };
    this._track(car, nodes);
  }

  // Short click transient (attack of most hits).
  _click(t, ff = 3000, gain = 0.4, dur = 0.012) {
    this._noise({ t, dur, gain, a: 0.0005, filter: 'highpass', ff, q: 0.5 });
  }

  // Kick-drum-like body: sine pitch drop.
  _kick(t, f1, f2, gain, dur = 0.25, drive = 0) {
    this._tone({ t, f: f1, f2, glide: dur * 0.6, type: 'sine', dur, gain, a: 0.0015, drive: drive || undefined });
  }

  // ---------- dispatch ----------
  _event(e, t, game) {
    const k = e.type;
    if (!this._ok(k, t)) return;
    this._withTrim(k, () => this._recipe(k, e, t, game));
  }

  _withTrim(k, fn) {
    const prev = this._k;
    this._k = TRIM[k] ?? 1;
    try { fn(); } finally { this._k = prev; }
  }

  _play(name, t, e) {
    const key = { click: 'ui-click', deny: 'ui-deny', open: 'ui-open', close: 'ui-close', tally: 'ui-tally', toast: 'ui-toast', buy: 'buy', launch: 'launch' }[name] || 'ui-click';
    if (!this._ok(key, t)) return;
    const k = TRIM[name] !== undefined ? name : 'click';
    this._withTrim(k, () => {
      switch (name) {
        case 'buy': this._sBuy(t); break;
        case 'deny': this._sDeny(t); break;
        case 'open': this._sOpen(t, true); break;
        case 'close': this._sOpen(t, false); break;
        case 'tally': this._sTally(t); break;
        case 'launch': this._sLaunch(t); break;
        case 'toast': this._sToast(t); break;
        default: this._sClick(t);
      }
    });
  }

  _recipe(k, e, t) {
    switch (k) {
      case 'dug': this._sDug(t, e); break;
      case 'ore': this._sOre(t, e); break;
      case 'cargo-full': this._sCargoFull(t); break;
      case 'fuel-cell': this._sGlug(t); break;
      case 'crate': this._sCrate(t); break;
      case 'fossil': this._sFossil(t); break;
      case 'artifact': this._sArtifact(t); break;
      case 'gas': this._sGas(t); break;
      case 'heat': this._sSizzle(t); break;
      case 'hurt': this._sHurt(t, e.dmg); break;
      case 'critter-hit': this._sSquelch(t, false); break;
      case 'critter-kill': this._sSquelch(t, true); break;
      case 'bomb': this._sBoom(t, 1); break;
      case 'fall': this._sFall(t); break;
      case 'land': this._sLand(t); break;
      case 'blocked': this._sClank(t); break;
      case 'low-fuel': this._sBeep(t); break;
      case 'low-hull': this._sAlarm(t); break;
      case 'depth-record': this._sRecord(t); break;
      case 'core-hit': this._sGong(t, e); break;
      case 'core-crack': this._sCrack(t); break;
      case 'dive-start': this._sWinch(t, true); break;
      case 'dive-end':
        this._sWinch(t, false);
        if (e.reason === 'wreck' && this._ok('wreck', t)) { this._sBoom(t, 0.7); this._sHurt(t + 0.05, 40); }
        break;
      case 'buy': this._sBuy(t); break;
      case 'perk': this._sBuy(t); this._sShimmer(t + 0.14, 0.9); break;
      case 'launch': this._sLaunch(t); break;
      case 'win': this._sFanfare(t); break;
      case 'drone-income': this._sDrone(t); break;
      default: break;
    }
  }

  // ---------- drill motor ----------
  // A gritty two-oscillator motor through an overdrive, chugging with an LFO, plus a
  // bandpassed grind. Harder tiles: lower, strained, grittier, louder grind. Softer: a
  // lighter, higher whir. A chunk tick every quarter of a cell.
  _drillEvent(e, t) {
    this._lastDrill = t;
    if (this._muted) return;
    const info = tileInfo(e.tile);
    const hard = Number.isFinite(info.hard) ? info.hard : 3;
    const hn = clamp(Math.log2(1 + hard) / 3.6, 0, 1); // 0 soft .. 1 very hard
    const core = info.kind === 'core';
    const critter = info.kind === 'critter';
    if (!this._drill) this._startDrill(t);
    const d = this._drill;
    if (!d) return;
    const prog = clamp(Number(e.progress) || 0, 0, 1);
    if (e.type === 'drill-start' || d.hn !== hn) {
      d.hn = hn; d.q = Math.floor(prog * 4);
      const base = core ? 41 : critter ? 70 : 78 - 34 * hn;
      d.base = base;
      d.drive.gain.setTargetAtTime(core ? 5 : 1.4 + 3.2 * hn, t, 0.04);
      d.lp.frequency.setTargetAtTime(core ? 1800 : 900 + 900 * hn, t, 0.04);
      d.nf.frequency.setTargetAtTime(core ? 2600 : 1700 - 700 * hn, t, 0.04);
      d.nf.Q.value = core ? 5 : 1.2 + 2 * hn;
      d.ng.gain.setTargetAtTime(core ? 0.16 : 0.07 + 0.09 * hn, t, 0.04);
      d.chug.frequency.setTargetAtTime(core ? 24 : 19 - 9 * hn, t, 0.05);
      d.chugDepth.gain.setTargetAtTime(0.2 + 0.25 * hn, t, 0.05);
    }
    // pitch climbs as the bit bites through, then a chunk tick each quarter
    const f = d.base * (1 + 0.22 * prog);
    d.saw.frequency.setTargetAtTime(f, t, 0.03);
    d.sq.frequency.setTargetAtTime(f * 0.501, t, 0.03);
    d.whine.frequency.setTargetAtTime(f * 6, t, 0.03);
    const q = Math.floor(prog * 4);
    if (q > d.q && q < 4) {
      d.q = q;
      if (this._ok('chunk', t)) this._withTrim('dug', () => this._sChunk(t, hn));
    }
  }

  _startDrill(t) {
    const c = this.ctx;
    const out = c.createGain(); out.gain.setValueAtTime(0.0001, t); out.gain.linearRampToValueAtTime(0.15, t + 0.035);
    const am = c.createGain(); am.gain.value = 0.7;  // modulated by chug LFO
    const chug = c.createOscillator(); chug.type = 'triangle'; chug.frequency.value = 14;
    const chugDepth = c.createGain(); chugDepth.gain.value = 0.3;
    chug.connect(chugDepth); chugDepth.connect(am.gain);
    const saw = c.createOscillator(); saw.type = 'sawtooth'; saw.frequency.value = 60;
    const sq = c.createOscillator(); sq.type = 'square'; sq.frequency.value = 30;
    const sqG = c.createGain(); sqG.gain.value = 0.5;
    const drive = c.createGain(); drive.gain.value = 2;
    const ws = c.createWaveShaper(); ws.curve = this.driveCurve;
    const lp = c.createBiquadFilter(); lp.type = 'lowpass'; lp.frequency.value = 1200; lp.Q.value = 1.4;
    const hp = c.createBiquadFilter(); hp.type = 'highpass'; hp.frequency.value = 45;
    const sg = c.createGain(); sg.gain.value = 0.32;
    saw.connect(drive); sq.connect(sqG); sqG.connect(drive); drive.connect(ws); ws.connect(lp); lp.connect(hp); hp.connect(sg); sg.connect(am);
    // gear whine, quiet
    const whine = c.createOscillator(); whine.type = 'triangle'; whine.frequency.value = 360;
    const wg = c.createGain(); wg.gain.value = 0.025; whine.connect(wg); wg.connect(am);
    // grind
    const src = c.createBufferSource(); src.buffer = this.noiseBuf; src.loop = true;
    const nf = c.createBiquadFilter(); nf.type = 'bandpass'; nf.frequency.value = 1400; nf.Q.value = 1.5;
    const ng = c.createGain(); ng.gain.value = 0.1;
    src.connect(nf); nf.connect(ng); ng.connect(am);
    am.connect(out); out.connect(this.sfx);
    chug.start(t); saw.start(t); sq.start(t); whine.start(t); src.start(t, Math.random());
    this._drill = { out, am, chug, chugDepth, saw, sq, sqG, drive, ws, lp, hp, sg, whine, wg, src, nf, ng, hn: -1, base: 60, q: 0 };
  }

  _stopDrill(t) {
    const d = this._drill;
    if (!d || !this.ctx) return;
    this._drill = null;
    try {
      d.out.gain.cancelScheduledValues(t);
      d.out.gain.setTargetAtTime(0.0001, t, 0.03);
      d.saw.frequency.setTargetAtTime(d.base * 0.6, t, 0.06);  // spin-down
      const end = t + 0.22;
      for (const s of [d.chug, d.saw, d.sq, d.whine, d.src]) s.stop(end);
      d.src.onended = () => { for (const n of Object.values(d)) { try { n && n.disconnect && n.disconnect(); } catch { /* ignore */ } } };
    } catch { /* ignore */ }
  }

  _sChunk(t, hn) {
    this._noise({ t, dur: 0.05, gain: 0.32, filter: 'bandpass', ff: rand(1600, 2600) - 600 * hn, q: 1.4 });
    this._kick(t, 220 - 80 * hn, 90, 0.2, 0.06);
  }

  // ---------- sound recipes ----------
  _sDug(t, e) {
    const info = tileInfo(e && e.tile);
    const hn = clamp(Math.log2(1 + (Number.isFinite(info.hard) ? info.hard : 2)) / 3.6, 0, 1);
    const kind = info.kind;
    const pan = rand(-0.15, 0.15);
    // transient + crunch body + gravel tail
    this._click(t, 2500, 0.5);
    this._noise({ t, dur: 0.11, gain: 0.7, filter: 'bandpass', ff: rand(1500, 2300) - 500 * hn, ff2: 500, q: 1.1, pan });
    this._noise({ t, dur: 0.14, gain: 0.55, filter: 'lowpass', ff: 700 - 200 * hn, q: 0.9 });
    this._kick(t, 190 - 60 * hn, 48, 0.75, 0.16, 1.5);
    for (let i = 0; i < 3; i++) {
      this._noise({ t: t + 0.03 + i * rand(0.02, 0.035), dur: 0.035, gain: 0.22, filter: 'bandpass', ff: rand(2500, 5000), q: 3, pan: rand(-0.5, 0.5) });
    }
    if (kind === 'ice') this._tone({ t, f: rand(2400, 3000), f2: 1800, type: 'triangle', dur: 0.18, gain: 0.16, send: 0.2 });
    if (kind === 'rock' || kind === 'bedrock') this._tone({ t, f: 520 + rand(-40, 40), type: 'square', dur: 0.09, gain: 0.12, filter: 'bandpass', ff: 1400, q: 4 });
  }

  _sOre(t, e) {
    if (t - this._lastOre < 0.8) this._combo = Math.min(this._combo + 1, 10); else this._combo = 0;
    this._lastOre = t;
    const v = Math.max(1, Number(e.value) || 3);
    const tier = clamp(Math.round(Math.log2(v)) - 2, 0, 8);   // 0..8 by value
    const n = Math.floor(tier / 2) + this._combo;
    const f = this._pent(n, 4);
    const bright = clamp(tier / 8, 0, 1);
    const pan = rand(-0.2, 0.2);
    this._click(t, 5000, 0.25, 0.008);
    this._tone({ t, f, type: 'triangle', dur: 0.4, gain: 0.55, a: 0.002, send: 0.25, pan });
    this._tone({ t, f: f * 2, type: 'sine', dur: 0.28, gain: 0.25, a: 0.002, pan });
    this._bell(t, f * 2, 0.18 + 0.12 * bright, 0.6 + 0.4 * bright, 3.01, 0.3, 1.4, pan);
    if (tier >= 4 || this._combo >= 5) {   // sparkle on high-value ores and long combos
      for (let i = 0; i < 4; i++) {
        this._tone({ t: t + 0.05 + i * 0.045, f: f * [3, 4, 5, 6][i], type: 'sine', dur: 0.22, gain: 0.12 * (0.6 + bright), a: 0.002, send: 0.5, pan: rand(-0.6, 0.6) });
      }
    }
  }

  _sCargoFull(t) {
    this._kick(t, 130, 50, 0.85, 0.28, 2);
    this._noise({ t, dur: 0.16, gain: 0.45, filter: 'lowpass', ff: 600, q: 0.8 });
    this._tone({ t: t + 0.08, f: this._pent(7, 3), type: 'square', dur: 0.14, gain: 0.22, filter: 'lowpass', ff: 1800, hold: 0.06 });
    this._tone({ t: t + 0.24, f: this._pent(4, 3), type: 'square', dur: 0.24, gain: 0.22, filter: 'lowpass', ff: 1400, hold: 0.1, send: 0.2 });
  }

  _sGlug(t) {
    for (let i = 0; i < 6; i++) {
      const f = 200 + i * 95 + rand(-15, 15);
      this._tone({ t: t + i * 0.055, f, f2: f * 2.1, glide: 0.05, type: 'sine', dur: 0.075, gain: 0.45, a: 0.003 });
      this._noise({ t: t + i * 0.055, dur: 0.03, gain: 0.12, filter: 'bandpass', ff: f * 3, q: 5 });
    }
    this._tone({ t: t + 0.34, f: this._pent(10, 3), type: 'triangle', dur: 0.35, gain: 0.35, a: 0.005, send: 0.35 });
    this._tone({ t: t + 0.34, f: this._pent(10, 3) * 2, type: 'sine', dur: 0.25, gain: 0.12, a: 0.005 });
  }

  _sCoins(t, n, g = 1) {
    for (let i = 0; i < n; i++) {
      const tt = t + i * 0.05 + rand(0, 0.012);
      const f = this._pent(12 + ((i * 3) % 7) - (i > 4 ? 2 : 0), 3);
      const pan = rand(-0.5, 0.5);
      this._click(tt, 6000, 0.18 * g, 0.006);
      this._bell(tt, f, 0.22 * g, 0.35, 1.41, 0.25, 1.6, pan);
      this._tone({ t: tt + 0.01, f: f * 1.5, type: 'sine', dur: 0.18, gain: 0.12 * g, a: 0.002, pan });
    }
  }

  _sCrate(t) {
    // wood crack, then coins cascade
    this._click(t, 2000, 0.6, 0.015);
    this._noise({ t, dur: 0.09, gain: 0.6, filter: 'bandpass', ff: 900, q: 2.5 });
    this._kick(t, 160, 70, 0.6, 0.14);
    this._sCoins(t + 0.08, 8);
  }

  // magical bell arpeggio, the best sound in the game
  _sMagic(t, big) {
    const { root, scale } = this._ambient();
    const arp = big ? [0, scale[2], scale[4], 12, 12 + scale[2], 12 + scale[4], 24, 24 + scale[4]] : [0, scale[2], scale[4], 12, 12 + scale[4], 24];
    const step = big ? 0.075 : 0.085;
    // a soft reversed-swell into the first note
    this._noise({ t: t - 0.0, dur: 0.25, gain: 0.25, a: 0.2, filter: 'highpass', ff: 4000, q: 0.5 });
    this._kick(t, 90, 40, 0.5, 0.5);
    arp.forEach((s, i) => {
      const f = mtof(root, 48 + s);
      const pan = (i / (arp.length - 1)) * 1.2 - 0.6;
      this._bell(t + i * step, f, 0.32, 1.8, 3.5, 0.55, 2.4, pan);
      this._tone({ t: t + i * step, f: f * 2, type: 'sine', dur: 0.9, gain: 0.1, a: 0.002, send: 0.6, pan: -pan });
    });
    const end = t + arp.length * step;
    // warm chord bloom under the bells
    [0, scale[2], scale[4], 12].forEach((s) => {
      for (const det of [-7, 7]) this._tone({ t: t + 0.1, f: mtof(root, 24 + s), type: 'sawtooth', dur: 2.2, gain: 0.07, a: 0.35, detune: det, filter: 'lowpass', ff: 500, ff2: 2200, fglide: 0.8, send: 0.4 });
    });
    this._sShimmer(end, big ? 1 : 0.8);
  }

  _sFossil(t) { this._sMagic(t, false); }
  _sArtifact(t) { this._sMagic(t, true); }

  _sShimmer(t, scale = 1) {
    const { root, scale: sc } = this._ambient();
    const notes = [0, sc[2], sc[4], 12, 12 + sc[1]];
    notes.forEach((s, i) => {
      const f = mtof(root, 60 + s);
      this._tone({ t: t + i * 0.035, f, type: 'sine', dur: 1.3, gain: 0.09 * scale, a: 0.02, send: 0.6, detune: rand(-6, 6), pan: rand(-0.7, 0.7) });
    });
  }

  _sGas(t) {
    this._click(t, 1500, 0.4, 0.02);
    this._kick(t, 150, 36, 1.0, 0.5, 1.5);
    this._noise({ t, dur: 0.45, gain: 0.75, filter: 'lowpass', ff: 2400, ff2: 180, q: 1 });
    this._noise({ t: t + 0.06, dur: 1.0, gain: 0.3, filter: 'highpass', ff: 3800, q: 0.4, a: 0.06, hold: 0.25, send: 0.2 });
  }

  _sSizzle(t) {
    for (let i = 0; i < 5; i++) this._noise({ t: t + i * 0.04 + rand(0, 0.025), dur: 0.07, gain: 0.45, filter: 'bandpass', ff: rand(4500, 8000), q: 3, pan: rand(-0.4, 0.4) });
    this._noise({ t, dur: 0.38, gain: 0.3, filter: 'highpass', ff: 4000, q: 0.5, a: 0.01, hold: 0.12 });
    this._tone({ t, f: 300, f2: 180, type: 'sawtooth', dur: 0.2, gain: 0.12, filter: 'lowpass', ff: 900 });
  }

  _sHurt(t, dmg) {
    const k = clamp((Number(dmg) || 10) / 30, 0.6, 1.25);
    this._click(t, 1800, 0.5 * k, 0.015);
    this._kick(t, 140, 38, 1.0 * k, 0.32, 3);
    this._tone({ t, f: 95, f2: 55, type: 'sawtooth', dur: 0.2, gain: 0.3 * k, filter: 'lowpass', ff: 900, q: 1.5, drive: 4 });
    this._noise({ t, dur: 0.16, gain: 0.55 * k, filter: 'bandpass', ff: 1100, ff2: 400, q: 1.2 });
    this._noise({ t: t + 0.02, dur: 0.08, gain: 0.25 * k, filter: 'highpass', ff: 3000, q: 0.5 });
  }

  _sSquelch(t, kill) {
    const pan = rand(-0.3, 0.3);
    this._noise({ t, dur: 0.12, gain: 0.7, filter: 'bandpass', ff: 600, ff2: 2400, q: 5, pan });
    this._tone({ t, f: 180, f2: 360, type: 'square', dur: 0.09, gain: 0.25, filter: 'lowpass', ff: 1400, q: 3, pan });
    this._kick(t, 160, 70, 0.45, 0.1);
    if (kill) {
      this._tone({ t: t + 0.06, f: 420, f2: 1400, glide: 0.05, type: 'sine', dur: 0.08, gain: 0.4 }); // pop
      this._kick(t + 0.06, 180, 50, 0.7, 0.2);
      this._tone({ t: t + 0.12, f: this._pent(7, 4), type: 'triangle', dur: 0.14, gain: 0.3, send: 0.2 });
      this._tone({ t: t + 0.19, f: this._pent(9, 4), type: 'triangle', dur: 0.24, gain: 0.3, send: 0.3 });
    }
  }

  _sBoom(t, k) {
    this._click(t, 1200, 0.9 * k, 0.03);
    this._tone({ t, f: 1100, f2: 110, type: 'triangle', dur: 0.06, gain: 0.45 * k, a: 0.0008 });
    this._tone({ t, f: 95, f2: 26, type: 'sine', dur: 1.3, gain: 1.2 * k, a: 0.003, glide: 0.9, drive: 2.5 });
    this._noise({ t, dur: 1.1, gain: 0.95 * k, filter: 'lowpass', ff: 3200, ff2: 90, q: 0.8, fglide: 0.8, send: 0.15 });
    this._noise({ t: t + 0.04, dur: 1.6, gain: 0.25 * k, filter: 'bandpass', ff: 380, q: 0.5, a: 0.08 });
    for (let i = 0; i < 7; i++) {   // debris
      const tt = t + 0.12 + Math.random() * 0.7;
      this._noise({ t: tt, dur: 0.04, gain: 0.22 * k * (1 - (tt - t) / 1.2), filter: 'bandpass', ff: rand(1500, 4500), q: 3, pan: rand(-0.8, 0.8) });
    }
  }

  _sFall(t) {
    this._tone({ t, f: 900, f2: 380, type: 'triangle', dur: 0.2, gain: 0.3, a: 0.01 });
    this._noise({ t, dur: 0.22, gain: 0.18, filter: 'bandpass', ff: 2000, ff2: 700, q: 1, a: 0.04 });
  }

  _sLand(t) {
    this._click(t, 1500, 0.3, 0.015);
    this._kick(t, 120, 45, 0.85, 0.22, 1.5);
    this._noise({ t, dur: 0.14, gain: 0.45, filter: 'lowpass', ff: 500, q: 0.6 });
  }

  _sClank(t) {
    this._click(t, 3000, 0.5, 0.01);
    for (const [f, g, d] of [[311, 0.28, 0.22], [743, 0.2, 0.18], [1187, 0.14, 0.14], [1621, 0.1, 0.1]]) {
      this._tone({ t, f: f + rand(-8, 8), type: 'sine', dur: d, gain: g, a: 0.001 });
    }
    this._kick(t, 160, 80, 0.45, 0.1);
    this._noise({ t, dur: 0.05, gain: 0.3, filter: 'bandpass', ff: 1800, q: 2 });
  }

  _sBeep(t) {
    this._tone({ t, f: 988, type: 'square', dur: 0.1, gain: 0.25, a: 0.003, hold: 0.06, filter: 'lowpass', ff: 3000 });
    this._tone({ t: t + 0.14, f: 740, type: 'square', dur: 0.12, gain: 0.25, a: 0.003, hold: 0.07, filter: 'lowpass', ff: 3000 });
  }

  _sAlarm(t) {
    for (let i = 0; i < 2; i++) {
      this._tone({ t: t + i * 0.24, f: 520, f2: 940, glide: 0.2, lin: true, type: 'sawtooth', dur: 0.22, gain: 0.3, a: 0.006, hold: 0.14, filter: 'lowpass', ff: 2400, q: 2 });
      this._tone({ t: t + i * 0.24, f: 260, f2: 470, glide: 0.2, lin: true, type: 'square', dur: 0.22, gain: 0.12, a: 0.006, hold: 0.14, filter: 'lowpass', ff: 1200 });
    }
  }

  _sRecord(t) {
    this._noise({ t, dur: 0.75, gain: 0.45, filter: 'bandpass', ff: 300, ff2: 5000, fglide: 0.6, q: 2, a: 0.45, send: 0.3 });
    this._tone({ t, f: 110, f2: 880, glide: 0.6, type: 'sawtooth', dur: 0.7, gain: 0.14, a: 0.3, filter: 'lowpass', ff: 400, ff2: 4000, fglide: 0.6, q: 5, send: 0.3 });
    const f1 = this._pent(10, 3), f2 = this._pent(12, 3), f3 = this._pent(15, 3);
    this._bell(t + 0.6, f1, 0.3, 0.9, 3.01, 0.4, 1.5);
    this._bell(t + 0.7, f2, 0.3, 1.0, 3.01, 0.4, 1.5);
    this._bell(t + 0.8, f3, 0.3, 1.3, 3.01, 0.5, 1.5);
  }

  _sGong(t, e) {
    const max = Number(e.max) || 1, hp = clamp(Number(e.hp) || 0, 0, max);
    const f0 = 46 + 50 * (hp / max);
    this._click(t, 2500, 0.6, 0.02);
    this._kick(t, f0 * 2.5, f0, 0.8, 0.3);
    const parts = [[1, 0.42, 2.2], [2.76, 0.22, 1.5], [5.4, 0.12, 0.9], [8.93, 0.07, 0.5], [1.5, 0.14, 1.8], [4.07, 0.08, 1.1]];
    for (const [r, g, d] of parts) this._tone({ t, f: f0 * r, type: 'sine', dur: d, gain: g, a: 0.002, detune: rand(-6, 6), send: 0.2 });
    this._bell(t, f0 * 4, 0.12, 1.4, 1.414, 0.3, 3);
    this._noise({ t, dur: 0.08, gain: 0.35, filter: 'bandpass', ff: 3200, q: 2 });
  }

  _sCrack(t) {
    const { root, scale } = this._ambient();
    this._sBoom(t, 1.1);
    this._sGong(t, { hp: 0, max: 1 });
    this._noise({ t: t + 0.1, dur: 2.6, gain: 0.3, filter: 'bandpass', ff: 6000, ff2: 300, q: 0.7, fglide: 2.4, send: 0.3 });
    const chord = [0, 7, 12, 12 + scale[2], 19, 24];
    chord.forEach((s, i) => {
      const f = mtof(root, 24 + s);
      for (const dt of [-9, 9]) {
        this._tone({ t: t + 0.45 + i * 0.06, f, type: 'sawtooth', dur: 4.2, gain: 0.075, a: 0.7, hold: 0.8, detune: dt, filter: 'lowpass', ff: 300, ff2: 3000, fglide: 1.6, q: 1, send: 0.35, pan: dt / 20 });
      }
    });
    [0, 7, 12, 19, 24, 31].forEach((s, i) => this._bell(t + 1.0 + i * 0.12, mtof(root, 48 + s), 0.22, 2.0, 3.5, 0.55, 2.2, (i % 2 ? 0.4 : -0.4)));
  }

  _sWinch(t, down) {
    const c = this.ctx;
    const dur = 1.2;
    const osc = c.createOscillator(); osc.type = 'sawtooth';
    const f1 = down ? 150 : 70, f2 = down ? 70 : 150;
    osc.frequency.setValueAtTime(f1, t); osc.frequency.exponentialRampToValueAtTime(f2, t + dur);
    const pre = c.createGain(); pre.gain.value = 2;
    const ws = c.createWaveShaper(); ws.curve = this.driveCurve;
    const lp = c.createBiquadFilter(); lp.type = 'lowpass'; lp.frequency.value = 1100; lp.Q.value = 2;
    const am = c.createGain(); am.gain.value = 0.55;
    const rat = c.createOscillator(); rat.type = 'square';
    rat.frequency.setValueAtTime(down ? 24 : 12, t); rat.frequency.linearRampToValueAtTime(down ? 12 : 24, t + dur);
    const rd = c.createGain(); rd.gain.value = 0.45; rat.connect(rd); rd.connect(am.gain);
    const g = c.createGain();
    const pk = 0.42 * this._k;
    g.gain.setValueAtTime(0.0001, t); g.gain.linearRampToValueAtTime(pk, t + 0.06);
    g.gain.setValueAtTime(pk, t + dur - 0.3); g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
    osc.connect(pre); pre.connect(ws); ws.connect(lp); lp.connect(am); am.connect(g); g.connect(this.sfx);
    osc.start(t); rat.start(t); osc.stop(t + dur + 0.05); rat.stop(t + dur + 0.05);
    this._track(osc, [osc, pre, ws, lp, am, rat, rd, g]);
    this._noise({ t, dur, gain: 0.12, filter: 'bandpass', ff: down ? 1400 : 700, ff2: down ? 600 : 1500, q: 1, a: 0.1, hold: dur - 0.4 });
    this._click(t, 2500, 0.35, 0.015);
    this._kick(t, 140, 60, 0.4, 0.12);
    if (!down) { this._click(t + dur - 0.05, 3000, 0.4, 0.012); this._tone({ t: t + dur - 0.05, f: 1250, type: 'triangle', dur: 0.15, gain: 0.3 }); } // latch
  }

  // cash register: key clack, drawer thunk, ka-ching bells, a few coins
  _sBuy(t) {
    this._click(t, 3000, 0.45, 0.01);
    this._tone({ t, f: 1600, f2: 1000, type: 'triangle', dur: 0.03, gain: 0.25, a: 0.001 });
    this._kick(t + 0.05, 150, 70, 0.5, 0.1);
    this._noise({ t: t + 0.04, dur: 0.08, gain: 0.25, filter: 'bandpass', ff: 1200, ff2: 3000, q: 1.5 });
    this._bell(t + 0.08, 2093, 0.36, 0.9, 1.41, 0.3, 1.8, -0.15);
    this._bell(t + 0.08, 2637, 0.3, 1.0, 1.41, 0.3, 1.8, 0.15);
    this._tone({ t: t + 0.08, f: 4186, type: 'sine', dur: 0.4, gain: 0.08, a: 0.002 });
    this._sCoins(t + 0.16, 3, 0.6);
  }

  _sLaunch(t) {
    this._noise({ t, dur: 3.4, gain: 0.7, filter: 'lowpass', ff: 150, ff2: 5000, fglide: 2.5, q: 1.5, a: 1.6, hold: 0.6, send: 0.2 });
    this._tone({ t, f: 38, f2: 95, glide: 2.6, type: 'sawtooth', dur: 3.4, gain: 0.3, a: 1.4, hold: 0.6, filter: 'lowpass', ff: 200, ff2: 900, q: 1, drive: 3 });
    this._tone({ t, f: 32, f2: 55, glide: 2.6, type: 'sine', dur: 3.2, gain: 0.7, a: 1.2, hold: 0.6 });
    this._click(t + 1.6, 1000, 0.5, 0.04);
    this._kick(t + 1.6, 120, 35, 0.9, 0.6, 2);
  }

  _sFanfare(t) {
    const { root } = this._ambient();
    const base = root * 4;
    const seq = [[0, 0, 0.14], [0, 0.16, 0.14], [0, 0.32, 0.14], [4, 0.48, 0.3], [7, 0.8, 0.3], [12, 1.12, 1.8]];
    for (const [s, dt, d] of seq) {
      const f = mtof(base, s);
      for (const det of [-7, 7]) this._tone({ t: t + dt, f, type: 'sawtooth', dur: d + 0.2, gain: 0.16, a: 0.01, hold: d * 0.5, detune: det, filter: 'lowpass', ff: 700, ff2: 3000, fglide: 0.08, q: 2, send: 0.25, pan: det / 20 });
      this._kick(t + dt, 110, 55, 0.35, 0.12);
    }
    [0, 4, 7, 12, 16].forEach((s) => this._tone({ t: t + 1.12, f: mtof(base, s - 12), type: 'triangle', dur: 2.4, gain: 0.14, a: 0.05, send: 0.3 }));
    this._sCoins(t + 1.2, 8, 0.8);
  }

  _sDrone(t) {
    this._bell(t, 3136, 0.14, 0.25, 1.41, 0.3, 1.4, rand(-0.5, 0.5));
  }

  _sClick(t) {
    this._click(t, 4000, 0.4, 0.006);
    this._tone({ t, f: 1500, f2: 900, type: 'triangle', dur: 0.04, gain: 0.35, a: 0.001 });
    this._tone({ t, f: 200, f2: 120, type: 'sine', dur: 0.04, gain: 0.3, a: 0.001 });
  }

  _sDeny(t) {
    this._tone({ t, f: 150, type: 'square', dur: 0.09, gain: 0.3, hold: 0.04, filter: 'lowpass', ff: 900 });
    this._tone({ t: t + 0.11, f: 112, type: 'square', dur: 0.13, gain: 0.3, hold: 0.06, filter: 'lowpass', ff: 800 });
  }

  _sOpen(t, open) {
    const a = this._pent(open ? 7 : 10, 3), b = this._pent(open ? 10 : 7, 3);
    this._noise({ t, dur: 0.12, gain: 0.18, filter: 'bandpass', ff: open ? 800 : 2600, ff2: open ? 2600 : 800, q: 1.5 });
    this._click(t, 3500, 0.25, 0.006);
    this._tone({ t, f: a, type: 'triangle', dur: 0.12, gain: 0.32 });
    this._tone({ t: t + 0.06, f: b, type: 'triangle', dur: 0.2, gain: 0.32, send: 0.25 });
  }

  _sTally(t) {
    if (t - this._lastTally < 0.25) this._tallyN = Math.min(this._tallyN + 1, 14); else this._tallyN = 0;
    this._lastTally = t;
    const f = this._pent(7 + Math.floor(this._tallyN / 2), 3);
    this._click(t, 5000, 0.2, 0.005);
    this._tone({ t, f, type: 'triangle', dur: 0.08, gain: 0.4, a: 0.001 });
    this._tone({ t, f: f * 2, type: 'sine', dur: 0.05, gain: 0.12, a: 0.001 });
  }

  _sToast(t) {
    this._bell(t, this._pent(12, 3), 0.25, 0.5, 3.01, 0.3, 1.2);
    this._bell(t + 0.08, this._pent(14, 3), 0.22, 0.6, 3.01, 0.3, 1.2);
  }

  // ---------- ambient ----------
  _startPad() {
    const c = this.ctx;
    if (!c || this._opts.ambient === false) return;
    const t = c.currentTime;
    if (this._pad) {   // crossfade out the old one
      const old = this._pad;
      old.out.gain.cancelScheduledValues(t);
      old.out.gain.setTargetAtTime(0.0001, t, 0.8);
      for (const s of old.srcs) { try { s.stop(t + 4); } catch { /* ignore */ } }
      old.srcs[0].onended = () => { for (const n of old.all) { try { n.disconnect(); } catch { /* ignore */ } } };
    }
    const { root } = this._ambient();
    const out = c.createGain(); out.gain.setValueAtTime(0.0001, t); out.gain.linearRampToValueAtTime(1, t + 4);
    const lp = c.createBiquadFilter(); lp.type = 'lowpass'; lp.frequency.value = 520; lp.Q.value = 1.2;
    const lfo = c.createOscillator(); lfo.frequency.value = 0.045 + Math.random() * 0.02;
    const lfoG = c.createGain(); lfoG.gain.value = 260; lfo.connect(lfoG); lfoG.connect(lp.frequency);
    const padG = c.createGain(); padG.gain.value = 0.11;
    lp.connect(padG); padG.connect(out);
    const all = [out, lp, lfo, lfoG, padG], srcs = [lfo], oscs = [];
    const voices = [0, 7, 12];   // root, fifth, octave; moved by the chord scheduler
    voices.forEach((s, vi) => {
      for (const det of [-9, 9]) {
        const o = c.createOscillator(); o.type = vi === 0 ? 'triangle' : 'sawtooth';
        o.frequency.value = mtof(root * 2, s); o.detune.value = det + rand(-2, 2);
        const g = c.createGain(); g.gain.value = vi === 0 ? 0.9 : 0.45;
        o.connect(g); g.connect(lp); all.push(o, g); srcs.push(o); oscs.push({ o, vi });
      }
    });
    // sub
    const sub = c.createOscillator(); sub.type = 'sine'; sub.frequency.value = root;
    const subG = c.createGain(); subG.gain.value = 0.06; sub.connect(subG); subG.connect(out);
    all.push(sub, subG); srcs.push(sub);
    // wind: filtered noise with a slow swell
    const nz = c.createBufferSource(); nz.buffer = this.noiseBuf; nz.loop = true; nz.playbackRate.value = 0.5;
    const bp = c.createBiquadFilter(); bp.type = 'bandpass'; bp.frequency.value = 500; bp.Q.value = 0.9;
    const nG = c.createGain(); nG.gain.value = 0.02;
    const nl = c.createOscillator(); nl.frequency.value = 0.07 + Math.random() * 0.03;
    const nlG = c.createGain(); nlG.gain.value = 0.015; nl.connect(nlG); nlG.connect(nG.gain);
    const fl = c.createOscillator(); fl.frequency.value = 0.031;
    const flG = c.createGain(); flG.gain.value = 300; fl.connect(flG); flG.connect(bp.frequency);
    nz.connect(bp); bp.connect(nG); nG.connect(out);
    all.push(nz, bp, nG, nl, nlG, fl, flG); srcs.push(nz, nl, fl);
    out.connect(this.amb);
    for (const s of srcs) s.start(t);
    this.amb.gain.cancelScheduledValues(t);
    this.amb.gain.setTargetAtTime(this._ambLevel(), t, 0.5);
    this._pad = { out, oscs, srcs, all, root };
    this._chordStep = 0; this._nextChord = t + 10;
    this._nextPhrase = t + 2;
  }

  _ambLevel() { return 0.16 + 0.06 * (1 - this._muffle); }

  _tick() {
    const c = this.ctx;
    if (!c || c.state !== 'running' || !this._pad) return;
    const t = c.currentTime;
    if (this._drill && t - this._lastDrill > 0.25) this._stopDrill(t);
    if (t >= this._nextChord) {
      // slow chord drift: i, VI, iv, VII-ish by scale degree, voices glide
      const { scale } = this._ambient();
      const prog = [0, 5, 3, 6, 0, 4, 2, 6];
      this._chordStep = (this._chordStep + 1) % prog.length;
      const deg = prog[this._chordStep];
      const at = (d) => scale[d % 7] + 12 * Math.floor(d / 7);
      const chord = [at(deg) - (at(deg) > 5 ? 12 : 0), at(deg + 2), at(deg + 4)];
      for (const { o, vi } of this._pad.oscs) {
        try { o.frequency.setTargetAtTime(mtof(this._pad.root * 2, chord[vi]), t, 2.2); } catch { /* ignore */ }
      }
      this._nextChord = t + 10 + Math.random() * 6;
    }
    if (!this._muted && t >= this._nextPhrase) {
      if (this.phase !== 'dive') this._phrase(t + 0.05);
      else if (Math.random() < 0.35) this._deepNote(t + 0.05);
      const bar = 60 / 72 * 4;
      this._nextPhrase = t + bar * (this.phase !== 'dive' ? 1 + Math.floor(Math.random() * 2) : 2 + Math.floor(Math.random() * 2));
    }
  }

  // generative melody at base: a short random walk on the pentatonic, soft electric-piano-ish
  _phrase(t) {
    if (this._voices > MAX_VOICES - 16) return;
    const beat = 60 / 72;
    const len = 3 + Math.floor(Math.random() * 4);
    let n = this._melNote || 5;
    let tt = t;
    for (let i = 0; i < len; i++) {
      n = clamp(n + [-2, -1, -1, 1, 1, 2, 0][Math.floor(Math.random() * 7)], 2, 11);
      const f = this._pent(n, 3);
      const d = beat * [0.5, 1, 1, 1.5][Math.floor(Math.random() * 4)];
      this._tone({ t: tt, f, type: 'triangle', dur: d * 1.8, gain: 0.16, a: 0.015, dest: this.mel, send: 0.35, detune: rand(-4, 4) });
      this._tone({ t: tt, f: f * 2, type: 'sine', dur: d * 1.1, gain: 0.05, a: 0.01, dest: this.mel });
      tt += d;
    }
    this._melNote = n;
  }

  // in a dive, a rare low bell deep in the rock
  _deepNote(t) {
    const f = this._pent(Math.floor(Math.random() * 5), 2);
    this._tone({ t, f, type: 'triangle', dur: 3, gain: 0.14, a: 0.3, dest: this.mel, send: 0.45 });
  }

  _updateMuffle(game, t) {
    if (t - this._muffleAt < 0.25) return;
    this._muffleAt = t;
    let k = 1;
    const dv = game && game.dive;
    if (game && game.phase === 'dive' && dv) {
      const p = (D.PLANETS || [])[dv.planet ?? this.planet];
      const maxM = p && p.depth ? p.depth * 2 : 240;
      k = 1 - clamp((Number(dv.depth) || 0) / maxM, 0, 1);
    }
    if (Math.abs(k - this._muffle) < 0.01) return;
    this._muffle = k;
    try {
      this.ambFilter.frequency.setTargetAtTime(400 + 4600 * k * k, t, 0.6);
      this.amb.gain.setTargetAtTime(this._ambLevel(), t, 0.8);
    } catch { /* ignore */ }
  }
}

export default Audio;
