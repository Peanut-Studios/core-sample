// The base side of the page: the upgrade tree, Core Tech perks, the planet card and the go buttons.
import { UPGRADES, BRANCHES, PERKS, PLANETS, WORLD, TILES } from './data.js';
import { Game } from './logic.js';
import { $, esc, ci, fmt, clamp, unitText, rateText, corePct } from './ui-util.js';

const MPR = WORLD.metresPerRow || 2;
// Branches per column of the rig (top to bottom): balanced so no column is much taller than another.
const COLUMNS = [['drill', 'drones'], ['fuel', 'market'], ['hull', 'utility'], ['cargo', 'sensors']];

export class Shop {
  constructor(ui) {
    this.ui = ui;
    this.cards = new Map(); // upgrade id -> element
    this.perkEls = new Map();
    this.built = false;
    this.techShown = null;
    this.sig = '';
  }
  get game() { return this.ui.game; }

  // ---------- upgrade tree ----------
  // Four columns, two branches stacked in each, so the whole rig fits the panel at 1280x720 without
  // scrolling (the Utility column with the bombs included). If a late save still overflows (Core Tech
  // on top), a fade and a "more below" chip say so.
  build() {
    const byId = Object.fromEntries(BRANCHES.map((b) => [b.id, b]));
    const cols = COLUMNS.map((ids) => ids.map((id) => byId[id]).filter(Boolean));
    const used = new Set(COLUMNS.flat());
    for (const b of BRANCHES) if (!used.has(b.id)) cols[cols.length - 1].push(b); // new branches still show
    let html = '<div class="tech-sec" id="techSec" hidden></div>';
    html += `<div class="sec-h"><span class="riso" data-text="THE RIG">THE RIG</span><span class="hint">hover a part for numbers</span></div>`;
    html += '<div class="tree-cols">';
    for (const col of cols) {
      html += '<div class="tree-col">';
      for (const b of col) {
        html += `<div class="br-h ${b.color === 'b' ? 'b' : 'a'}" data-branch="${b.id}">${ci(b.icon)}<span>${esc(b.name)}</span></div>`;
        const nodes = UPGRADES.filter((u) => u.branch === b.id).sort((x, y) => x.pos[1] - y.pos[1]);
        for (const u of nodes) {
          const child = (u.requires || []).some((r) => UPGRADES.find((x) => x.id === r)?.branch === u.branch);
          html += `<button class="node${child ? ' child' : u.pos[1] === 0 ? ' root' : ''}" data-buy="${u.id}" data-tip="@up:${u.id}" tabindex="-1">
            <span class="top">${ci(u.icon)}</span>
            <span class="nm">${esc(u.name)}</span>
            <span class="gain"></span>
            <span class="foot"><span class="cost"></span><span class="lv"></span></span>
            <span class="pips"></span>
          </button>`;
        }
      }
      html += '</div>';
    }
    html += '</div>';
    $('tree').innerHTML = html;
    this.cards.clear();
    for (const el of $('tree').querySelectorAll('[data-buy]')) this.cards.set(el.dataset.buy, el);
    this.built = true;
    this.techShown = null;
    this.refresh(true);
    this.watchScroll();
  }

  // The "more below" chip and fade: shown while the rig box can scroll further down.
  watchScroll() {
    const wrap = $('treeWrap'), box = $('treeBox');
    if (!wrap || !box || this._watching) { this.updateMore(); return; }
    this._watching = true;
    const upd = () => this.updateMore();
    wrap.addEventListener('scroll', upd, { passive: true });
    window.addEventListener('resize', upd);
    if (typeof ResizeObserver !== 'undefined') new ResizeObserver(upd).observe(wrap);
    $('treeMore')?.addEventListener('click', () => wrap.scrollBy({ top: wrap.clientHeight * 0.7, behavior: 'smooth' }));
    upd();
  }
  updateMore() {
    const wrap = $('treeWrap'), box = $('treeBox');
    if (!wrap || !box) return;
    const more = wrap.scrollHeight - wrap.clientHeight - wrap.scrollTop > 6;
    if (box.classList.contains('more') !== more) box.classList.toggle('more', more);
  }

