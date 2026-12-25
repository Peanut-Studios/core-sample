// Every modal of the page: title, intro, haul tally, core cracked, launch, win, offline earnings,
// codex, settings and credits. One modal at a time; later ones wait in a queue.
import { ENDLESS, PLANETS, TILES, ARTIFACTS, FOSSILS, TEXT, WORLD } from './data.js';
import { $, esc, ci, fmt, money, clock, inkCls, statText, corePct } from './ui-util.js';

const MPR = WORLD.metresPerRow || 2;
const REASON = {
  surface: { stamp: 'SURFACED', title: 'BACK ON TOP', text: () => TEXT.surfaceText },
  fuel: { stamp: 'TANK DRY', title: 'WINCHED UP', text: () => TEXT.fuelText },
  wreck: { stamp: 'WRECKED', title: 'HULL BREACHED', text: () => TEXT.wreckText },
  core: { stamp: 'CORE HIT', title: 'CORE CRACKED', text: () => TEXT.crackText },
};

const orb = (pi, cracked = false) => {
  const p = PLANETS[pi] || PLANETS[0];
  return `<div class="pl-orb ${cracked ? 'cracked' : ''}" style="--ink-a:${p.inks.a};--ink-b:${p.inks.b}"><i class="o1"></i><i class="o2"></i><i class="o3"></i><i class="ring"></i></div>`;
};
const riso = (t, cls = '') => `<span class="riso ${cls}" data-text="${esc(t)}">${esc(t)}</span>`;

export class Modals {
  constructor(ui) {
    this.ui = ui;
    this.current = null; // { kind, onContinue, onClose, closable }
    this.queue = [];
    this.timers = [];
  }
  get game() { return this.ui.game; }
  get open() { return !!this.current; }

  show(kind, html, opts = {}) {
    if (this.current && !opts.now) { this.queue.push([kind, html, opts]); return; }
    this.clearTimers();
    const card = $('modalCard');
    card.className = `modal-card ${opts.size || ''} m-${kind}`;
    card.innerHTML = html;
    this.current = { kind, onContinue: opts.onContinue, onClose: opts.onClose, closable: opts.closable !== false };
    $('modal').classList.add('on');
    document.body.dataset.modal = kind;
    this.ui.audio?.ui('open');
    this.ui.hideTip();
    opts.after?.(card);
    const focus = card.querySelector('[data-act="continue"],[data-act="launch"],[data-act="close"]');
    focus?.focus({ preventScroll: true });
  }
  // Defers a modal builder until the current one closes (so it renders with fresh state).
  later(fn) { if (this.current) this.queue.push(['fn', fn]); else fn(); }

  close(how = 'close') {
    if (!this.current) return;
    const cur = this.current;
    this.clearTimers();
    this.current = null;
    $('modal').classList.remove('on');
    delete document.body.dataset.modal;
    this.ui.audio?.ui('close');
    if (how === 'continue') cur.onContinue?.(); else (cur.onClose || cur.onContinue)?.();
    const next = this.queue.shift();
    if (next) {
      if (next[0] === 'fn') next[1]();
      else this.show(next[0], next[1], next[2]);
    }
  }
  cont() { if (this.current) this.close('continue'); }
  escape() { if (this.current?.closable) this.close('close'); }
  clearTimers() { for (const t of this.timers) clearTimeout(t); this.timers = []; }
  wait(ms, fn) { this.timers.push(setTimeout(fn, ms / (this.ui.speed > 1 ? 3 : 1))); }

