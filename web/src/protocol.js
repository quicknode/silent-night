/* ==========================================================================
   Silent Night: the protocol boundary
   --------------------------------------------------------------------------
   Every message from the relay passes through validate() before the page
   uses it (see PROTOCOL.md for the shapes). One function per message type.
   What comes out is exactly what the rest of the page may rely on:

     - a number is a finite JSON number inside the range a real relay could
       send (a price is not 1e296, a count is not negative), or the stated
       default when it is absent, never a string
     - a side is 'long' or 'short' (positions) or 'A' or 'B' (trades)
     - a state, a phase, a reason is one of the known words
     - an address is 0x and 40 lower-case hex characters, or null
     - text (a display name, a coin, a status line) is a short string with
       control, invisible and direction characters removed, cut on whole
       characters (an emoji is never split)

   Text is still text: the HUD escapes it, or sets it with textContent. A
   message that is not what it claims to be, or that carries a number outside
   its range, is dropped whole. Two messages are lists of independent things
   (`village`: houses and far lights; `risk`: rows): there one bad entry is
   dropped by itself (a bad house becomes an empty plot) and the rest is kept.
   The relay coerces the same fields on its side; neither end trusts the other.

   Which market is on screen is the relay's word, never a guess: `hello.mode`
   is 'live' only when the relay says exactly that and names its session. An
   unknown mode, or a hello without a session id, is shown as simulated.
   ========================================================================== */