  // Updates card states in place (cheap; runs whenever credits or levels change).
  refresh(force = false) {
    const g = this.game;
    if (!g || !this.built) return;
    const m = g.meta;
    const sig = `${m.credits}|${m.shards}|${JSON.stringify(m.upgrades)}|${JSON.stringify(m.perks)}|${m.planet}|${m.cracked.join()}`;
    if (!force && sig === this.sig) return;
    this.sig = sig;
    for (const u of UPGRADES) {
      const el = this.cards.get(u.id);
      if (!el) continue;
      const lv = g.upgradeLevel(u.id), max = u.max ?? 1;
      const cost = g.upgradeCost(u.id);
      const unlocked = g.isUnlocked(u.id);
      const maxed = lv >= max || g.atCap(u.id); // at its cap, more levels do nothing
      const state = maxed ? 'maxed' : !unlocked ? 'locked' : m.credits >= cost ? 'afford' : 'poor';
      if (el.dataset.state !== state) {
        el.classList.remove('maxed', 'locked', 'afford', 'poor');
        el.classList.add(state);
        el.dataset.state = state;
      }
      el.classList.toggle('linked', (u.requires || []).every((r) => g.upgradeLevel(r) >= 1));
      const lvTxt = max > 1 ? `${lv}/${max}` : lv ? 'ON' : '';
      const lvEl = el.querySelector('.lv');
      if (lvEl.textContent !== lvTxt) lvEl.textContent = lvTxt;
      const pipKey = `${lv}/${max}`;
      if (el.dataset.pips !== pipKey) {
        el.dataset.pips = pipKey;
        el.querySelector('.pips').innerHTML = `<i style="width:${((lv / max) * 100).toFixed(1)}%"></i>`;
      }
      const gain = state === 'maxed' ? '' : this.gainText(u);
      const gEl = el.querySelector('.gain');
      if (gEl.textContent !== gain) { gEl.textContent = gain; el.classList.toggle('has-gain', !!gain); }
      const costHtml = maxed ? 'MAXED' : !unlocked ? `${ci('padlock')}LOCKED` : `${ci('coins')}${fmt(cost)}`;
      if (el.dataset.cost !== costHtml) { el.dataset.cost = costHtml; el.querySelector('.cost').innerHTML = costHtml; }
      el.classList.toggle('long', !maxed && unlocked && fmt(cost).length > 5); // no room for the level next to a long price
    }
    this.refreshTech();
    this.updateMore();
  }

  // Drone parts show what they add before you pay: "+0.42/s".
  gainText(u) {
    if (u.branch !== 'drones' || u.stat === 'idleCap') return '';
    const d = this.droneGain(u.id);
    return d > 0 ? `+${rateText(d)}` : '';
  }
  droneGain(id) {
    const g = this.game, u = UPGRADES.find((x) => x.id === id);
    if (!g || !u || !g.droneRate) return 0;
    const now = g.droneRate(g.stats());
    if (id === 'drone-bay' && g.droneRateIf) { try { return Math.max(0, g.droneRateIf(g.stats().drones + 1) - now); } catch { /* fall back */ } }
    const nx = nextStats(g, { upgrades: { ...g.meta.upgrades, [id]: g.upgradeLevel(id) + 1 } });
    return Math.max(0, g.droneRate(nx) - now);
  }

  // ---------- Core Tech ----------
  refreshTech() {
    const g = this.game, m = g.meta;
    const any = m.shards > 0 || Object.values(m.perks).some((v) => v > 0);
    const sec = $('techSec');
    if (!sec) return;
    if (any !== this.techShown) {
      this.techShown = any;
      sec.hidden = !any;
      if (any) {
        sec.innerHTML = `<div class="sec-h"><span class="riso" data-text="CORE TECH">CORE TECH</span><span class="hint">${ci('crystal-growth')}<b id="techShards"></b> shards, permanent</span></div>
          <div class="tech">${PERKS.map((p) => `<button class="perk" data-perk="${p.id}" data-tip="@perk:${p.id}">${ci(p.icon)}<span class="nm">${esc(p.name)}</span><span class="cost"></span><span class="ds">${esc(p.desc)}</span><span class="pips"></span></button>`).join('')}</div>`;
        this.perkEls.clear();
        for (const el of sec.querySelectorAll('[data-perk]')) this.perkEls.set(el.dataset.perk, el);
      }
    }
    if (!any) return;
    $('techShards').textContent = fmt(m.shards);
    for (const p of PERKS) {
      const el = this.perkEls.get(p.id);
      if (!el) continue;
      const lv = g.perkLevel ? g.perkLevel(p.id) : (m.perks[p.id] | 0);
      const max = p.max ?? 1, cost = g.perkCost(p.id);
      const st = lv >= max ? 'maxed' : m.shards >= cost ? 'afford' : 'poor';
      el.classList.remove('maxed', 'afford', 'poor');
      el.classList.add(st);
      el.querySelector('.cost').innerHTML = st === 'maxed' ? 'MAXED' : `${ci('crystal-growth')}${cost}`;
      el.querySelector('.pips').innerHTML = Array.from({ length: max }, (_, i) => `<i class="${i < lv ? 'on' : ''}"></i>`).join('');
    }
  }

