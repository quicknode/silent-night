/* ==========================================================================
   Silent Night: the Mainnet and Simulator switch (spec E1, E2, G3, G5)
   --------------------------------------------------------------------------
   A two-position paper control. Desktop and tablet: under the title, beside the mode tag (E1). Phones, portrait
   and landscape: in the apron (G3, G5). This file owns the control, its words and its rules. It never talks to
   the relay: picking calls onPick(room), and whoever owns the relay calls set() when the relay answers. What
   the control shows is what the relay last said, never what was clicked.

     mountRoomSwitch({ hud, into, onPick, toast, tooltip, onTimeout }) -> { set, destroy, el, state }

       hud        the Hud (its .root is the #hud element), or the #hud element itself.
       into       the element the control is appended to on phones (the HUD's classes `phone` or `short`). Default:
                  hud.apron, else the first .apron in the HUD. On desktop and tablet it is appended to the HUD
                  itself and placed from --tx and --ty. The control follows the HUD's classes by itself (it
                  watches them), and CSS sizes it by `phone`, `short` and `slim`-like widths (roomswitch.css).
       onPick     (room) => void. 'mainnet' or 'simulator'. Called for a real pick only: not while switching, not
                  within 2 s of the last pick, not for an unavailable room. Also for a pick while resting, which
                  wakes the page into that room (the current one included).
       toast      (text, ms) => void. The app's toast. `text` is one line, or two joined by "\n" (the second is
                  the one-time cost line). Optional: without it the control shows its own toast.
       tooltip    optional { show(anchorEl, text), hide() } to use the app's own tooltip. Without it the control
                  draws its own, in the footlight tooltip style.
       onTimeout  optional ({ tried, back }) => void. The relay did not answer in 20 s; the control went back to
                  `back` and said so. The owner of the relay should do the same.

       set({ room, rooms, state, liveOff })   every field optional: what is not given stays as it was.
         room     what the relay says it is in: 'mainnet' or 'simulator' (the relay's own 'live' and 'sim' are
                  taken too). Missing or unknown: shown as the simulator. While state is 'switching' it is the
                  room being joined.
         rooms    what the relay offers. A room that is not in the list is struck through and cannot be picked.
         state    'on' (default), 'switching' (both segments lock, at 0.6, until the village arrives: send state
                  'on' then) or 'resting' (the page let go of the relay; the control stays at full strength).
         liveOff  a word saying why mainnet is not offered, or nothing. Any truthy value takes mainnet out.
       Nothing is drawn until the first set() that names a room.

   Also exported, all pure: chooseRoom, roomToast, fallbackToast, modeWords, normalizeRoom, normalizeRooms.

   Rules this file keeps: no markup strings (elements and textContent only), no style attributes (classes and the
   CSSOM), no external requests. Every word the control shows is written here; the one thing that comes from the
   relay (the room) picks between two fixed words and is never printed.
   ========================================================================== */

export const ROOMS = ['mainnet', 'simulator'];
export const WORDS = { mainnet: 'Mainnet', simulator: 'Simulator' };
export const TIPS = {
  mainnet: "Real wallets and trades, read through this copy's Quicknode endpoint. Uses credits while the page is open.",
  simulator: 'A made-up market. Uses no credits.',
};
export const NOTE_NO_MAINNET = 'Mainnet needs a Quicknode endpoint. See the README.';
export const NOTE_NO_SIM = 'This relay does not offer the simulator.';
export const COST_LINE = "Mainnet uses the endpoint's credits while this page is open.";
export const STORE_ROOM = 'sn.room';
export const STORE_COST = 'sn.cost.seen';
export const MIN_GAP_MS = 2000;
export const FALLBACK_MS = 20_000;
export const TOAST_MS = 4000;
export const COST_MS = 6000;
export const NOTE_PIN_MS = 4000;
export const NARROW_UNITS = 420;      // G3: a HUD box under 420 units gets the 150 wide control

/* ------------------------------------------------------------------ */
/* pure                                                                 */
/* ------------------------------------------------------------------ */
/** The relay's word to ours. Anything that is not mainnet is the simulator: the control never claims mainnet by accident. */
export function normalizeRoom(x) { return x === 'mainnet' || x === 'live' ? 'mainnet' : 'simulator'; }
/** A list of rooms from whatever the relay sent: known rooms only, once each, in the control's order. */
export function normalizeRooms(list) {
  if (!Array.isArray(list)) return [];
  const out = [];
  for (const x of list) { const r = x === 'mainnet' || x === 'live' ? 'mainnet' : x === 'simulator' || x === 'sim' ? 'simulator' : null; if (r && !out.includes(r)) out.push(r); }
  return ROOMS.filter((r) => out.includes(r));
}