  // ---------------------------------------------------------------- title
  title({ save, info }) {
    const html = `
      <div class="title-art">
        <div class="sun"></div><div class="sun2"></div>
        <div class="core">${ci('planet-core')}</div>
        <div class="drill">${ci('drill')}</div>
        <div class="gem g1">${ci('cut-diamond')}</div><div class="gem g2">${ci('crystal-cluster')}</div>
        <div class="gem g3">${ci('ore')}</div><div class="gem g4">${ci('ammonite-fossil')}</div>
        <div class="ground"></div>
      </div>
      <div class="title-name">${riso('CORE')} ${riso('SAMPLE')}</div>
      <p class="title-blurb">${esc(TEXT.titleBlurb)}</p>
      <div class="title-btns">
        ${save ? `<button class="btn big dive" data-act="continue">${ci('drill')}<span>CONTINUE<small>${esc(info)}</small></span></button>` : ''}
        <button class="btn ${save ? '' : 'big dive'}" data-act="new">${ci('rocket')}<span>NEW GAME${save ? '' : '<small>Four worlds. One drill.</small>'}</span></button>
      </div>
      <div class="how">
        <span><kbd>&larr;</kbd><kbd>&darr;</kbd><kbd>&rarr;</kbd> or <kbd>WASD</kbd> hold to drill</span>
        <span><kbd>SPACE</kbd> bomb</span><span><kbd>E</kbd> surface</span><span><kbd>M</kbd> mute</span>
      </div>`;
    this.show('title', html, { closable: false, size: 'title' });
  }

  confirmNew(onYes, onNo) {
    this.show('confirm', `<div class="kicker">Start over</div><h2>WIPE THE SAVE?</h2>
      <p>Your rig, credits, shards and codex will be gone for good.</p>
      <div class="row"><button class="btn" data-act="close">KEEP IT</button><button class="btn danger" data-act="yes">${ci('trash-can')}WIPE AND START</button></div>`,
    { size: 'narrow', now: true, onClose: onNo });
    this.current.onYes = () => { this.current = null; $('modal').classList.remove('on'); onYes(); };
  }

  intro(pi, { first = false } = {}) {
    const p = PLANETS[pi];
    const g = this.game;
    const how = first ? `<div class="intro-how">
        <div>${ci('drill')}<b>Hold a direction</b><span>to drill. Up is slower. After flying up you hover; press Down to drop.</span></div>
        <div>${ci('fuel-tank')}<b>Fuel drains</b><span>1 a second, more while drilling. Run dry and the winch hauls you up but drops 30% of the cargo. Press <kbd>E</kbd> in time to keep it all.</span></div>
        <div>${ci('coins')}<b>Sell, upgrade</b><span>Spend credits on the rig and go deeper.</span></div>
        <div>${ci('planet-core')}<b>Crack the core</b><span>It fights back: back off when it glows, dive in while its seams are open. Damage stays between dives.</span></div>
      </div>` : '';
    this.show('intro', `
      <div class="next-world">${orb(pi)}<div><div class="kicker">World ${pi + 1} of ${PLANETS.length}${g.meta.endless ? ` &middot; endless ${g.meta.endless}` : ''}</div><div class="nw-name">${riso(p.name.toUpperCase())}</div><div class="nw-blurb">${esc(p.blurb)}</div></div></div>
      <p>${esc(p.intro || '')}</p>${how}
      <div class="row"><button class="btn big dive" data-act="continue">${ci('oil-rig')}<span>TO THE PAD</span></button></div>`,
    { size: 'narrow' });
  }

