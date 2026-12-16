// The base side of the page: the upgrade tree, Core Tech perks, the planet card and the go buttons.
import { UPGRADES, BRANCHES, PERKS, PLANETS, WORLD } from './data.js';
import { Game } from './logic.js';
import { $, esc, ci, fmt, statText, clamp } from './ui-util.js';

const MPR = WORLD.metresPerRow || 2;
const PER_ROW = 4; // branch columns per tree section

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
  build() {
    const secs = [];
    for (let s = 0; s < BRANCHES.length; s += PER_ROW) secs.push(BRANCHES.slice(s, s + PER_ROW));
    let html = '<div class="tech-sec" id="techSec" hidden></div>';
    html += `<div class="sec-h"><span class="riso" data-text="THE RIG">THE RIG</span><span class="hint">hover a part for numbers</span></div>`;
    for (const sec of secs) {
      html += '<div class="tree-grid">';
      sec.forEach((b, ci2) => {
        html += `<div class="br-h ${b.color === 'b' ? 'b' : 'a'}" style="grid-column:${ci2 + 1};grid-row:1">${ci(b.icon)}<span>${esc(b.name)}</span></div>`;
        const nodes = UPGRADES.filter((u) => u.branch === b.id).sort((x, y) => x.pos[1] - y.pos[1]);
        for (const u of nodes) {
          const child = (u.requires || []).some((r) => UPGRADES.find((x) => x.id === r)?.branch === u.branch);
          html += `<button class="node${child ? ' child' : u.pos[1] === 0 ? ' root' : ''}" data-buy="${u.id}" data-tip="@up:${u.id}" style="grid-column:${ci2 + 1};grid-row:${u.pos[1] + 2}">
            <span class="top">${ci(u.icon)}<span class="lv"></span></span>
            <span class="nm">${esc(u.name)}</span>
            <span class="pips"></span>
            <span class="cost"></span>
          </button>`;
        }
      });
      html += '</div>';
    }
    $('tree').innerHTML = html;
    this.cards.clear();
    for (const el of $('tree').querySelectorAll('[data-buy]')) this.cards.set(el.dataset.buy, el);
    this.built = true;
    this.techShown = null;
    this.refresh(true);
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
      const maxed = lv >= max;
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
        const shown = Math.min(max, 10);
        const on = max > 10 ? Math.round((lv / max) * 10) : lv;
        el.querySelector('.pips').innerHTML = Array.from({ length: shown }, (_, i) => `<i class="${i < on ? 'on' : ''}"></i>`).join('');
      }
      const costHtml = maxed ? 'MAXED' : !unlocked ? `${ci('padlock')}LOCKED` : `${ci('coins')}${fmt(cost)}`;
      if (el.dataset.cost !== costHtml) { el.dataset.cost = costHtml; el.querySelector('.cost').innerHTML = costHtml; }
    }
    this.refreshTech();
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
      let h = `<h4>${esc(u.name)} <em>${lv}/${max}</em></h4>${esc(u.desc)}`;
      if (lv < max && u.stat) {
        const now = g.stats()[u.stat];
        const nx = nextStats(g, { upgrades: { ...g.meta.upgrades, [id]: lv + 1 } })[u.stat];
        h += `<span class="nx">${statText(u.stat, now)} &rarr; <em>${statText(u.stat, nx)}</em></span>`;
        h += `<span class="nx">Cost <em>$${fmt(g.upgradeCost(id))}</em></span>`;
      } else if (u.stat) h += `<span class="nx">Now <em>${statText(u.stat, g.stats()[u.stat])}</em> (maxed)</span>`;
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
        h += `<span class="nx">${statText(p.stat, g.stats()[p.stat])} &rarr; <em>${statText(p.stat, nx)}</em></span>`;
        h += `<span class="nx">Cost <em>${g.perkCost(id)} shards</em></span>`;
      }
      return h;
    }
    return '';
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
    const coreTxt = cracked ? 'CRACKED' : `${fmt(Math.ceil(hp))} / ${fmt(max)}`;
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

// Stats with a changed meta (for "now -> next" tooltips).
function nextStats(g, patch) {
  const meta = { ...g.meta, ...patch };
  return new Game({ save: { seed: 1, meta } }).stats();
}