/**
 * Which room the page asks for on arrival: ?room= wins, then the last choice, then mainnet if it is offered, then
 * the simulator. A value that is not exactly 'mainnet' or 'simulator', or that names a room the relay does not
 * offer, is skipped. Whatever comes in, the answer is 'mainnet' or 'simulator'.
 *   search  location.search (a string) or a URLSearchParams
 *   stored  what localStorage['sn.room'] held (any value, or null)
 *   rooms   what the relay offers; when it is not a list, only the simulator is taken to be offered
 */
export function chooseRoom({ search, stored, rooms } = {}) {
  const offered = normalizeRooms(rooms);
  const ok = (r) => (r === 'mainnet' || r === 'simulator') && offered.includes(r);
  let asked = null;
  try {
    const q = typeof search === 'string' ? new URLSearchParams(search) : search && typeof search.get === 'function' ? search : null;
    asked = q ? q.get('room') : null;
  } catch (e) { asked = null; }
  if (ok(asked)) return asked;
  if (ok(stored)) return stored;
  if (offered.includes('mainnet')) return 'mainnet';
  return 'simulator';
}

/**
 * The toast for a pick: { text, ms, cost }. `text` is one line, or two joined by "\n" the first time this browser
 * goes from the simulator to mainnet (costSeen false); `cost` says that line is in it, so the caller can set
 * localStorage['sn.cost.seen']. null when nothing changes room.
 */
export function roomToast({ from, to, costSeen } = {}) {
  const a = normalizeRoom(from), b = normalizeRoom(to);
  if (a === b) return null;
  if (b === 'mainnet') {
    const cost = a === 'simulator' && !costSeen;
    return { text: 'Leaving the simulator. Joining mainnet.' + (cost ? '\n' + COST_LINE : ''), ms: cost ? COST_MS : TOAST_MS, cost };
  }
  return { text: 'Leaving mainnet. Starting the simulator.', ms: TOAST_MS, cost: false };
}
/** The toast when the room that was asked for does not answer in 20 s. */
export function fallbackToast(tried) {
  return normalizeRoom(tried) === 'mainnet'
    ? { text: 'Mainnet did not answer. Back on the simulator.', ms: COST_MS }
    : { text: 'The simulator did not answer. Staying on mainnet.', ms: COST_MS };
}

/**
 * What the mode tag says (E2). Returns { kind, text }: kind 'live' draws the cream dot, 'sim' does not.
 *   room, state   as for set()
 *   rate          trades a second, or null
 */
export function modeWords({ room, state, rate } = {}) {
  const r = normalizeRoom(room);
  if (state === 'switching') return { kind: 'sim', text: r === 'mainnet' ? 'Joining mainnet' : 'Starting the simulator' };
  if (state === 'resting') return { kind: 'sim', text: 'Resting' };
  if (r !== 'mainnet') return { kind: 'sim', text: 'Simulated market' };
  const n = typeof rate === 'number' && Number.isFinite(rate) ? Math.round(rate) : 0;
  if (n < 1) return { kind: 'live', text: 'Live from Hyperliquid' };
  return { kind: 'live', text: `Live from Hyperliquid: ${n.toLocaleString('en-US')} ${n === 1 ? 'trade' : 'trades'} a second` };
}

/* ------------------------------------------------------------------ */
/* the control                                                          */
/* ------------------------------------------------------------------ */
const mk = (tag, cls) => { const e = document.createElement(tag); if (cls) e.className = cls; return e; };
let uid = 0;