  // ---------------------------------------------------------------- haul tally
  haul(h, onDone) {
    const r = REASON[h.reason] || REASON.surface;
    const rows = [];
    const ores = Object.entries(h.ore || {}).sort((a, b) => b[1].value - a[1].value);
    for (const [id, o] of ores) rows.push({ icon: TILES[id]?.icon || 'ore', ink: inkCls(id), name: TILES[id]?.name || id, ct: `x${o.count}`, v: o.value });
    if (h.crateCredits) rows.push({ icon: 'wooden-crate', ink: 'b', name: 'Supply crates', ct: '', v: h.crateCredits });
    if (h.bounty) rows.push({ icon: 'leeching-worm', ink: 'a', name: 'Critter bounties', ct: '', v: h.bounty });
    for (const id of h.fossils || []) { const f = FOSSILS.find((x) => x.id === id); rows.push({ icon: f?.icon || 'ammonite-fossil', ink: 'a', name: `Fossil: ${f?.name || id}`, ct: 'NEW', v: null, cls: 'hl' }); }
    if (h.fossilCredits) rows.push({ icon: 'ammonite-fossil', ink: 'a', name: 'Fossil sales', ct: '', v: h.fossilCredits });
    for (const id of h.artifacts || []) { const a = ARTIFACTS.find((x) => x.id === id); rows.push({ icon: a?.icon || 'glowing-artifact', ink: 'b', name: `Artifact: ${a?.name || id}`, ct: a ? statLine(a) : '', v: null, cls: 'hl2' }); }
    // Everything lost goes on one line (so a wreck card never grows past the window).
    const lostIds = Object.entries(h.lost || {}).filter(([, n]) => n > 0);
    const lostN = lostIds.reduce((a, [, n]) => a + n, 0);
    if (lostN) {
      const what = lostIds.sort((a, b) => b[1] - a[1]).map(([id, n]) => `${n} ${TILES[id]?.name || id}`).join(', ');
      rows.push({ icon: h.reason === 'wreck' ? 'broken-shield' : 'fuel-tank', ink: 'd', name: `Lost: ${what}`, ct: '', v: 0, cls: 'lost', txt: 'LOST' });
    }
    if (!rows.length) rows.push({ icon: 'empty-hourglass', ink: 'd', name: 'Nothing this time', ct: '', v: 0 });
    // How the dive ended, in one plain line: what wrecked you, what the winch cost, or that you kept it all.
    const keptN = Object.values(h.ore || {}).reduce((a, o) => a + (o.count || 0), 0);
    const lostPct = lostN ? Math.round((lostN / (lostN + keptN)) * 100) : 0;
    let verdict = '';
    if (h.reason === 'wreck') {
      const cause = this.ui.wreckCause?.(h);
      verdict = `<div class="verdict bad">${ci('broken-shield')}<span><b>Wrecked${cause ? ` by ${esc(cause)}` : ''}.</b> ${lostN ? `The winch saved what it could: lost ${lostPct}% of the cargo.` : 'Nothing in the hold was lost.'}</span></div>`;
    } else if (h.reason === 'fuel') {
      verdict = `<div class="verdict warn">${ci('fuel-tank')}<span><b>Emergency winch:</b> ${lostN ? `lost ${lostPct}% of the cargo.` : 'kept the cargo this time.'} Press <kbd>E</kbd> before the tank runs dry to keep it all.</span></div>`;
    } else if (h.reason === 'surface') {
      verdict = `<div class="verdict good">${ci('return-arrow')}<span><b>Surfaced:</b> kept everything.</span></div>`;
    }
    const p = PLANETS[h.planet ?? this.game.meta.planet];
    const coreMax = h.coreMax || p.core.hp;
    const meta = [
      `<div class="${h.record ? 'rec' : ''}">${h.record ? 'NEW RECORD' : 'DEPTH'}<b>${h.depth} m</b></div>`,
      `<div>TIME<b>${clock(h.time)}</b></div>`,
      h.coreDamage ? `<div>CORE DAMAGE<b>${fmt(h.coreDamage)}</b></div>` : '',
      h.coreDamage && !h.cracked ? `<div>CORE LEFT<b>${corePct(h.coreHp, coreMax)}%</b></div>` : '',
      h.shards ? `<div class="rec">SHARDS<b>+${h.shards}</b></div>` : '',
    ].join('');
    const head = h.recovered
      ? `<div class="haul-head"><span class="reason-stamp recovered">RECOVERED</span></div>
      <h1>${riso('RECOVERED YOUR LAST DIVE')}</h1>
      <p>The page closed mid-dive. The winch brought the pod up with everything it held.</p>`
      : `<div class="haul-head"><span class="reason-stamp ${h.reason}">${r.stamp}</span></div>
      <h1>${riso(h.cracked ? 'CORE CRACKED' : r.title)}</h1>
      ${verdict || `<p>${esc(r.text())}</p>`}`;
    const html = `${head}
      <div class="tally" id="tally">
        ${rows.map((x, i) => `<div class="trow ${x.cls || ''}" data-i="${i}">${ci(x.icon, x.ink)}<span class="nm">${esc(x.name)}</span><span class="ct">${esc(x.ct)}</span><span class="v">${x.txt || (x.v == null ? '' : '$0')}</span></div>`).join('')}
        <div class="trow total" id="tallyTotal"><span class="nm">TOTAL</span><span class="v">$0</span></div>
      </div>
      <div class="haul-meta">${meta}</div>
      <div class="row sticky-row"><button class="btn big dive" data-act="continue">${ci('coins')}<span>CONTINUE</span><kbd class="key">ENTER</kbd></button></div>`;
    this.show('haul', html, {
      size: 'haul',
      onContinue: onDone, onClose: onDone,
      after: (card) => this.runTally(card, rows, h.total),
    });
  }

