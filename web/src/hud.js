/* ==========================================================================
   Silent Night: HUD
   --------------------------------------------------------------------------
   DOM, not canvas: text, lists and one input that must stay crisp and
   selectable. Markup follows design/js/hud.js; here it is driven by live data
   and laid out from the edges with its own scale factor.

     top     paper tags hanging from the mat on threads (they sway with wind)
     left    the hover card, tied to its house by a thread drawn on the canvas
     bottom  the stage apron: Quicknode lockup, five footlights (one per data
             product, each glints only when its count really goes up), the
             ticker, search, sound
     corner  the top right corner of the box: an empty mount for controls that
             live in their own files, and a layer for the panels they open
             (see mount())

   Markup is built as strings in a few places. The rule for those: a number
   goes through a formatter that only ever returns digits and units (fmtUsd,
   fmtPx, pct, lev), a word that picks a class comes from a fixed list
   (sideCls, the band names), and every other value goes through esc(). The
   protocol boundary (protocol.js) has already coerced the fields; this does
   not rely on it.
   ========================================================================== */
import { SN } from './sn.js';
import { QN_MARK, BELL_SVG } from './marks.js';
import './numbers.css';
import './roomswitch.css';
import { roll, PulseBars, tickerEnter, moneyFigures, makeLimiter } from './numbers.js';
import { mountRoomSwitch } from './roomswitch.js';
import { addCardLine } from './santa.js';

// Two small paper notes beside the bell, shown while sound is on.
const NOTES_SVG = '<svg class="notes" viewBox="0 0 14 16" width="12" height="14" aria-hidden="true"><path d="M3.6 11.6 V3.2 L6.4 2.4 V4.3 L3.6 5.1" fill="none" stroke="currentColor" stroke-width="1.1" stroke-linejoin="round"/><ellipse cx="2.5" cy="11.8" rx="1.7" ry="1.25" fill="currentColor"/><path d="M11.4 13.6 V7.4" fill="none" stroke="currentColor" stroke-width="1.1"/><ellipse cx="10.3" cy="13.8" rx="1.6" ry="1.2" fill="currentColor"/></svg>';
const SOUND_OFF = 'Hear the carol', SOUND_ON = 'Sound on';

/** The three-second read, under the title. */
export const TAGLINE = 'Every light is a live trader on Hyperliquid. When one is liquidated, the light goes out.';

const { STAGE, fmtUsd, fmtPx, shortAddr } = SN;
const el = (tag, cls, html) => { const e = document.createElement(tag); if (cls) e.className = cls; if (html != null) e.innerHTML = html; return e; };
const esc = (s) => String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const bandOf = (d) => (d == null ? 'dark' : d < 3 ? 'critical' : d < 8 ? 'danger' : d < 15 ? 'uneasy' : 'calm');
const WORD = { calm: 'Steady', uneasy: 'Uneasy', danger: 'Browning out', critical: 'About to go dark' };
const isNum = (x) => typeof x === 'number' && Number.isFinite(x);
const pct = (d) => (!isNum(d) ? '' : d >= 100 ? d.toFixed(0) + '%' : d.toFixed(1) + '%');
/** Leverage as "15x", or nothing when it is not a positive number. */
const lev = (x) => (isNum(x) && x > 0 ? `${+x.toFixed(1)}x` : '');
/** 'long', 'short', or nothing: the only words that may become a class name. */
const sideCls = (s) => (s === 'long' ? 'long' : s === 'short' ? 'short' : '');
/** A count for display: a whole number, or nothing. */
const count = (x) => (Number.isInteger(x) && x >= 0 ? x.toLocaleString('en-US') : '');
/** "12 min", "48 s", "2 h": how long ago, without the "ago". */
function span(ms) {
  const s = Math.max(0, ms / 1000);
  return s < 90 ? `${Math.round(s)} s` : s < 5400 ? `${Math.round(s / 60)} min` : `${Math.round(s / 3600)} h`;
}
/** "just now", "40 s ago", "3 min ago", "2 h ago". */
function ago(t) {
  if (!isNum(t) || t <= 0) return '';
  const s = Math.max(0, (Date.now() - t) / 1000);
  return s < 10 ? 'just now' : s < 90 ? `${Math.round(s)} s ago` : s < 5400 ? `${Math.round(s / 60)} min ago` : `${Math.round(s / 3600)} h ago`;
}

const TICK_KINDS = ['gift', 'coal', 'liq', 'stop', 'new', 'gust', 'santa'], TICK_TONES = ['up', 'down', 'liq'];
/* The phone ticker (G6): one line that replaces itself. */
const ROT = { dwell: 2500, wait: 3, idleAfter: 6000, idleEach: 5000, hold: 800, speed: 48, out: 120 };
/* The phone's name tag (G6). */
const TAG = { round: 5000, event: 4000, liq: 6000, gap: 2500, fade: 150, top: 5, startAfter: 4 };
const FLAGS_MAX = 3;          // "Light out" banners on screen at once: a cascade does not paper over the village
const FLAG_MS = 6000;         // how long a banner stays
const ANNOUNCE_GAP_MS = 5000; // a banner is read out at most this often (a cascade is not recited)

/* One footlight per Quicknode product, keyed by the relay's `sources.s`. */
export const FEEDS = [
  { key: 'grpcTrades', name: 'gRPC trades', unit: 'blocks', per: 'blocks / s', about: 'Every trade on Hyperliquid, streamed over gRPC, one message per block. The figure under the lamp counts messages, not trades. Drives gusts, the sky, fills and liquidations. Snow falls harder when more trades go through. The wind leans with the buyers or the sellers.' },
  { key: 'grpcTpsl', name: 'gRPC TP/SL', unit: 'updates', about: 'Resting stop and take-profit orders, streamed over gRPC. Drives the wreaths on the doors.' },
  { key: 'batchStates', name: 'Batch states', unit: 'calls', about: 'hl_batchClearinghouseStates: the positions of the wallets shown, read many at a time. Drives light health and the closest five.' },
  { key: 'sql', name: 'SQL Explorer', unit: 'queries', about: 'Finds the most active wallets, the 24 hour total and how often each wallet was liquidated this year.' },
  { key: 'info', name: 'Info API', unit: 'polls', about: 'Prices for every market, so distances to liquidation move between polls.' },
];

/** A row of small bulbs: how much light a wallet has left. */
function bulbMeter(dist, n, max) {
  const lit = !isNum(dist) ? 0 : Math.max(1, Math.round(Math.min(1, dist / max) * n));
  let s = `<span class="bulbs ${bandOf(dist)}">`;
  for (let i = 0; i < n; i++) s += `<i class="${i < lit ? 'on' : ''}"></i>`;
  return s + '</span>';
}


export class Hud {
  constructor(root, stage, opt) {
    this.root = root;
    this.stage = stage;
    this.opt = opt || {};
    this.card = null;          // what the card shows: {house} or {far}
    this.cardKey = '';
    this.flags = [];
    this.tapeX = 0; this.tapeW = 0; this.tickerW = 400;
    this.items = [];
    this.feedN = {};
    this.feedSeen = {};
    this.lay = { k: 1, scale: 1, offsetX: 0, top: 0 };
    this.year = null;          // the backstory year, from the relay's hello
    this.liftPx = 0;           // phone: how far the stage is moved up so the tapped house clears the sheet
    this.lim = makeLimiter(2000);   // the money tags move at most once every 2 s (numbers.js)
    this.phoneLike = false;    // a phone either way up (G): the ticker rotates, the name tag runs, the footlights are one button
    this.rot = { q: [], cur: null, curAt: 0, until: 0, lastEvent: -1e9, idle: false, turn: 0, i: 0, slide: null };
    this.tag = { h: null, until: 0, lastMove: -1e9, i: 0, kind: '', pend: null, shown: false, checkAt: 0, bands: new Map() };
    this.historyText = '';
    this.build();
  }