const ADDR = /^0x[0-9a-f]{40}$/;
const COIN = /^[\w:.\-/@#]{1,24}$/;
const WORD = /^[a-z][a-z_+]{0,31}$/;
const KEY = /^[A-Za-z][A-Za-z0-9]{0,31}$/;
// Controls, invisible characters, line and paragraph separators, the direction marks, overrides and isolates,
// and the blank look-alikes that draw as nothing (braille blank U+2800, the Hangul fillers U+115F, U+1160, U+3164, U+FFA0).
// The joiner (U+200D) and the emoji selector (U+FE0F) stay only where they hold an emoji together.
// The same rules as the relay's cleanText (server/village.js).
const UNSAFE = /[\u0000-\u001f\u007f-\u009f\u00ad\u061c\u115f\u1160\u17b4\u17b5\u180b-\u180f\u200b\u200c\u200e\u200f\u2028-\u202f\u205f-\u206f\u2800\u3164\ufe00-\ufe0e\ufeff\uffa0\ufff9-\ufffb]|\udb40[\udc00-\uddef]/g;
// The three rules below are written without regular-expression lookbehind, which Safari before 16.4 cannot
// parse: one such expression would stop the whole page from loading there.
const PICTO = /^\p{Extended_Pictographic}$/u, SKIN = /^[\u{1f3fb}-\u{1f3ff}]$/u, KEYCAP = /^[#*0-9]$/;
/** Drop the code points for which drop(c, prev, next) holds; prev and next are its neighbours as they stood. */
const sift = (s, drop) => {
  const a = Array.from(s);            // by code point: half a surrogate pair comes out as one item
  let out = '';
  for (let i = 0; i < a.length; i++) if (!drop(a[i], a[i - 1] || '', a[i + 1] || '')) out += a[i];
  return out;
};
const lone = (c) => c.length === 1 && c >= '\ud800' && c <= '\udfff';
const straySelector = (c, prev) => c === '\ufe0f' && !(PICTO.test(prev) || KEYCAP.test(prev));
const strayJoiner = (c, prev, next) => c === '\u200d' && !((PICTO.test(prev) || prev === '\ufe0f' || SKIN.test(prev)) && PICTO.test(next));
const SEG = typeof Intl === 'object' && typeof Intl.Segmenter === 'function' ? new Intl.Segmenter(undefined, { granularity: 'grapheme' }) : null;
/** The whole characters of a string: an emoji with its joiners and modifiers is one. */
export const chars = (s) => (SEG ? Array.from(SEG.segment(s), (x) => x.segment) : Array.from(s));

/* Numbers. A value of the wrong type becomes the default, as before. A number outside its range (NaN and
   Infinity included: JSON.parse turns 1e999 into Infinity) means the message is not what it claims to be,
   and validate() drops it whole. */
const OUT_OF_RANGE = new Error('number out of range');
const rng = (x, lo, hi, d) => {
  if (typeof x !== 'number') return d;
  if (!(x >= lo && x <= hi)) throw OUT_OF_RANGE;
  return x;
};
const USD = 1e13;        // ten trillion dollars: far above the whole exchange
const PX = 1e10, SIZE = 1e16, WHEN = 4.2e12 /* epoch ms, the year 2103 */, DIST = 1e4 /* a fraction: 1,000,000% */, LEV = 1000;
const usd = (x, d = 0) => rng(x, -USD, USD, d);            // a profit, a loss, an account value
const usdPos = (x, d = 0) => rng(x, 0, USD, d);            // a position value, a total
const price = (x, d = null) => rng(x, 0, PX, d);
const when = (x, d = 0) => rng(x, 0, WHEN, d);
const count = (x, hi, d = 0) => rng(x, 0, hi, d);
const distance = (x) => { const d = rng(x, -DIST, DIST, null); return d == null ? null : Math.max(0, d); };

/** A wait in milliseconds, held between nothing and a day. It never costs the message it came in. */
const wait = (x) => (typeof x === 'number' && Number.isFinite(x) ? Math.min(86_400_000, Math.max(0, Math.round(x))) : null);
const isObj = (x) => x !== null && typeof x === 'object' && !Array.isArray(x);
const int = (x, lo, hi) => (Number.isInteger(x) && x >= lo && x <= hi ? x : null);
const bool = (x) => x === true;
const tri = (x) => (x === true ? true : x === false ? false : null);
/** Clean text of at most `max` whole characters. */
function text(x, max) {
  if (typeof x !== 'string') return '';
  const s = sift(sift(sift(x.slice(0, 4000), lone).replace(UNSAFE, ''), straySelector), strayJoiner).replace(/(\p{M}{2})\p{M}+/gu, '$1');
  let out = '', n = 0;
  for (const g of chars(s)) {
    if (n >= max || out.length + g.length > max * 4) break;
    out += g; n++;
  }
  return out;
}
const addr = (x) => (typeof x === 'string' && ADDR.test(x) ? x : null);
const coin = (x) => (typeof x === 'string' && COIN.test(x) ? x : '');
const word = (x) => (typeof x === 'string' && WORD.test(x) ? x : '');
const oneOf = (x, list, d) => (list.includes(x) ? x : d);
const sideLS = (x) => (x === 'long' || x === 'short' ? x : null);
const sideAB = (x) => (x === 'A' || x === 'B' ? x : null);
const list = (x, max) => (Array.isArray(x) ? x.slice(0, max) : []);
/** The plainly named numbers (and, if asked, flags and short strings) of an object. Numbers are bounded like the rest. */
function plain(o, max, more) {
  const out = {};
  if (!isObj(o)) return out;
  for (const k of Object.keys(o).slice(0, max)) {
    if (!KEY.test(k)) continue;
    const v = o[k];
    if (typeof v === 'number') out[k] = rng(v, -USD, USD, 0);
    else if (more && typeof v === 'boolean') out[k] = v;
    else if (more === 'text' && typeof v === 'string') out[k] = text(v, 160);
  }
  return out;
}

const HOUSE_STATES = ['lit', 'dark', 'asleep', 'empty'];
const FAR_STATES = ['lit', 'dark', 'off'];
const REASONS = ['refresh', 'liquidated', 'closed', 'arrival', 'backstory'];
const MAX_HOUSES = 64, MAX_FAR = 4096;

function risk(r) {
  if (!isObj(r)) return null;
  const c = coin(r.coin), s = sideLS(r.side);
  if (!c || !s) return null;
  return { dist: distance(r.dist), coin: c, side: s, liqPx: price(r.liqPx), markPx: price(r.markPx), lev: rng(r.lev, 0, LEV, null), notional: usdPos(r.notional) };
}
function position(p) {
  if (!isObj(p)) return null;
  const c = coin(p.coin), s = sideLS(p.side);
  if (!c || !s) return null;
  return { coin: c, side: s, szi: rng(p.szi, -SIZE, SIZE, 0), notional: usdPos(p.notional), entryPx: price(p.entryPx, 0), liqPx: price(p.liqPx), lev: rng(p.lev, 0, LEV, null), uPnl: usd(p.uPnl) };
}
function liquidated(l) {
  if (!isObj(l)) return null;
  return { time: when(l.time, null), coin: coin(l.coin), side: sideLS(l.side), notional: usdPos(l.notional) };
}
/** One House. `id` is the plot: the caller says which one it must be. */
function house(d, id) {
  if (!isObj(d) || id == null) return null;
  const a = addr(d.addr);
  const positions = list(d.positions, 3).map(position).filter(Boolean);
  return {
    id,
    addr: a,
    name: text(d.name, 40).trim() || null,
    accountValue: usd(d.accountValue),
    notional: usdPos(d.notional),
    uPnl: usd(d.uPnl),
    risk: risk(d.risk),
    positions,
    nPositions: Math.max(positions.length, int(d.nPositions, 0, 100_000) || 0),
    hasStop: tri(d.hasStop),
    stopPx: price(d.stopPx),
    liqsYear: int(d.liqsYear, 0, 10_000_000),
    liqUsdYear: usdPos(d.liqUsdYear, null),
    lastLiq: when(d.lastLiq, null),
    liquidated: liquidated(d.liquidated),
    state: a ? oneOf(d.state, HOUSE_STATES, 'empty') : 'empty',
    since: when(d.since),
    // live relay with DEBUG=1: what this house shows was forced by a debug command
    synthetic: bool(d.synthetic),
  };
}
function far(d, idx) {
  if (!isObj(d) || idx == null) return null;
  const a = addr(d.addr);
  const out = { idx, addr: a, notional: usdPos(d.notional), dist: distance(d.dist), coin: coin(d.coin) || null, side: sideLS(d.side), state: a ? oneOf(d.state, FAR_STATES, 'off') : oneOf(d.state, ['dark', 'off'], 'off') };
  if (d.watched === true) out.watched = true;
  if (d.synthetic === true) out.synthetic = true;      // live relay with DEBUG=1: a debug command put this light out
  return out;
}
/** A number held in [lo, hi], or null for anything else. For the extras of `stats`, where one odd value must not cost the whole message. */
const soft = (x, lo, hi) => (typeof x === 'number' && x >= lo && x <= hi ? x : null);
/** stats.btc: the BTC price change in percent over 60 s and 2 s, each a number or null. */
function btc(b) {
  if (!isObj(b)) return null;
  return { r60: soft(b.r60, -100, 1000), r2: soft(b.r2, -100, 1000) };
}
/** stats.top: up to five [coin, share] pairs, shares 0 to 1. A bad pair is left out; a list that is not one is null. */
function top(x) {
  if (!Array.isArray(x)) return null;
  const out = [];
  for (const r of x.slice(0, 5)) { if (!Array.isArray(r)) continue; const c = coin(r[0]), v = soft(r[1], 0, 1); if (c && v != null) out.push([c, v]); }
  return out;
}
/** One house or far light of a list: a bad one (a number out of range) becomes an empty place, and the rest of the list stands. */
function item(fn, d, i) {
  try { return fn(d, i) || fn({}, i); } catch (e) { return fn({}, i); }
}
/** A relay room's session id (hello.session): letters, digits and dashes, or nothing. */
const SESSION = /^[A-Za-z0-9-]{8,64}$/;
const MODES = ['live', 'sim'];

/* ---- one validator per message type ------------------------------------ */
const V = {
  hello(m) {
    // the page only reads numbers and flags from the relay's config
    const cfg = plain(m.config, 64, true);
    cfg.backstoryYear = int(cfg.backstoryYear, 2000, 2200);
    cfg.flakeUsd = typeof cfg.flakeUsd === 'number' && cfg.flakeUsd > 0 ? cfg.flakeUsd : null;   // dollars: the relay sends tape from here up
    cfg.awakeMin = typeof cfg.awakeMin === 'number' && cfg.awakeMin >= 0 && cfg.awakeMin <= 100_000 ? cfg.awakeMin : null;   // minutes, a number or nothing
    // A mode the page does not know is never taken for the market: it is shown as simulated. So is a hello
    // with no session id: the page cannot tell such a relay from the next one, so nothing from it is
    // presented as live.
    const session = typeof m.session === 'string' && SESSION.test(m.session) ? m.session : null;
    const mode = session && m.mode === 'live' ? 'live' : 'sim';
    // which rooms the relay has (see PROTOCOL.md): the one this connection is in is always among them
    const modes = MODES.filter((x) => x === mode || (Array.isArray(m.modes) && m.modes.includes(x)));
    // the relay could not give this connection the room it asked for, and says why (the cap on starts of the live room)
    const refused = isObj(m.refused) && MODES.includes(m.refused.mode) ? { mode: m.refused.mode, reason: word(m.refused.reason), cap: oneOf(m.refused.cap, ['hour', 'gap'], null), retryMs: wait(m.refused.retryMs) || 0 } : null;
    return { t: 'hello', mode, modes, liveOff: word(m.liveOff) || null, refused, session, now: when(m.now), phase: word(m.phase) || 'seeding', config: cfg };
  },
  status(m) { return { t: 'status', phase: word(m.phase), detail: text(m.detail, 160) }; },
  village(m) {
    const houses = list(m.houses, MAX_HOUSES).map((d, i) => item(house, d, i));
    const fars = list(m.far, MAX_FAR).map((d, i) => item(far, d, i));
    return { t: 'village', now: when(m.now), seed: word(m.seed), houses, far: fars };
  },
  risk(m) {
    const houses = [], fars = [], active = [];
    // one row with a number out of range is dropped by itself
    for (const r of list(m.houses, MAX_HOUSES)) { if (!Array.isArray(r)) continue; const id = int(r[0], 0, MAX_HOUSES - 1); if (id == null) continue; try { houses.push([id, distance(r[1]), usd(r[2]), price(r[3])]); } catch (e) { /* this row only */ } }
    for (const r of list(m.far, MAX_FAR)) { if (!Array.isArray(r)) continue; const idx = int(r[0], 0, MAX_FAR - 1); if (idx == null) continue; try { fars.push([idx, distance(r[1])]); } catch (e) { /* this row only */ } }
    for (const x of list(m.active, MAX_FAR)) { const idx = int(x, 0, MAX_FAR - 1); if (idx != null) active.push(idx); }
    // closed profit of fills the relay did not forward, for the house's current wallet: [id, usd, synthetic]
    const carry = [];
    for (const r of list(m.carry, MAX_HOUSES)) { if (!Array.isArray(r)) continue; const id = int(r[0], 0, MAX_HOUSES - 1); if (id == null) continue; try { const c = usd(r[1], 0); if (c) carry.push([id, c, r[2] === 1]); } catch (e) { /* this row only */ } }
    return { t: 'risk', now: when(m.now), houses, far: fars, active, carry };
  },
  house(m) {
    const h = isObj(m.house) ? house(m.house, int(m.house.id, 0, MAX_HOUSES - 1)) : null;
    if (!h) return null;
    // synthetic on the message itself: a debug command moved this wallet in (live relay with DEBUG=1)
    return { t: 'house', reason: oneOf(m.reason, REASONS, 'refresh'), prev: addr(m.prev), house: h, synthetic: bool(m.synthetic) };
  },
  fill(m) {
    const id = int(m.id, 0, MAX_HOUSES - 1), side = sideAB(m.side);
    if (id == null || !side) return null;
    return { t: 'fill', id, addr: addr(m.addr), coin: coin(m.coin), side, dir: text(m.dir, 24), px: price(m.px, 0), sz: rng(m.sz, 0, SIZE, 0), notional: usdPos(m.notional), closedPnl: usd(m.closedPnl), carry: usd(m.carry), carrySynthetic: bool(m.carrySynthetic), time: when(m.time), n: count(m.n, 1e7, 1), liq: bool(m.liq), synthetic: bool(m.synthetic) };
  },
  liq(m) {
    const a = addr(m.addr), side = sideAB(m.side);
    if (!a || !side) return null;
    const out = { t: 'liq', addr: a, coin: coin(m.coin), side, dir: text(m.dir, 24), notional: usdPos(m.notional), px: price(m.px, 0), time: when(m.time), method: text(m.method, 24), tracked: bool(m.tracked), fatal: bool(m.fatal), synthetic: bool(m.synthetic) };
    const id = int(m.id, 0, MAX_HOUSES - 1), farIdx = int(m.farIdx, 0, MAX_FAR - 1);
    if (id != null) out.id = id;
    if (farIdx != null) out.farIdx = farIdx;
    return out;
  },
  tape(m) {
    const side = sideAB(m.side);
    if (!side) return null;
    return { t: 'tape', coin: coin(m.coin), side, notional: usdPos(m.notional), mega: bool(m.mega), addr: addr(m.addr), liq: bool(m.liq), synthetic: bool(m.synthetic) };
  },
  stop(m) {
    const id = int(m.id, 0, MAX_HOUSES - 1);
    return id == null ? null : { t: 'stop', id, hasStop: tri(m.hasStop), stopPx: price(m.stopPx) };
  },
  far(m) { return far(m, int(m.idx, 0, MAX_FAR - 1)) && Object.assign({ t: 'far' }, far(m, int(m.idx, 0, MAX_FAR - 1))); },
  stats(m) {
    return {
      t: 'stats', now: when(m.now), lit: count(m.lit, MAX_HOUSES), dark: count(m.dark, MAX_HOUSES), asleep: count(m.asleep, MAX_HOUSES), farLit: count(m.farLit, MAX_FAR), farDark: count(m.farDark, MAX_FAR),
      notional: usdPos(m.notional), liq24hUsd: usdPos(m.liq24hUsd), liq24hCount: count(m.liq24hCount, 1e9),
      // what the total covers: the last 24 hours, or only what the stream has shown since the relay started.
      // A word the page does not know is not guessed at: the label then names no window.
      liq24hSource: oneOf(m.liq24hSource, ['sql+live', 'live'], null), liq24hSince: when(m.liq24hSince, null),
      tradeRate: rng(m.tradeRate, 0, 1e6, null), buyRatio: rng(m.buyRatio, 0, 1, null), pool: plain(m.pool, 16),
      // the extras below are null when absent or odd, and never cost the message
      trades1s: int(m.trades1s, 0, 1e6), btc: btc(m.btc), top: top(m.top),
    };
  },
  sources(m) {
    const s = {};
    if (isObj(m.s)) for (const k of ['grpcTrades', 'grpcTpsl', 'grpcBbo', 'batchStates', 'sql', 'info']) { const v = m.s[k]; if (isObj(v)) s[k] = { n: count(v.n, 1e12), t: when(v.t), bytes: count(v.bytes, 1e15) }; }
    // SQL Explorer only: when the results in use were read, if they were not read in this session
    if (s.sql) { const c = when(m.s.sql.cachedAt, null); s.sql.cachedAt = c != null && c > 0 ? c : null; }
    return { t: 'sources', now: when(m.now), s, credits: { api: count(m.credits && m.credits.api, 1e12), sql: count(m.credits && m.credits.sql, 1e12) } };
  },
  /* An answer to a command. Plain values only, so a debug ack can still be printed. */
  ack(m) {
    const out = plain(m, 24, 'text');
    out.t = 'ack';
    out.cmd = text(m.cmd, 24).replace(/[^\w]/g, '');
    out.ok = bool(m.ok);
    out.reason = word(m.reason);
    out.mode = oneOf(m.mode, MODES, null);          // the answer to {cmd: "mode"}: the room this connection is in now
    out.retryMs = wait(m.retryMs);
    out.cap = oneOf(m.cap, ['hour', 'gap'], null);  // which rule refused a start of the live room
    out.addr = addr(m.addr);
    out.kind = oneOf(m.kind, ['house', 'far'], null);
    out.id = int(m.id, 0, MAX_HOUSES - 1);
    out.idx = int(m.idx, 0, MAX_FAR - 1);
    out.far = out.idx == null ? null : far(m.far, out.idx);
    out.notional = usdPos(m.notional, null);
    return out;
  },
  pong(m) { return { t: 'pong', now: when(m.now) }; },
};

/** A clean copy of a relay message, or null when it is not one. */
export function validate(m) {
  if (!isObj(m) || typeof m.t !== 'string' || !Object.prototype.hasOwnProperty.call(V, m.t)) return null;
  try { return V[m.t](m); } catch (e) { return null; }
}