  runTally(card, rows, total) {
    const els = [...card.querySelectorAll('.trow[data-i]')];
    const stepMs = Math.max(90, Math.min(260, 1800 / (rows.length + 1)));
    let shown = 0;
    els.forEach((el, i) => this.wait(120 + i * stepMs, () => {
      el.classList.add('in');
      const v = rows[i].v;
      if (v) countUp(el.querySelector('.v'), v, Math.min(400, stepMs * 1.6), (n) => money(n), () => this.ui.audio?.ui('tally'), this);
      else this.ui.audio?.ui('tally');
      shown += v || 0;
    }));
    this.wait(160 + els.length * stepMs, () => {
      const t = card.querySelector('#tallyTotal');
      t.classList.add('in');
      countUp(t.querySelector('.v'), total, 600, (n) => money(n), () => this.ui.audio?.ui('tally'), this);
    });
  }

  // ---------------------------------------------------------------- core cracked, launch, win
  crack(h) {
    const g = this.game, m = g.meta;
    const last = !m.won && m.planet >= PLANETS.length - 1;
    const nxt = last ? null : (m.won ? Math.min(PLANETS.length - 1, ENDLESS.planet ?? PLANETS.length - 1) : (m.planet + 1) % PLANETS.length);
    const next = nxt != null ? `<div class="next-world">${orb(nxt)}<div><div class="kicker">Next world</div><div class="nw-name">${riso(PLANETS[nxt].name.toUpperCase())}</div><div class="nw-blurb">${esc(PLANETS[nxt].blurb)}</div></div></div>` : '';
    this.show('crack', `
      <div class="burst crack"><div class="rays"></div><div class="disc"></div>${ci('planet-core')}</div>
      <h1>${riso(TEXT.crackTitle || 'CORE CRACKED')}</h1>
      <div class="shard-pay">${ci('crystal-growth')}+${h?.shards ?? PLANETS[m.planet].core.shards} Core Shards</div>
      <p>${esc(last ? 'The last core of the route is open. Launch to finish the route.' : TEXT.launchText)}</p>
      ${next}
      <div class="row"><button class="btn" data-act="close">STAY A WHILE</button><button class="btn big ink-b launch" data-act="launch">${ci('rocket')}<span>${last ? 'FINISH' : 'LAUNCH'}</span></button></div>`,
    {});
  }

  launchSeq(pi, endless) {
    const p = PLANETS[pi];
    this.show('launch', `
      <div class="rocket-fly"><div class="stars"></div><div class="dest">EN ROUTE TO ${esc(p.name.toUpperCase())}</div><div class="flame"></div><div class="rk">${ci('rocket')}</div></div>
      <div class="next-world">${orb(pi)}<div><div class="kicker">World ${pi + 1} of ${PLANETS.length}${endless ? ` &middot; endless ${endless}` : ''}</div><div class="nw-name">${riso(p.name.toUpperCase())}</div><div class="nw-blurb">${esc(p.intro || p.blurb)}</div></div></div>
      <div class="row"><button class="btn big dive" data-act="continue">${ci('oil-rig')}<span>TOUCH DOWN</span></button></div>`,
    { size: 'narrow' });
  }

  win() {
    const m = this.game.meta;
    const found = m.artifacts.length + m.fossils.length, all = ARTIFACTS.length + FOSSILS.length;
    const deepest = Math.max(...m.bestDepth);
    this.show('win', `
      <div class="burst"><div class="rays"></div><div class="disc"></div>${ci('trophy')}</div>
      <h1>${riso(TEXT.winTitle || 'FOUR CORES')}</h1>
      <p>${esc(TEXT.winText)}</p>
      <div class="win-stats">
        <div>DIVES<b>${m.wonAtDives ?? m.totalDives}</b></div>
        <div>DEEPEST<b>${deepest} m</b></div>
        <div>CODEX<b>${found}/${all}</b></div>
        <div>ORE MINED<b>${fmt(m.stats.oreMined)}</b></div>
        <div>EARNED<b>$${fmt(m.stats.creditsEarned)}</b></div>
        <div>WRECKS<b>${m.stats.wrecks}</b></div>
      </div>
      <div class="row"><button class="btn big dive" data-act="continue">${ci('infinity')}<span>ENDLESS CORES</span></button></div>`,
    {});
  }

