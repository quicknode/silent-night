/* ==========================================================================
   Silent Night: numbers that move (spec F2)
   --------------------------------------------------------------------------
   Helpers the HUD calls. Nothing here reads the relay, the stage or the HUD's
   own state: each helper is given the element it works on.

     roll(el, text, opt)      the text of one tag value. Each character that changes slides up and
                              out while the new one comes up from below (280 ms, 20 ms later for each
                              place to the left). The accessible text is the plain new value, once.
     swing(tagEl, opt)        a 0.5 degree push on the tag's thread; at most one every 3 s per tag.
     PulseBars                24 bars (12 on a phone) of trades a second for the last 24 s, inside the
                              live tag; push(rate) once a second. Decorative (aria-hidden).
     tickerEnter(item, opt)   a new ticker line rises 8 px and fades in (240 ms); its glyph grows
                              to 1.5 and back (400 ms); it stays cream for 4 s, then settles.
     moneyFigures(v)          "$1.545B", "$43.04M": four significant figures (pure).
     makeLimiter(ms)          "each at most once every 2 s" (pure, takes the time as an argument).

   Rules this file keeps (they are checked):
     - No markup strings. Elements are created and their text set with textContent, so a value from
       the relay is only ever text.
     - No inline style attributes: styles are set through the CSSOM (style.setProperty) or classes,
       and motion goes through the Web Animations API. Both are allowed by the page's policy.
     - Reduced motion: characters swap without sliding, no swing, no rise or glyph pulse. The bars
       still step (their step is a value change, not a slide).
     - Flashing: the largest area that changes is one character cell. Nothing here changes colour
       or brightness over more than that.
   ========================================================================== */

export const ROLL_MS = 280;
export const ROLL_STAGGER_MS = 20;
export const ROLL_EASE = 'cubic-bezier(.2,.8,.2,1)';
export const SWING_DEG = 0.5;
export const SWING_GAP_MS = 3000;
export const SWING_MS = 1100;
export const BARS_DESKTOP = 24;
export const BARS_PHONE = 12;
export const BAR_MIN = 2;
export const BAR_MAX = 10;
export const TICK_RISE_PX = 8;
export const TICK_IN_MS = 240;
export const TICK_CREAM_MS = 4000;
export const TICK_GLYPH_MS = 400;
export const LIMIT_MS = 2000;

let forcedReduced = null;
/** Override the reduced-motion decision for every helper (true, false), or null to follow the media query. */
export function setReducedMotion(v) { forcedReduced = v == null ? null : !!v; }
export function reducedMotion() {
  if (forcedReduced != null) return forcedReduced;
  return typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches;
}
const canAnimate = (node) => typeof node.animate === 'function';
const mk = (tag, cls) => { const e = document.createElement(tag); if (cls) e.className = cls; return e; };

/* ------------------------------------------------------------------ */
/* roll                                                                 */
/* ------------------------------------------------------------------ */
/**
 * Show `text` in `el`, rolling the characters that changed.
 *
 * `el` becomes the host. It is given two children and owns them from the first call on (anything the
 * element held before is removed):
 *   .nr-sr    the plain text, visually hidden: this is what a screen reader reads
 *   .nr-vis   aria-hidden, one .nr-c cell per character: this is what the eye sees
 * Characters are matched from the right, so "$1.545B" after "$943.2M" changes the places that differ and
 * the new places appear at the left. A character that did not change is not touched.
 *
 * opt.reduced  boolean, overrides the media query for this call
 * opt.tag      the element to swing (usually the `.hang` of the tag) when the text changed. Not on the first call.
 * Returns true when the text changed.
 */
export function roll(el, text, opt) {
  const o = opt || {};
  text = String(text == null ? '' : text);
  let st = el._nr;
  if (!st) {
    el.textContent = '';
    const sr = mk('span', 'nr-sr'), vis = mk('span', 'nr-vis');
    vis.setAttribute('aria-hidden', 'true');
    el.append(sr, vis);
    st = el._nr = { sr, vis, cells: [], text: null };
  }
  if (st.text === text) return false;
  const first = st.text == null;
  st.text = text;
  if (st.sr.textContent !== text) st.sr.textContent = text;

  const chars = [...text], n = chars.length, was = st.cells, m = was.length;
  const reduced = o.reduced != null ? o.reduced : reducedMotion();
  const animate = !first && !reduced && canAnimate(st.vis);
  const next = new Array(n);
  // match from the right: place 0 is the last character
  for (let p = 0; p < n; p++) {
    const i = n - 1 - p, old = p < m ? was[m - 1 - p] : null, ch = chars[i];
    if (old) {
      if (old.ch !== ch) change(old, ch, animate ? p * ROLL_STAGGER_MS : -1);
      next[i] = old;
    } else {
      const c = cell(ch);
      if (animate) enter(c, p * ROLL_STAGGER_MS);
      next[i] = c;
    }
  }
  for (let p = n; p < m; p++) { const gone = was[m - 1 - p]; stopCell(gone); gone.node.remove(); }
  st.cells = next;
  // keep the DOM in the order of the text (new cells go to the left)
  for (let i = 0; i < n; i++) { if (st.vis.children[i] !== next[i].node) st.vis.insertBefore(next[i].node, st.vis.children[i] || null); }
  if (o.tag && !first) swing(o.tag, { reduced });
  return true;
}