  build() {
    const hud = this.root;
    hud.innerHTML = '';
    const grain = `url(${SN.grainTile('frame').toDataURL()})`;
    hud.style.setProperty('--grain', grain);
    document.body.style.setProperty('--grain', grain);        // the page behind the box is the same mat (hud.css)

    /* tagline: the three-second read */
    this.tagline = el('p', 'tagline');
    this.taglineCut = TAGLINE.indexOf('. ') + 1;
    hud.appendChild(this.tagline);
    /* live mode: what these wallets have been through this year. Plain text, not announced. */
    this.historyEl = el('p', 'history');
    this.historyEl.hidden = true;
    hud.appendChild(this.historyEl);
    /* what the page is showing: the live market, with its pace, or the simulator. Not a live region. */
    this.simtag = el('div', 'simtag');
    this.simtag.append(el('i', 'dot'), el('span'));
    hud.appendChild(this.simtag);
    this.pulse = new PulseBars(this.simtag, { reduced: () => !!this.stage.reduced });   // trades a second, inside the live tag: hud.pulse.push(rate) once a second
    /* Mainnet or Simulator (roomswitch.js). It shows what main.js last told it with roomSwitch.set(), which is
       what the relay said. Its own 20 s fallback is switched off: main.js owns the relay, knows whether it
       answered, and puts the control back itself. Its words go through the app's note, so there is one toast. */
    this.roomSwitch = mountRoomSwitch({
      hud: this,
      onPick: (room) => this.opt.onRoom && this.opt.onRoom(room),
      toast: (text, ms) => { const [a, b] = String(text).split('\n'); this.note(a, b || '', ms); },
      fallbackMs: 0x7fffffff,
    });

    /* closest to dark (hangs lowest, behind the stat tags) */
    this.boardHang = el('div', 'hang b');
    this.boardHang.style.setProperty('--len', '152px');
    this.boardHang.append(el('i', 'thread'), el('i', 'thread'));
    this.boardHang.appendChild(el('div', 'tag board', '<div class="tag-face two-eye"><h2>Closest to dark</h2><p class="sub">distance to liquidation</p><ol></ol></div>'));
    hud.appendChild(this.boardHang);

    /* four stat tags */
    const stats = [['on', 'Lights on', 'gold', ''], ['dark', 'Gone dark tonight', '', ''], ['watched', 'Positions watched', '', 'money'], ['liq24', 'Liquidated, 24h', '', 'money']];
    const lens = [24, 40, 28, 44];
    this.stat = {};
    stats.forEach(([key, label, cls, extra], i) => {
      const h = el('div', 'hang s ' + extra);
      h.style.setProperty('--len', lens[i] + 'px');
      h.style.setProperty('--i', 3 - i);
      h.style.setProperty('--p', i);
      h.appendChild(el('i', 'thread'));
      // numbers.js fills the value: the characters that roll are decoration, the plain text beside them is what is read
      h.appendChild(el('div', 'tag stat', `<div class="tag-face one-eye"><span class="label">${label}</span><span class="value ${cls}"></span></div>`));
      hud.appendChild(h);
      this.stat[key] = { value: h.querySelector('.value'), hang: h, label: h.querySelector('.label') };
      this.setStat(key, key === 'on' || key === 'dark' ? '0' : '$0');
    });

    /* hover card, docked */
    this.cardHang = el('div', 'hang c');
    this.cardHang.appendChild(el('i', 'thread'));
    this.cardHang.appendChild(el('div', 'tag card', '<div class="tag-face one-eye"></div>'));
    this.cardFace = this.cardHang.querySelector('.tag-face');
    // a phone on its side (G5): the docked card has a Close of 44 x 44. Elsewhere it is not shown.
    const cardClose = el('button', 'close');
    cardClose.type = 'button'; cardClose.textContent = 'Close';
    cardClose.addEventListener('click', () => this.opt.onUnpin && this.opt.onUnpin());
    this.cardHang.appendChild(cardClose);
    hud.appendChild(this.cardHang);

    /* the phone's name tag (G6): one paper tag that moves from house to house. Tap: that house's card. */
    this.ntag = el('button', 'nametag', '<i class="nt-thread" aria-hidden="true"></i><b></b><span></span>');
    this.ntag.type = 'button';
    this.ntag.hidden = true;
    this.ntag.addEventListener('click', () => { const h = this.tag.h; if (h && this.opt.onPick) this.opt.onPick(h.id); });
    hud.appendChild(this.ntag);

    /* status tag */
    this.statusEl = el('div', 'status');
    this.statusEl.setAttribute('role', 'status');
    hud.appendChild(this.statusEl);

    /* the page let go of the relay after a long time without input */
    this.restEl = el('div', 'rest', '<div class="tag-face one-eye"><h2>The village is resting</h2><p>Move the mouse, tap or press a key to wake it.</p></div>');
    this.restEl.setAttribute('role', 'status');
    this.restEl.hidden = true;
    hud.appendChild(this.restEl);

    /* ?awake=1. First the page says what the link asks and offers the button that does it: nothing else
       switches the rest off, and only a real press counts. Then, for as long as the rest is off, it says so
       and offers the way back. */
    this.awakeEl = el('div', 'awake');
    this.awakeEl.setAttribute('role', 'status');
    this.awakeState = false;
    const awakeText = el('span'), awakeOff = el('button', 'off'), awakeHide = el('button', 'hide');
    awakeOff.type = 'button'; awakeOff.textContent = 'Turn off';
    awakeOff.addEventListener('click', (e) => {
      if (this.awakeState === 'ask') { if (e.isTrusted && this.opt.onAwakeOn) this.opt.onAwakeOn(); }
      else if (this.opt.onAwakeOff) this.opt.onAwakeOff();
    });
    awakeHide.type = 'button'; awakeHide.textContent = '\u00d7';
    awakeHide.addEventListener('click', () => {
      if (this.awakeState === 'ask') { if (this.opt.onAwakeDecline) this.opt.onAwakeDecline(); return; }   // no thanks: the page rests as usual
      this.awakeHidden = true; this.awakeEl.hidden = true;
    });
    this.awakeEl.append(awakeText, awakeOff, awakeHide);
    this.awakeEl.hidden = true;
    hud.appendChild(this.awakeEl);

    /* The top right corner of the box: controls from other files are mounted here (mount('corner', el)),
       and what they open goes into the panel layer above everything else (mount('panel', el)). Both are
       empty until something is mounted. */
    this.cornerEl = el('div', 'corner');
    this.panelEl = el('div', 'panels');
    hud.append(this.cornerEl, this.panelEl);

    /* said to assistive tech when a card is pinned open; never shown */
    this.live = el('div', 'sr');
    this.live.setAttribute('aria-live', 'polite');
    hud.appendChild(this.live);

    /* phone: one bottom sheet for the board and the card */
    this.sheet = el('div', 'sheet', '<div class="tag-face"><button type="button" class="grip" aria-expanded="false" aria-label="Show more"></button><div class="board"><h2>Closest to dark</h2><p class="sub">distance to liquidation</p><ol></ol></div><div class="card" hidden></div><button type="button" class="close" hidden>Close</button></div>');
    hud.appendChild(this.sheet);
    this.grip = this.sheet.querySelector('.grip');
    this.grip.parentElement.addEventListener('click', (e) => {
      if (e.target.closest('li[data-id]') && this.sheet.classList.contains('open')) return;
      if (e.target.closest('.close')) { this.opt.onUnpin && this.opt.onUnpin(); return; }
      // the grip (or a tap on the sheet): the five closest, or, with a card open, its positions and footer
      if (this.card) { if (e.target.closest('.grip')) this.sheet.classList.toggle('full'); else return; }
      else this.sheet.classList.toggle('open');
      this.sheetChanged();
    });
    // the mode tag and the history line stand just above the sheet, however tall it is
    if (typeof ResizeObserver === 'function') new ResizeObserver(() => this.sheetChanged()).observe(this.sheet);

    /* stage apron */
    const apron = (this.apron = el('div', 'apron'));
    apron.appendChild(el('div', 'lockup', `<svg viewBox="0 0 40 34" width="26" height="22" aria-hidden="true"><path d="${QN_MARK}" fill="currentColor"/></svg><span><small>Powered by</small><b>Quicknode</b></span>`));
    const foot = el('div', 'footlights');
    this.feet = FEEDS.map((f, i) => {
      const d = el('div', 'foot', `
        <svg viewBox="0 0 34 18" width="34" height="18" aria-hidden="true">
          <path class="shell" d="M1 17 C1 8 8 1 17 1 C26 1 33 8 33 17 Z"/>
          <path class="rib" d="M17 17 L5.5 8.2 M17 17 L10.5 3.6 M17 17 L17 1.6 M17 17 L23.5 3.6 M17 17 L28.5 8.2"/>
        </svg>
        <b>${f.name}</b><em>waiting</em>
        <span class="tip" role="tooltip" id="foot-tip-${i}"><strong>${f.name}</strong><span class="about">${f.about}</span> <span class="fresh"></span></span>`);
      // reachable by keyboard: the tooltip shows on focus (hud.css), Enter or Space pins it, Escape lets it go
      d.tabIndex = 0;
      d.setAttribute('role', 'group');
      d.setAttribute('aria-label', f.name);
      d.setAttribute('aria-describedby', `foot-tip-${i}`);
      const toggle = () => { const was = d.classList.contains('tipped'); this.feet.forEach((x) => x.el.classList.remove('tipped')); if (!was) d.classList.add('tipped'); };
      d.addEventListener('click', toggle);
      d.addEventListener('keydown', (e) => {
        if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); toggle(); }
        else if (e.key === 'Escape') { d.classList.remove('tipped'); d.blur(); }
      });
      foot.appendChild(d);
      return { el: d, em: d.querySelector('em'), fresh: d.querySelector('.fresh'), about: d.querySelector('.about'), feed: f, offAt: 0, rate: 0, lastN: null, lastT: 0 };
    });
    // a phone (G7): the five lamps are one button that opens the info panel at "Where the data comes from"
    this.strip = el('button', 'strip');
    this.strip.type = 'button';
    this.strip.setAttribute('aria-label', 'Where the data comes from');
    this.strip.addEventListener('click', () => this.opt.onData && this.opt.onData());
    foot.appendChild(this.strip);
    this.footEl = foot;
    apron.appendChild(foot);

    this.ticker = el('div', 'ticker', '<div class="tape"></div>');
    this.tape = this.ticker.firstChild;
    apron.appendChild(this.ticker);

    this.search = el('label', 'search', `
      <svg viewBox="0 0 16 16" width="15" height="15" aria-hidden="true"><circle cx="6.8" cy="6.8" r="4.6" fill="none" stroke="currentColor" stroke-width="1.4"/><path d="M10.4 10.4 L14.4 14.4" stroke="currentColor" stroke-width="1.4" stroke-linecap="round"/></svg>
      <input type="text" placeholder="Find a light: address or name" spellcheck="false" autocomplete="off" autocapitalize="off" enterkeyhint="search" aria-label="Find a light by address or name" maxlength="64">
      <span class="note" role="status"></span>`);
    this.input = this.search.querySelector('input');
    this.noteEl = this.search.querySelector('.note');
    this.input.addEventListener('keydown', (e) => {
      e.stopPropagation();
      // a key held down repeats: one search per press
      if (e.key === 'Enter') { e.preventDefault(); if (!e.repeat && this.opt.onSearch) this.opt.onSearch(this.input.value.trim()); }
      // one Escape clears the field and lets the card go
      if (e.key === 'Escape') { this.input.value = ''; this.input.blur(); this.search.classList.remove('has-text'); this.note(null); if (this.opt.onUnpin) this.opt.onUnpin(); }
    });
    this.input.addEventListener('input', () => { this.search.classList.toggle('has-text', !!this.input.value); this.note(null); });
    // on a phone the open field stands on the sheet: fold the sheet first, so the field never leaves the screen
    this.input.addEventListener('focus', () => {
      if (this.phoneLike) this.placeSearch();      // G8: pinned to the top of what is visible
      if (!this.root.classList.contains('phone') || !(this.sheet.classList.contains('open') || this.sheet.classList.contains('full'))) return;
      this.sheet.classList.remove('open', 'full');
      this.sheetChanged();
    });
    apron.appendChild(this.search);

    // Sound: one bell button, on or off. No switch beside it: the only two-position control on the page is
    // the room switch. Off, the bell swings once every nine seconds until sound has been turned on once.
    // The two notes show only while it is on.
    this.sound = el('button', 'sound', `<span class="bell">${BELL_SVG}${NOTES_SVG}</span><span class="word">${SOUND_OFF}</span>`);
    this.sound.type = 'button';
    this.sound.setAttribute('aria-pressed', 'false');
    this.sound.setAttribute('aria-label', 'Sound');
    this.sound.addEventListener('click', () => {
      const on = this.sound.getAttribute('aria-pressed') !== 'true';
      this.setSound(on);
      this.opt.onSound && this.opt.onSound(on);
    });
    apron.appendChild(this.sound);
    // the one-time invitation stands above the bell (main.js decides when)
    this.inviteEl = el('span', 'note invite');
    this.inviteEl.setAttribute('role', 'status');
    apron.appendChild(this.inviteEl);
    hud.appendChild(apron);
    // The room switch is its own module: on a phone, either way up, it moves itself into the apron, and it shows
    // itself once the relay has said which rooms there are. The apron's row is fitted again whenever that happens,
    // or its words would be measured without the switch.
    if (typeof MutationObserver === 'function') {
      const refit = () => { if (this.lay) { this.fitWords(); this.measure(); } };
      this.rowWatch = new MutationObserver(refit);
      this.rowWatch.observe(apron, { childList: true });
      this.rowWatch.observe(this.roomSwitch.el, { attributes: true, attributeFilter: ['hidden'] });
    }

    // a row of the board opens that wallet's card
    const openRow = (e) => { const li = e.target.closest('li[data-id]'); if (li && this.opt.onPick) this.opt.onPick(+li.dataset.id); };
    this.boardHang.addEventListener('click', openRow);
    this.sheet.addEventListener('click', (e) => { if (this.sheet.classList.contains('open')) openRow(e); });
  }

  /* ------------------------------------------------------------------ */
  /* layout: HUD scale, breakpoints, and where the stage's footlights are */
  /* ------------------------------------------------------------------ */
  layout(vw, vh, ins) {
    ins = ins || { t: 0, r: 0, b: 0, l: 0 };
    const scale = STAGE.scale, phone = STAGE.kind === 'phone';
    const k = Math.max(0.88, Math.min(1.25, scale));
    const short = !phone && vh < 560;
    const kk = k;                                            // never below 0.88: labels stay at 9 px or more
    const hud = this.root;
    hud.style.setProperty('--k', kk);
    // the HUD belongs to the box: when the stage is letterboxed it stays inside the mat
    const sw = STAGE.W * scale;
    // A phone on its side (G4): the picture runs under a notch, the HUD is padded by the larger side inset on
    // both sides, so centred things stay centred.
    const side = short ? Math.max(ins.l || 0, ins.r || 0) : 0;
    const hudX = short ? Math.max(STAGE.offsetX || 0, side) : STAGE.offsetX || 0;
    const hudW = short ? Math.max(0, vw - 2 * hudX) : sw;
    this.lay = { k: kk, scale, offsetX: STAGE.offsetX || 0, top: vh - STAGE.H * scale, vw, vh, dx: hudX - (STAGE.offsetX || 0) };
    hud.style.left = hudX + 'px';
    hud.style.width = hudW / kk + 'px';
    const units = hudW / kk;
    const was = this.phoneLike;
    this.phoneLike = phone || short;
    if (was !== this.phoneLike) this.resetTicker();
    // The HUD stays inside the box. Only when the box is too narrow for the apron's controls (a short
    // screen makes the phone box narrower than the window) does the apron borrow the mat beside it, and
    // only as much as it needs. At 360 x 640 that is the whole window (G3).
    const APRON_MIN = 440;
    const pillar = phone ? Math.max(0, Math.min(this.lay.offsetX / kk, (APRON_MIN - units) / 2)) : 0, apronUnits = units + 2 * pillar;
    hud.style.setProperty('--pillar', pillar + 'px');
    hud.classList.toggle('phone', phone);
    hud.classList.toggle('narrow', phone && apronUnits < 440);       // a small phone: the word beside the mark gives way to the open search field
    hud.classList.toggle('slim', phone && units < 380);              // a box too narrow for two full tags and a two-line tagline
    hud.classList.toggle('short', short);
    hud.classList.toggle('md', !phone && units < 1760);
    hud.classList.toggle('sm', !phone && !short && units < 1360);   // the apron gives the ticker room back
    hud.classList.toggle('tight', !phone && (short || units < 1150)); // the apron keeps every control and most of its words; two tags, not four
    hud.classList.toggle('nofoot', !phone && !short && units < 900);   // only here do the five product names give way (a phone names them, G7)
    // G2: a short phone (slim, or the village lifted as far as it goes) gets the lower ticker band and collapsed sheet
    hud.classList.toggle('lowband', phone && (units < 380 || !!STAGE.liftAtMax));
    hud.classList.remove('compact', 'smalltag');
    hud.style.setProperty('--apron', (STAGE.FRAME.b * scale) / kk + 'px');
    hud.style.setProperty('--insb', (ins.b || 0) / kk + 'px');          // the controls stand above the home indicator (G9)
    // G7, G5: one footlight slot. Upright: (box - 24) / 5. On its side: clamp((row - 424) / 5, 64, 84).
    const slot = phone ? (units - 24) / 5 : Math.max(64, Math.min(84, (units - 424) / 5));
    hud.style.setProperty('--slot', slot + 'px');
    hud.classList.toggle('smallslot', this.phoneLike && slot < 76);
    for (const f of this.feet) f.el.tabIndex = this.phoneLike ? -1 : 0;   // the strip is the one button on a phone
    this.strip.tabIndex = this.phoneLike ? 0 : -1;
    // the frame's top and right mat, for what is pinned to its corner (the info button)
    hud.style.setProperty('--mat-t', (STAGE.FRAME.t * scale) / kk + 'px');
    hud.style.setProperty('--mat-r', (STAGE.FRAME.r * scale) / kk + 'px');
    hud.style.setProperty('--hangtop', ((STAGE.FRAME.t - 8) * scale) / kk + 'px');
    // the tagline hangs off the canvas title
    const tb = this.stage.titleBox;
    const p = this.toHud(tb.x0 + 4, tb.baseline + (phone ? 14 : 18));
    hud.style.setProperty('--tx', p[0] + 'px');
    hud.style.setProperty('--ty', p[1] + 'px');
    // one sentence to a line on a desktop; a phone wraps it where it likes
    this.tagline.textContent = '';
    if (phone) this.tagline.textContent = TAGLINE;
    else this.tagline.append(TAGLINE.slice(0, this.taglineCut), el('br'), TAGLINE.slice(this.taglineCut + 1));
    this.pulse.resize(this.phoneLike ? 12 : 24);
    this.setLift(0);
    this.sheetChanged();
    this.fitWords();
    if (phone) this.guardSteps();
    if (short) this.placeBoardRow();
    this.chipWidth();
    this.placeSearch();
    this.tagHide();
    this.measure();
  }
  /* G2, the moon guard, steps 1 and 2: the stat tags must stay 8 CSS px clear of the top of the moon. First the
     compact tags, then the tagline at 12.5 px. Step 3 (the moon hangs lower) is moonGuard(), run by main.js. */
  moonGap() {
    const L = this.lay, M = STAGE.MOON;
    const moonTop = L.top + (M.y - M.r - 6 + STAGE.YO) * L.scale;
    let bottom = 0;
    for (const key of Object.keys(this.stat)) { const r = this.stat[key].value.closest('.tag-face').getBoundingClientRect(); if (r.width) bottom = Math.max(bottom, r.bottom); }
    return bottom ? moonTop - bottom : Infinity;
  }
  guardSteps() {
    const hud = this.root;
    if (this.moonGap() >= 8) return;
    hud.classList.add('compact');
    if (this.moonGap() >= 8) return;
    hud.classList.add('smalltag');
    this.fitWords();
  }
  /** Step 3: how many units the moon must move down (0 to 60), or 0. */
  moonGuard() {
    if (STAGE.kind !== 'phone') return 0;
    const g = this.moonGap();
    return g >= 8 ? 0 : Math.min(60, Math.ceil((8 - g) / this.lay.scale));
  }
  /* A phone on its side (G5): the board row hangs under the two tags. */
  placeBoardRow() {
    let bottom = 0;
    const box = this.root.getBoundingClientRect();
    for (const key of Object.keys(this.stat)) { const r = this.stat[key].value.closest('.tag-face').getBoundingClientRect(); if (r.width) bottom = Math.max(bottom, r.bottom); }
    if (bottom) this.root.style.setProperty('--tagsb', (bottom - box.top) / this.lay.k + 'px');
  }
  /* The mode chip at the start of the phone ticker: the ticker starts after it. */
  chipWidth() {
    if (!this.phoneLike) return;
    const w = this.simtag.classList.contains('is-on') ? this.simtag.offsetWidth : 0;
    if (w !== this.chipW) { this.chipW = w; this.root.style.setProperty('--chipw', w + 'px'); this.rot.slotW = 0; }
  }
  /** Is the search field open (it has the keyboard)? */
  searchOpen() { return this.search.matches(':focus-within'); }
  /* G8: on a phone the open field is pinned to the top of what is visible: the visual viewport's top plus 8 px. */
  placeSearch() {
    const v = window.visualViewport, top = ((v ? v.offsetTop : 0) + 8) / (this.lay.k || 1);
    this.root.style.setProperty('--vvtop', top + 'px');
  }
  /** A tap on the scene with something open (a phone, G8): close it and say so, so the tap does nothing else. */
  closeOpen() {
    if (this.searchOpen()) { this.input.blur(); return true; }
    if (!this.card && this.sheet.classList.contains('open')) { this.sheet.classList.remove('open'); this.sheetChanged(); return true; }
    return false;
  }
  /* Words that must not end up under something else, measured once per layout:
     - the apron: where its controls do not all fit beside the word "Quicknode", the word gives its room
       back (`noword`), so no control is cut and no footlight lies over it;
     - a desktop tagline that would run under the stat tags is set smaller until it stops short of them,
       and steps back only where that would take it under 11 px;
     - a phone: the two tags hang under the tagline, however many lines it wrapped to (--tagh). */
  fitWords() {
    const hud = this.root, tg = this.tagline;
    hud.classList.remove('noword', 'nofans');
    tg.style.fontSize = ''; tg.style.visibility = '';
    hud.style.removeProperty('--tagh');
    // (the feet are measured by their own boxes: a footlight's tooltip hangs outside the row and is not a
    // footlight. On a phone the row is centred and may spill out of its room on both sides: what counts is
    // whether the first footlight reaches the word, or the last one the search button.)
    const word = this.apron.querySelector('.lockup b').getBoundingClientRect(), next = this.search.getBoundingClientRect();
    const first = this.feet[0].el.getBoundingClientRect(), last = this.feet[this.feet.length - 1].el.getBoundingClientRect();
    // the row does not fit: its last control, the bell, is pushed past the apron's own edge
    const box = this.apron.getBoundingClientRect(), pad = (parseFloat(getComputedStyle(this.apron).paddingRight) || 0) * this.lay.k;
    const spill = () => this.sound.getBoundingClientRect().right > box.right - pad + 0.5;
    // (a phone, either way up, keeps the word and has the switch in its own place, G3 and G5. One exception: a
    // window on its side that is narrower than the row, under about 645 CSS px, which no phone of G1 is. There
    // the word gives way, and under about 570 px the footlights leave: no control is ever cut.)
    if (this.phoneLike ? STAGE.kind !== 'phone' && spill() : spill() || (word.width && first.left < word.right + 2) || last.right > next.left + 0.5) hud.classList.add('noword');
    if (STAGE.kind === 'phone') { hud.style.setProperty('--tagh', tg.offsetHeight + 'px'); return; }
    // still too long with the word gone and the footlights at their narrowest: the footlights leave the row
    if (hud.classList.contains('noword') && spill()) hud.classList.add('nofans');
    const k = this.lay.k, t = tg.getBoundingClientRect();
    if (!t.width) return;
    let left = Infinity;
    for (const key of Object.keys(this.stat)) {
      const r = this.stat[key].value.closest('.tag-face').getBoundingClientRect();
      if (r.width && r.top < t.bottom && r.bottom > t.top) left = Math.min(left, r.left);
    }
    const room = left - 10 * k - t.left;
    if (t.width <= room) return;
    const base = parseFloat(getComputedStyle(tg).fontSize) || 16, px = Math.floor(((base * room) / t.width) * 2) / 2;
    if (px >= 11) tg.style.fontSize = px + 'px'; else tg.style.visibility = 'hidden';
  }
  /* A short phone: the open board shows as many of its five rows as leave the mode tag, which stands on the
     sheet, clear of the stat tags (it used to climb over them, and over the tagline). Never fewer than two. */
  fitSheet() {
    const sh = this.sheet;
    sh.classList.remove('max4', 'max3', 'max2');
    if (STAGE.kind !== 'phone' || this.card || !sh.classList.contains('open')) return;
    let floor = 0;
    for (const key of Object.keys(this.stat)) { const r = this.stat[key].value.closest('.tag-face').getBoundingClientRect(); if (r.width) floor = Math.max(floor, r.bottom); }
    const need = 8 * this.lay.k;            // air above it (the mode tag is the ticker's chip now, G6)
    for (const c of ['max4', 'max3', 'max2']) {
      if (sh.getBoundingClientRect().top - need >= floor) break;
      sh.classList.remove('max4', 'max3', 'max2');
      sh.classList.add(c);
    }
  }
  /**
   * Mount something that lives in its own file. Returns the element, so it can be removed again.
   *   'corner'  a control at the top right of the box (a real button, 28 HUD px or more each way)
   *   'panel'   what such a control opens: a layer over the whole box, above the tags and the apron
   *   'mode'    beside the mode tag, under the title: the room switch. It goes into the HUD just before
   *             the tag, so the tab order is title, switch, tag. Its file places it (--tx, --ty).
   *   'hud'     a plain child of the HUD, last in the DOM (the info button)
   */
  mount(where, node) {
    if (where === 'mode') this.root.insertBefore(node, this.simtag);
    else (where === 'panel' ? this.panelEl : where === 'hud' ? this.root : this.cornerEl).appendChild(node);
    return node;
  }
  /** The bell button's state, without telling anybody (the click handler tells main.js). */
  setSound(on) {
    this.sound.setAttribute('aria-pressed', String(!!on));
    this.sound.querySelector('.word').textContent = on ? SOUND_ON : SOUND_OFF;
    if (on) { this.sound.classList.add('heard'); this.invite(null); }   // the swing stops for good the first time sound is on
  }
  /** The one-time invitation above the bell. null closes it. */
  invite(text, ms) {
    clearTimeout(this.inviteT);
    if (!text) { this.inviteEl.classList.remove('is-open'); return; }
    this.inviteEl.textContent = text;
    this.inviteEl.classList.add('is-open');
    this.inviteT = setTimeout(() => this.inviteEl.classList.remove('is-open'), ms || 6000);
  }
  /** Nothing from the village that was on stage stays: banners, ticker, board, figures, card, notes. */
  clear() {
    for (const f of this.flags) f.el.remove();
    this.flags = [];
    this.tape.textContent = ''; this.tapeW = 0; this.tapeX = 0; this.tapeShown = null; this.holdUntil = 0;
    this.resetTicker();
    this.tagTo(null);
    this.showCard(null);
    this.boardKey = null; this.boardIds = [];
    this.setBoard([]);
    // no village, no reading: a dash, not a zero. Only "Gone dark tonight" really is 0
    this.lim.reset();
    this.setStat('on', '-'); this.setStat('dark', '0'); this.setStat('watched', '-'); this.setStat('liq24', '-');
    this.pulse.reset();
    this.stat.dark.value.classList.remove('alert');
    this.history(null);
    this.note(null);
    this.live.textContent = '';
    for (const f of this.feet) { f.em.textContent = 'waiting'; f.el.classList.remove('on'); f.el.classList.add('off'); f.fresh.textContent = 'Nothing received yet.'; f.lastN = null; f.rate = 0; }
  }
  /* The phone sheet changed height: tell the layout (the mode tag and the history line stand on it) and
     keep the tapped house clear of it. */
  sheetChanged() {
    const open = this.sheet.classList.contains(this.card ? 'full' : 'open');
    this.grip.setAttribute('aria-expanded', String(open));
    this.grip.setAttribute('aria-label', this.card ? (open ? 'Show less of this wallet' : 'Show positions and history') : open ? 'Show only the closest wallet' : 'Show the closest wallets');
    if (STAGE.kind !== 'phone') return;
    this.fitSheet();
    const h = this.sheet.offsetHeight;
    if (h && h !== this.sheetH) { this.sheetH = h; this.root.style.setProperty('--sheeth', h + 'px'); }
    this.keepInView();
  }
  /* Phone: when the house whose card is open would sit under the sheet, the stage (and the banners on it)
     moves up so the house stands 24 px clear of it. It comes back when the card closes. */
  keepInView() {
    const t = this.card, L = this.lay;
    if (STAGE.kind !== 'phone' || !t || !t.house) return this.setLift(0);
    const h = t.house;
    const top = this.sheet.getBoundingClientRect().top;
    const base = L.top + (h.wallet.baseY + STAGE.YO) * L.scale, roof = L.top + (h.anchors.top[1] + STAGE.YO) * L.scale;
    this.setLift(Math.max(0, Math.min(base - top + 24, roof - 96)));
  }
  setLift(px) {
    px = Math.round(px);
    if (px === this.liftPx) return;
    this.liftPx = px;
    document.documentElement.style.setProperty('--rise', px + 'px');   // not --lift: that is a colour of the palette
    this.root.classList.toggle('lifted', px > 40);
  }
  /** Stage units (from the top-left of the stage) to HUD units. */
  toHud(sx, sy) { const L = this.lay; return [(sx * L.scale - (L.dx || 0)) / L.k, (L.top + sy * L.scale) / L.k]; }
  /** HUD units to stage units. */
  toStage(hx, hy) { const L = this.lay; return [(hx * L.k + (L.dx || 0)) / L.scale, (hy * L.k - L.top) / L.scale]; }
  measure() {
    // where each footlight shell sits, in stage units, so the canvas can throw its green breath from the right spot
    const L = this.lay;
    // (a footlight that is not in the row, `nofans`, throws no breath: its place is far off the canvas)
    this.stage.footX = this.feet.map((f) => { const r = f.el.getBoundingClientRect(); return r.width ? (r.left + r.width / 2 - L.offsetX) / L.scale : -1e5; });
  }

  /* ------------------------------------------------------------------ */
  /* live content                                                        */
  /* ------------------------------------------------------------------ */
  /** One stat tag: the characters that changed roll (numbers.js), and the same text is there for a screen reader. */
  setStat(key, text) {
    const st = this.stat[key];
    roll(st.value, text, { tag: st.hang, reduced: this.stage.reduced });
  }
  /** What a stat tag says, as plain text. */
  statText(key) { const st = this.stat[key], sr = st && st.value.querySelector('.nr-sr'); return sr ? sr.textContent : ''; }
  setStats(s) {
    this.setStat('on', count(s.on) || '0');
    this.setStat('dark', count(s.dark) || '0');
    // four significant figures, each moves at most once every 2 s
    const t = performance.now(), w = this.lim.take('watched', moneyFigures(s.watched), t), l = this.lim.take('liq24', moneyFigures(s.liq24), t);
    if (w !== undefined) this.setStat('watched', w);
    if (l !== undefined) this.setStat('liq24', l);
    // Without the SQL Explorer baseline the relay only knows what its stream has shown since it started.
    const label = s.liqSource === 'live' ? 'Liquidated since start' : s.liqSource === 'sql+live' ? 'Liquidated, 24h' : 'Liquidated';   // an unknown source: no window is claimed
    if (this.stat.liq24.label.textContent !== label) { this.stat.liq24.label.textContent = label; this.stat.liq24.label.classList.toggle('long', s.liqSource === 'live'); }
    this.stat.dark.value.classList.toggle('alert', !!s.alert);
  }
  /** The ?awake=1 note. on: false (no note), 'ask' (the link asks; the button on the note switches the rest off)
   *  or true (the rest is off; the button switches it back on). minutes: the length of that rest. */
  awake(on, minutes) {
    if (!on || on !== this.awakeState) this.awakeHidden = false;
    this.awakeState = on;
    this.awakeEl.hidden = !on || !!this.awakeHidden;
    const [text, act, hide] = this.awakeEl.children;
    const rest = minutes >= 1 ? `${minutes} minute rest` : 'rest';
    if (on === 'ask') {
      text.textContent = `This link asks to stay awake. The ${rest} is still on.`;
      act.textContent = 'Stay awake';
      act.setAttribute('aria-label', 'Stay awake: switch the rest off for this page');
      hide.setAttribute('aria-label', 'Hide this note. The page rests as usual.');
    } else if (on) {
      text.textContent = `Staying awake: the ${rest} is off.`;
      act.textContent = 'Turn off';
      act.setAttribute('aria-label', 'Turn off staying awake: let the page rest again');
      hide.setAttribute('aria-label', 'Hide this note. The page stays awake.');
    }
  }
  /** The year the backstory counts in (hello.config.backstoryYear). */
  setYear(y) {
    this.year = Number.isInteger(y) ? y : null;
    const sql = this.feet.find((f) => f.feed.key === 'sql');
    if (sql) sql.about.textContent = `Finds the most active wallets, the 24 hour total and how often each wallet was liquidated ${this.year ? 'in ' + this.year : 'this year'}.`;
  }
  /** The resting card: shown while the page has let go of the relay. */
  rest(on) {
    this.restEl.hidden = !on;
    this.roomSwitch.set({ state: on ? 'resting' : 'on' });
    // a touch screen has no mouse to move and no key to press
    if (on) this.restEl.querySelector('p').textContent = window.matchMedia('(hover: none) and (pointer: coarse)').matches ? 'Tap to wake it.' : 'Move the mouse, tap or press a key to wake it.';
    this.root.classList.toggle('resting', on);      // the figures, the board and the ticker dim with the stage: none of it is live
    if (!on) return;
    // nothing is arriving any more: the footlights say so instead of holding their last reading
    for (const f of this.feet) { f.em.textContent = 'resting'; f.el.classList.remove('on'); f.el.classList.add('off'); f.fresh.textContent = 'Not connected while the village rests.'; f.lastN = null; f.rate = 0; }
  }

  setBoard(houses) {
    // the row describes one position: its coin, side, leverage and value (not the whole wallet's)
    const valueOf = (h) => { const r = h.d.risk || {}; return fmtUsd(r.notional > 0 ? r.notional : h.d.notional); };
    const key = houses.map((h) => { const r = h.d.risk || {}; return `${h.id}:${h.addr}:${pct(h.dist)}:${h.band}:${r.coin}:${r.side}:${r.lev}:${valueOf(h)}`; }).join('|');
    if (key === this.boardKey) return;
    this.boardKey = key;
    const before = this.boardIds || [];
    this.boardIds = houses.map((h) => h.id);
    let rows = '';
    houses.forEach((h, i) => {
      const r = h.d.risk || {};
      const id = Number(h.id) | 0, band = bandOf(h.dist), side = sideCls(r.side), lv = lev(r.lev);
      const what = [`${esc(r.coin)} ${side}`.trim(), lv, valueOf(h)].filter(Boolean).join(' · ');
      // The row is drawn for the eye; the button over it is what a keyboard and a screen reader use.
      rows += `<li class="${band}${before.length && !before.includes(h.id) ? ' is-new' : ''}" data-id="${id}">
        <span class="rank" aria-hidden="true">${i + 1}</span>
        <span class="who" aria-hidden="true"><b>${esc(h.label)}</b><em>${what}</em></span>
        <span class="pct" aria-hidden="true"><b>${pct(h.dist)}</b>${bulbMeter(h.dist, 5, 15)}</span>
        <button type="button" class="open" aria-label="${esc(`${i + 1}. ${h.label}, ${pct(h.dist)} from liquidation, ${r.coin || ''} ${side} ${lv}. Show details.`)}"></button>
      </li>`;
    });
    if (!rows) rows = '<li class="none">No lights yet.</li>';
    for (const ol of [this.boardHang.querySelector('ol'), this.sheet.querySelector('ol')]) {
      // the list is rebuilt about once a second: a row that has keyboard focus keeps it
      const a = document.activeElement;
      const held = a && ol.contains(a) && a.closest('li[data-id]') ? a.closest('li[data-id]').dataset.id : null;
      ol.innerHTML = rows;
      if (held != null) { const again = ol.querySelector(`li[data-id="${Number(held) | 0}"] .open`); if (again) again.focus(); }
    }
  }

  cardHtml(t) {
    if (t.far) {
      const f = t.far, d = f.d;
      const gone = f.state !== 'lit';
      return `<header><h3>${esc(shortAddr(f.addr))}</h3><p class="addr full">${esc(f.addr)}</p></header>
        <section class="dist ${gone ? 'dark' : bandOf(f.dist)}">
          <span class="label">Distance to dark</span>
          <div class="big"><b>${gone ? 'Dark' : pct(f.dist)}</b><i>${gone ? 'Liquidated or closed' : WORD[bandOf(f.dist)] || ''}</i></div>
          ${bulbMeter(gone ? null : f.dist, 14, 30)}
        </section>
        <section class="pair">
          <div><span class="label">Position value</span><b>${fmtUsd(d.notional)}</b></div>
          <div><span class="label">Riskiest position</span><b>${esc(d.coin || '')} <span class="${d.side === 'long' ? 'up' : 'down'}">${sideCls(d.side)}</span></b></div>
        </section>
        <footer><span>A far light on the hills</span><span>${f.watched ? 'Added by a visitor' : ''}</span></footer>`;
    }
    const h = t.house, d = h.d;
    if (!d || !d.addr) return '<header><h3>Empty plot</h3><p class="addr">Nobody has moved in yet.</p></header>';
    const dark = h.state === 'dark' || h.phase === 'liquidating', asleep = !dark && h.state === 'asleep';
    const n = count(d.liqsYear), yr = this.year ? `in ${this.year}` : 'this year';
    const hist = d.liqsYear == null || n === '' ? '' : d.liqsYear ? `Liquidated ${n}\u00d7 ${yr}` : `Not liquidated ${yr}`;   // what SQL Explorer counted: liquidations, which is not the same as lights we saw go out
    const head = `<span class="pin">Pinned</span>
      <header><h3>${esc(h.label)}</h3><p class="addr full">${esc(d.addr)}</p></header>`;
    if (dark || asleep) {
      // The light is out. What the account was worth and what it held is history, so none of it is shown:
      // only the state, when it happened, and for a liquidation what was taken.
      const l = d.liquidated;
      const taken = l && l.notional > 0 ? `${fmtUsd(l.notional)} ${esc(l.coin || '')} ${sideCls(l.side)}`.replace(/\s+/g, ' ').trim() : '';
      const when = ago(d.since) || 'just now';
      return `${head}
      <section class="dist dark">
        <span class="label">Distance to dark</span>
        <div class="big"><b>${dark ? 'Dark' : 'Asleep'}</b><i>${dark ? 'Liquidated' : 'No open position'}</i></div>
        ${bulbMeter(null, 14, 30)}
      </section>
      <section class="pair">
        <div><span class="label">${dark ? 'Went dark' : 'Closed'}</span><b>${when}</b></div>
        <div><span class="label">${dark ? 'Liquidated' : 'Positions'}</span><b>${dark ? taken || 'Position' : 'None'}</b></div>
      </section>
      <footer><span>${dark ? 'The plot is cleared for the next wallet' : 'The trader closed up for the night'}</span><span>${hist}</span></footer>`;
    }
    let pos = '';
    (d.positions || []).forEach((p) => {
      const side = sideCls(p.side);
      pos += `<tr><td><b>${esc(p.coin)}</b></td><td class="${side}">${side} ${lev(p.lev)}</td><td>${fmtUsd(p.notional)}</td><td>${isNum(p.liqPx) && p.liqPx > 0 ? fmtPx(p.liqPx) : 'none'}</td></tr>`;
    });
    const more = (Number.isInteger(d.nPositions) ? d.nPositions : 0) - (d.positions || []).length;
    const stop = d.hasStop === true ? ['stop yes', 'Stop loss resting'] : d.hasStop === false ? ['stop', 'No stop loss'] : ['stop unknown', 'Stop loss unknown'];
    const up = (d.uPnl || 0) >= 0;
    return `${head}
      <section class="dist ${bandOf(h.dist)}">
        <span class="label">Distance to dark</span>
        <div class="big"><b>${pct(h.dist)}</b><i>${h.dist == null ? '' : WORD[bandOf(h.dist)]}</i></div>
        ${bulbMeter(h.dist, 14, 30)}
      </section>
      <section class="pair">
        <div><span class="label">Account value</span><b>${fmtUsd(d.accountValue, 2)}</b></div>
        <div><span class="label">Unrealized PnL</span><b class="${up ? 'up' : 'down'}">${up ? '+' : ''}${fmtUsd(d.uPnl || 0, 2)}</b></div>
      </section>
      ${pos ? `<section><table><thead><tr><th>Position</th><th>Side</th><th>Value</th><th>Liq. price</th></tr></thead><tbody>${pos}</tbody></table>${more > 0 ? `<p class="more">and ${count(more)} more</p>` : ''}</section>` : ''}
      <footer><span class="${stop[0]}"><i class="wreath"></i>${stop[1]}</span><span>${hist}</span></footer>`;
  }
  /** One sentence for a screen reader when a card is pinned open. */
  cardSummary(t) {
    if (t.far) return `Far light ${shortAddr(t.far.addr)}: ${t.far.state === 'lit' ? pct(t.far.dist) + ' from liquidation' : 'dark'}. Details shown.`;
    const h = t.house, d = h.d;
    if (!d || !d.addr) return 'Empty plot.';
    const r = d.risk || {};
    const state = h.state === 'dark' || h.phase === 'liquidating' ? 'dark, liquidated' : h.state === 'asleep' ? 'asleep, no open position' : `${pct(h.dist)} from liquidation, ${r.coin || ''} ${sideCls(r.side)}`;
    return `${h.label}: ${state}. Details shown.`;
  }

  /** Show a card for a house or a far light, or hide it with null. */
  showCard(target, pinned) {
    const phone = STAGE.kind === 'phone';
    this.card = target;
    const key = target ? (target.far ? 'f' + target.far.idx + target.far.addr : 'h' + target.house.id + target.house.addr) : '';
    const fresh = key !== this.cardKey;
    this.cardKey = key;
    // announce a card that was opened on purpose (a click, a search, the keyboard), not one that follows the pointer
    if (target && pinned && (fresh || !this.cardPinned)) this.live.textContent = this.cardSummary(target);
    this.cardPinned = !!(target && pinned);
    const sheetCard = this.sheet.querySelector('.card'), sheetBoard = this.sheet.querySelector('.board'), close = this.sheet.querySelector('.close');
    if (!target || phone) this.root.classList.remove('tags-back');
    if (!target) {
      this.cardHang.classList.remove('is-open', 'pinned');
      sheetCard.hidden = true; close.hidden = true; sheetBoard.hidden = false;
      this.sheet.classList.remove('has-card', 'full');
      this.stage.tether = null;
      this.sheetChanged();
      return;
    }
    const html = this.cardHtml(target);
    if (phone) {
      sheetCard.innerHTML = html; addCardLine(sheetCard, target.house ? this.stage.santa.cardLine(target.house) : null); sheetCard.hidden = false; close.hidden = false; sheetBoard.hidden = true;
      // a card opens collapsed: who it is, how far from dark, what it is worth. The grip shows the rest.
      if (fresh) this.sheet.classList.remove('full');
      this.sheet.classList.add('has-card');
      this.stage.tether = null;
      this.sheetChanged();
      return;
    }
    this.cardFace.innerHTML = html;
    addCardLine(this.cardFace, target.house ? this.stage.santa.cardLine(target.house) : null);   // "Santa's last stop", written as text
    if (fresh) { const b = this.cardFace.querySelector('.big b'); if (b) b.classList.add('is-new'); }
    // Short layouts (a phone on its side): the card is a sheet at the left edge, and it changes sides when
    // the light it describes would be under it.
    const L = this.lay, x = target.house ? target.house.wallet.x : target.far.x;
    const flip = this.root.classList.contains('short') && x * L.scale < 300 * L.k;
    this.cardHang.classList.toggle('flip', flip);
    this.cardHang.classList.add('is-open');
    this.cardHang.classList.toggle('pinned', !!pinned);
    // A short layout has no room for the sheet and the two stat tags side by side when the sheet changed
    // sides or the window is narrow: the tags step back for as long as the sheet would lie over them.
    let over = false;
    if (this.root.classList.contains('short')) {
      const c = this.cardFace.getBoundingClientRect();
      for (const f of this.root.querySelectorAll('.hang.s .tag-face')) { const r = f.getBoundingClientRect(); if (r.width > 1 && c.left < r.right && r.left < c.right) over = true; }
    }
    this.root.classList.toggle('tags-back', over);
    // the thread from the card to the house it describes leaves from the card's shoulder (the right one, unless the card changed sides)
    if (target.house) {
      const r = this.cardHang.getBoundingClientRect();
      const css = parseFloat(getComputedStyle(this.cardHang).getPropertyValue('--len')), len = Number.isFinite(css) ? css : 232;
      this.stage.tether = [((flip ? r.left + 4 * L.k : r.right - 4 * L.k) - L.offsetX) / L.scale, (r.top + (len + 150) * L.k - L.top) / L.scale];
    } else this.stage.tether = null;
  }
  refreshCard(pinned) { if (this.card) this.showCard(this.card, pinned); }

  /**
   * "Light out" banner over the house, for six seconds. opt.head replaces the headline (a test event says
   * so). At most FLAGS_MAX are up at once: a new one takes the place of the oldest. The banner is also
   * read out through the polite live region, at most once every five seconds.
   */
  flag(house, sub, opt) {
    const o = opt || {}, headText = o.head || 'Light out';
    const f = el('div', 'flag');
    const head = el('b'), line = el('span');
    head.textContent = headText;
    line.textContent = sub;
    f.append(head, line);
    while (this.flags.length >= FLAGS_MAX) { const old = this.flags.shift(); old.el.remove(); }
    this.root.appendChild(f);
    const rec = { el: f, house, until: performance.now() + FLAG_MS, w: f.offsetWidth, h: f.offsetHeight };
    this.flags.push(rec);
    this.placeFlag(rec);
    const now = performance.now();
    if (now - (this.saidAt || -1e9) >= ANNOUNCE_GAP_MS) { this.saidAt = now; this.live.textContent = `${headText}: ${sub}.`; }
    requestAnimationFrame(() => f.classList.add('is-shown'));
    setTimeout(() => f.classList.remove('is-shown'), FLAG_MS - 400);
    setTimeout(() => { f.remove(); this.flags = this.flags.filter((x) => x !== rec); }, FLAG_MS);
  }
  placeFlag(rec) {
    const h = rec.house, st = this.stage, L = this.lay;
    const p = this.toHud(h.wallet.x + st.rowDx(h.row.depth), h.anchors.top[1] - 12 + STAGE.YO);
    // it stays inside the box: half its width from either side, and under the hanging tags' threads
    const half = (rec.w || 0) / 2 + 10, wide = (STAGE.W * L.scale) / L.k;
    const x = Math.round(Math.max(half, Math.min(wide - half, p[0])));
    let y = Math.round(Math.max(Math.max(70, (rec.h || 0) + 12), p[1] - this.liftPx / L.k));
    // a phone: the banner (it hangs from y) stops above the mode tag, and above the board when the board is open
    if (this.phoneLike) {
      const portrait = this.root.classList.contains('phone'), sh = this.sheet, open = portrait && (sh.classList.contains('open') || sh.classList.contains('full'));
      const lid = open ? sh : this.simtag.classList.contains('is-on') ? this.simtag : null;
      // (its top is read at most every 250 ms: the banners are placed every frame)
      const now = performance.now();
      if (!this.lidAt || now - this.lidAt > 250 || this.lidEl !== lid) { this.lidAt = now; this.lidEl = lid; this.lidTop = lid ? lid.getBoundingClientRect().top / L.k : Infinity; }
      if (lid) y = Math.round(Math.max(Math.max(70, (rec.h || 0) + 12), Math.min(y, this.lidTop - 6)));
    }
    if (x === rec.x && y === rec.y) return;
    rec.x = x; rec.y = y;
    rec.el.style.translate = `${x}px ${y}px`;
  }

  /** One line on the ticker. kind: gift, coal, liq, stop, new, gust. */
  tick(kind, text, amt, cls, note) {
    const it = el('span', `item ${TICK_KINDS.includes(kind) ? kind : ''} now`, `<i class="glyph"></i>${esc(text)} <b class="${TICK_TONES.includes(cls) ? cls : ''}">${esc(amt || '')}</b><em>${esc(note || '')}</em>`);
    if (this.phoneLike) return this.rotPush(it, kind === 'liq');
    // (the line before it keeps its cream: every line has its 4 s, numbers.js takes `now` off again)
    this.tape.insertBefore(it, this.tape.firstChild);
    while (this.tape.children.length > 14) this.tape.lastChild.remove();
    tickerEnter(it, { reduced: this.stage.reduced });        // it rises 8 px and fades in
    it._w = it.offsetWidth;                                  // one layout read per line, none per frame
    this.tapeW = 0;
    for (const c of this.tape.children) this.tapeW += (c._w || 120) + 26;
    this.tickerW = this.ticker.clientWidth || this.tickerW || 400;
    // the newest line stands first, at the left edge
    this.tapeX = 0;
    this.holdUntil = performance.now() + 2600;
  }

  /* ------------------------------------------------------------------ */
  /* the phone ticker (G6): one line that replaces itself                */
  /* ------------------------------------------------------------------ */
  resetTicker() {
    const r = this.rot;
    r.q = []; r.cur = null; r.until = 0; r.idle = false; r.slide = null; r.turn = 0; r.i = 0; r.lastEvent = -1e9;
    this.tape.textContent = ''; this.tape.style.transform = ''; this.tapeShown = null; this.tapeX = 0;
  }
  /** A new event line: it waits its turn. Up to 3 wait; beyond that the oldest waiting goes. A liquidation goes first. */
  rotPush(it, first) {
    const r = this.rot;
    r.lastEvent = performance.now();
    if (first) r.q.unshift(it); else r.q.push(it);
    while (r.q.length > ROT.wait) r.q.splice(first ? 1 : 0, 1);
  }
  rotShow(it, idle) {
    const r = this.rot, now = performance.now(), reduced = !!this.stage.reduced;
    const old = r.cur;
    if (old) {
      if (reduced) old.remove();
      else { old.classList.add('out'); setTimeout(() => old.remove(), ROT.out); }
    }
    r.cur = it; r.curAt = now; r.idle = !!idle; r.slide = null;
    this.tape.style.transform = ''; this.tapeShown = null;
    this.tape.appendChild(it);
    tickerEnter(it, { reduced });                             // it rises 8 px and fades in; cream for 4 s
    // a line wider than its slot holds 800 ms, slides left at 48 units a second until its end shows, holds 800 ms
    const w = it.offsetWidth, slot = r.slotW || (r.slotW = this.ticker.clientWidth || 0);
    const over = slot ? w - slot : 0;
    if (over > 1 && !reduced) r.slide = { over, t0: now + ROT.hold, end: now + ROT.hold + (over / ROT.speed) * 1000 };
    r.until = now + Math.max(idle ? ROT.idleEach : ROT.dwell, r.slide ? r.slide.end - now + ROT.hold : 0);
  }
  rotIdle() {
    const r = this.rot, o = this.opt.idleLines ? this.opt.idleLines() : null;
    const lines = (o && o.lines && o.lines.length ? o.lines : ['Tap a house to see its wallet']);
    let text;
    r.turn++;
    if (o && o.sim && r.turn % 3 === 0) text = o.sim;          // the simulator says what it is, every third turn
    else text = lines[r.i++ % lines.length];
    const it = el('span', 'item idle now', `<i class="glyph"></i>${esc(text)}`);
    this.rotShow(it, true);
  }
  rotStep(now) {
    const r = this.rot;
    // the first line on arrival, so the slot is never empty
    if (!r.cur) { if (r.q.length) this.rotShow(r.q.shift()); else { r.i = 0; this.rotIdle(); r.lastEvent = Math.max(r.lastEvent, now - ROT.idleAfter + ROT.idleEach); } }
    else if (r.q.length && (r.idle || now >= r.until)) this.rotShow(r.q.shift());     // an event interrupts the idle lines
    else if (!r.q.length && now >= r.until && now - r.lastEvent >= ROT.idleAfter) this.rotIdle();
    const s = r.slide;
    if (s) {
      const x = now <= s.t0 ? 0 : -Math.min(s.over, ((now - s.t0) / 1000) * ROT.speed);
      const tx = x.toFixed(1);
      if (tx !== this.tapeShown) { this.tapeShown = tx; this.tape.style.transform = `translateX(${tx}px)`; }
    }
  }

  /* ------------------------------------------------------------------ */
  /* the phone's name tag (G6)                                           */
  /* ------------------------------------------------------------------ */
  /** A house had a moment: the tag goes there (a liquidation at once and for 6 s; anything else for 4 s, at most one move every 2.5 s). */
  tagEvent(h, kind) {
    if (!this.phoneLike || !h) return;
    if (kind === 'liq') this.tagTo(h, 'liq', TAG.liq);
    else this.tag.pend = h;
  }
  /** Largest position of a house: [value, coin, side], as its card shows it. */
  tagPos(h) {
    const d = h.d || {};
    let best = null;
    for (const p of d.positions || []) if (isNum(p.notional) && (!best || p.notional > best.notional)) best = p;
    if (!best && d.risk && d.risk.notional > 0) best = d.risk;
    return best;
  }
  tagShowable(h) { return !!(h && h.d && h.d.addr && h.state === 'lit' && h.phase !== 'liquidating' && this.tagPos(h)); }
  /** Hidden while a card, the open board, the search field or the info panel is up. */
  tagBlocked() {
    return !!(this.card || this.sheet.classList.contains('open') || this.searchOpen() || this.search.classList.contains('has-text') || (this.opt.infoOpen && this.opt.infoOpen()) || this.root.classList.contains('resting'));
  }
  tagHide() { this.tag.shown = false; this.ntag.classList.remove('is-on'); this.ntag.hidden = true; }
  tagTo(h, kind, ms) {
    const T = this.tag, now = performance.now();
    if (!h) { T.h = null; T.kind = ''; T.pend = null; this.tagHide(); return; }
    const liq = kind === 'liq';
    if (!liq && !this.tagShowable(h)) return;
    T.lastMove = now; T.until = now + (ms || TAG.round); T.kind = kind || 'round'; T.pend = null;
    const label = h.label || shortAddr(h.addr), p = liq ? null : this.tagPos(h);
    const line2 = liq ? 'Liquidated' : `${fmtUsd(p.notional)} ${p.coin || ''} ${sideCls(p.side)}`.replace(/\s+/g, ' ').trim();
    const apply = () => {
      this.ntag.querySelector('b').textContent = label;
      const s = this.ntag.querySelector('span');
      s.textContent = line2;
      this.ntag.classList.toggle('liq', liq);
      this.ntag.setAttribute('aria-label', `${label}, ${line2}. Show this wallet.`);
      T.h = h;
      T.w = this.ntag.offsetWidth; T.hh = this.ntag.offsetHeight;
      this.tagPlace();
    };
    const reduced = !!this.stage.reduced;
    if (T.h && T.shown && !reduced && T.h !== h) {
      // it fades out at the old house and in at the new one: it does not fly across
      this.ntag.classList.remove('is-on');
      clearTimeout(this.tagT);
      this.tagT = setTimeout(() => { apply(); if (T.shown) this.ntag.classList.add('is-on'); }, TAG.fade);
    } else { apply(); }
  }
  tagPlace() {
    const T = this.tag, h = T.h;
    if (!h) return;
    const L = this.lay, st = this.stage;
    const p = this.toHud(h.wallet.x + st.rowDx(h.row.depth), h.anchors.top[1] + STAGE.YO);
    const y = p[1] - this.liftPx / L.k, thread = 14;
    const boxW = this.root.clientWidth || (STAGE.W * L.scale) / L.k, w = T.w || 120, hh = T.hh || 36;
    const left = Math.round(Math.max(8, Math.min(boxW - 8 - w, p[0] - w / 2)));
    const top = Math.round(Math.max(8, y - thread - hh));
    const tx = Math.max(6, Math.min(w - 6, p[0] - left));
    const key = left + ',' + top + ',' + Math.round(tx) + ',' + Math.round(y - top - hh);
    if (key === T.key) return;
    T.key = key;
    this.ntag.style.translate = `${left}px ${top}px`;
    this.ntag.style.setProperty('--tx', Math.round(tx) + 'px');
    this.ntag.style.setProperty('--tl', Math.max(4, Math.round(y - top - hh)) + 'px');
  }
  tagStep(now) {
    const T = this.tag, st = this.stage;
    const lit = st.houses.filter((h) => this.tagShowable(h));
    const started = lit.length && (st.openT == null || st.openT < 0 || st.t - st.openT >= TAG.startAfter);
    if (!started || this.tagBlocked()) { if (T.shown) this.tagHide(); if (!lit.length) T.h = null; return; }
    if (now >= T.checkAt) {
      T.checkAt = now + 500;
      // a house starting to brown out pulls the tag to it
      for (const h of st.houses) {
        const was = T.bands.get(h.id), b = h.state === 'lit' ? h.band : null;
        if (b !== was) { T.bands.set(h.id, b); if (was && (b === 'danger' || b === 'critical') && (was === 'calm' || was === 'uneasy')) T.pend = h; }
      }
      const liqHold = T.kind === 'liq' && now < T.until;
      if (!liqHold && T.pend && now - T.lastMove >= TAG.gap && this.tagShowable(T.pend)) this.tagTo(T.pend, 'event', TAG.event);
      else if (!liqHold && (now >= T.until || !T.h || (T.kind !== 'liq' && !this.tagShowable(T.h)))) {
        // the round: 5 s on each of the five lit houses with the largest positions
        const top = lit.slice().sort((a, b) => this.tagPos(b).notional - this.tagPos(a).notional).slice(0, TAG.top);
        if (top.length) this.tagTo(top[T.i++ % top.length], 'round', TAG.round);
      }
    }
    if (T.h && !T.shown) { T.shown = true; this.ntag.hidden = false; this.tagPlace(); void this.ntag.offsetWidth; this.ntag.classList.add('is-on'); }
    if (T.shown) this.tagPlace();
  }

  /** Footlights: pulse a shell only when that product's count really went up. */
  setFeeds(src, now, seed) {
    this.feet.forEach((f, i) => {
      const s = src[f.feed.key];
      if (!s) return;
      if (f.feed.key === 'sql' && s.n === 0) return this.sqlAtRest(f, s, now, seed);
      const up = f.lastN != null && s.n > f.lastN;
      if (f.lastN != null && now > f.lastT) f.rate = f.rate * 0.6 + ((s.n - f.lastN) / ((now - f.lastT) / 1000)) * 0.4;
      if (up) {
        f.el.classList.add('on');
        f.offAt = performance.now() + 400;
        this.stage.footOn[i] = 1;
      }
      f.lastN = s.n; f.lastT = now;
      const age = s.t ? Math.max(0, (now - s.t) / 1000) : null;
      const stream = f.feed.key.startsWith('grpc');
      const line = s.n === 0 ? 'waiting' : stream && f.rate >= 0.5 ? `${f.rate >= 10 ? f.rate.toFixed(0) : f.rate.toFixed(1)} ${f.feed.per || '/ s'}` : age == null ? '' : age < 1.5 ? 'just now' : age < 90 ? `${age.toFixed(0)} s ago` : `${(age / 60).toFixed(0)} min ago`;
      if (f.em.textContent !== line) f.em.textContent = line;
      f.el.classList.toggle('off', s.n === 0);
      f.fresh.textContent = s.n === 0 ? 'Nothing received yet.' : `${s.n.toLocaleString('en-US')} ${f.feed.unit} so far${age == null ? '' : ', last ' + (age < 1.5 ? 'just now' : age.toFixed(0) + ' s ago')}.`;
    });
  }

  /* SQL Explorer when no query has run in this session. Its results are still on screen (the wallet list,
     the 24 hour total, each wallet's year), so the shell stays foil and the line says how old they are.
     It is grey only when SQL Explorer really is not in use. It never says "idle". */
  sqlAtRest(f, s, now, seed) {
    const yr = this.year ? `the ${this.year} history` : 'the history of each wallet';
    let line, fresh, off = false;
    if (seed === 'trades') {
      line = 'not in use'; off = true;
      fresh = 'Not used this visit. Wallets are being found from the live trades stream.';
    } else if (s.cachedAt) {
      const ago = span(now - s.cachedAt);
      line = `cached ${ago} ago`;
      // a village that was resumed keeps its list longer than the relay's 30 minute cache does
      fresh = `No query this visit. The wallet list, the 24 hour total and ${yr} were read from SQL Explorer ${ago} ago and are ${now - s.cachedAt > 1_800_000 ? 'still in use' : 'reused for up to 30 minutes'}.`;
    } else if (seed === 'cache' || seed === 'sql') {
      line = 'cached, under 30 min';
      fresh = 'No query this visit. Results read from SQL Explorer in the last 30 minutes are being reused.';
    } else {
      line = 'waiting';
      fresh = 'Nothing received yet.';
    }
    if (f.em.textContent !== line) f.em.textContent = line;
    f.el.classList.toggle('off', off);
    if (f.fresh.textContent !== fresh) f.fresh.textContent = fresh;
    f.lastN = s.n; f.lastT = now;
  }

  status(text, kind, small) {
    if (!text) { this.statusEl.classList.remove('is-open'); return; }
    this.statusEl.innerHTML = esc(text) + (small ? `<small>${esc(small)}</small>` : '');
    this.statusEl.classList.toggle('warn', kind === 'warn');
    this.statusEl.classList.add('is-open');
  }
  /** The mode tag: 'live' (with a cream dot), 'sim' or 'test' (a live relay with test commands on), and what it says. null hides it. */
  mode(kind, text) {
    const on = !!kind, span1 = this.simtag.children[1];   // dot, words, pulse bars
    if (on && span1.textContent !== text) span1.textContent = text;
    // G6: on a phone the tag is the chip at the start of the ticker, and says one word: LIVE (with its pulse
    // bars), SIMULATED, TEST or RESTING. Between rooms it says what the desktop tag says ("Joining mainnet").
    const chip = !on ? '' : kind === 'live' ? 'Live' : kind === 'test' ? 'Test' : text === 'Simulated market' ? 'Simulated' : text;
    if (this.simtag.dataset.chip !== chip) this.simtag.dataset.chip = chip;
    const was = this.simtag.classList.contains('is-on');
    this.simtag.classList.toggle('is-on', on);
    this.simtag.classList.toggle('live', kind === 'live');
    this.simtag.classList.toggle('test', kind === 'test');
    if (was !== on) this.keepInView();
    this.chipWidth();
  }
  /** The history line under the tagline (live mode). null hides it. */
  history(text) {
    this.historyText = text || '';                 // a phone shows it as one of the ticker's idle lines (G6)
    this.historyEl.hidden = !text;
    this.root.classList.toggle('has-history', !!text);
    if (text && this.historyEl.textContent !== text) this.historyEl.textContent = text;
  }
  note(text, sub, ms) {
    clearTimeout(this.noteT);
    if (!text) { this.noteEl.classList.remove('is-open'); return; }
    this.noteEl.innerHTML = esc(text) + (sub ? `<small>${esc(sub)}</small>` : '');
    this.noteEl.classList.add('is-open');
    this.noteT = setTimeout(() => this.noteEl.classList.remove('is-open'), ms || 5000);
    this.placeNote();
  }
  /* Phone: a note stands above the sheet, never on the card or the footlights. Elsewhere it sits above the field. */
  placeNote() {
    const n = this.noteEl;
    if (STAGE.kind !== 'phone' || this.search.matches(':focus-within') || this.search.classList.contains('has-text')) { n.style.bottom = ''; n.style.right = ''; return; }
    const k = this.lay.k, s = this.search.getBoundingClientRect(), sh = this.sheet.getBoundingClientRect(), box = this.root.getBoundingClientRect();
    const over = 0;   // (the mode tag and the history line no longer stand on the sheet: they are the ticker's chip and an idle line, G6)
    n.style.bottom = Math.round((s.bottom - sh.top) / k + 10 + over) + 'px';
    n.style.right = Math.round((s.right - box.right) / k + 14) + 'px';
  }
  /** Search found its light (phone): the field folds back to its icon so the note and the card can be read. */
  foldSearch() {
    if (STAGE.kind !== 'phone') return;
    this.input.blur();
    this.search.classList.remove('has-text');
  }

  /* per frame: tags sway with the wind, the flag follows its house, the ticker drifts */
  frame(dt) {
    const st = this.stage, now = performance.now();
    const lean = (st.wind / 900) * 2.4;
    // Each hanging tag is its own compositor layer (will-change in hud.css), so a sway is a
    // transform only: nothing is laid out or painted again.
    const sway = (node, i, big) => {
      const cap = big ? 0.6 : 1.5;
      const raw = st.reduced ? 0 : (big ? 0.3 : 1) * (lean * (0.6 + (i % 3) * 0.2) + 0.22 * Math.sin(st.t * (0.7 + (i % 4) * 0.13) + i * 1.7));
      const a = Math.max(-cap, Math.min(cap, raw));
      if (Math.abs(a - (node._a || 0)) < 0.004) return;
      node._a = a;
      node.style.transform = `rotate(${a.toFixed(3)}deg)`;
    };
    if (STAGE.kind !== 'phone') {
      let i = 0;
      for (const k in this.stat) sway(this.stat[k].value.closest('.hang'), i++, false);
      sway(this.boardHang, 5, true);
      sway(this.cardHang, 6, true);
    }
    for (const [key, text] of this.lim.due(now)) this.setStat(key, text);
    for (const f of this.flags) this.placeFlag(f);
    for (const f of this.feet) if (f.offAt && now > f.offAt) { f.el.classList.remove('on'); f.offAt = 0; }
    if (this.phoneLike) { this.rotStep(now); this.tagStep(now); return; }
    // ticker: newest first; it holds, then drifts left at 40 px/s and wraps
    if (now > (this.holdUntil || 0) && !st.reduced && this.tape.children.length > 1 && this.tapeW > this.tickerW * 0.82) {
      this.tapeX -= 40 * dt;
      const first = this.tape.firstChild, w = (first._w || 120) + 26;
      if (-this.tapeX >= w) { this.tape.appendChild(first); this.tapeX += w; }
    }
    // widths were measured when the line was added: nothing here reads layout
    const tx = this.tapeX.toFixed(1);
    if (tx !== this.tapeShown) { this.tapeShown = tx; this.tape.style.transform = `translateX(${tx}px)`; }
  }
}