  offline(credits, secs) {
    const drones = Math.max(1, Math.min(5, this.game.stats().drones | 0));
    this.show('offline', `
      <div class="drone-row">${Array.from({ length: drones }, () => ci('delivery-drone')).join('')}</div>
      <div class="kicker">Welcome back</div>
      <h2>${riso('WHILE YOU WERE AWAY')}</h2>
      <p>${esc(TEXT.offlineText)} ${secs ? `(${secs >= 3600 ? `${(secs / 3600).toFixed(1)} h` : `${Math.max(1, Math.round(secs / 60))} min`})` : ''}</p>
      <div class="offline-amt">${ci('coins')}<span id="offAmt">$0</span></div>
      <div class="row"><button class="btn big dive" data-act="continue">${ci('receive-money')}<span>COLLECT</span></button></div>`,
    { size: 'narrow', after: (card) => countUp(card.querySelector('#offAmt'), credits, 900, money, () => this.ui.audio?.ui('tally'), this) });
  }

  // ---------------------------------------------------------------- codex
  codex() {
    const m = this.game.meta;
    const found = m.artifacts.length + m.fossils.length, all = ARTIFACTS.length + FOSSILS.length;
    const card = (x, kind, has) => {
      const pl = PLANETS[x.planet];
      const bonus = kind === 'artifact' ? `<div class="bonus">${esc(statLine(x))}</div>` : `<div class="bonus">Sold for $${fmt(x.credits * (pl?.scale || 1))}</div>`;
      return `<div class="cx ${kind} ${has ? '' : 'locked'}"><span class="pl">W${(x.planet ?? 0) + 1}</span>
        <div class="art">${ci(x.icon)}</div>
        <div class="nm">${has ? esc(x.name) : 'UNKNOWN'}</div>
        ${has ? `<div class="lo">${esc(x.lore)}</div>${bonus}` : `<div class="lo">Somewhere under ${esc(pl?.name || '?')}${kind === 'artifact' && x.band != null && pl ? `, in the ${esc(pl.bands[x.band]?.name || 'deep')}` : ''}.</div>`}
      </div>`;
    };
    this.show('codex', `
      <button class="x" data-act="close" aria-label="Close">&times;</button>
      <div class="kicker">Field notes</div>
      <h2>${riso('CODEX')}</h2>
      <div class="codex-prog"><span>${found}/${all}</span><div class="bar"><i style="width:${(found / all) * 100}%"></i></div><span>${Math.round((found / all) * 100)}%</span></div>
      <h3>${ci('glowing-artifact')} ARTIFACTS <span class="hint">${m.artifacts.length}/${ARTIFACTS.length} &middot; permanent bonuses</span></h3>
      <div class="codex-grid">${ARTIFACTS.map((a) => card(a, 'artifact', m.artifacts.includes(a.id))).join('')}</div>
      <h3>${ci('ammonite-fossil')} FOSSILS <span class="hint">${m.fossils.length}/${FOSSILS.length} &middot; pay once</span></h3>
      <div class="codex-grid">${FOSSILS.map((f) => card(f, 'fossil', m.fossils.includes(f.id))).join('')}</div>`,
    { size: 'wide' });
  }