function cell(ch) {
  const node = mk('span', 'nr-c'), face = mk('span', 'nr-ch');
  face.textContent = ch;
  node.appendChild(face);
  node.classList.toggle('d', /\d/.test(ch));
  return { node, face, ch, ghost: null, anims: [] };
}
/** Drop whatever animation a cell is running: after this it holds exactly one character. */
function stopCell(c) {
  for (const a of c.anims) { try { a.cancel(); } catch (e) { /* already finished */ } }
  c.anims = [];
  if (c.ghost) { c.ghost.remove(); c.ghost = null; }
}
function change(c, ch, delay) {
  const from = c.ch;
  stopCell(c);
  c.ch = ch;
  c.face.textContent = ch;
  c.node.classList.toggle('d', /\d/.test(ch));
  if (delay < 0) return;
  // the old character stays behind as a ghost until it has slid out
  const ghost = mk('span', 'nr-ch nr-out');
  ghost.textContent = from;
  c.node.appendChild(ghost);
  c.ghost = ghost;
  const opt = { duration: ROLL_MS, delay, easing: ROLL_EASE, fill: 'both' };
  const out = ghost.animate([{ translate: '0 0' }, { translate: '0 -100%' }], opt);
  const inn = c.face.animate([{ translate: '0 100%' }, { translate: '0 0' }], opt);
  c.anims = [out, inn];
  out.onfinish = () => { if (c.ghost === ghost) { ghost.remove(); c.ghost = null; } c.anims = []; try { inn.cancel(); } catch (e) { /* done */ } };
}
function enter(c, delay) {
  const a = c.face.animate([{ translate: '0 100%' }, { translate: '0 0' }], { duration: ROLL_MS, delay, easing: ROLL_EASE, fill: 'both' });
  c.anims = [a];
  a.onfinish = () => { c.anims = []; try { a.cancel(); } catch (e) { /* done */ } };
}

/* ------------------------------------------------------------------ */
/* swing                                                                */
/* ------------------------------------------------------------------ */
/**
 * A 0.5 degree push on the tag's thread. It uses the individual `rotate` property, so it adds to the
 * `transform` the HUD sets every frame for the wind instead of fighting it. At most one per tag every 3 s.
 * Returns true when a push was started.
 */
export function swing(tag, opt) {
  const o = opt || {};
  if (!tag || !canAnimate(tag)) return false;
  if (o.reduced != null ? o.reduced : reducedMotion()) return false;
  const now = o.now != null ? o.now : performance.now();
  if (tag._nrSwingAt != null && now - tag._nrSwingAt < SWING_GAP_MS) return false;
  tag._nrSwingAt = now;
  tag.animate([
    { rotate: '0deg', offset: 0 },
    { rotate: `${SWING_DEG}deg`, offset: 0.22, easing: 'ease-in-out' },
    { rotate: `${-SWING_DEG * 0.4}deg`, offset: 0.6, easing: 'ease-in-out' },
    { rotate: '0deg', offset: 1 },
  ], { duration: SWING_MS, easing: 'ease-out' });
  return true;
}

/* ------------------------------------------------------------------ */
/* pulse bars                                                           */
/* ------------------------------------------------------------------ */
/**
 * Trades a second for the last N seconds, as N bars 2 wide and 1 apart, 2 to 10 high. Heights are relative to
 * the busiest second in the window (never less than 1 trade a second, so a near-silent exchange is flat, not full).
 * The newest bar is cream, the rest mist (numbers.css). Once a second the whole row steps one place left.
 *
 *   const bars = new PulseBars(simtagEl, { bars: phone ? 12 : 24 });
 *   bars.push(rate);          // once a second; null, undefined or NaN means "no rate": nothing is drawn
 *   bars.resize(12);          // the layout became a phone
 *   bars.reset();             // a new room: forget the window
 *   bars.destroy();
 */
