// Core Sample audio: everything is synthesized with WebAudio, no files.
// Warm analog-synth palette: filtered saws and triangles, soft envelopes, a tape-ish
// feedback delay, a slow evolving drone per planet. Safe in Node (all no-ops) and
// never throws: every public method is wrapped.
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
  'drone-income': 4, wreck: 1,
  'ui-click': 0.03, 'ui-deny': 0.12, 'ui-open': 0.08, 'ui-close': 0.08, 'ui-tally': 0.035, 'ui-toast': 0.25,
};
const MAX_VOICES = 56;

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
    const id = typeof tile === 'number' ? (D.TILE_IDS || [])[tile] : tile;
    return (D.TILES && D.TILES[id]) || { kind: String(id || 'dirt'), hard: 1 };
  } catch { return { kind: 'dirt', hard: 1 }; }
}

export class Audio {
  constructor(opts = {}) {
    this._opts = opts || {};
    this.ctx = null;
    this._muted = false;
    this._volume = 0.7;
    this.planet = -1;
    this.phase = 'base';
    this._last = {};
    this._voices = 0;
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
      switch (name) {
        case 'click': if (this._ok('ui-click', t)) this._sClick(t); break;
        case 'buy': if (this._ok('buy', t)) this._sBuy(t); break;
        case 'deny': if (this._ok('ui-deny', t)) this._sDeny(t); break;
        case 'open': if (this._ok('ui-open', t)) this._sOpen(t, true); break;
        case 'close': if (this._ok('ui-close', t)) this._sOpen(t, false); break;
        case 'tally': if (this._ok('ui-tally', t)) this._sTally(t); break;
        case 'launch': if (this._ok('launch', t)) this._sLaunch(t); break;
        case 'toast': if (this._ok('ui-toast', t)) this._sToast(t); break;
        default: if (this._ok('ui-click', t)) this._sClick(t);
      }
    } catch { /* ignore */ }
  }

  // ---------- graph ----------
  _init(ctx) {
    this.ctx = ctx;
    const c = ctx;
    this.master = c.createGain();
    this.comp = c.createDynamicsCompressor();
    this.comp.threshold.value = -16; this.comp.knee.value = 14; this.comp.ratio.value = 4;
    this.comp.attack.value = 0.004; this.comp.release.value = 0.25;
    this.warm = c.createBiquadFilter(); this.warm.type = 'lowpass'; this.warm.frequency.value = 11000; this.warm.Q.value = 0.5;
    this.master.connect(this.comp); this.comp.connect(this.warm); this.warm.connect(c.destination);

    this.sfx = c.createGain(); this.sfx.gain.value = 1.4; this.sfx.connect(this.master);
    // tape-ish feedback delay, shared send
    this.send = c.createGain(); this.send.gain.value = 1;
    this.delay = c.createDelay(1.5); this.delay.delayTime.value = 0.34;
    this.fb = c.createGain(); this.fb.gain.value = 0.34;
    this.fbFilter = c.createBiquadFilter(); this.fbFilter.type = 'lowpass'; this.fbFilter.frequency.value = 2200;
    this.wet = c.createGain(); this.wet.gain.value = 0.28;
    this.send.connect(this.delay); this.delay.connect(this.fbFilter); this.fbFilter.connect(this.fb); this.fb.connect(this.delay);
    this.fbFilter.connect(this.wet); this.wet.connect(this.master);
    // ambient bus, muffled with depth
    this.amb = c.createGain(); this.amb.gain.value = 0.0;
    this.ambFilter = c.createBiquadFilter(); this.ambFilter.type = 'lowpass'; this.ambFilter.frequency.value = 5000; this.ambFilter.Q.value = 0.4;
    this.amb.connect(this.ambFilter); this.ambFilter.connect(this.master);
    this.mel = c.createGain(); this.mel.gain.value = 1.1; this.mel.connect(this.ambFilter);
    // noise buffer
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

  _applyGain(instant) {
    if (!this.ctx) return;
    const v = this._muted ? 0 : Math.pow(this._volume, 1.5) * 0.9;
    const g = this.master.gain;
    try {
      if (instant) g.value = v;
      else { g.cancelScheduledValues(this.ctx.currentTime); g.setTargetAtTime(v, this.ctx.currentTime, 0.05); }
    } catch { g.value = v; }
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
    return { root, scale, penta };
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

  // Oscillator voice. o: {t, f, f2, glide, type, dur, gain, a, curve, filter, ff, ff2, q, detune, send, dest, pan}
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
    const peak = o.gain ?? 0.2;
    g.gain.setValueAtTime(0.0001, t);
    g.gain.linearRampToValueAtTime(peak, t + a);
    if (o.hold) g.gain.setValueAtTime(peak, t + a + o.hold);
    g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
    const nodes = [osc, g];
    let last = osc;
    if (o.filter) {
      const f = c.createBiquadFilter();
      f.type = o.filter; f.frequency.setValueAtTime(o.ff || 1200, t); f.Q.value = o.q ?? 0.7;
      if (o.ff2) f.frequency.exponentialRampToValueAtTime(Math.max(20, o.ff2), t + (o.fglide ?? dur));
      osc.connect(f); last = f; nodes.push(f);
    }
    last.connect(g);
    g.connect(o.dest || this.sfx);
    if (o.send) {
      const s = c.createGain(); s.gain.value = o.send; g.connect(s); s.connect(this.send); nodes.push(s);
    }
    osc.start(t); osc.stop(t + dur + 0.05);
    this._track(osc, nodes);
    return osc;
  }

  // Noise voice. o: {t, dur, gain, a, filter, ff, ff2, q, send, dest, rate}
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
    const peak = o.gain ?? 0.2;
    g.gain.setValueAtTime(0.0001, t);
    g.gain.linearRampToValueAtTime(peak, t + a);
    if (o.hold) g.gain.setValueAtTime(peak, t + a + o.hold);
    g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
    src.connect(f); f.connect(g); g.connect(o.dest || this.sfx);
    const nodes = [src, f, g];
    if (o.send) { const s = c.createGain(); s.gain.value = o.send; g.connect(s); s.connect(this.send); nodes.push(s); }
    src.start(t, Math.random() * 1.5); src.stop(t + dur + 0.05);
    this._track(src, nodes);
    return src;
  }

  // Two-operator FM bell
  _bell(t, f, gain = 0.12, dur = 1.6, ratio = 3.5, send = 0.35) {
    const c = this.ctx;
    const car = c.createOscillator(), mod = c.createOscillator(), mg = c.createGain(), g = c.createGain();
    car.frequency.value = f; mod.frequency.value = f * ratio;
    mg.gain.setValueAtTime(f * 2.2, t); mg.gain.exponentialRampToValueAtTime(f * 0.05, t + dur * 0.7);
    mod.connect(mg); mg.connect(car.frequency);
    g.gain.setValueAtTime(0.0001, t); g.gain.linearRampToValueAtTime(gain, t + 0.004);
    g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
    car.connect(g); g.connect(this.sfx);
    const s = c.createGain(); s.gain.value = send; g.connect(s); s.connect(this.send);
    mod.start(t); car.start(t); mod.stop(t + dur + 0.05); car.stop(t + dur + 0.05);
    mod.onended = () => { try { mod.disconnect(); mg.disconnect(); } catch { /* ignore */ } };
    this._track(car, [car, g, s]);
  }

  // ---------- events ----------
  _event(e, t, game) {
    const k = e.type;
    if (!this._ok(k, t)) return;
    switch (k) {
      case 'dug': this._sDug(t, e); break;
      case 'ore': this._sOre(t, e); break;
      case 'cargo-full': this._sThud(t, 0.3); break;
      case 'fuel-cell': this._sGurgle(t); break;
      case 'crate': this._sCoins(t, 7); break;
      case 'fossil': this._sShimmer(t); break;
      case 'artifact': this._sArtifact(t); break;
      case 'gas': this._sGas(t); break;
      case 'heat': this._sSizzle(t); break;
      case 'hurt': this._sHurt(t, e.dmg); break;
      case 'critter-hit': this._sSquelch(t, false); break;
      case 'critter-kill': this._sSquelch(t, true); break;
      case 'bomb': this._sBoom(t, 1); break;
      case 'fall': this._tone({ t, f: 520, f2: 300, type: 'triangle', dur: 0.16, gain: 0.07, a: 0.02 }); break;
      case 'land': this._sThud(t, 0.12); break;
      case 'blocked': this._sClank(t); break;
      case 'low-fuel': this._sBeep(t); break;
      case 'low-hull': this._sAlarm(t); break;
      case 'depth-record': this._sRecord(t); break;
      case 'core-hit': this._sGong(t, e); break;
      case 'core-crack': this._sCrack(t); break;
      case 'dive-start': this._sWinch(t, true); break;
      case 'dive-end':
        this._sWinch(t, false);
        if (e.reason === 'wreck' && this._ok('wreck', t)) { this._sBoom(t, 0.6); this._sHurt(t + 0.05, 40); }
        break;
      case 'buy': this._sBuy(t); break;
      case 'perk': this._sBuy(t); this._sShimmer(t + 0.12, 0.6); break;
      case 'launch': this._sLaunch(t); break;
      case 'win': this._sFanfare(t); break;
      case 'drone-income': this._tone({ t, f: 2093, type: 'sine', dur: 0.05, gain: 0.04, a: 0.002, send: 0.3 }); break;
      default: break;
    }
  }

  // ---------- drill rumble ----------
  _drillEvent(e, t) {
    this._lastDrill = t;
    if (this._muted) return;
    const info = tileInfo(e.tile);
    const hard = Number.isFinite(info.hard) ? info.hard : 3;
    const hn = clamp(Math.log2(1 + hard) / 3, 0, 1); // 0 soft .. 1 very hard
    const core = info.kind === 'core';
    if (!this._drill) this._startDrill(t);
    const d = this._drill;
    if (!d) return;
    const prog = clamp(Number(e.progress) || 0, 0, 1);
    if (e.type === 'drill-start' || d.hn !== hn) {
      d.hn = hn;
      const sawF = core ? 38 : 62 - 22 * hn;
      d.sawBase = sawF;
      d.nf.frequency.setTargetAtTime(core ? 2600 : 1400 - 700 * hn, t, 0.04);
      d.nf.Q.value = core ? 6 : 1 + 2 * hn;
      d.lp.frequency.setTargetAtTime(core ? 900 : 380 + 260 * hn, t, 0.04);
      d.chug.frequency.setTargetAtTime(core ? 22 : 16 - 7 * hn, t, 0.05);
      d.ng.gain.setTargetAtTime(core ? 0.08 : 0.06 + 0.05 * hn, t, 0.04);
    }
    // slight rising pitch as the bit bites through
    d.saw.frequency.setTargetAtTime(d.sawBase * (1 + 0.18 * prog), t, 0.03);
    d.saw2.frequency.setTargetAtTime(d.sawBase * 1.006 * (1 + 0.18 * prog), t, 0.03);
  }

  _startDrill(t) {
    const c = this.ctx;
    const out = c.createGain(); out.gain.setValueAtTime(0.0001, t); out.gain.linearRampToValueAtTime(0.3, t + 0.04);
    const am = c.createGain(); am.gain.value = 0.75;  // modulated by chug LFO
    const chug = c.createOscillator(); chug.type = 'sine'; chug.frequency.value = 14;
    const chugDepth = c.createGain(); chugDepth.gain.value = 0.25;
    chug.connect(chugDepth); chugDepth.connect(am.gain);
    const saw = c.createOscillator(); saw.type = 'sawtooth'; saw.frequency.value = 55;
    const saw2 = c.createOscillator(); saw2.type = 'sawtooth'; saw2.frequency.value = 55.3;
    const lp = c.createBiquadFilter(); lp.type = 'lowpass'; lp.frequency.value = 450; lp.Q.value = 2;
    const sg = c.createGain(); sg.gain.value = 0.16;
    saw.connect(lp); saw2.connect(lp); lp.connect(sg); sg.connect(am);
    const src = c.createBufferSource(); src.buffer = this.noiseBuf; src.loop = true;
    const nf = c.createBiquadFilter(); nf.type = 'bandpass'; nf.frequency.value = 1000; nf.Q.value = 1.5;
    const ng = c.createGain(); ng.gain.value = 0.08;
    src.connect(nf); nf.connect(ng); ng.connect(am);
    am.connect(out); out.connect(this.sfx);
    chug.start(t); saw.start(t); saw2.start(t); src.start(t, Math.random());
    this._drill = { out, am, chug, chugDepth, saw, saw2, lp, sg, src, nf, ng, hn: -1, sawBase: 55 };
  }

  _stopDrill(t) {
    const d = this._drill;
    if (!d || !this.ctx) return;
    this._drill = null;
    try {
      d.out.gain.cancelScheduledValues(t);
      d.out.gain.setTargetAtTime(0.0001, t, 0.03);
      const end = t + 0.2;
      for (const s of [d.chug, d.saw, d.saw2, d.src]) s.stop(end);
      d.src.onended = () => { for (const n of Object.values(d)) { try { n && n.disconnect && n.disconnect(); } catch { /* ignore */ } } };
    } catch { /* ignore */ }
  }

  // ---------- sound recipes ----------
  _sDug(t) {
    this._noise({ t, dur: 0.07, gain: 0.24, filter: 'bandpass', ff: rand(1800, 2800), ff2: 900, q: 1.2 });
    this._noise({ t: t + 0.02, dur: 0.05, gain: 0.09, filter: 'highpass', ff: 3500, q: 0.5 });
    this._tone({ t, f: 140, f2: 55, type: 'sine', dur: 0.09, gain: 0.26, a: 0.002 });
  }

  _sOre(t, e) {
    if (t - this._lastOre < 0.7) this._combo = Math.min(this._combo + 1, 9); else this._combo = 0;
    this._lastOre = t;
    const v = Math.max(1, Number(e.value) || 3);
    const tier = clamp(Math.round(Math.log2(v)) - 1, 0, 6);   // 0..6 by value
    const n = tier + this._combo;
    const f = this._pent(n, 3);
    const bright = clamp(tier / 6, 0, 1);
    this._tone({ t, f, type: 'triangle', dur: 0.32, gain: 0.26, a: 0.003, send: 0.25 });
    this._tone({ t, f: f * 2, type: 'sine', dur: 0.18 + 0.2 * bright, gain: 0.05 + 0.07 * bright, a: 0.002 });
    if (bright > 0.3) this._tone({ t: t + 0.03, f: f * 3, type: 'sine', dur: 0.35, gain: 0.035 * bright, a: 0.002, send: 0.5 });
  }

  _sThud(t, gain) {
    this._tone({ t, f: 95, f2: 50, type: 'sine', dur: 0.2, gain, a: 0.004 });
    this._noise({ t, dur: 0.12, gain: gain * 0.5, filter: 'lowpass', ff: 320, q: 0.6 });
  }

  _sGurgle(t) {
    for (let i = 0; i < 6; i++) {
      const f = 260 + i * 110 + rand(-20, 20);
      this._tone({ t: t + i * 0.045, f, f2: f * 1.7, glide: 0.04, type: 'sine', dur: 0.06, gain: 0.09, a: 0.004 });
    }
    this._tone({ t: t + 0.28, f: this._pent(7, 2), type: 'triangle', dur: 0.3, gain: 0.07, a: 0.01, send: 0.3 });
  }

  _sCoins(t, n) {
    for (let i = 0; i < n; i++) {
      const tt = t + i * 0.055 + rand(0, 0.01);
      const f = this._pent(10 + ((i * 2) % 6) - (i > 3 ? 2 : 0), 2);
      this._tone({ t: tt, f, type: 'square', dur: 0.12, gain: 0.035, a: 0.002, filter: 'lowpass', ff: 4000, send: 0.2 });
      this._tone({ t: tt + 0.012, f: f * 1.5, type: 'sine', dur: 0.16, gain: 0.04, a: 0.002 });
    }
  }

  _sShimmer(t, scale = 1) {
    const { root, scale: sc } = this._ambient();
    const notes = [0, sc[2], sc[4], 12, 12 + sc[1]];
    notes.forEach((s, i) => {
      const f = mtof(root, 36 + s);
      this._tone({ t: t + i * 0.03, f, type: 'triangle', dur: 1.6, gain: 0.045 * scale, a: 0.06, send: 0.5, detune: rand(-6, 6) });
      this._tone({ t: t + i * 0.03, f: f * 2, type: 'sine', dur: 1.2, gain: 0.02 * scale, a: 0.1, detune: rand(-8, 8) });
    });
  }

  _sArtifact(t) {
    const { root, scale } = this._ambient();
    const arp = [0, scale[2], scale[4], 12, 12 + scale[2], 24];
    arp.forEach((s, i) => this._bell(t + i * 0.085, mtof(root, 36 + s), 0.08, 1.4, 3.5, 0.4));
    this._sShimmer(t + 0.5, 0.8);
  }

  _sGas(t) {
    this._tone({ t, f: 170, f2: 38, type: 'sine', dur: 0.45, gain: 0.32, a: 0.008 });
    this._noise({ t, dur: 0.4, gain: 0.25, filter: 'lowpass', ff: 2400, ff2: 180, q: 1 });
    this._noise({ t: t + 0.08, dur: 0.9, gain: 0.07, filter: 'highpass', ff: 3500, q: 0.4, a: 0.05, send: 0.2 });
  }

  _sSizzle(t) {
    for (let i = 0; i < 3; i++) this._noise({ t: t + i * 0.05 + rand(0, 0.03), dur: 0.08, gain: 0.12, filter: 'bandpass', ff: rand(5000, 8000), q: 3 });
    this._noise({ t, dur: 0.25, gain: 0.06, filter: 'highpass', ff: 4500, q: 0.5, a: 0.02 });
  }

  _sHurt(t, dmg) {
    const k = clamp((Number(dmg) || 10) / 30, 0.4, 1.4);
    this._tone({ t, f: 120, f2: 42, type: 'sine', dur: 0.22, gain: 0.3 * k, a: 0.003 });
    this._tone({ t, f: 90, f2: 60, type: 'sawtooth', dur: 0.14, gain: 0.06 * k, filter: 'lowpass', ff: 500, q: 1 });
    this._noise({ t, dur: 0.1, gain: 0.12 * k, filter: 'lowpass', ff: 600, q: 0.7 });
  }

  _sSquelch(t, kill) {
    this._noise({ t, dur: 0.1, gain: 0.3, filter: 'bandpass', ff: 700, ff2: 2200, q: 4 });
    this._tone({ t, f: 200, f2: 320, type: 'square', dur: 0.08, gain: 0.08, filter: 'lowpass', ff: 1200 });
    if (kill) {
      this._tone({ t: t + 0.07, f: 160, f2: 60, type: 'sine', dur: 0.15, gain: 0.15 });
      this._tone({ t: t + 0.12, f: this._pent(5, 3), type: 'triangle', dur: 0.12, gain: 0.07, send: 0.2 });
      this._tone({ t: t + 0.19, f: this._pent(7, 3), type: 'triangle', dur: 0.2, gain: 0.07, send: 0.3 });
    }
  }

  _sBoom(t, k) {
    this._tone({ t, f: 900, f2: 120, type: 'triangle', dur: 0.05, gain: 0.15 * k, a: 0.001 });
    this._tone({ t, f: 75, f2: 28, type: 'sine', dur: 1.1, gain: 0.55 * k, a: 0.004, glide: 0.8 });
    this._noise({ t, dur: 0.9, gain: 0.35 * k, filter: 'lowpass', ff: 2200, ff2: 90, q: 0.8, fglide: 0.7, send: 0.15 });
    this._noise({ t: t + 0.05, dur: 1.4, gain: 0.05 * k, filter: 'bandpass', ff: 400, q: 0.5, a: 0.1 });
  }

  _sClank(t) {
    this._tone({ t, f: 185, type: 'square', dur: 0.16, gain: 0.1, filter: 'lowpass', ff: 900, q: 2 });
    this._tone({ t, f: 467, type: 'sine', dur: 0.12, gain: 0.08 });
    this._noise({ t, dur: 0.04, gain: 0.08, filter: 'bandpass', ff: 1500, q: 2 });
  }

  _sBeep(t) {
    this._tone({ t, f: 880, type: 'square', dur: 0.11, gain: 0.05, a: 0.004, hold: 0.06, filter: 'lowpass', ff: 2500 });
    this._tone({ t: t + 0.15, f: 659, type: 'square', dur: 0.13, gain: 0.05, a: 0.004, hold: 0.07, filter: 'lowpass', ff: 2500 });
  }

  _sAlarm(t) {
    for (let i = 0; i < 3; i++) {
      this._tone({ t: t + i * 0.22, f: 560, f2: 880, glide: 0.18, lin: true, type: 'sawtooth', dur: 0.2, gain: 0.05, a: 0.01, hold: 0.12, filter: 'lowpass', ff: 1800, q: 3 });
    }
  }

  _sRecord(t) {
    const { root } = this._ambient();
    this._tone({ t, f: root * 4, f2: root * 16, glide: 0.6, type: 'sawtooth', dur: 0.75, gain: 0.06, a: 0.05, hold: 0.4, filter: 'lowpass', ff: 300, ff2: 3500, fglide: 0.6, q: 6, send: 0.4 });
    this._tone({ t: t + 0.55, f: this._pent(10, 3), type: 'triangle', dur: 0.6, gain: 0.07, send: 0.5 });
    this._tone({ t: t + 0.65, f: this._pent(12, 3), type: 'triangle', dur: 0.8, gain: 0.06, send: 0.5 });
  }

  _sGong(t, e) {
    const max = Number(e.max) || 1, hp = clamp(Number(e.hp) || 0, 0, max);
    const f0 = 48 + 52 * (hp / max);
    const parts = [[1, 0.2, 1.6], [2.76, 0.08, 1.1], [5.4, 0.04, 0.7], [8.93, 0.02, 0.4], [1.5, 0.05, 1.3]];
    for (const [r, g, d] of parts) this._tone({ t, f: f0 * r, type: 'sine', dur: d, gain: g, a: 0.002, detune: rand(-5, 5), send: 0.15 });
    this._noise({ t, dur: 0.06, gain: 0.08, filter: 'bandpass', ff: 3000, q: 2 });
  }

  _sCrack(t) {
    const { root, scale } = this._ambient();
    this._sBoom(t, 1.2);
    this._sGong(t, { hp: 0, max: 1 });
    this._noise({ t: t + 0.1, dur: 2.5, gain: 0.12, filter: 'bandpass', ff: 6000, ff2: 300, q: 0.7, fglide: 2.4, send: 0.3 });
    const chord = [0, 7, 12, 12 + scale[2], 19, 24];
    chord.forEach((s, i) => {
      const f = mtof(root, 24 + s);
      for (const dt of [-8, 8]) {
        this._tone({ t: t + 0.5 + i * 0.06, f, type: 'sawtooth', dur: 3.8, gain: 0.035, a: 0.5, detune: dt, filter: 'lowpass', ff: 300, ff2: 2600, fglide: 1.5, q: 1, send: 0.3 });
      }
    });
    [0, 7, 12, 19, 24].forEach((s, i) => this._bell(t + 1.0 + i * 0.12, mtof(root, 48 + s), 0.05, 1.8, 3.5, 0.5));
  }

  _sWinch(t, down) {
    const c = this.ctx;
    const dur = 1.3;
    const osc = c.createOscillator(); osc.type = 'sawtooth';
    const f1 = down ? 150 : 70, f2 = down ? 65 : 160;
    osc.frequency.setValueAtTime(f1, t); osc.frequency.exponentialRampToValueAtTime(f2, t + dur);
    const lp = c.createBiquadFilter(); lp.type = 'lowpass'; lp.frequency.value = 700; lp.Q.value = 3;
    const am = c.createGain(); am.gain.value = 0.5;
    const rat = c.createOscillator(); rat.type = 'square';
    rat.frequency.setValueAtTime(down ? 22 : 12, t); rat.frequency.linearRampToValueAtTime(down ? 12 : 22, t + dur);
    const rd = c.createGain(); rd.gain.value = 0.45; rat.connect(rd); rd.connect(am.gain);
    const g = c.createGain();
    g.gain.setValueAtTime(0.0001, t); g.gain.linearRampToValueAtTime(0.16, t + 0.08);
    g.gain.setValueAtTime(0.16, t + dur - 0.3); g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
    osc.connect(lp); lp.connect(am); am.connect(g); g.connect(this.sfx);
    osc.start(t); rat.start(t); osc.stop(t + dur + 0.05); rat.stop(t + dur + 0.05);
    this._track(osc, [osc, lp, am, rat, rd, g]);
    this._noise({ t, dur, gain: 0.03, filter: 'bandpass', ff: down ? 1400 : 700, ff2: down ? 600 : 1500, q: 1, a: 0.1, hold: dur - 0.4 });
    if (!down) this._tone({ t: t + dur - 0.1, f: 1200, type: 'triangle', dur: 0.12, gain: 0.05 }); // latch
  }

  _sBuy(t) {
    this._noise({ t, dur: 0.03, gain: 0.08, filter: 'highpass', ff: 3000, q: 0.5 });
    this._tone({ t, f: 1318.5, type: 'square', dur: 0.09, gain: 0.04, filter: 'lowpass', ff: 3500 });
    this._tone({ t: t + 0.07, f: 1975.5, type: 'square', dur: 0.12, gain: 0.04, filter: 'lowpass', ff: 3500 });
    this._bell(t + 0.07, 2637, 0.05, 0.7, 1.41, 0.3);
    this._tone({ t: t + 0.07, f: 330, f2: 260, type: 'sine', dur: 0.12, gain: 0.08 });
  }

  _sLaunch(t) {
    this._noise({ t, dur: 3.2, gain: 0.22, filter: 'lowpass', ff: 150, ff2: 4000, fglide: 2.4, q: 1.5, a: 1.6, send: 0.2 });
    this._tone({ t, f: 38, f2: 90, glide: 2.6, type: 'sawtooth', dur: 3.2, gain: 0.12, a: 1.4, filter: 'lowpass', ff: 200, ff2: 600, q: 1 });
    this._tone({ t, f: 30, f2: 50, glide: 2.6, type: 'sine', dur: 3.0, gain: 0.3, a: 1.2 });
  }

  _sFanfare(t) {
    const { root } = this._ambient();
    const base = root * 4;
    const seq = [[0, 0, 0.14], [0, 0.16, 0.14], [0, 0.32, 0.14], [4, 0.48, 0.3], [7, 0.8, 0.3], [12, 1.12, 1.8]];
    for (const [s, dt, d] of seq) {
      const f = mtof(base, s);
      for (const det of [-7, 7]) this._tone({ t: t + dt, f, type: 'sawtooth', dur: d + 0.2, gain: 0.05, a: 0.02, hold: d * 0.5, detune: det, filter: 'lowpass', ff: 600, ff2: 2400, fglide: 0.08, q: 2, send: 0.25 });
    }
    [0, 4, 7, 12, 16].forEach((s) => this._tone({ t: t + 1.12, f: mtof(base, s - 12), type: 'triangle', dur: 2.4, gain: 0.05, a: 0.1, send: 0.3 }));
    this._sCoins(t + 1.2, 8);
  }

  _sClick(t) {
    this._tone({ t, f: 1400, f2: 900, type: 'triangle', dur: 0.035, gain: 0.1, a: 0.001 });
    this._tone({ t, f: 180, type: 'sine', dur: 0.03, gain: 0.06, a: 0.001 });
  }

  _sDeny(t) {
    this._tone({ t, f: 196, type: 'square', dur: 0.09, gain: 0.05, filter: 'lowpass', ff: 800 });
    this._tone({ t: t + 0.1, f: 147, type: 'square', dur: 0.14, gain: 0.05, filter: 'lowpass', ff: 700 });
  }

  _sOpen(t, open) {
    const a = this._pent(open ? 5 : 8, 2), b = this._pent(open ? 8 : 5, 2);
    this._noise({ t, dur: 0.12, gain: 0.03, filter: 'bandpass', ff: open ? 800 : 2400, ff2: open ? 2400 : 800, q: 1.5 });
    this._tone({ t, f: a, type: 'triangle', dur: 0.12, gain: 0.06 });
    this._tone({ t: t + 0.06, f: b, type: 'triangle', dur: 0.18, gain: 0.06, send: 0.25 });
  }

  _sTally(t) {
    if (t - this._lastTally < 0.25) this._tallyN = Math.min(this._tallyN + 1, 14); else this._tallyN = 0;
    this._lastTally = t;
    this._tone({ t, f: this._pent(5 + Math.floor(this._tallyN / 2), 3), type: 'triangle', dur: 0.07, gain: 0.12, a: 0.002 });
  }

  _sToast(t) {
    this._tone({ t, f: this._pent(10, 2), type: 'sine', dur: 0.3, gain: 0.06, send: 0.3 });
    this._tone({ t: t + 0.08, f: this._pent(12, 2), type: 'sine', dur: 0.4, gain: 0.05, send: 0.3 });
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
    const lp = c.createBiquadFilter(); lp.type = 'lowpass'; lp.frequency.value = 420; lp.Q.value = 1.2;
    const lfo = c.createOscillator(); lfo.frequency.value = 0.045 + Math.random() * 0.02;
    const lfoG = c.createGain(); lfoG.gain.value = 220; lfo.connect(lfoG); lfoG.connect(lp.frequency);
    const padG = c.createGain(); padG.gain.value = 0.09;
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
    const subG = c.createGain(); subG.gain.value = 0.07; sub.connect(subG); subG.connect(out);
    all.push(sub, subG); srcs.push(sub);
    // wind: filtered noise with a slow swell
    const nz = c.createBufferSource(); nz.buffer = this.noiseBuf; nz.loop = true; nz.playbackRate.value = 0.5;
    const bp = c.createBiquadFilter(); bp.type = 'bandpass'; bp.frequency.value = 500; bp.Q.value = 0.9;
    const nG = c.createGain(); nG.gain.value = 0.018;
    const nl = c.createOscillator(); nl.frequency.value = 0.07 + Math.random() * 0.03;
    const nlG = c.createGain(); nlG.gain.value = 0.014; nl.connect(nlG); nlG.connect(nG.gain);
    const fl = c.createOscillator(); fl.frequency.value = 0.031;
    const flG = c.createGain(); flG.gain.value = 300; fl.connect(flG); flG.connect(bp.frequency);
    nz.connect(bp); bp.connect(nG); nG.connect(out);
    all.push(nz, bp, nG, nl, nlG, fl, flG); srcs.push(nz, nl, fl);
    out.connect(this.amb);
    for (const s of srcs) s.start(t);
    this.amb.gain.cancelScheduledValues(t);
    this.amb.gain.setTargetAtTime(0.4, t, 0.5);
    this._pad = { out, oscs, srcs, all, root };
    this._chordStep = 0; this._nextChord = t + 10;
    this._nextPhrase = t + 3;
  }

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
      this._nextPhrase = t + bar * (2 + Math.floor(Math.random() * 2));
    }
  }

  // soft generative melody at base: a short random walk on the pentatonic
  _phrase(t) {
    if (this._voices > MAX_VOICES - 10) return;
    const beat = 60 / 72;
    const len = 3 + Math.floor(Math.random() * 3);
    let n = this._melNote || 5;
    let tt = t;
    for (let i = 0; i < len; i++) {
      n = clamp(n + [-2, -1, -1, 1, 1, 2, 0][Math.floor(Math.random() * 7)], 2, 11);
      const f = this._pent(n, 3);
      const d = beat * [0.5, 1, 1, 1.5][Math.floor(Math.random() * 4)];
      this._tone({ t: tt, f, type: 'triangle', dur: d * 1.8, gain: 0.05, a: 0.03, dest: this.mel, send: 0.35, detune: rand(-4, 4) });
      this._tone({ t: tt, f: f * 2, type: 'sine', dur: d * 1.2, gain: 0.012, a: 0.03, dest: this.mel });
      tt += d;
    }
    this._melNote = n;
  }

  // in a dive, a rare low bell deep in the rock
  _deepNote(t) {
    const f = this._pent(Math.floor(Math.random() * 5), 1);
    this._tone({ t, f, type: 'triangle', dur: 3, gain: 0.05, a: 0.4, dest: this.mel, send: 0.4 });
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
      this.ambFilter.frequency.setTargetAtTime(320 + 4700 * k * k, t, 0.6);
      this.amb.gain.setTargetAtTime(0.4 + 0.2 * (1 - k), t, 0.8);
    } catch { /* ignore */ }
  }
}

export default Audio;