  pop(selector) {
    const el = document.querySelector(selector);
    if (!el) return;
    el.classList.remove('bought');
    void el.offsetWidth;
    el.classList.add('bought');
  }

  // ---------- tooltips ----------
  tip(key) {
    const g = this.game;
    const [kind, id] = key.split(':');
    if (kind === 'up') {
      const u = UPGRADES.find((x) => x.id === id);
      if (!u) return '';
      const lv = g.upgradeLevel(id), max = u.max ?? 1;
      const pv = this.preview(u);
      let h = `<h4>${esc(u.name)} <em>${lv}/${max}</em></h4>${esc(pv?.text || u.desc)}`;
      const capped = lv < max && g.atCap(id);
      if (capped && pv) h += `<span class="nx">Now <em>${esc(pv.now)}</em>: already at its cap, more levels would do nothing</span>`;
      else if (lv < max && pv) {
        h += `<span class="nx">${esc(pv.now)} &rarr; <em>${esc(pv.next)}</em></span>`;
        if (u.branch === 'drones' && u.stat !== 'idleCap' && !pv.text) {
          const gn = this.droneGain(id), now = g.droneRate ? g.droneRate(g.stats()) : 0;
          h += `<span class="nx">Drone pay ${esc(rateText(now))} &rarr; <em>${esc(rateText(now + gn))}</em><small>+${esc(rateText(gn))} right now. Grows with your best depth.</small></span>`;
        }
        h += `<span class="nx">Cost <em>$${fmt(g.upgradeCost(id))}</em></span>`;
      } else if (pv) h += `<span class="nx">Now <em>${esc(pv.now)}</em> (maxed)</span>`;
      if (!g.isUnlocked(id)) {
        const need = (u.requires || []).filter((r) => g.upgradeLevel(r) < 1).map((r) => UPGRADES.find((x) => x.id === r)?.name || r);
        h += `<span class="req">Needs ${need.length ? esc(need.join(' + ')) : `world ${(u.unlockPlanet ?? 0) + 1}`}</span>`;
      }
      return h;
    }
    if (kind === 'perk') {
      const p = PERKS.find((x) => x.id === id);
      if (!p) return '';
      const lv = g.meta.perks[id] | 0, max = p.max ?? 1;
      let h = `<h4>${esc(p.name)} <em>${lv}/${max}</em></h4>${esc(p.desc)}`;
      if (lv < max && p.stat) {
        const nx = nextStats(g, { perks: { ...g.meta.perks, [id]: lv + 1 } })[p.stat];
        h += `<span class="nx">${esc(unitText(p.stat, g.stats()[p.stat], { dirtHard: dirtHard(g) }))} &rarr; <em>${esc(unitText(p.stat, nx, { dirtHard: dirtHard(g) }))}</em></span>`;
        h += `<span class="nx">Cost <em>${g.perkCost(id)} shards</em></span>`;
      }
      return h;
    }
    return '';
  }

  // "now -> next" in real units. Uses game.upgradePreview(id) when the rules provide it (so the line
  // matches the description), else computes both from stats() with the level patched.
  preview(u) {
    const g = this.game;
    if (!u.stat) return null;
    const ctx = { dirtHard: dirtHard(g) };
    let pv = null;
    if (g.upgradePreview) { try { pv = g.upgradePreview(u.id); } catch { pv = null; } }
    const lv = g.upgradeLevel(u.id);
    const stat = pv?.stat || u.stat;
    const nowV = pv && pv.now != null ? pv.now : g.stats()[stat];
    const nextV = pv && pv.next != null ? pv.next : nextStats(g, { upgrades: { ...g.meta.upgrades, [u.id]: lv + 1 } })[stat];
    const show = (v) => (typeof v === 'string' ? v : unitText(stat, v, ctx));
    let pct = '';
    if (typeof nowV === 'number' && typeof nextV === 'number' && nowV > 0 && stat === 'drillPower') pct = ` (${Math.round((nextV / nowV - 1) * 100)}% faster)`;
    return { stat, now: show(nowV), next: `${show(nextV)}${pct}`, text: pv?.text || null };
  }