export function mountRoomSwitch(opt) {
  const o = opt || {};
  const root = o.hud && o.hud.root ? o.hud.root : o.hud;
  if (!root || !root.appendChild) throw new Error('mountRoomSwitch: hud is required');
  const now = typeof o.now === 'function' ? o.now : () => performance.now();
  const minGap = o.minGapMs != null ? o.minGapMs : MIN_GAP_MS;
  const fallbackMs = o.fallbackMs != null ? o.fallbackMs : FALLBACK_MS;
  const id = ++uid;
  const store = {
    get(k) { try { return localStorage.getItem(k); } catch (e) { return null; } },
    set(k, v) { try { localStorage.setItem(k, v); } catch (e) { /* storage off: the choice is just not kept */ } },
  };

  /* what the relay said (the truth), and what is on screen because of a click that has not been answered */
  const S = { known: false, room: 'simulator', settled: 'simulator', rooms: null, liveOff: null, state: 'on', target: null, pending: null, lastPickAt: null };
  let timer = 0, tipTimer = 0, toastTimer = 0, destroyed = false, tipFor = null;
  const undo = [];
  const on = (node, ev, fn) => { node.addEventListener(ev, fn); undo.push(() => node.removeEventListener(ev, fn)); };

  /* ---- DOM ---- */
  const wrap = mk('div', 'rs'), ctl = mk('div', 'rs-ctl'), bg = mk('span', 'rs-bg'), tab = mk('span', 'rs-tab');
  wrap.hidden = true;
  ctl.setAttribute('role', 'radiogroup');
  ctl.setAttribute('aria-label', 'Data source');
  bg.setAttribute('aria-hidden', 'true');
  bg.appendChild(tab);
  ctl.appendChild(bg);
  const seg = {}, tip = {};
  for (const r of ROOMS) {
    const b = mk('button', 'rs-seg');
    b.type = 'button';
    b.setAttribute('role', 'radio');
    b.dataset.room = r;
    b.textContent = WORDS[r];
    const t = mk('span', 'rs-tip');
    t.id = `rs-tip-${id}-${r}`;
    t.setAttribute('role', 'tooltip');
    b.setAttribute('aria-describedby', t.id);
    ctl.appendChild(b);
    seg[r] = b; tip[r] = t;
  }
  wrap.append(ctl, tip.mainnet, tip.simulator);
  let toastEl = null;
  if (!o.toast) {
    toastEl = mk('div', 'rs-toast');
    toastEl.setAttribute('role', 'status');
    root.appendChild(toastEl);
  }

  /* Where it stands: in the HUD (desktop, tablet) or in the apron (a phone, either way up). It follows the
     HUD's classes, which the layout changes on a resize or a turn of the phone. */
  const apronEl = () => o.into || (o.hud && o.hud.apron) || root.querySelector('.apron');
  function place() {
    if (destroyed) return;
    const phones = root.classList.contains('phone') || root.classList.contains('short');
    const to = phones ? apronEl() || root : root;
    if (wrap.parentNode !== to) {
      if (to === root) root.appendChild(wrap);
      else { const before = to.querySelector(':scope > .search'); to.insertBefore(wrap, before); }
    }
    wrap.classList.toggle('in-apron', to !== root);
    wrap.classList.toggle('rs-narrow', phones && root.clientWidth > 0 && root.clientWidth < NARROW_UNITS);
  }
  place();
  let mo = null, ro = null;
  if (typeof MutationObserver === 'function') { mo = new MutationObserver(place); mo.observe(root, { attributes: true, attributeFilter: ['class'] }); }
  if (typeof ResizeObserver === 'function') { ro = new ResizeObserver(place); ro.observe(root); }

  /* ---- derived ---- */
  const offered = (r) => {
    if (r === 'mainnet' && S.liveOff) return false;
    if (!S.rooms) return r === S.room || r === 'simulator';       // no list yet: the room it is in, and the simulator, which needs nothing
    return S.rooms.includes(r);
  };
  const shown = () => (S.state === 'switching' && S.target ? S.target : S.room);
  const locked = () => S.state === 'switching';
  const noteFor = (r) => (offered(r) ? TIPS[r] : r === 'mainnet' ? NOTE_NO_MAINNET : NOTE_NO_SIM);

  function render() {
    wrap.hidden = !S.known;
    const sel = shown();
    wrap.dataset.state = S.state;
    wrap.dataset.sel = sel;
    for (const r of ROOMS) {
      const b = seg[r], checked = r === sel, off = !offered(r);
      b.setAttribute('aria-checked', String(checked));
      b.setAttribute('aria-disabled', String(locked() || off));
      b.tabIndex = checked ? 0 : -1;
      b.classList.toggle('unavail', off);
      tip[r].textContent = noteFor(r);
    }
  }

  /* ---- tooltip ---- */
  function showTip(r, pin) {
    if (destroyed) return;
    hideTip();
    tipFor = r;
    if (o.tooltip && o.tooltip.show) o.tooltip.show(seg[r], noteFor(r));
    else tip[r].classList.add('is-tip');
    if (pin) tipTimer = setTimeout(hideTip, NOTE_PIN_MS);
  }
  function hideTip() {
    clearTimeout(tipTimer);
    if (o.tooltip && o.tooltip.hide) o.tooltip.hide();
    for (const r of ROOMS) tip[r].classList.remove('is-tip');
    tipFor = null;
  }

  /* ---- toast ---- */
  function say(text, ms) {
    if (o.toast) { o.toast(text, ms); return; }
    const [a, b] = text.split('\n');
    toastEl.textContent = '';
    const l1 = mk('span', 'l1');
    l1.textContent = a;
    toastEl.appendChild(l1);
    if (b) { const l2 = mk('small'); l2.textContent = b; toastEl.appendChild(l2); }
    toastEl.classList.add('is-open');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => toastEl.classList.remove('is-open'), ms || TOAST_MS);
  }

  /* ---- switching ---- */
  function armTimer() { clearTimeout(timer); timer = setTimeout(giveUp, fallbackMs); }
  function giveUp() {
    if (destroyed || S.state !== 'switching') return;
    const tried = shown(), back = S.settled;
    S.state = 'on'; S.target = null; S.pending = null; S.room = back;
    render();
    const f = fallbackToast(tried);
    say(f.text, f.ms);
    if (o.onTimeout) o.onTimeout({ tried, back });
  }
  function pick(r) {
    if (destroyed || locked()) return;
    if (!offered(r)) { showTip(r, true); return; }
    if (r === S.room && S.state === 'on') return;                   // already there
    if (S.lastPickAt != null && now() - S.lastPickAt < minGap) return;
    S.lastPickAt = now();
    hideTip();
    if (r === S.room) { if (o.onPick) o.onPick(r); return; }        // waking the page into the room it was in: no lock, the relay will say
    const t = roomToast({ from: S.room, to: r, costSeen: store.get(STORE_COST) === '1' });
    S.state = 'switching'; S.target = r; S.pending = r;
    armTimer();
    render();
    if (t) { say(t.text, t.ms); if (t.cost) store.set(STORE_COST, '1'); }
    if (o.onPick) o.onPick(r);
  }

  /* ---- events ---- */
  for (const r of ROOMS) {
    const b = seg[r];
    on(b, 'click', () => pick(r));
    on(b, 'pointerenter', (e) => { if (e.pointerType !== 'touch') showTip(r, false); });
    on(b, 'pointerleave', () => { if (tipFor === r && document.activeElement !== b) hideTip(); });
    on(b, 'focus', () => { if (b.matches(':focus-visible')) showTip(r, false); });
    on(b, 'blur', () => { if (tipFor === r) hideTip(); });
  }
  on(ctl, 'keydown', (e) => {
    if (e.key === 'Escape') { hideTip(); return; }
    const step = e.key === 'ArrowLeft' || e.key === 'ArrowUp' ? -1 : e.key === 'ArrowRight' || e.key === 'ArrowDown' ? 1 : 0;
    if (!step) return;
    e.preventDefault();
    if (locked()) return;
    const cur = document.activeElement && document.activeElement.dataset ? document.activeElement.dataset.room : null;
    const at = Math.max(0, ROOMS.indexOf(cur || shown()));
    const to = ROOMS[(at + step + ROOMS.length) % ROOMS.length];
    seg[to].focus();
    if (offered(to)) pick(to); else showTip(to, false);
  });

  /* ---- the interface ---- */
  function set(u) {
    if (destroyed || !u) return;
    if (u.rooms !== undefined) S.rooms = normalizeRooms(u.rooms);
    if ('liveOff' in u) S.liveOff = u.liveOff || null;
    const was = S.state;
    if (u.room !== undefined) { S.room = normalizeRoom(u.room); S.known = true; }
    if (u.state !== undefined) S.state = u.state === 'switching' || u.state === 'resting' ? u.state : 'on';
    if (S.state === 'switching') {
      if (u.room !== undefined || !S.target) S.target = S.room;     // the relay names the room it is joining
      if (was !== 'switching') armTimer();
    } else {
      clearTimeout(timer);
      // the village arrived (or the page rests): the relay's room is the one shown, whatever was clicked
      if (S.state === 'on' && was === 'switching' && S.pending && S.room === S.pending) store.set(STORE_ROOM, S.room);
      S.target = null; S.pending = null;
      if (u.room !== undefined || was === 'switching') S.settled = S.room;
    }
    place();
    render();
  }
  function destroy() {
    if (destroyed) return;
    destroyed = true;
    clearTimeout(timer); clearTimeout(tipTimer); clearTimeout(toastTimer);
    for (const f of undo) f();
    if (mo) mo.disconnect();
    if (ro) ro.disconnect();
    hideTip();
    wrap.remove();
    if (toastEl) toastEl.remove();
  }
  render();
  return {
    set, destroy, el: wrap,
    get state() { return { room: S.room, shown: shown(), state: S.state, rooms: S.rooms && S.rooms.slice(), settled: S.settled }; },
  };
}