export class PulseBars {
  constructor(host, opt) {
    const o = opt || {};
    this.host = host;
    this.el = mk('span', 'pb');
    this.el.setAttribute('aria-hidden', 'true');
    this.el.hidden = true;
    host.appendChild(this.el);
    this.n = 0;
    this.vals = [];
    this.bars = [];
    this.reducedFn = o.reduced || null;
    this.resize(o.bars || BARS_DESKTOP);
  }
  resize(n) {
    n = Math.max(1, n | 0);
    if (n === this.n) return;
    this.n = n;
    while (this.bars.length < n) { const b = mk('i'); this.el.appendChild(b); this.bars.push(b); }
    while (this.bars.length > n) this.bars.pop().remove();
    this.vals = this.vals.slice(-n);
    while (this.vals.length < n) this.vals.unshift(null);
    this.draw();
  }
  push(rate) {
    const v = typeof rate === 'number' && Number.isFinite(rate) && rate >= 0 ? rate : null;
    this.vals.push(v);
    if (this.vals.length > this.n) this.vals.shift();
    this.draw();
    const reduced = this.reducedFn ? this.reducedFn() : reducedMotion();
    if (!reduced && !this.el.hidden && canAnimate(this.el)) {
      // the row has already moved one place left: start it one place to the right and slide it home
      const step = 3;   // 2 wide + 1 apart
      if (this.slide) this.slide.cancel();
      this.slide = this.el.animate([{ translate: `${step}px 0` }, { translate: '0 0' }], { duration: 240, easing: ROLL_EASE });
    }
  }
  reset() { this.vals = new Array(this.n).fill(null); this.draw(); }
  draw() {
    const any = this.vals.some((v) => v != null);
    this.el.hidden = !any;
    if (!any) return;
    let max = 1;
    for (const v of this.vals) if (v != null && v > max) max = v;
    this.vals.forEach((v, i) => {
      const b = this.bars[i];
      const h = v == null ? 0 : BAR_MIN + (BAR_MAX - BAR_MIN) * Math.min(1, v / max);
      b.style.setProperty('height', (v == null ? BAR_MIN : Math.round(h * 2) / 2) + 'px');
      b.classList.toggle('none', v == null);
      b.classList.toggle('new', i === this.n - 1);
    });
  }
  destroy() { if (this.slide) this.slide.cancel(); this.el.remove(); this.bars = []; this.vals = []; }
}

/* ------------------------------------------------------------------ */
/* ticker                                                               */
/* ------------------------------------------------------------------ */
/**
 * A new ticker line. The item is already in the tape (hud.js tick()). It rises 8 px and fades in over 240 ms,
 * its `.glyph` grows to 1.5 and back once (400 ms), and it keeps the cream of `.now` for 4 s, after which `.now`
 * is taken off and the colour settles (numbers.css: a 600 ms colour transition) to the 0.72 of the older lines.
 * Reduced motion: it appears in place; the 4 s of cream stay.
 */
export function tickerEnter(item, opt) {
  const o = opt || {};
  if (!item) return;
  const reduced = o.reduced != null ? o.reduced : reducedMotion();
  if (!reduced && canAnimate(item)) {
    item.animate([{ opacity: 0, translate: `0 ${TICK_RISE_PX}px` }, { opacity: 1, translate: '0 0' }], { duration: TICK_IN_MS, easing: ROLL_EASE });
    const glyph = item.querySelector('.glyph');
    if (glyph) glyph.animate([{ scale: 1 }, { scale: 1.5, offset: 0.4 }, { scale: 1 }], { duration: TICK_GLYPH_MS, easing: 'ease-in-out' });
  }
  clearTimeout(item._nrCream);
  item._nrCream = setTimeout(() => item.classList.remove('now'), o.creamMs != null ? o.creamMs : TICK_CREAM_MS);
}

/* ------------------------------------------------------------------ */
/* pure helpers                                                         */
/* ------------------------------------------------------------------ */
const UNITS = [[1, ''], [1e3, 'K'], [1e6, 'M'], [1e9, 'B'], [1e12, 'T']];
/**
 * Money for the "Positions watched" and "Liquidated, 24h" tags: four significant figures, so the last one
 * moves ("$1.545B", "$43.04M", "$934.5K"). Under $1,000 it is whole dollars ("$935"). A number that rounds up to
 * the next thousand moves up a unit ("$999.96M" is "$1.000B"). Not a number: "$0". Negative: its size.
 */
export function moneyFigures(v) {
  const a = typeof v === 'number' && Number.isFinite(v) ? Math.abs(v) : 0;
  let i = a >= 1e12 ? 4 : a >= 1e9 ? 3 : a >= 1e6 ? 2 : a >= 1e3 ? 1 : 0;
  const show = (k) => {
    const n = a / UNITS[k][0];
    if (k === 0) return n.toFixed(0);
    // the count of figures is decided after rounding: 99.996 is "100.0", not "100.00"
    return n.toFixed(Number(n.toFixed(3)) < 10 ? 3 : Number(n.toFixed(2)) < 100 ? 2 : 1);
  };
  if (i < 4 && Number(show(i)) >= 1000) i++;
  return '$' + show(i) + UNITS[i][1];
}

/**
 * "At most once every `ms`" for named values. Pure: the time is an argument.
 *   const lim = makeLimiter(2000);
 *   const shown = lim.take('watched', '$1.545B', now);   // the text to show now, or undefined to hold it back
 *   for (const [key, text] of lim.due(now)) ...          // held-back values whose wait is over (call it from the frame loop)
 */
export function makeLimiter(ms) {
  const wait = ms == null ? LIMIT_MS : ms, last = new Map(), held = new Map();
  return {
    take(key, value, now) {
      const at = last.get(key);
      if (at == null || now - at >= wait) { last.set(key, now); held.delete(key); return value; }
      held.set(key, value);
      return undefined;
    },
    due(now) {
      const out = [];
      for (const [key, value] of held) if (now - last.get(key) >= wait) { last.set(key, now); held.delete(key); out.push([key, value]); }
      return out;
    },
    reset() { last.clear(); held.clear(); },
  };
}