  // ---------- planet card ----------
  renderPlanet() {
    const g = this.game, m = g.meta, pi = m.planet, p = PLANETS[pi];
    const cracked = !!m.cracked[pi];
    const max = m.coreMax?.[pi] ?? p.core.hp;
    const hp = cracked ? 0 : (m.coreHp[pi] ?? max);
    const best = m.bestDepth[pi] || 0;
    const total = p.depth * MPR;
    const bandsH = p.bands.map((b) => `<i style="flex-grow:${b.to - b.from}"></i>`).join('');
    const names = p.bands.map((b) => {
      const reached = best >= b.from * MPR;
      return `<div class="${reached ? 'reached' : 'locked'}"><span>${esc(b.name)}</span><em>${b.from * MPR} m</em></div>`;
    }).join('');
    const bestPct = clamp(best / total, 0, 1) * 100;
    const coreTxt = cracked ? 'CRACKED' : `${fmt(Math.ceil(hp))} / ${fmt(max)} <em>${corePct(hp, max)}%</em>`;
    const endless = m.endless ? ` &middot; ENDLESS ${m.endless}` : '';
    const tierNeed = p.needTier > 1 ? `<span class="pl-need" data-tip="&lt;h4&gt;Drill tier ${p.needTier}&lt;/h4&gt;This world has a bedrock shelf. Bombs and gaps get you through, the right bit is faster.">${ci('stone-block')}TIER ${p.needTier}</span>` : '';
    $('planetPanel').innerHTML = `
      <div class="pl-orb ${cracked ? 'cracked' : ''}"><i class="o1"></i><i class="o2"></i><i class="o3"></i><i class="ring"></i></div>
      <div class="pl-info">
        <div class="pl-kicker">World ${pi + 1} of ${PLANETS.length}${endless}</div>
        <div class="pl-name"><span class="riso" data-text="${esc(p.name.toUpperCase())}">${esc(p.name.toUpperCase())}</span>${tierNeed}</div>
        <div class="pl-blurb">${esc(p.blurb)}</div>
        <div class="core-hp ${cracked ? 'done' : ''}" data-tip="&lt;h4&gt;Planet core&lt;/h4&gt;Damage stays between dives. Crack it to earn ${p.core.shards} Core Shards and launch onward.">${ci('planet-core')}<div class="bar"><i style="width:${(hp / max) * 100}%"></i></div><b>${coreTxt}</b></div>
      </div>
      <div class="strata" data-tip="&lt;h4&gt;Strata&lt;/h4&gt;The bands down to the core. The pink tick is your best depth (${best} m of ${total} m).">
        <div class="strata-col">${bandsH}<i class="core"></i><span class="best" style="top:calc(${bestPct}% * ${(total) / (total + 14)})"></span></div>
        <div class="strata-names">${names}<div class="core"><span>CORE</span><em>${total} m</em></div></div>
      </div>`;
  }

  renderGo() {
    const g = this.game, m = g.meta, p = PLANETS[m.planet];
    const canLaunch = g.canLaunch();
    $('launchBtn').hidden = !canLaunch;
    const last = !m.won && m.planet >= PLANETS.length - 1;
    $('launchLbl').textContent = canLaunch ? (last ? 'FINISH THE ROUTE' : (m.won ? `ENDLESS ${(m.endless | 0) + 1}` : `LAUNCH TO ${(PLANETS[m.planet + 1] || PLANETS[0]).name.toUpperCase()}`)) : 'LAUNCH';
    $('diveSub').textContent = `Dive ${m.dives + 1} on ${p.name}${canLaunch ? ' (core cracked)' : ''}`;
  }
}

// Hardness of the current planet's top soil (drill time per dirt cell = hard / drillPower).
function dirtHard(g) {
  const p = PLANETS[g.meta.planet];
  return TILES[p?.bands?.[0]?.dirt]?.hard ?? 1;
}

// Stats with a changed meta (for "now -> next" tooltips).
function nextStats(g, patch) {
  const meta = { ...g.meta, ...patch };
  return new Game({ save: { seed: 1, meta } }).stats();
}