  // ---------------------------------------------------------------- settings, credits
  settings(saveInfo) {
    const a = this.ui.audio;
    this.show('settings', `
      <button class="x" data-act="close" aria-label="Close">&times;</button>
      <h2>${riso('SETTINGS')}</h2>
      <div class="set-list">
        <div class="set-row"><div><b>SOUND</b><span>Synth effects and the planet drone. (M)</span></div><button class="toggle ${a?.muted ? '' : 'on'}" data-act="mute" aria-label="Sound"></button></div>
        <div class="set-row"><div><b>VOLUME</b><span id="volTxt">${Math.round((a?.volume ?? 0.7) * 100)}%</span></div><input class="vol" id="volume" type="range" min="0" max="100" value="${Math.round((a?.volume ?? 0.7) * 100)}" aria-label="Volume"></div>
        <div class="set-row"><div><b>CREDITS</b><span>Icons, fonts and tools.</span></div><button class="btn small" data-act="credits">${ci('scroll-unfurled')}VIEW</button></div>
        <div class="set-row"><div><b>SAVE CODE</b><span>Back up your progress or move it to another browser.</span></div><div class="btns"><button class="btn small" data-act="export">${ci('cloud-download')}COPY</button><button class="btn small" data-act="import">${ci('cloud-upload')}LOAD</button></div></div>
        <div class="set-row danger-row"><div><b>RESET SAVE</b><span>Start Core Sample from scratch.</span></div><button class="btn small danger" data-act="reset">${ci('trash-can')}RESET</button></div>
      </div>
      <div class="save-line ${saveInfo?.status === 'blocked' ? 'warn' : ''}">${saveLine(saveInfo)}</div>`,
    { size: 'narrow' });
  }

  // ---------------------------------------------------------------- save codes and blocked storage
  saveCode(code, { copied = false, blocked = false } = {}) {
    this.show('savecode', `
      <button class="x" data-act="close" aria-label="Close">&times;</button>
      <div class="kicker">Backup</div>
      <h2>${riso('SAVE CODE')}</h2>
      ${blocked ? blockedText() : ''}
      <textarea class="code-box" id="codeBox" readonly spellcheck="false" aria-label="Save code">${esc(code)}</textarea>
      <div class="code-note" id="codeNote">${copied ? 'Copied to the clipboard. ' : ''}Keep it somewhere safe. Paste it into Settings &gt; Save code &gt; Load to get this progress back.</div>
      <div class="row"><button class="btn" data-act="close">DONE</button><button class="btn ink-b" data-act="copy-code">${ci('cloud-download')}COPY</button></div>`,
    { size: 'narrow', now: true, after: (card) => card.querySelector('#codeBox')?.select() });
  }

  importCode() {
    this.show('import', `
      <button class="x" data-act="close" aria-label="Close">&times;</button>
      <div class="kicker">Restore</div>
      <h2>${riso('LOAD A SAVE')}</h2>
      <p>Paste a save code from Settings &gt; Save code &gt; Copy.</p>
      <textarea class="code-box" id="importBox" spellcheck="false" placeholder="CS1...." aria-label="Paste a save code"></textarea>
      <div class="code-note" id="importNote"></div>
      <div class="row"><button class="btn" data-act="close">CANCEL</button><button class="btn ink-b" data-act="import-go">${ci('cloud-upload')}CHECK CODE</button></div>`,
    { size: 'narrow', now: true, after: (card) => card.querySelector('#importBox')?.focus() });
  }

  confirmImport(info, onYes) {
    this.show('confirm', `<div class="kicker">Load save</div><h2>REPLACE YOUR PROGRESS?</h2>
      <p>This code holds <b>${esc(info)}</b>. Your current progress here will be replaced.</p>
      <div class="row"><button class="btn" data-act="close">CANCEL</button><button class="btn ink-b" data-act="yes">${ci('cloud-upload')}LOAD IT</button></div>`,
    { size: 'narrow', now: true });
    this.current.onYes = () => { this.current = null; $('modal').classList.remove('on'); delete document.body.dataset.modal; this.queue = []; onYes(); };
  }

  saveHelp(info) {
    const blocked = info?.status === 'blocked';
    this.show('savehelp', `
      <button class="x" data-act="close" aria-label="Close">&times;</button>
      <div class="kicker">${blocked ? 'Warning' : 'Autosave'}</div>
      <h2>${riso(blocked ? 'SAVES ARE BLOCKED' : 'YOUR PROGRESS IS SAVED')}</h2>
      ${blocked ? blockedText() : `<p>${saveLine(info)}</p><p class="code-note">The game saves every few seconds, after every dive and purchase, and when you leave. A dive cut short by a closed tab is banked the next time you play.</p>`}
      <div class="row"><button class="btn" data-act="close">OK</button><button class="btn ${blocked ? 'ink-b' : ''}" data-act="export">${ci('cloud-download')}SAVE CODE</button></div>`,
    { size: 'narrow', now: true });
  }

