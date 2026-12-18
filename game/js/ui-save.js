// The save indicator in the top bar: a disk that stamps on every save, with the last save time in
// its tooltip. When the browser blocks every kind of storage it turns into a warning chip.
import { $, esc } from './ui-util.js';
import { PLANETS } from './data.js';
import { Game } from './logic.js';
import { encodeSave, decodeSave } from './save.js';

const WHERE = {
  ok: 'Saved in this browser, with a backup copy.',
  'backup-only': 'The quick store is full or blocked here, so saves go to the backup store. Progress is safe.',
  blocked: 'Your browser is blocking storage for this embedded game. Progress will be lost when the tab closes. Click for your save code.',
  unknown: 'Saves automatically every few seconds, after every dive and purchase.',
};

export class SaveIndicator {
  constructor(store) {
    this.store = store;
    this.el = $('saveInd');
    this.txt = $('saveTxt');
    this.update(store.status, false);
  }
  update(status, saved) {
    const el = this.el;
    if (!el) return;
    el.dataset.status = status;
    el.classList.toggle('warn', status === 'blocked');
    this.txt.textContent = status === 'blocked' ? 'NOT SAVING' : 'SAVED';
    if (saved && status !== 'blocked') { el.classList.remove('tick'); void el.offsetWidth; el.classList.add('tick'); }
    el.dataset.tip = this.tip();
  }
  tip() {
    const st = this.store.status;
    const last = this.store.lastSaved;
    const when = last ? `Last saved at <b>${new Date(last).toLocaleTimeString()}</b>.<br>` : '';
    return `<h4>${st === 'blocked' ? 'Saves blocked' : 'Autosave'}</h4>${st === 'blocked' ? '' : when}${esc(WHERE[st] || WHERE.unknown)}`;
  }
}

// Settings > Save code: copy the save as a compact code, or paste one back in.
export class SaveCodes {
  constructor({ ui, audio, saves, game, load }) { Object.assign(this, { ui, audio, saves, game, load }); }

  async exportCode() {
    const g = this.game();
    if (!g) return null;
    const code = await encodeSave(g.toJSON());
    let copied = false;
    try { await navigator.clipboard.writeText(code); copied = true; } catch { /* iframe without clipboard permission */ }
    this.ui.modals.close();
    this.ui.modals.saveCode(code, { copied, blocked: this.saves.status === 'blocked' });
    if (copied) this.ui.toast('save', 'Save code copied', 'good');
    return code;
  }

  copyBox() {
    const box = $('codeBox');
    if (!box) return;
    box.select();
    const done = () => { const n = $('codeNote'); if (n) n.textContent = 'Copied to the clipboard.'; this.ui.toast('save', 'Save code copied', 'good'); };
    const fallback = () => { try { if (document.execCommand('copy')) done(); } catch { /* ignore */ } };
    if (navigator.clipboard?.writeText) navigator.clipboard.writeText(box.value).then(done, fallback); else fallback();
  }

  // Validates a pasted code, then asks before replacing the current progress. Returns true if valid.
  async importCode(text) {
    const note = $('importNote');
    const obj = await decodeSave(text ?? $('importBox')?.value);
    let g = null;
    try { g = obj && Game.fromJSON(obj); } catch { g = null; }
    if (!g) {
      if (note) { note.textContent = 'That is not a Core Sample save code. Copy the whole code and try again.'; note.classList.add('err'); }
      this.audio?.ui('deny');
      return false;
    }
    const m = g.meta;
    const info = `${(PLANETS[m.planet] || PLANETS[0]).name}, ${m.totalDives | 0} dives, $${Math.floor(m.credits).toLocaleString('en-US')}`;
    this.ui.modals.confirmImport(info, () => { this.load(obj); this.ui.toast('cloud-upload', 'Save loaded', 'good'); });
    return true;
  }
}
