// Silent Night: the village engine.
//
// Pure logic, no network code. A backend (live.js or sim.js) feeds it
//   onFills  blocks of [user, fill] tuples from the trades stream
//   onMarks  prices from gRPC BBO, Info allMids
//   onTpsl   trigger order snapshot and diffs
// and answers fetchStates / seedCandidates / fetchBackstory / fetchLiqBaseline.
// The engine owns the pool, the houses, the far lights, risk, the house
// lifecycle and every message that goes over the WebSocket.

const isPerp = (c) => typeof c === 'string' && c.length > 0 && c[0] !== '@' && c[0] !== '#' && !c.includes('/')
// HIP-3 builder markets are dex-prefixed ("xyz:NVDA"). The pool is built from
// the native clearinghouse, so only native coins count for wallet discovery.
const isNative = (c) => isPerp(c) && !c.includes(':')
const lower = (a) => String(a || '').toLowerCase()
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const round = (x, d) => {
  const k = 10 ** d
  return Math.round(x * k) / k
}
const sig4 = (x) => (x == null ? null : Number(Number(x).toPrecision(4)))
const sig3 = (x) => (x == null ? null : Number(Number(x).toPrecision(3)))

// Whatever the upstream sent, a client only ever receives clean values: a
// number is a finite number or null, a side is one of two letters, and text is
// short and free of control and direction characters. The page validates
// again on its side (web/src/protocol.js); neither trusts the other.
const fin = (x) => {
  if (x == null || x === '') return null
  const n = Number(x)
  return Number.isFinite(n) ? n : null
}
// Other people's text (coin names, display names): no control, invisible or direction characters, no half
// of a surrogate pair, no pile of combining marks, and cut on whole characters (an emoji is never split).
// The joiner (U+200D) and the emoji selector (U+FE0F) stay only where they hold an emoji together.
const INVISIBLE = /[\u0000-\u001f\u007f-\u009f\u00ad\u061c\u115f\u1160\u17b4\u17b5\u180b-\u180f\u200b\u200c\u200e\u200f\u2028-\u202f\u205f-\u206f\u2800\u3164\ufe00-\ufe0e\ufeff\uffa0\ufff9-\ufffb]|\udb40[\udc00-\uddef]/g
const STRAY_SELECTOR = /(?<![\p{Extended_Pictographic}#*0-9])\ufe0f/gu
const STRAY_JOINER = /(?<![\p{Extended_Pictographic}\ufe0f\u{1f3fb}-\u{1f3ff}])\u200d|\u200d(?!\p{Extended_Pictographic})/gu
const LONE = /[\ud800-\udbff](?![\udc00-\udfff])|(?<![\ud800-\udbff])[\udc00-\udfff]/g
const graphemes = new Intl.Segmenter(undefined, { granularity: 'grapheme' })
export function cleanText(x, max = 40) {
  if (x == null) return null
  const s = String(x).slice(0, 4000).replace(LONE, '').replace(INVISIBLE, '').replace(STRAY_SELECTOR, '').replace(STRAY_JOINER, '').replace(/(\p{M}{2})\p{M}+/gu, '$1')
  let out = ''
  let n = 0
  for (const { segment } of graphemes.segment(s)) {
    if (n >= max || out.length + segment.length > max * 4) break
    out += segment
    n++
  }
  return out
}
const text = cleanText
const AB = (s) => (s === 'B' ? 'B' : 'A')
const ADDR = /^0x[0-9a-f]{40}$/
const SEED_SOURCES = new Set(['sql', 'cache', 'trades', 'sim'])
// The year the houses' backstory counts liquidations in: the current UTC year,
// or the previous one while it is still January (a year that is a few weeks
// old has no history worth showing).
export const backstoryYearFor = (d) => d.getUTCFullYear() - (d.getUTCMonth() === 0 ? 1 : 0)
// between two tries of the seed batch: 10 s, 23 s, 55 s, 128 s, 5 min
// Top-up after a thin seed: at most this many rounds of this many addresses per start (relay.js prices it).
export const TOP_UP_ROUNDS = 12
export const TOP_UP_BATCH = 100
export const waitText = (ms) => (ms < 1000 ? 'under a second' : `${Math.round(ms / 1000)} s`)
// The debug commands command() knows. rooms.js counts one of these, in a room where they are on, as a sign
// of life from its sender; check.js holds this list against command() itself.
export const DEBUG_COMMANDS = ['liquidate', 'bigBuy', 'bigSell', 'profitFill', 'lossFill', 'setRisk', 'sleep', 'arrive']
// The most a debug command may ask for: dollars, distance from liquidation (1 = 100%), seconds. A room
// is shared, and a figure that is no finite number would end up in what every page is sent.
export const DEBUG_MAX = { usd: 100_000_000, dist: 10, secs: 3600 }
// a positive finite number, cut to max; null for anything else
const debugNum = (v, max) => {
  const n = typeof v === 'number' || typeof v === 'string' ? Number(v) : NaN
  return Number.isFinite(n) && n > 0 ? Math.min(n, max) : null
}
export const seedBackoffMs = (i) => Math.min(300_000, Math.round(10_000 * 30 ** (i / 4)))

export function createVillage({ cfg, backend, broadcast, log, store = null, seedAttempts = 6, seedBackoff = seedBackoffMs }) {
  const now = () => Date.now()

  // ---- state --------------------------------------------------------------
  let phase = 'idle' // idle | seeding | discovering | ready
  let phaseDetail = ''
  let gen = 0 // bumped by stop(); late async results from an older run are dropped
  let startedAt = 0
  let seedSource = null // 'sql' | 'cache' | 'trades' | 'sim'
  let sqlCachedAt = null // when the wallet list in use was read from SQL Explorer (sent as sources.s.sql.cachedAt)
  const timers = new Set()

  const marks = new Map() // coin -> { px, t, src }
  const wallets = new Map() // addr -> latest snapshot, for houses, far lights and the reserve
  const where = new Map() // addr -> { kind: 'house' | 'far' | 'reserve', i }
  let houses = []
  let far = []
  let reserve = [] // verified addresses waiting for a slot, best first
  const candidates = new Map() // addr -> notional seen on the tape, not yet verified
  const banned = new Map() // addr -> timestamp until which it may not return
  const stops = new Map() // addr -> Map(oid -> trigger order), tracked wallets only
  let tpslCoins = new Set() // coins covered by the last TP/SL snapshot
  let stopsKnown = new Set() // wallets that were tracked when that snapshot arrived
  const backstory = new Map() // addr -> { name, liqsYear, liqUsdYear, lastLiq }
  const seen = new Map() // fill dedupe: the broad and liquidation streams overlap
  const farActive = new Set() // far lights that traded since the last risk tick
  const secs = [] // per-second trade buckets for tradeRate / trades1s / buyRatio / btc / top
  let liqBase = null // { asof, count, usd } from SQL Explorer
  let liveLiqs = [] // { t, usd, n } seen on the stream
  let topUps = 0
  let poolSkip = false
  let litFar = 0 // lit far lights, recounted on every stats tick
  let fillsDropped = 0
  let dbgSeq = 0

  function every(ms, fn) {
    const t = setInterval(() => {
      try {
        fn()
      } catch (e) {
        log(`tick error: ${e.stack || e.message}`)
      }
    }, ms)
    timers.add(t)
    return t
  }
  function setPhase(p, detail = '') {
    phase = p
    phaseDetail = detail
    broadcast({ t: 'status', phase: p, detail })
    log(`phase: ${p}${detail ? ` (${detail})` : ''}`)
  }

  // ---- marks --------------------------------------------------------------
  // Precedence: a fresh gRPC BBO mid always wins for its coin. Everything else
  // (allMids, last trade) simply takes the newest value. A price implied by a
  // clearinghouse snapshot only fills a gap.
  function setMark(coin, px, src, t) {
    if (!(px > 0)) return
    const m = marks.get(coin)
    if (!m) return void marks.set(coin, { px, t, src })
    if (m.src === 'bbo' && src !== 'bbo' && t - m.t < 5_000) return
    if (src === 'state' && t - m.t < 60_000) return
    m.px = px
    m.t = t
    m.src = src
  }
  function onMarks(pairs, src) {
    const t = now()
    for (const [coin, px] of pairs) setMark(coin, px, src, t)
  }

  // ---- wallets ------------------------------------------------------------
  // Turn one clearinghouseState into the compact record the engine keeps.
  // Returns null when the wallet has no open perp position.
  function parseState(addr, st, t) {
    const positions = []
    for (const ap of st?.assetPositions ?? []) {
      const p = ap?.position
      if (!p || typeof p.coin !== 'string' || !p.coin) continue
      const szi = Number(p.szi)
      if (!szi) continue
      const value = Math.abs(Number(p.positionValue)) || 0
      const liq = p.liquidationPx == null ? null : Number(p.liquidationPx)
      const snap = value / Math.abs(szi)
      positions.push({
        coin: p.coin,
        szi,
        entryPx: Number(p.entryPx) || 0,
        // null: not liquidatable at any price. A liquidation price more than 1,000 times the mark (a tiny
        // short under a mountain of collateral) counts as that too: no light should hang on it, and the
        // page drops a message whose distance is out of any sane range.
        liqPx: liq > 0 && Number.isFinite(liq) && !(snap > 0 && liq > snap * 1000) ? liq : null,
        lev: fin(p.leverage?.value),
        cross: p.leverage?.type !== 'isolated',
        ntl: value,
        snapPx: value / Math.abs(szi),
      })
      setMark(p.coin, value / Math.abs(szi), 'state', t)
    }
    if (!positions.length) return null
    positions.sort((a, b) => b.ntl - a.ntl)
    return {
      addr,
      positions,
      accountValue: Number(st.marginSummary?.accountValue) || 0,
      notional: positions.reduce((a, p) => a + p.ntl, 0),
      t,
    }
  }

  // Distance to liquidation = |mark - liquidationPx| / mark for the riskiest position.
  function computeRisk(w) {
    let best = null
    for (const p of w.positions) {
      if (p.liqPx == null) continue
      const m = marks.get(p.coin)?.px ?? p.snapPx
      if (!(m > 0)) continue
      const d = Math.min(999, Math.abs(m - p.liqPx) / m) // a fraction of the mark; capped, so a bad tick cannot send a number the page would refuse
      if (!best || d < best.dist) best = { dist: d, coin: p.coin, side: p.szi > 0 ? 'long' : 'short', liqPx: p.liqPx, markPx: m, lev: p.lev, notional: Math.abs(p.szi) * m }
    }
    return best
  }
  function livePnlAndNotional(w) {
    let pnl = 0
    let ntl = 0
    for (const p of w.positions) {
      const m = marks.get(p.coin)?.px ?? p.snapPx
      pnl += p.szi * (m - p.entryPx)
      ntl += Math.abs(p.szi) * m
    }
    return { pnl, ntl }
  }
  const isEligible = (w) => Boolean(w && w.notional >= cfg.minNotional && computeRisk(w) && !(banned.get(w.addr) > now()))
  const isDust = (w) => !w || w.notional < cfg.minNotional / 10

  // ---- houses -------------------------------------------------------------
  function newHouse(id) {
    return {
      id, addr: null, state: 'empty', since: now(), w: null, risk: null, uPnl: 0, notional: 0,
      hasStop: null, stopPx: null, sentDist: undefined, sentPnl: NaN, sig: '', sentRisk: '',
      lastLiqT: 0, liqWinT: 0, liqWin: 0, liqBaseNtl: 0, liqLast: null,
      fillFirst: 0, fillLast: 0, urgent: false, refreshedAt: 0, fillSec: 0, fillSecN: 0, forced: null, test: false,
      carry: 0, carrySyn: false, // closedPnl of fills not forwarded (over fillMaxPerSec, or a house no longer lit); it belongs to this wallet
    }
  }
  function occupyHouse(h, w, t) {
    Object.assign(h, newHouse(h.id), { addr: w.addr, w, state: 'lit', since: t, refreshedAt: w.t })
    wallets.set(w.addr, w)
    where.set(w.addr, { kind: 'house', i: h.id })
    recalcHouse(h)
    Object.assign(h, deriveStop(h))
    h.sig = sigOf(h)
    h.sentRisk = riskKey(h)
  }
  function recalcHouse(h) {
    h.risk = computeRisk(h.w)
    const l = livePnlAndNotional(h.w)
    h.uPnl = l.pnl
    h.notional = l.ntl
  }
  const distOf = (h) => {
    if (h.forced) {
      if (h.forced.until > now()) return h.forced.dist
      h.forced = null
    }
    return h.risk ? h.risk.dist : null
  }
  const pubPos = (p) => {
    const m = marks.get(p.coin)?.px ?? p.snapPx
    return {
      coin: text(p.coin, 24), side: p.szi > 0 ? 'long' : 'short', szi: fin(p.szi), notional: Math.round(Math.abs(p.szi) * m) || 0,
      entryPx: fin(p.entryPx), liqPx: fin(p.liqPx), lev: fin(p.lev), uPnl: Math.round(p.szi * (m - p.entryPx)) || 0,
    }
  }
  // Which position is the riskiest, as the client knows it. When this changes
  // the client is sent the house again (see riskTick).
  const riskKey = (h) => (h.risk ? `${h.risk.coin}|${h.risk.side}|${sig4(h.risk.liqPx)}|${h.risk.lev}` : '')
  function pubHouse(h) {
    const b = backstory.get(h.addr)
    const d = distOf(h)
    // Only a lit house has current numbers. Once it is dark or asleep, what the
    // account was worth and what it held is history, and is not sent as if it
    // were still true: `notional` and `risk` stay as the last known values (the
    // scene keeps the house its size), the rest is zeroed.
    const lit = h.state === 'lit' && h.w
    return {
      id: h.id,
      addr: h.addr,
      name: text(b?.name, 40) || null,
      accountValue: lit ? Math.round(h.w.accountValue) || 0 : 0,
      notional: Math.round(h.notional) || 0,
      uPnl: lit ? Math.round(h.uPnl) || 0 : 0,
      risk: h.risk
        ? { dist: d == null ? null : fin(round(d, 4)), coin: text(h.risk.coin, 24), side: h.risk.side === 'short' ? 'short' : 'long', liqPx: fin(h.risk.liqPx), markPx: fin(h.risk.markPx), lev: fin(h.risk.lev), notional: Math.round(h.risk.notional) || 0 }
        : null,
      positions: lit ? h.w.positions.slice(0, 3).map(pubPos) : [],
      nPositions: lit ? h.w.positions.length : 0,
      hasStop: h.hasStop === true ? true : h.hasStop === false ? false : null,
      stopPx: fin(h.stopPx),
      liqsYear: fin(b?.liqsYear),
      liqUsdYear: fin(b?.liqUsdYear),
      lastLiq: fin(b?.lastLiq),
      // what put the light out, for a dark house: the liquidation fills of the last minute before it went dark
      liquidated: h.state === 'dark' && h.liqLast ? { time: fin(h.liqLast.time), coin: text(h.liqLast.coin, 24), side: h.liqLast.side, notional: Math.round(h.liqWin) || 0 } : null,
      state: h.state,
      since: h.since,
      // live mode only: what this house shows right now was forced by a debug command, it is not the wallet's real state
      ...(cfg.mode === 'live' && (h.test || h.forced) ? { synthetic: true } : {}),
    }
  }
  // Signature of everything in a House that the 1 Hz `risk` message does not
  // carry. A `house` message is sent only when this changes, so a refresh that
  // found nothing new stays silent.
  function sigOf(h) {
    const b = backstory.get(h.addr)
    const pos = h.w ? h.w.positions.slice(0, 3).map((p) => `${p.coin}:${sig4(p.szi)}:${sig4(p.liqPx)}:${p.lev}`).join(',') : ''
    return [h.addr, h.state, h.w ? sig3(h.w.accountValue) : 0, h.w?.positions.length ?? 0, pos, h.risk?.coin, h.risk?.side, sig4(h.risk?.liqPx), h.hasStop, h.stopPx, b?.name, b?.liqsYear, h.forced ? 1 : 0, h.test ? 1 : 0].join('|')
  }
  function sendHouse(h, reason, extra) {
    h.sig = sigOf(h)
    h.sentRisk = riskKey(h)
    const d = distOf(h)
    h.sentDist = d == null ? null : round(d, 4)
    h.sentPnl = h.uPnl
    h.sentForced = Boolean(h.forced)
    broadcast({ t: 'house', reason, ...extra, house: pubHouse(h) })
  }
  function setHouseState(h, state, t, reason) {
    h.state = state
    h.since = t
    h.forced = null
    h.urgent = false
    h.fillFirst = h.fillLast = 0
    sendHouse(h, reason)
  }

  // A protective stop is a trigger order on the house's riskiest position, on
  // the closing side, of a Stop type. null means "unknown": the coin is not in
  // the TP/SL subscription, or the wallet joined after the last snapshot.
  function deriveStop(h) {
    const r = h.risk
    if (!r || !tpslCoins.has(r.coin) || !stopsKnown.has(h.addr)) return { hasStop: null, stopPx: null }
    const closing = r.side === 'long' ? 'A' : 'B'
    let best = null
    const mine = stops.get(h.addr)
    if (mine)
      for (const o of mine.values()) {
        if (o.coin !== r.coin || o.side !== closing || !/stop/i.test(o.type)) continue
        // A stop only protects if it triggers before the liquidation price:
        // it has to sit between the mark and the liquidation price.
        if (!(o.px > Math.min(r.markPx, r.liqPx) && o.px < Math.max(r.markPx, r.liqPx))) continue
        if (best == null || Math.abs(o.px - r.markPx) < Math.abs(best - r.markPx)) best = o.px
      }
    return { hasStop: best != null, stopPx: best }
  }
  function updateStop(h) {
    if (h.state !== 'lit') return
    const s = deriveStop(h)
    if (s.hasStop === h.hasStop && s.stopPx === h.stopPx) return
    h.hasStop = s.hasStop
    h.stopPx = s.stopPx
    h.sig = sigOf(h)
    broadcast({ t: 'stop', id: h.id, hasStop: s.hasStop, stopPx: s.stopPx })
  }

  // ---- far lights ---------------------------------------------------------
  function occupyFar(f, w, t, watched = false) {
    f.watched = watched // a slot that changes owner loses the flag
    f.test = false
    f.addr = w.addr
    f.w = w
    f.state = 'lit'
    f.since = t
    f.risk = computeRisk(w)
    f.sentDist = f.risk ? round(f.risk.dist, 3) : null
    wallets.set(w.addr, w)
    where.set(w.addr, { kind: 'far', i: f.idx })
  }
  const pubFar = (f) => {
    const o = {
      idx: f.idx, addr: f.addr, notional: f.w ? Math.round(f.w.notional) : 0, dist: f.sentDist ?? null,
      coin: f.risk?.coin ?? null, side: f.risk?.side ?? null, state: f.state,
    }
    if (f.watched) o.watched = true // a visitor asked for this wallet (`watch`)
    if (f.test && cfg.mode === 'live') o.synthetic = true // live mode only: a debug command put this light out, the market did not
    return o
  }
  const sendFar = (f) => broadcast({ t: 'far', ...pubFar(f) })

  function evict(addr, t, ban = true) {
    wallets.delete(addr)
    where.delete(addr)
    stops.delete(addr)
    stopsKnown.delete(addr)
    if (ban) banned.set(addr, t + cfg.banMs)
  }
  function addReserve(w) {
    wallets.set(w.addr, w)
    where.set(w.addr, { kind: 'reserve', i: -1 })
    reserve.push(w.addr)
  }
  function takeReserve() {
    while (reserve.length) {
      const a = reserve.shift()
      const w = wallets.get(a)
      if (w && where.get(a)?.kind === 'reserve' && isEligible(w)) return w
      if (where.get(a)?.kind === 'reserve') evict(a, now(), false)
    }
    return null
  }
  // Put the next reserve wallet into a far slot, or switch the slot off.
  function fillFarSlot(f, t) {
    const w = takeReserve()
    if (w) occupyFar(f, w, t)
    else Object.assign(f, { addr: null, w: null, risk: null, state: 'off', since: t, sentDist: null, watched: false })
    sendFar(f)
  }
  // Use the reserve to relight switched-off slots and grow up to FAR_MAX.
  function settleFar(t) {
    for (const f of far) if (f.state === 'off' && reserve.length) fillFarSlot(f, t)
    while (far.length < cfg.farMax && reserve.length) {
      const w = takeReserve()
      if (!w) break
      const f = { idx: far.length }
      far.push(f)
      occupyFar(f, w, t)
      sendFar(f)
    }
  }

  // ---- building the village ----------------------------------------------
  function build(states) {
    const t = now()
    const all = []
    for (const [addr, st] of states) {
      const w = parseState(lower(addr), st, t)
      if (w) all.push(w)
    }
    const eligible = all.filter(isEligible).sort((a, b) => b.notional - a.notional)
    houses = []
    for (let i = 0; i < cfg.houses; i++) {
      const h = newHouse(i)
      if (eligible[i]) occupyHouse(h, eligible[i], t)
      houses.push(h)
    }
    far = []
    for (const w of eligible.slice(cfg.houses, cfg.houses + cfg.farMax)) {
      const f = { idx: far.length }
      far.push(f)
      occupyFar(f, w, t)
    }
    reserve = []
    for (const w of eligible.slice(cfg.houses + cfg.farMax)) addReserve(w)
    for (const a of states.keys()) candidates.delete(lower(a))
    log(`village built from ${states.size} candidates (${seedSource}): ${all.length} with open positions, ${eligible.length} eligible -> ${houses.filter((h) => h.addr).length} houses, ${far.length} far lights, ${reserve.length} reserve`)
  }

  // The pool a cold start verified, kept across the idle stop. Verifying the
  // whole seed list is the dearest single thing the relay does (SEED_LIMIT x
  // CREDITS_PER_STATE), so a client that comes back within POOL_REUSE_MS gets
  // the same wallets back: one batch call for the houses and far lights the
  // village had, and the old reserve goes back in line as unverified candidates.
  //
  // With a store (server/cache/pool.json) the pool also survives a relay
  // restart: it is written when seeding completes and again on every stop.
  let pool = null // { verifiedAt, addrs, reserve: [[addr, notional]], seedSource }
  let poolVerifiedAt = 0
  let poolLoaded = false
  function snapshotPool() {
    const addrs = [...houses.filter((h) => h.addr && h.state === 'lit').map((h) => h.addr), ...far.filter((f) => f.addr && f.state === 'lit').map((f) => f.addr)]
    return { v: 1, verifiedAt: poolVerifiedAt, savedAt: now(), addrs, reserve: reserve.map((a) => [a, Math.round(wallets.get(a)?.notional ?? 0)]), seedSource, sqlAt: sqlCachedAt }
  }
  // Read the stored pool once per process. Everything in the file is checked:
  // it is a cache, and a damaged or edited one must not get far.
  function loadPool() {
    if (poolLoaded || !store) return
    poolLoaded = true
    const f = store.load()
    if (!f || f.v !== 1 || !Number.isFinite(f.verifiedAt) || f.verifiedAt > now() + 60_000 || !Array.isArray(f.addrs)) return
    const addrs = [...new Set(f.addrs.filter((a) => typeof a === 'string' && ADDR.test(a)))].slice(0, cfg.houses + cfg.farMax + cfg.watchMax)
    const res = (Array.isArray(f.reserve) ? f.reserve : []).filter((x) => Array.isArray(x) && typeof x[0] === 'string' && ADDR.test(x[0])).slice(0, 2_000).map((x) => [x[0], Number(x[1]) > 0 ? Number(x[1]) : 0])
    const sqlAt = Number.isFinite(f.sqlAt) && f.sqlAt > 0 && f.sqlAt <= f.verifiedAt + 60_000 ? f.sqlAt : null
    pool = { verifiedAt: f.verifiedAt, addrs, reserve: res, seedSource: SEED_SOURCES.has(f.seedSource) ? f.seedSource : null, sqlAt, fromDisk: true }
  }

  // Two more hooks, used by the simulator only (the live adapters never call them): its director needs to
  // know which wallets are houses, and asks for a house it has just changed to be read again at once.
  // The second is refused for any other backend: a hint must never become a metered call.
  const hinted = new Set()
  function villageNow() {
    return phase === 'ready' ? houses.map((h) => ({ id: h.id, addr: h.addr, state: h.state })) : null
  }
  function onHint(addrs) {
    if (backend.mode !== 'sim' || phase !== 'ready') return
    for (const a of addrs) hinted.add(a)
    flushHints()
  }
  function flushHints() {
    if (!hinted.size || phase !== 'ready' || houseBusy) return
    const list = [...hinted].filter((a) => where.get(a)?.kind === 'house' && houses[where.get(a).i].state === 'lit')
    hinted.clear()
    if (list.length) refreshHouses(list)
  }
  const handlers = { onFills, onMarks, onTpsl, onTpslOff, onGap, village: villageNow, onHint }

  async function start() {
    if (phase !== 'idle') return
    const g = ++gen
    startedAt = now()
    if (!pool && !poolSkip) loadPool()
    const reuse = Boolean(pool && now() - pool.verifiedAt < cfg.poolReuseMs && pool.addrs.length >= cfg.houses)
    setPhase('seeding', reuse ? 'waking the village: refreshing the wallets it already knows' : 'finding the most active perp wallets of the last 24 hours')
    backend.start(handlers)
    every(1000, sourcesTick)
    loadLiqBaseline()
    every(cfg.liqBaselineMs, loadLiqBaseline)

    let seed = null
    if (reuse) {
      // the list came from SQL Explorer when the pool was first built: no later than the pool was verified
      seed = { users: pool.addrs, source: pool.seedSource, t: pool.sqlAt ?? pool.verifiedAt }
      for (const [a, ntl] of pool.reserve) candidates.set(a, ntl)
      log(`resume: reusing the pool verified ${Math.round((now() - pool.verifiedAt) / 1000)} s ago${pool.fromDisk ? ' (kept on disk across a relay restart)' : ''}: refreshing ${pool.addrs.length} wallets (a cold start verifies ${cfg.seedLimit})`)
    } else {
      try {
        seed = await backend.seedCandidates()
      } catch (e) {
        log(`seed query failed: ${e.message}`)
      }
    }
    if (g !== gen) return
    let users = seed?.users ?? []
    seedSource = seed?.source ?? null
    // When the list was read from SQL Explorer: just now, or earlier (the relay's 30 minute cache, or the
    // pool kept from the last start). The page shows it when no query has run in this session.
    sqlCachedAt = seedSource === 'sql' || seedSource === 'cache' ? (seed?.t > 0 ? seed.t : now()) : null
    if (users.length < cfg.houses) {
      // Fallback: no SQL Explorer. Watch the live trades stream for a while and
      // treat every wallet that prints a perp fill as a candidate.
      setPhase('discovering', 'SQL seed unavailable: collecting wallets from the live trades stream')
      const t0 = now()
      while (g === gen) {
        await sleep(1000)
        const el = now() - t0
        if (el >= cfg.discoverWarmupMs && candidates.size >= cfg.houses * 3) break
        if (el >= cfg.discoverWarmupMs * 6 && candidates.size >= cfg.houses) break
        // a trades stream that shows nobody for this long is not coming: do not wait for ever
        if (el >= cfg.discoverWarmupMs * 30) throw Object.assign(new Error('no wallets seen on the live trades stream'), { code: 'unreachable' })
      }
      if (g !== gen) return
      users = topCandidates(cfg.seedLimit)
      seedSource = 'trades'
      sqlCachedAt = null
      log(`discovered ${users.length} candidate wallets from live trades`)
    }

    // The seed batch is the dearest call there is, and a call that fails may
    // still be billed. So it is tried a fixed number of times with a growing
    // pause, and then start() gives up: the relay stops everything and tells
    // the clients, and only a new connection starts another round.
    let states = null
    for (let i = 0; g === gen && !states; i++) {
      try {
        states = await backend.fetchStates(users)
      } catch (e) {
        if (g !== gen) return
        if (i + 1 >= seedAttempts) throw Object.assign(new Error(`the seed batch failed ${seedAttempts} times, last: ${e.message}`), { code: 'unreachable' })
        const wait = seedBackoff(i)
        log(`seed batch failed (attempt ${i + 1} of ${seedAttempts}): ${e.message}; next try in ${waitText(wait)}`)
        phaseDetail = `Quicknode did not answer, trying again in ${waitText(wait)}`
        broadcast({ t: 'status', phase, detail: phaseDetail })
        // the pauses add up to minutes: nothing is streamed or polled while waiting
        backend.stop()
        await sleep(wait)
        if (g !== gen) return
        backend.start(handlers)
      }
    }
    if (g !== gen) return
    build(states)
    if (reuse && !houses.some((h) => h.state === 'lit')) {
      // None of the kept wallets holds a position any more (or the pool file was edited): a village with
      // no house is no village. Forget the pool and build from the seed query, once.
      log('resume: none of the kept wallets has an open position: starting again from the seed query')
      stop()
      pool = null
      poolSkip = true // the file on disk is the same list: do not read it back
      return start()
    }
    // Built or resumed: every wallet of the pool has just been fetched, so it is verified as of now.
    poolVerifiedAt = now()
    phase = 'ready'
    phaseDetail = ''
    log('phase: ready')
    broadcast(villageMsg())
    broadcast(statsMsg())
    store?.save(snapshotPool())

    every(cfg.riskMs, riskTick)
    every(cfg.houseRefreshMs, () => refreshHouses())
    every(cfg.farRefreshMs, refreshFar)
    every(500, fillRefreshTick)
    every(cfg.statsMs, () => broadcast(statsMsg()))
    every(30_000, topUp)
    retarget()
    kickBackstory()
  }

  function stop() {
    // remember who was in the village, so a client that returns soon does not pay for the whole seed list again
    // The pool's age counts from here: while the village ran it kept its wallets fresh (the houses every
    // HOUSE_REFRESH_MS, the far lights every FAR_REFRESH_MS), so a visitor who returns less than
    // POOL_REUSE_MS after the stop gets a resume, not a cold start. That includes waking from the rest.
    if (phase === 'ready' && poolVerifiedAt) {
      poolVerifiedAt = now()
      pool = snapshotPool()
      store?.save(pool)
    }
    gen++
    for (const t of timers) clearInterval(t)
    timers.clear()
    backend.stop()
    marks.clear(); wallets.clear(); where.clear(); candidates.clear(); stops.clear(); seen.clear(); farActive.clear(); banned.clear(); hinted.clear()
    litFar = 0
    houses = []; far = []; reserve = []; secs.length = 0; liveLiqs = []; liqBase = null
    tpslCoins = new Set(); stopsKnown = new Set(); snapOpen = false; snapSettleAt = 0
    topUps = 0
    houseBusy = false; farBusy = false; backstoryBusy = false
    phase = 'idle'
    phaseDetail = ''
  }

  function topCandidates(n) {
    const t = now()
    return [...candidates].filter(([a]) => !where.has(a) && !(banned.get(a) > t)).sort((a, b) => b[1] - a[1]).slice(0, n).map((x) => x[0])
  }

  // ---- refreshing (the metered part) --------------------------------------
  let houseBusy = false
  // One hl_batchClearinghouseStates call for all lit houses (or for `only`).
  async function refreshHouses(only) {
    if (phase !== 'ready' || houseBusy) return
    const g = gen
    const list = only ?? houses.filter((h) => h.state === 'lit').map((h) => h.addr)
    if (!list.length) return
    houseBusy = true
    const reqStart = now()
    try {
      const states = await backend.fetchStates(list)
      if (g !== gen) return
      const t = now()
      for (const addr of list) {
        const loc = where.get(addr)
        if (!loc || loc.kind !== 'house' || !states.has(addr)) continue // replaced meanwhile, or a failed wallet
        houseUpdated(houses[loc.i], parseState(addr, states.get(addr), t), t, reqStart)
      }
      retarget()
    } catch (e) {
      log(`house refresh failed: ${e.message}`)
    } finally {
      if (g === gen) houseBusy = false
    }
  }
  function houseUpdated(h, w, t, reqStart) {
    h.refreshedAt = t
    if (h.fillLast && h.fillLast <= reqStart) {
      h.fillFirst = h.fillLast = 0
      h.urgent = false
    }
    if (h.state !== 'lit') return
    if (isDust(w)) {
      // Nothing left. Liquidation fills in the last 90 s mean the wallet was
      // wiped out; otherwise the trader closed up and went to bed.
      return setHouseState(h, t - h.lastLiqT < 90_000 ? 'dark' : 'asleep', t, t - h.lastLiqT < 90_000 ? 'liquidated' : 'closed')
    }
    h.w = w
    wallets.set(w.addr, w)
    recalcHouse(h)
    Object.assign(h, deriveStop(h))
    if (sigOf(h) !== h.sig) sendHouse(h, 'refresh')
  }

  // Fill-triggered refresh: debounced per house, with a cooldown, under two
  // hard caps counted in addresses per rolling 60 seconds, so a house that
  // trades non-stop cannot run up the bill:
  //   FILL_REFRESH_PER_MIN          for any refresh
  //   FILL_REFRESH_URGENT_PER_MIN   on top, for urgent ones only (a partial
  //                                 liquidation, a wallet that just moved in)
  // Nothing bypasses them. An urgent house that finds both spent waits for a
  // free slot or for the regular HOUSE_REFRESH_MS poll, whichever is first.
  // The windows are not reset by the idle stop.
  const spent = { any: [], urgent: [] }
  function spend(kind, cap, t) {
    const a = spent[kind]
    while (a.length && t - a[0] >= 60_000) a.shift()
    if (a.length >= cap) return false
    a.push(t)
    return true
  }
  function fillRefreshTick() {
    if (phase !== 'ready' || houseBusy) return
    flushHints()
    if (houseBusy) return
    const t = now()
    const due = []
    for (const h of houses) {
      if (h.state !== 'lit' || !h.fillLast) continue
      if (h.urgent) due.push(h)
      else if (t - h.refreshedAt >= cfg.fillRefreshCooldownMs && (t - h.fillLast >= cfg.fillRefreshDebounceMs || t - h.fillFirst >= cfg.fillRefreshDebounceMs * 3)) due.push(h)
    }
    if (!due.length) return
    due.sort((a, b) => Number(b.urgent) - Number(a.urgent) || a.fillFirst - b.fillFirst)
    const take = []
    for (const h of due) if ((h.urgent && spend('urgent', cfg.fillRefreshUrgentPerMin, t)) || spend('any', cfg.fillRefreshPerMin, t)) take.push(h.addr)
    if (take.length) refreshHouses(take)
  }

  let farBusy = false
  // One batch call for every lit far light plus a few unverified candidates.
  async function refreshFar(extraMax = cfg.reserveRefresh, includeFar = true) {
    if (phase !== 'ready' || farBusy) return
    const g = gen
    const lit = includeFar ? far.filter((f) => f.state === 'lit' && f.addr).map((f) => f.addr) : []
    const extra = topCandidates(extraMax)
    const list = [...lit, ...extra]
    if (!list.length) return
    farBusy = true
    try {
      const states = await backend.fetchStates(list)
      if (g !== gen) return
      const t = now()
      for (const addr of lit) {
        const loc = where.get(addr)
        if (!loc || loc.kind !== 'far' || !states.has(addr)) continue
        const f = far[loc.i]
        if (f.state !== 'lit') continue
        const w = parseState(addr, states.get(addr), t)
        if (isDust(w) || !computeRisk(w)) {
          evict(addr, t, false)
          fillFarSlot(f, t)
        } else {
          f.w = w
          wallets.set(addr, w)
        }
      }
      for (const addr of extra) {
        candidates.delete(addr)
        if (where.has(addr) || !states.has(addr)) continue
        const w = parseState(addr, states.get(addr), t)
        if (isEligible(w)) addReserve(w)
      }
      reserve.sort((a, b) => (wallets.get(b)?.notional ?? 0) - (wallets.get(a)?.notional ?? 0))
      settleFar(t)
    } catch (e) {
      log(`far refresh failed: ${e.message}`)
    } finally {
      if (g === gen) farBusy = false
    }
  }
  // After a thin seed (for example the trades-discovery fallback) verify more
  // candidates until the hillside is full. Bounded: at most TOP_UP_ROUNDS
  // rounds of TOP_UP_BATCH addresses per start.
  function topUp() {
    if (phase !== 'ready' || topUps >= TOP_UP_ROUNDS) return
    const missing = cfg.farMax - far.filter((f) => f.state === 'lit').length - reserve.length
    if (missing <= 0 || candidates.size < 25) return
    topUps++
    refreshFar(TOP_UP_BATCH, false)
  }

  // Point the two coin-scoped streams at the coins that matter: the riskiest
  // position of each house. The backend decides when a resubscribe is worth it.
  function retarget() {
    const count = new Map()
    for (const h of houses) if (h.state === 'lit' && h.risk) count.set(h.risk.coin, (count.get(h.risk.coin) || 0) + 1)
    // [[coin, lit houses at risk on it], ...] best first
    const ranked = [...count].sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : 1))
    backend.setBboCoins(ranked.slice(0, cfg.bboMaxCoins).map((x) => x[0]))
    backend.setTpslCoins(ranked)
  }

  // ---- the 1 Hz risk tick -------------------------------------------------
  function riskTick() {
    if (phase !== 'ready') return
    const t = now()
    if (snapSettleAt && t >= snapSettleAt) settleSnapshot()
    const outH = []
    const outF = []
    for (const h of houses) {
      if (h.state !== 'lit' || !h.w) continue
      recalcHouse(h)
      if (h.forced && h.forced.until <= t) h.forced = null
      if (riskKey(h) !== h.sentRisk || Boolean(h.forced) !== Boolean(h.sentForced)) {
        // Another position has become the riskiest. A risk row carries only the
        // distance and the mark, so the client is sent the house again and
        // learns the new coin, side, leverage and liquidation price with it.
        // The same when a distance forced by a debug command begins or ends:
        // only a house message says `synthetic`.
        Object.assign(h, deriveStop(h))
        sendHouse(h, 'refresh')
        continue
      }
      const d = distOf(h)
      const dR = d == null ? null : round(d, 4)
      // send on any change of the 4-decimal distance, or a visible PnL move
      if (dR !== h.sentDist || Math.abs(h.uPnl - h.sentPnl) > Math.max(25, Math.abs(h.sentPnl) * 0.001) || Number.isNaN(h.sentPnl)) {
        outH.push([h.id, dR, Math.round(h.uPnl), h.risk ? h.risk.markPx : null])
        h.sentDist = dR
        h.sentPnl = h.uPnl
      }
    }
    for (const f of far) {
      if (f.state !== 'lit' || !f.w) continue
      f.risk = computeRisk(f.w)
      const dR = f.risk ? round(f.risk.dist, 3) : null
      if (dR !== f.sentDist) {
        outF.push([f.idx, dR])
        f.sentDist = dR
      }
    }
    // a carry that no fill took along within this tick: [id, usd] or [id, usd, 1] when part of it was forced
    let outC = null
    for (const h of houses) {
      const c = round(h.carry, 2)
      if (c && h.addr) (outC ??= []).push(h.carrySyn ? [h.id, c, 1] : [h.id, c])
      h.carry = 0
      h.carrySyn = false
    }
    if (outH.length || outF.length || farActive.size || outC) broadcast({ t: 'risk', now: t, houses: outH, far: outF, active: [...farActive], ...(outC ? { carry: outC } : {}) })
    farActive.clear()
    lifecycleTick(t)
  }

  // ---- lifecycle ----------------------------------------------------------
  function lifecycleTick(t) {
    for (const h of houses) {
      if (h.state === 'dark' && t - h.since >= cfg.darkMs) replaceHouse(h, t)
      else if (h.state === 'asleep' && t - h.since >= cfg.asleepMs) replaceHouse(h, t)
      else if (h.state === 'empty') replaceHouse(h, t)
    }
    for (const f of far) {
      if (f.state === 'dark' && t - f.since >= cfg.farDarkMs) {
        if (f.addr) evict(f.addr, t)
        fillFarSlot(f, t)
      }
    }
  }
  // The next best pool wallet moves in: the largest lit far light, else the
  // reserve. The slot id never changes, so the front end can animate one house.
  function replaceHouse(h, t, forced = false) {
    let pick = null
    for (const f of far) if (f.state === 'lit' && f.w && isEligible(f.w) && (!pick || f.w.notional > pick.w.notional)) pick = f
    const w = pick ? pick.w : takeReserve()
    if (!w) return false // nobody to move in yet; tried again on the next tick
    const prev = h.addr
    if (prev) evict(prev, t)
    occupyHouse(h, w, t)
    if (pick) stopsKnown.add(w.addr) // it was tracked as a far light, its stops are known
    Object.assign(h, deriveStop(h))
    // `arrive` on a live relay: the wallet is real, but it did not move in on its own
    sendHouse(h, 'arrival', forced && cfg.mode === 'live' ? { prev, synthetic: true } : { prev })
    if (pick) fillFarSlot(pick, t)
    // far lights are refreshed every few minutes: fetch a fresh snapshot now
    h.urgent = true
    h.fillFirst = h.fillLast = t
    retarget()
    kickBackstory()
    return true
  }

  // ---- fills --------------------------------------------------------------
  // Called once per block with every fill in it. Kept synchronous and cheap:
  // the stream must be drained fast or the server drops a slow client.
  function onFills(events) {
    if (!events || !events.length) return
    const t = now()
    const s = Math.floor(t / 1000)
    let sec = secs[secs.length - 1]
    if (!sec || sec.s !== s) {
      // btc: the last BTC trade price in this second; vol: dollar volume by coin
      sec = { s, trades: 0, buy: 0, sell: 0, btc: null, vol: new Map() }
      secs.push(sec)
      while (secs.length > 68) secs.shift() // 60 s for r60 and top, and 5 s of slack for the oldest BTC price

    }
    // Unknown wallets become candidates when they print a large fill. While the
    // village is still being discovered, or the hillside is not full yet, every
    // perp fill counts and candidates are ranked by what they traded.
    const discoverMin = phase !== 'ready' ? 0 : litFar + reserve.length < cfg.farMax ? 2_000 : cfg.discoverMinUsd
    let liqG = null
    let tapeG = null
    let fillG = null
    for (let i = 0; i < events.length; i++) {
      const ev = events[i]
      const f = ev && ev[1]
      if (!f || !isPerp(f.coin)) continue
      const user = lower(ev[0])
      if (!ADDR.test(user)) continue // not an address: nothing downstream (tape, fill, liq, candidates) may carry it
      const key = `${f.tid}:${user}`
      if (seen.has(key)) continue
      seen.set(key, 1)
      const px = Number(f.px)
      const sz = Number(f.sz)
      const ntl = px * sz
      if (!(ntl > 0)) continue
      if (cfg.tradeMarks) setMark(f.coin, px, 'trade', t)

      if (f.crossed) {
        // Taker side only, so each trade is counted once. One aggressive order
        // sweeps several price levels: group by order id to get the real print.
        // A fill made up by a debug command is no trade: it is kept out of the trade rate and the buy share.
        if (!f.synthetic) {
          sec.trades++
          if (f.side === 'B') sec.buy += ntl
          else sec.sell += ntl
          if (f.coin === 'BTC') sec.btc = px
          sec.vol.set(f.coin, (sec.vol.get(f.coin) || 0) + ntl)
        }
        const k = `${user}:${f.oid}`
        let g = (tapeG ??= new Map()).get(k)
        if (!g) tapeG.set(k, (g = { user, coin: f.coin, side: f.side, ntl: 0, sz: 0, time: f.time, liq: false, syn: false }))
        g.ntl += ntl
        g.sz += sz
        if (f.liquidation) g.liq = true
        if (f.synthetic) g.syn = true
      }

      if (f.liquidation) {
        // Both counterparties carry the liquidation object. Keep the side that
        // belongs to the wallet being liquidated.
        const lu = lower(f.liquidation.liquidatedUser)
        if (user === lu) {
          const k = `${lu}:${f.coin}`
          let g = (liqG ??= new Map()).get(k)
          if (!g) liqG.set(k, (g = { addr: lu, coin: f.coin, side: f.side, dir: f.dir, ntl: 0, sz: 0, n: 0, time: f.time, method: f.liquidation.method ?? null, syn: false }))
          g.ntl += ntl
          g.sz += sz
          g.n++
          if (f.synthetic) g.syn = true
        }
      }

      const loc = where.get(user)
      if (loc) {
        if (loc.kind === 'house') {
          const k = `${user}:${f.coin}:${f.side}:${f.dir}`
          let g = (fillG ??= new Map()).get(k)
          if (!g) fillG.set(k, (g = { h: houses[loc.i], coin: f.coin, side: f.side, dir: f.dir, ntl: 0, sz: 0, pnl: 0, n: 0, time: f.time, liq: false, syn: false }))
          g.ntl += ntl
          g.sz += sz
          g.pnl += Number(f.closedPnl) || 0
          g.n++
          if (f.liquidation && lower(f.liquidation.liquidatedUser) === user) g.liq = true
          if (f.synthetic) g.syn = true
        } else if (loc.kind === 'far') farActive.add(loc.i)
      } else if (ntl >= discoverMin && isNative(f.coin) && candidates.size < 5000) {
        candidates.set(user, (candidates.get(user) || 0) + ntl)
      }
    }
    if (seen.size > 40_000) {
      let n = 10_000
      for (const k of seen.keys()) {
        seen.delete(k)
        if (--n <= 0) break
      }
    }
    if (liqG) for (const g of liqG.values()) emitLiq(g, t)
    if (phase !== 'ready') return // the village is not built yet: only statistics so far
    if (tapeG) for (const g of tapeG.values()) emitTape(g)
    if (fillG) for (const g of fillG.values()) emitFill(g, t)
  }

  function emitLiq(g, t) {
    // a liquidation forced by a debug command is not in the 24 hour total or count
    if (!g.syn) liveLiqs.push({ t: g.time || t, usd: g.ntl, n: g.n })
    if (phase !== 'ready') return
    const loc = where.get(g.addr)
    const msg = { t: 'liq', addr: g.addr, coin: text(g.coin, 24), side: AB(g.side), dir: text(g.dir, 24), notional: Math.round(g.ntl), px: fin(g.ntl / g.sz), time: fin(g.time) ?? t, method: text(g.method, 24), tracked: false }
    if (g.syn) msg.synthetic = true
    if (loc?.kind === 'house') {
      const h = houses[loc.i]
      if (t - h.liqWinT > 60_000) {
        h.liqWinT = t
        h.liqWin = 0
        h.liqBaseNtl = h.w ? h.w.notional : 0
      }
      h.liqWin += g.ntl
      h.lastLiqT = t
      if (g.syn) h.test = true // forced by a debug command: every later message about this house says so
      // a liquidation sells a long (side A) or buys back a short (side B)
      h.liqLast = { time: fin(g.time) ?? t, coin: g.coin, side: /Long/.test(g.dir || '') ? 'long' : /Short/.test(g.dir || '') ? 'short' : g.side === 'A' ? 'long' : 'short' }
      // Dust liquidations happen to very large accounts. The lights go out only
      // when a real share of the book was liquidated inside one minute, or when
      // the follow-up refresh finds no position left.
      msg.tracked = true
      msg.id = h.id
      msg.fatal = h.liqWin >= cfg.liqDarkFrac * Math.max(1, h.liqBaseNtl)
      broadcast(msg)
      if (h.state === 'lit') {
        if (msg.fatal) setHouseState(h, 'dark', t, 'liquidated')
        else {
          h.urgent = true // refresh right away, bypassing debounce and cooldown
          h.fillFirst ||= t
          h.fillLast = t
        }
      }
      return
    }
    if (loc?.kind === 'far') {
      const f = far[loc.i]
      msg.tracked = true
      msg.farIdx = f.idx
      msg.fatal = g.ntl >= cfg.liqDarkFrac * Math.max(1, f.w?.notional ?? 0)
      broadcast(msg)
      if (msg.fatal && f.state === 'lit') {
        f.state = 'dark'
        f.since = t
        f.sentDist = 0
        if (g.syn) f.test = true
        sendFar(f)
      }
      return
    }
    if (loc?.kind === 'reserve') evict(g.addr, t)
    if (g.ntl >= cfg.liqMinUsd) broadcast(msg)
  }

  function emitTape(g) {
    // from FLAKE_USD up (the page draws a snowflake); the page itself compares with tapeUsd for the ticker and the breeze
    if (g.ntl < (cfg.flakeUsd ?? cfg.tapeUsd)) return
    const msg = { t: 'tape', coin: text(g.coin, 24), side: AB(g.side), notional: Math.round(g.ntl), px: fin(g.ntl / g.sz), time: fin(g.time), mega: g.ntl >= cfg.megaUsd, addr: g.user }
    const loc = where.get(g.user)
    if (loc?.kind === 'house') msg.id = loc.i
    else if (loc?.kind === 'far') msg.farIdx = loc.i
    if (g.liq) msg.liq = true
    if (g.syn) msg.synthetic = true
    broadcast(msg)
  }

  // Closed profit that is not forwarded is kept, so the page can still add up every fill of the wallet:
  // it rides on the next fill sent for this house (`carry`), or on the next risk tick (`risk.carry`).
  function holdCarry(h, pnl, syn) {
    if (!pnl) return
    h.carry += pnl
    if (syn) h.carrySyn = true
  }
  function emitFill(g, t) {
    const h = g.h
    const pnl = fin(round(g.pnl, 2)) ?? 0
    if (h.state !== 'lit') return void holdCarry(h, pnl, g.syn)
    h.fillFirst ||= t
    h.fillLast = t
    const s = Math.floor(t / 1000)
    if (h.fillSec !== s) {
      h.fillSec = s
      h.fillSecN = 0
    }
    if (h.fillSecN++ >= cfg.fillMaxPerSec) {
      fillsDropped++
      return void holdCarry(h, pnl, g.syn)
    }
    const msg = { t: 'fill', id: h.id, addr: h.addr, coin: text(g.coin, 24), side: AB(g.side), dir: text(g.dir, 24), px: fin(g.ntl / g.sz), sz: fin(g.sz), notional: Math.round(g.ntl), closedPnl: pnl, time: fin(g.time), n: g.n }
    if (g.liq) msg.liq = true
    if (g.syn) msg.synthetic = true
    const c = round(h.carry, 2)
    if (c) {
      msg.carry = c
      if (h.carrySyn) msg.carrySynthetic = true
    }
    h.carry = 0
    h.carrySyn = false
    broadcast(msg)
  }

  // A stream reconnected after an error: fills may have been missed, so the
  // houses are refreshed now instead of at the next poll. At most once per
  // HOUSE_REFRESH_MS: a stream that keeps dropping must not buy a refresh for
  // every reconnect.
  let lastGapRefresh = 0
  function onGap(name) {
    if (phase !== 'ready' || name !== 'trades') return
    const t = now()
    if (t - lastGapRefresh < cfg.houseRefreshMs) return
    lastGapRefresh = t
    refreshHouses()
  }

  // ---- TP/SL --------------------------------------------------------------
  // A snapshot can arrive as several messages flagged `snapshot`. Only the
  // first of a run starts over (the first message after a (re)subscribe, or
  // the first snapshot message after ordinary diffs); the rest add to it.
  // Houses are told once the run is over: when the first ordinary diff
  // arrives, or when no chunk has come for three seconds. That way a wreath
  // does not come down and go back up between two chunks.
  let snapOpen = false
  let snapSettleAt = 0
  function settleSnapshot() {
    snapSettleAt = 0
    if (phase === 'ready') for (const h of houses) updateStop(h)
  }
  // The backend switched the stream off (its snapshot budget is spent):
  // nothing is known about stops until it is back.
  function onTpslOff() {
    stops.clear()
    tpslCoins = new Set()
    stopsKnown = new Set()
    snapOpen = false
    settleSnapshot()
  }
  function onTpsl(u) {
    if (u.snapshot) {
      if (u.first || !snapOpen) {
        stops.clear()
        stopsKnown = new Set(where.keys())
      }
      tpslCoins = new Set(u.coins)
      snapOpen = true
      snapSettleAt = now() + 3_000
    } else if (snapOpen) {
      snapOpen = false
      settleSnapshot()
    }
    const touched = new Set()
    for (const d of u.diffs) {
      const user = lower(d.user) // this stream sends checksummed addresses
      const loc = where.get(user)
      if (!loc) continue // only tracked wallets are kept in memory
      const oid = String(d.oid)
      if (d.diff_type === 'TPSL_DIFF_TYPE_ADD') {
        let m = stops.get(user)
        if (!m) stops.set(user, (m = new Map()))
        m.set(oid, { coin: d.coin, side: d.side, px: Number(d.trigger_px), type: d.order_type || '' })
      } else stops.get(user)?.delete(oid)
      if (loc.kind === 'house') touched.add(loc.i)
    }
    if (phase !== 'ready' || u.snapshot) return
    for (const i of touched) updateStop(houses[i])
  }

  // ---- backstory and the 24 h liquidation baseline (SQL Explorer) ---------
  let backstoryBusy = false
  // Never awaited by start(): the village is live before this returns, and if
  // it fails the fields simply stay null.
  async function kickBackstory() {
    if (!cfg.backstory || backstoryBusy || phase !== 'ready') return
    const g = gen
    const next = far.filter((f) => f.state === 'lit' && f.w).sort((a, b) => b.w.notional - a.w.notional).slice(0, cfg.backstoryReserve).map((f) => f.addr)
    const want = [...houses.filter((h) => h.addr).map((h) => h.addr), ...next]
    backstoryBusy = true
    try {
      const map = await backend.fetchBackstory(want)
      if (g !== gen) return
      for (const [a, b] of map) backstory.set(a, b)
      for (const h of houses) if (h.addr && sigOf(h) !== h.sig) sendHouse(h, 'backstory')
    } catch (e) {
      log(`backstory unavailable: ${e.message}`)
    } finally {
      if (g === gen) backstoryBusy = false
    }
  }
  async function loadLiqBaseline() {
    const g = gen
    try {
      const b = await backend.fetchLiqBaseline()
      if (g !== gen || !b) return
      liqBase = b
    } catch (e) {
      log(`24h liquidation baseline unavailable: ${e.message}`)
    }
  }

  // ---- messages -----------------------------------------------------------
  const villageMsg = () => ({ t: 'village', now: now(), seed: seedSource, houses: houses.map(pubHouse), far: far.map(pubFar) })

  function statsMsg() {
    const t = now()
    const s = Math.floor(t / 1000)
    let trades = 0
    let buy = 0
    let sell = 0
    for (const b of secs) {
      if (b.s >= s) continue // skip the second still being filled
      if (s - b.s <= 10) trades += b.trades
      if (s - b.s <= 60) {
        buy += b.buy
        sell += b.sell
      }
    }
    const span = Math.min(10, Math.max(1, (t - startedAt) / 1000 - 1))
    // the busiest markets of the last 60 whole seconds, by dollar volume, with their share of all of it
    const vol = new Map()
    let last1s = 0
    for (const b of secs) {
      if (b.s >= s || s - b.s > 60) continue
      if (b.s === s - 1) last1s = b.trades
      for (const [c, v] of b.vol) vol.set(c, (vol.get(c) || 0) + v)
    }
    const total = buy + sell
    const top = total > 0 ? [...vol].sort((a, b) => b[1] - a[1]).slice(0, 5).map(([c, v]) => [text(c, 24), Math.floor((v / total) * 10_000) / 10_000]) : null
    // Bitcoin: the last trade price at the end of the last whole second against the one 2 s and 60 s
    // before. A price is only taken from a BTC trade at most 5 s older than the moment it stands for.
    const btcAt = (target) => {
      for (let i = secs.length - 1; i >= 0; i--) {
        const b = secs[i]
        if (b.s > target) continue
        if (target - b.s > 5) return null
        if (b.btc != null) return b.btc
      }
      return null
    }
    const btcNow = btcAt(s - 1)
    const change = (target) => {
      const base = btcNow == null ? null : btcAt(target)
      return base > 0 ? round((btcNow / base - 1) * 100, 4) : null
    }
    // 24 h liquidations = SQL Explorer baseline up to `asof`, plus what the
    // stream has shown since.
    const cut = Math.max(liqBase ? liqBase.asof : 0, t - 86_400_000)
    if (liveLiqs.length > 20_000 || (liveLiqs.length && liveLiqs[0].t < cut - 3_600_000)) liveLiqs = liveLiqs.filter((l) => l.t > cut)
    let liqUsd = 0
    let liqN = 0
    if (liqBase?.buckets) {
      // ten-minute buckets: one drops out once all of it is older than 24 hours
      for (const [bt, n, usd] of liqBase.buckets)
        if (bt + liqBase.bucketMs > t - 86_400_000) {
          liqUsd += usd
          liqN += n
        }
    } else if (liqBase) {
      liqUsd = liqBase.usd
      liqN = liqBase.count
    }
    for (const l of liveLiqs)
      if (l.t > cut) {
        liqUsd += l.usd
        liqN += l.n
      }
    let lit = 0, dark = 0, asleep = 0, ntl = 0, farLit = 0, farDark = 0
    for (const h of houses) {
      if (h.state === 'lit') {
        lit++
        ntl += h.notional
      } else if (h.state === 'dark') dark++
      else if (h.state === 'asleep') asleep++
    }
    for (const f of far) {
      if (f.state === 'lit') {
        farLit++
        ntl += f.w.notional
      } else if (f.state === 'dark') farDark++
    }
    litFar = farLit
    return {
      t: 'stats', now: t, lit, dark, asleep, farLit, farDark,
      notional: Math.round(ntl),
      // 'sql+live': the last 24 hours (bucketed baseline, aged here), or, when only the plain total could be
      // fetched, 24 hours up to its `asof` plus everything since. 'live': no SQL baseline, only what the
      // stream has shown since the relay started. `liq24hSince` is where the window really begins.
      liq24hUsd: Math.round(liqUsd), liq24hCount: liqN, liq24hSource: liqBase ? 'sql+live' : 'live',
      liq24hSince: !liqBase ? startedAt : liqBase.buckets ? t - 86_400_000 : (liqBase.asof || t) - 86_400_000,
      // trades a second over the last ten whole seconds; null until two seconds of the stream have been seen
      tradeRate: t - startedAt < 2000 ? null : round(trades / span, 1),
      // trades in the last whole second alone (tradeRate is a 10 s average)
      trades1s: t - startedAt < 2000 ? null : last1s,
      buyRatio: buy + sell > 0 ? round(buy / (buy + sell), 3) : null,
      // BTC perp price change in percent over the last 60 s and 2 s, from its trades; null when there is no trade to measure from
      btc: { r60: change(s - 61), r2: change(s - 3) },
      // up to five markets with the most dollar volume over the last 60 s: [[coin, share of all volume 0..1], ...]
      top,
      pool: { houses: houses.filter((h) => h.addr).length, far: far.filter((f) => f.addr).length, reserve: reserve.length, candidates: candidates.size, withTriggers: stops.size },
    }
  }
  // `cachedAt` on the SQL Explorer source: the wallet list in use was read at that time, not in this session
  function sourcesMsg() {
    const o = backend.sources()
    if (sqlCachedAt && o.s?.sql) o.s.sql.cachedAt = sqlCachedAt
    return { t: 'sources', now: now(), ...o }
  }
  function sourcesTick() {
    broadcast(sourcesMsg())
  }

  function snapshot() {
    if (phase === 'ready') return [villageMsg(), statsMsg(), sourcesMsg()]
    if (phase === 'idle') return []
    return [{ t: 'status', phase, detail: phaseDetail }]
  }

  // ---- debug commands (sim mode, or DEBUG=1) ------------------------------
  // Events are forced by pushing fabricated fills through onFills, so they take
  // exactly the same path as real ones. In live mode they are tagged
  // `synthetic: true` on the wire.
  function fake(addr, f) {
    const id = `dbg-${++dbgSeq}`
    const out = { coin: f.coin, px: String(f.px), sz: String(f.usd / f.px), side: f.side, time: now(), startPosition: '0', dir: f.dir, closedPnl: String(f.pnl ?? 0), hash: '0x' + '0'.repeat(64), oid: f.oid ?? id, crossed: f.crossed ?? true, fee: '0', tid: f.tid ?? id, feeToken: 'USDC', twapId: null }
    if (f.liq) out.liquidation = { liquidatedUser: f.liq, markPx: String(f.px), method: 'market' }
    if (cfg.mode === 'live') out.synthetic = true
    return [addr, out]
  }
  const anon = () => '0x' + 'd3b6'.padEnd(34, '0') + String(++dbgSeq).padStart(6, '0')
  const pxOf = (coin) => marks.get(coin)?.px
  // A forced liquidation of a whole wallet, the way the exchange reports one: every position is closed
  // with its own coin and its own value (largest first), so no message pairs the wallet's total with
  // one coin. `both` adds the counterparty's side of each trade.
  function wipeFills(addr, w, both) {
    const out = []
    const total = Math.max(1, w.notional)
    for (const p of w.positions) {
      const long = p.szi > 0
      const px = pxOf(p.coin) ?? p.snapPx
      const tid = `dbg-${++dbgSeq}`
      out.push(fake(addr, { coin: p.coin, px, usd: p.ntl, side: long ? 'A' : 'B', dir: long ? 'Close Long' : 'Close Short', liq: addr, tid, pnl: (-w.accountValue * p.ntl) / total }))
      if (both) out.push(fake(anon(), { coin: p.coin, px, usd: p.ntl, side: long ? 'B' : 'A', dir: long ? 'Open Long' : 'Open Short', liq: addr, tid, crossed: false }))
    }
    return out
  }

  function command(m) {
    if (phase !== 'ready') return { ok: false, error: `village is ${phase}` }
    const t = now()
    // an id is an integer in range, not anything Number() can make sense of (null is not house 0)
    const idx = (v, list) => (Number.isInteger(v) && v >= 0 && v < list.length ? v : -1)
    const house = () => {
      const h = houses[idx(m.id, houses)]
      return h && h.state === 'lit' && h.w ? h : null
    }
    switch (m.cmd) {
      case 'liquidate': {
        if (m.far !== undefined) {
          const f = far[idx(m.far, far)]
          if (!f || f.state !== 'lit') return { ok: false, error: 'no lit far light at that idx' }
          onFills(wipeFills(f.addr, f.w, false))
          backend.debug?.({ cmd: 'wipe', addr: f.addr })
          return { ok: true, farIdx: f.idx, addr: f.addr }
        }
        const h = house()
        if (!h) return { ok: false, error: 'no lit house with that id' }
        const addr = h.addr
        onFills(wipeFills(addr, h.w, true))
        backend.debug?.({ cmd: 'wipe', addr })
        return { ok: true, id: h.id, addr }
      }
      case 'bigBuy':
      case 'bigSell': {
        const coin = typeof m.coin === 'string' && pxOf(m.coin) ? m.coin : 'BTC'
        const px = pxOf(coin)
        if (!px) return { ok: false, error: `no mark for ${coin} yet` }
        const usd = debugNum(m.usd, DEBUG_MAX.usd) ?? (m.mega ? 1_500_000 + Math.random() * 4_000_000 : 300_000 + Math.random() * 600_000)
        const user = anon()
        const oid = `dbg-${++dbgSeq}`
        const side = m.cmd === 'bigBuy' ? 'B' : 'A'
        // three fills on one order id, like a market order walking the book
        onFills([0.5, 0.3, 0.2].map((w, i) => fake(user, { coin, px: px * (1 + (side === 'B' ? 1 : -1) * i * 0.0001), usd: usd * w, side, dir: side === 'B' ? 'Open Long' : 'Open Short', oid })))
        return { ok: true, coin, usd: Math.round(usd) }
      }
      case 'profitFill':
      case 'lossFill': {
        const h = house()
        if (!h) return { ok: false, error: 'no lit house with that id' }
        const p = h.w.positions[0]
        const px = pxOf(p.coin) ?? p.snapPx
        const usd = Math.max(1_000, p.ntl * 0.1)
        const pnl = (m.cmd === 'profitFill' ? 1 : -1) * (debugNum(m.usd, DEBUG_MAX.usd) ?? usd * 0.08)
        const long = p.szi > 0
        onFills([fake(h.addr, { coin: p.coin, px, usd, side: long ? 'A' : 'B', dir: long ? 'Close Long' : 'Close Short', pnl })])
        return { ok: true, id: h.id, closedPnl: round(pnl, 2) }
      }
      case 'setRisk': {
        const h = house()
        const dist = typeof m.dist === 'number' || typeof m.dist === 'string' ? Number(m.dist) : NaN
        if (!h) return { ok: false, error: 'no lit house with that id' }
        if (!(dist >= 0 && dist <= DEBUG_MAX.dist) || (typeof m.dist === 'string' && !m.dist.trim())) return { ok: false, error: `dist must be a number from 0 to ${DEBUG_MAX.dist} (0.03 = 3% from liquidation)` }
        // pos (optional, simulated market only): which of the wallet's positions becomes the riskiest one
        if (backend.debug?.({ cmd: 'setRisk', addr: h.addr, dist, pos: Number.isInteger(m.pos) && m.pos >= 0 ? m.pos : undefined })) {
          // the sim moved the real liquidation price: pick it up now
          h.urgent = true
          h.fillFirst = h.fillLast = t
        } else {
          h.forced = { dist, until: t + (debugNum(m.secs, DEBUG_MAX.secs) ?? 30) * 1000 }
          sendHouse(h, 'refresh') // the page learns now that this distance is forced (`synthetic`), not at the next refresh
        }
        return { ok: true, id: h.id, dist }
      }
      case 'sleep': {
        const h = house()
        if (!h) return { ok: false, error: 'no lit house with that id' }
        if (backend.debug?.({ cmd: 'close', addr: h.addr })) {
          h.urgent = true
          h.fillFirst = h.fillLast = t
        } else {
          h.test = true
          setHouseState(h, 'asleep', t, 'closed')
        }
        return { ok: true, id: h.id }
      }
      case 'arrive': {
        const h = houses[idx(m.id, houses)]
        if (!h) return { ok: false, error: 'no house with that id' }
        if (h.state === 'lit') return { ok: false, error: 'house is lit; liquidate it or put it to sleep first' }
        return { ok: replaceHouse(h, t, true), id: h.id }
      }
      default:
        return { ok: false, error: `unknown cmd. Try ${DEBUG_COMMANDS.join(', ')}` }
    }
  }

  // ---- watch: a visitor looks up their own wallet -------------------------
  // Where is this address right now, if anywhere? Free: no upstream call.
  function locate(addr) {
    if (phase !== 'ready') return null
    const loc = where.get(addr)
    if (loc?.kind === 'house') return { kind: 'house', id: loc.i }
    if (loc?.kind === 'far') return { kind: 'far', idx: loc.i, far: pubFar(far[loc.i]) }
    return null
  }
  // One batch-states lookup (CREDITS_PER_STATE credits). A wallet with an eligible open
  // position becomes a far light flagged `watched`; anything else is refused
  // with a reason the front end can show.
  // Would a lookup of this wallet be refused because the watch list is full? Answered without a call.
  const watchFull = (addr) => where.get(addr)?.kind !== 'reserve' && far.filter((f) => f.watched && f.state === 'lit').length >= cfg.watchMax
  async function watch(addr) {
    if (phase !== 'ready') return { ok: false, reason: 'not_ready', error: 'the village is not built yet' }
    const g = gen
    let w = where.get(addr)?.kind === 'reserve' ? wallets.get(addr) : null
    if (!w) {
      if (watchFull(addr)) return { ok: false, reason: 'watch_full', error: 'too many watched wallets right now' }
      const states = await backend.fetchStates([addr], { watch: true })
      if (g !== gen || phase !== 'ready') return { ok: false, reason: 'not_ready', error: 'the village restarted' }
      const here = locate(addr) // it may have arrived while we were asking
      if (here) return { ok: true, ...here }
      w = parseState(addr, states.get(addr), now())
      if (!w) return { ok: false, reason: 'no_position', error: 'this wallet has no open perp position' }
      if (w.notional < cfg.minNotional) return { ok: false, reason: 'too_small', error: 'open positions are under $' + cfg.minNotional.toLocaleString('en-US'), notional: Math.round(w.notional) }
      if (!computeRisk(w)) return { ok: false, reason: 'no_liquidation_price', error: 'no position of this wallet can be liquidated', notional: Math.round(w.notional) }
    } else {
      const i = reserve.indexOf(addr)
      if (i >= 0) reserve.splice(i, 1)
    }
    banned.delete(addr)
    // an empty slot if there is one, else a new slot past FAR_MAX (bounded by WATCH_MAX)
    let f = far.find((x) => x.state === 'off')
    if (!f) {
      f = { idx: far.length }
      far.push(f)
    }
    occupyFar(f, w, now(), true)
    sendFar(f)
    kickBackstory()
    return { ok: true, kind: 'far', idx: f.idx, far: pubFar(f) }
  }

  // one line for the relay's once-a-minute log
  function heartbeat() {
    if (phase !== 'ready') return `phase ${phase}`
    const st = statsMsg()
    const c = backend.sources().credits
    return `${st.lit} lit, ${st.dark} dark, ${st.asleep} asleep, far ${st.farLit}/${far.length}, reserve ${reserve.length} | ${st.tradeRate} trades/s | est. credits this session: ${c.api.toLocaleString('en-US')} API, ${c.sql.toLocaleString('en-US')} SQL${fillsDropped ? ` | ${fillsDropped} house fills over the per-second cap` : ''}`
  }

  return { start, stop, snapshot, command, locate, watch, watchFull, heartbeat, phase: () => phase }
}