  credits() {
    this.show('credits', `
      <button class="x" data-act="close" aria-label="Close">&times;</button>
      <h2>${riso('CREDITS')}</h2>
      <dl class="credits-list">
        <dt>GAME</dt><dd>Core Sample, made by the studio with plain JavaScript, HTML, CSS and WebAudio.</dd>
        <dt>ICONS</dt><dd>Every silhouette is from <a href="https://game-icons.net" target="_blank" rel="noopener">game-icons.net</a> by Lorc, Delapouite and contributors, licensed <a href="https://creativecommons.org/licenses/by/3.0/" target="_blank" rel="noopener">CC BY 3.0</a>.</dd>
        <dt>FONTS</dt><dd>Archivo Black (Omnibus-Type) and Space Mono (Colophon Foundry), both under the SIL Open Font License 1.1.</dd>
        <dt>SOUND</dt><dd>Synthesised live in the browser. No audio files.</dd>
      </dl>
      <div class="row"><button class="btn" data-act="close">BACK</button></div>`,
    { size: 'narrow', now: true });
  }
}

function saveLine(info) {
  if (!info) return 'Saves automatically after every dive and purchase.';
  const when = info.lastSaved ? ` Last saved at <b>${new Date(info.lastSaved).toLocaleTimeString()}</b>.` : '';
  if (info.status === 'blocked') return 'Your browser is blocking saves for this embedded game. Copy your save code before you leave.';
  if (info.status === 'backup-only') return `Saving to the backup store (the quick store is full or blocked here).${when}`;
  return `Saves automatically every few seconds, after every dive and purchase, and when you leave.${when}`;
}
function blockedText() {
  return `<p>Your browser is not letting this game keep anything: on itch.io the game runs in a frame from another site, and some browsers block or wipe storage for those. Progress made now will be lost when the tab closes.</p>
    <ul class="blocked-how">
      <li>Allow cookies and site data for <b>itch.zone</b> (or turn off strict tracking protection for itch.io), then reload.</li>
      <li>Private windows never keep saves.</li>
      <li>Or copy your save code now and load it next time from Settings.</li>
    </ul>`;
}

function statLine(a) {
  if (!a.stat) return '';
  const names = { drillPower: 'drill speed', radar: 'radar', oreMult: 'ore value', fuelMax: 'fuel', gasFilter: 'gas filter', cargoMax: 'cargo', bombs: 'bomb per dive', crateBonus: 'crate pay', armor: 'critter armor', fuelCellBonus: 'fuel cells', drones: 'drone', hullMax: 'hull', heatShield: 'heat shield', coreDmg: 'core damage', droneRate: 'drone pay', moveTime: 'move time' };
  const n = names[a.stat] || a.stat;
  if (a.mode === 'mul') return `${a.per > 0 ? '+' : ''}${Math.round(a.per * 100)}% ${n}`;
  if (['gasFilter', 'armor', 'heatShield', 'oreMult', 'crateBonus', 'fuelCellBonus', 'coreDmg'].includes(a.stat)) return `+${Math.round(a.per * 100)}% ${n}`;
  return `+${a.per} ${n}`;
}

// Counts a number up in an element, calling tick on each visible change.
export function countUp(el, to, ms, format, tick, owner) {
  if (!el) return;
  const start = performance.now();
  let lastShown = -1, lastTick = 0;
  const run = (now) => {
    const u = Math.min(1, (now - start) / ms);
    const e = 1 - Math.pow(1 - u, 3);
    const v = Math.round(to * e);
    if (v !== lastShown) {
      el.textContent = format(v);
      lastShown = v;
      if (now - lastTick > 70) { tick?.(); lastTick = now; }
    }
    if (u < 1 && el.isConnected) requestAnimationFrame(run);
  };
  requestAnimationFrame(run);
  void owner;
}

export { statText };
