// Silent Night: simulated exchange (sim mode).
//
// Implements the same backend interface as live.js, and produces data in the
// same shapes Quicknode returns (clearinghouse states, [user, fill] tuples,
// TP/SL diffs), so the engine and the wire format are identical in both modes.
// Everything random comes from one seeded generator: the same SIM_SEED gives
// the same village, which is what repeatable screen recordings need.
//
// The houses go dark on a schedule (see "the director" below), drawn from a
// second generator on the same seed, so the times do not depend on what the
// market happened to do. Far lights are liquidated when the price says so.

import { chooseTpslCoins } from './stream.js'

// coin, start price, volatility multiple, max leverage, popularity weight
const COINS = [
  ['BTC', 44850, 1.0, 40, 30], ['ETH', 1479, 1.25, 25, 22], ['HYPE', 64.3, 1.8, 10, 12], ['SOL', 57.4, 1.6, 20, 10],
  ['ZEC', 606, 2.2, 10, 5], ['XRP', 0.75, 1.6, 20, 4], ['BNB', 440, 1.2, 10, 3], ['DOGE', 0.0472, 1.9, 10, 3],
  ['AAVE', 91.6, 1.8, 10, 2], ['LINK', 7.65, 1.7, 10, 2], ['SUI', 0.554, 2.0, 10, 2], ['NEAR', 2.14, 2.0, 10, 2],
  ['ENA', 0.1204, 2.4, 10, 1], ['TAO', 166.6, 2.1, 5, 1], ['kPEPE', 0.00389, 2.4, 10, 1], ['FARTCOIN', 0.0633, 3.0, 5, 1],
]
const NAMES = ['frostbyte', 'north.pole', 'candlewick', 'sleighride', 'tinsel_tom', 'mulled.wine', 'last_liquidity', 'snowblind', 'chimney', 'elf_on_margin', 'silentbid', 'yuletide', 'coalminer', 'holly', 'evergreen', 'nightshift']
const TICK_MS = 250
const BASE_VOL = 0.0004 // per sqrt(second) for BTC: a lively market, about 2.4% an hour
const DECAY = 0.015 // per tick, for momentum bursts
// Pace. Set to about 1.5 times what one live mainnet session showed (22 Dec 2026, a quiet hour), so a
// recording made on the simulator does not promise a busier scene than a visitor will find. Per tick:
const TOP_ACTS = 0.75 // Poisson mean of actions by the biggest wallets (4 ticks a second)
const CLIP_USD = 300 // median size of one fill by a village trader (the mean is about $900; mainnet median was $499)
const CLIP_SIGMA = 1.5
const WHALE_CLIP_P = 0.008 // share of fills that are one large clip (median $120,000)
const BIG_PRINT_P = 0.004 // a market order of $100,000 to $600,000 from elsewhere: about one a minute
// A market order of $50,000 to $100,000 from elsewhere: about 9 a minute. With the large clips, the big
// prints and the liquidations, the tape (FLAKE_USD, $50,000) gets about 12 to 18 messages a minute, 3 to
// 5 of them $100,000 or more, as mainnet showed in a normal hour (6 to 20, and 2 to 5).
const MID_PRINT_P = 0.038
const MEGA_PRINT_P = 0.0003 // of which $1M or more: about one in 14 minutes
const MARKET_BURST_P = 0.0008 // a market-wide move, the cause of cascades: about one in 5 minutes
const SMALL_LIQ_P = 0.0006 // a liquidation elsewhere on the exchange: about one in 7 minutes when calm, more in a sell-off
const STOP_P = 0.004 // somebody places or pulls a stop: about 5 messages a minute, as on mainnet; a house's wreath changes about every 2 minutes
// buy/sell imbalance of the anonymous flow: follows the current drift, at most +-0.35
const bias = (drift) => Math.max(-0.35, Math.min(0.35, drift / 0.0001 * 0.3))

// ---- the director ------------------------------------------------------------
// A village where no house goes dark for ten minutes shows nothing, and one where three go at once in the
// first minute is a cascade nobody can follow. So the houses are on a schedule:
//   - the first goes dark SIM_FIRST_OUT_S after the village is built (25 to 40 s after the lights come
//     on, on the page), then one every SIM_NEXT_OUT_S, drawn evenly: never two inside 45 s
//   - each is walked there in SIM_STEPS, so it is seen in danger (under 8%) for at least 10 s and
//     critical (under 3%) for at least 4 s before the light goes out
//   - a house in the front row (ids under SIM_FRONT_ROW) is never chosen twice in a row
// A house whose price reaches its liquidation price at any other moment adds margin instead. These are
// ordinary simulated liquidations: nothing about them is `synthetic`. SIM_DIRECTOR=0 switches the
// schedule off, and houses are then liquidated when the price says so, like far lights.
export const SIM_FIRST_OUT_S = [26, 36]
export const SIM_NEXT_OUT_S = [60, 120]
export const SIM_FRONT_ROW = 8
// [seconds before the light goes out, distance to liquidation]
export const SIM_STEPS = [[19, 0.055], [6.5, 0.016], [2.5, 0.005]]
export function simDirector(seed, { first = SIM_FIRST_OUT_S, next = SIM_NEXT_OUT_S } = {}) {
  const r = mulberry32((Math.floor(seed) ^ 0x51e17) >>> 0)
  const range = ([a, b]) => a + r() * (b - a)
  let lastFront = false
  return {
    /** seconds from "the village is built" to the first house going dark */
    first: () => range(first),
    /** seconds from one house going dark to the next */
    next: () => range(next),
    /** one of `houses` ({ id }), each as likely as the other, but never the front row twice running */
    pick(houses) {
      const back = lastFront ? houses.filter((h) => h.id >= SIM_FRONT_ROW) : houses
      const from = back.length ? back : houses
      const u = r() // always one draw, so the times that follow do not depend on who was there to choose from
      if (!from.length) return null
      const h = from[Math.floor(u * from.length)]
      lastFront = h.id < SIM_FRONT_ROW
      return h
    },
  }
}

function mulberry32(seed) {
  let a = seed >>> 0
  return () => {
    a = (a + 0x6d2b79f5) >>> 0
    let t = a
    t = Math.imul(t ^ (t >>> 15), t | 1)
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

export function createSimBackend({ cfg }) {
  let rnd = mulberry32(cfg.simSeed)
  let handlers = null
  let running = false
  let timers = []
  let W = null // the world
  let D = null // the director's state: { dir, nextOut, plan }
  const mk = () => ({ n: 0, t: 0, bytes: 0 })
  // like the live counters, these run for the life of the process
  const src = { grpcTrades: mk(), grpcTpsl: mk(), grpcBbo: mk(), batchStates: mk(), sql: mk(), info: mk() }
  src.grpcTrades.liqStream = 0
  let statesCalls = 0
  const hit = (k, bytes = 0, n = 1) => {
    src[k].n += n
    src[k].t = Date.now()
    src[k].bytes += bytes
  }
  const sources = () => ({ s: JSON.parse(JSON.stringify(src)), credits: { api: 0, sql: 0 } })

  // ---- random helpers -----------------------------------------------------
  const gauss = () => Math.sqrt(-2 * Math.log(1 - rnd())) * Math.cos(2 * Math.PI * rnd())
  const hex = (n) => {
    let s = ''
    while (s.length < n) s += Math.floor(rnd() * 0x100000000).toString(16).padStart(8, '0')
    return s.slice(0, n)
  }
  const poisson = (lambda) => {
    const L = Math.exp(-lambda)
    let k = 0
    let p = 1
    do {
      k++
      p *= rnd()
    } while (p > L)
    return k - 1
  }
  const pickCoin = () => {
    let r = rnd() * W.weightSum
    for (const c of W.coins) if ((r -= c.w) <= 0) return c
    return W.coins[0]
  }
  const fmt = (x) => String(Number(x.toPrecision(8)))
  // The TP/SL stream sends checksummed (mixed-case) addresses; mimic that.
  const mixCase = (a) => '0x' + a.slice(2).replace(/[a-f]/g, (ch, i) => (i % 2 ? ch.toUpperCase() : ch))

  // ---- world --------------------------------------------------------------
  function drawDist() {
    const u = rnd()
    if (u < 0.1) return 0.012 + rnd() * 0.035 // on the edge
    if (u < 0.28) return 0.05 + rnd() * 0.07
    if (u < 0.6) return 0.12 + rnd() * 0.23
    return 0.35 + rnd() * 0.55 // comfortable
  }
  const curD = (p) => Math.abs(W.px.get(p.coin).px - p.liqPx) / W.px.get(p.coin).px
  const setLiq = (p, d) => {
    const m = W.px.get(p.coin).px
    p.d = d
    p.liqPx = p.szi > 0 ? m * (1 - Math.min(d, 0.95)) : m * (1 + d)
  }
  function makeWallet(ntl, fixedAddr) {
    const addr = fixedAddr || '0x' + hex(40)
    const n = 1 + (rnd() < 0.45 ? 1 : 0) + (rnd() < 0.2 ? 1 : 0)
    const shares = n === 1 ? [1] : n === 2 ? [0.72, 0.28] : [0.6, 0.27, 0.13]
    const d = drawDist()
    const pos = []
    const used = new Set()
    for (let i = 0; i < n; i++) {
      let c = pickCoin()
      for (let k = 0; used.has(c.coin) && k < 8; k++) c = pickCoin()
      if (used.has(c.coin)) continue
      used.add(c.coin)
      const long = rnd() < 0.56
      const value = ntl * shares[i]
      const p = { coin: c.coin, szi: (long ? 1 : -1) * (value / c.px), entryPx: c.px * (1 + (rnd() - 0.5) * 0.12), lev: Math.min(c.maxLev, [3, 5, 10, 20, 25, 40][Math.floor(rnd() * 6)]), cross: rnd() < 0.85, d: 0, liqPx: null }
      setLiq(p, i === 0 ? d : d * (1.3 + rnd() * 2))
      pos.push(p)
    }
    const w = { addr, pos, equity: 0, stop: null, tp: null }
    const upnl = pos.reduce((a, p) => a + p.szi * (W.px.get(p.coin).px - p.entryPx), 0)
    w.equity = ntl * Math.min(2, Math.max(0.02, d * 0.9 + 0.015)) - upnl // accountValue = equity + uPnl
    if (rnd() < 0.45) w.stop = makeTrigger(w, 'Stop Market')
    if (rnd() < 0.3) w.tp = makeTrigger(w, 'Take Profit Market')
    W.wallets.set(addr, w)
    return w
  }
  function makeTrigger(w, type) {
    const p = w.pos[0]
    const m = W.px.get(p.coin).px
    const long = p.szi > 0
    const stop = type.startsWith('Stop')
    // a stop sits between the mark and the liquidation price; a take-profit on the other side
    const frac = stop ? p.d * (0.3 + rnd() * 0.5) : 0.02 + rnd() * 0.1
    const px = (long ? stop : !stop) ? m * (1 - frac) : m * (1 + frac)
    return { oid: String(++W.oid), coin: p.coin, side: long ? 'A' : 'B', px, type }
  }
  const tpslDiff = (w, o, add, reason = '') => ({
    diff_type: add ? 'TPSL_DIFF_TYPE_ADD' : 'TPSL_DIFF_TYPE_REMOVE', oid: o.oid, coin: o.coin, user: mixCase(w.addr), side: o.side,
    trigger_px: fmt(o.px), limit_px: fmt(o.px), sz: '0.0', trigger_condition: `Price ${o.side === 'A' === o.type.startsWith('Stop') ? 'below' : 'above'} ${fmt(o.px)}`,
    order_type: o.type, is_position_tpsl: true, reduce_only: true, timestamp: String(Date.now()), reason,
  })

  // The riskiest position is put at distance d, the others stay further away.
  function pin(w, d, pos) {
    let main = w.pos[0]
    for (const p of w.pos) if (curD(p) < curD(main)) main = p
    if (pos !== undefined && w.pos[pos]) main = w.pos[pos]
    for (const p of w.pos) setLiq(p, p === main ? d : Math.max(curD(p), d * 1.5))
  }
  // Called once a tick. Returns the addresses that are houses right now, or null while there is no village.
  function direct(ev) {
    const list = handlers.village?.()
    if (!list || !D) return null
    const t = Date.now()
    const steps = cfg.simSchedule?.steps ?? SIM_STEPS // check.js runs the same director on a schedule of a few seconds
    const runUp = steps[0][0] * 1000
    if (D.nextOut == null) D.nextOut = t + D.dir.first() * 1000
    const lit = list.filter((h) => h.state === 'lit' && W.wallets.get(h.addr)?.pos.length)
    let pl = D.plan
    if (pl && !lit.some((h) => h.addr === pl.addr)) {
      // it closed up, was put out by a debug command, or was replaced: another house takes its turn, with the whole run-up
      D.plan = pl = null
      D.nextOut = t + runUp
    }
    if (!pl && t >= D.nextOut - runUp) {
      const h = D.dir.pick(lit)
      if (h) pl = D.plan = { addr: h.addr, id: h.id, outAt: Math.max(D.nextOut, t + runUp), step: 0 }
    }
    if (pl) {
      const w = W.wallets.get(pl.addr)
      let moved = false
      while (pl.step < steps.length && t >= pl.outAt - steps[pl.step][0] * 1000) {
        pin(w, steps[pl.step][1])
        pl.step++
        moved = true
      }
      if (t >= pl.outAt) {
        liquidate(w, ev)
        D.plan = null
        D.nextOut = t + D.dir.next() * 1000
      } else if (moved) handlers.onHint?.([pl.addr]) // the engine reads the house again now, and the page sees the step
    }
    return new Set(list.map((h) => h.addr))
  }

  function buildWorld() {
    rnd = mulberry32(cfg.simSeed)
    D = cfg.simDirector === false ? null : { dir: simDirector(cfg.simSeed, cfg.simSchedule), nextOut: null, plan: null }
    W = { gone: new Set(), coins: [], px: new Map(), wallets: new Map(), order: [], oid: 1_000_000, tid: 5_000_000, weightSum: 0, market: 0, bboCoins: [], tpslCoins: [], pendingTpsl: [] }
    for (const [coin, px, vol, maxLev, w] of COINS) {
      const c = { coin, px, base: px, vol, maxLev, w, trend: 0 }
      W.coins.push(c)
      W.px.set(coin, c)
      W.weightSum += w
    }
    const total = cfg.houses + cfg.farMax + 60
    for (let i = 0; i < total; i++) {
      const ntl = Math.max(15_000, 120e6 * (i + 1) ** -0.9 * (0.75 + rnd() * 0.5))
      W.order.push(makeWallet(ntl).addr)
    }
  }

  // ---- fills --------------------------------------------------------------
  function fill(user, coin, side, px, sz, dir, o = {}) {
    const f = {
      coin, px: fmt(px), sz: fmt(sz), side, time: Date.now(), startPosition: fmt(o.start ?? 0), dir, closedPnl: fmt(o.pnl ?? 0),
      hash: '0x' + hex(64), oid: o.oid ?? ++W.oid, crossed: o.crossed ?? true, fee: fmt(px * sz * 0.00035), tid: o.tid ?? ++W.tid, feeToken: 'USDC', twapId: null,
    }
    if (o.liq) f.liquidation = { liquidatedUser: o.liq, markPx: fmt(px), method: 'market' }
    return [user, f]
  }
  const HLP = '0x' + '0'.repeat(34) + '51ed00' // made-up counterparty that takes over liquidated positions

  function spawnReplacement(ev) {
    // A new trader walks into town. Its opening fill is a resting order being filled (not `crossed`), so the
    // relay learns of the wallet but the fill is no market print: a liquidation already sends its own prints,
    // and a second large one for every wallet that replaces a liquidated one made each cascade a burst on the tape.
    const ntl = Math.max(60_000, 400_000 * Math.exp(gauss() * 1.1))
    const w = makeWallet(ntl)
    W.order.push(w.addr)
    const p = w.pos[0]
    const m = W.px.get(p.coin).px
    ev.push(fill(w.addr, p.coin, p.szi > 0 ? 'B' : 'A', m, Math.abs(p.szi), p.szi > 0 ? 'Open Long' : 'Open Short', { crossed: false }))
  }
  // a wallet with nothing left leaves the world (a state query for it then returns "no positions")
  function kill(w) {
    W.gone.add(w.addr) // liquidated or closed out: it does not come back
    W.wallets.delete(w.addr)
    const i = W.order.indexOf(w.addr)
    if (i >= 0) W.order.splice(i, 1)
  }
  function dropTriggers(w, reason) {
    for (const k of ['stop', 'tp']) {
      if (w[k] && W.tpslCoins.includes(w[k].coin)) W.pendingTpsl.push(tpslDiff(w, w[k], false, reason))
      w[k] = null
    }
  }
  function liquidate(w, ev) {
    for (const p of w.pos) {
      const m = W.px.get(p.coin).px
      const long = p.szi > 0
      const sz = Math.abs(p.szi)
      const tid = ++W.tid
      const loss = -Math.max(0, w.equity / w.pos.length)
      ev.push(fill(w.addr, p.coin, long ? 'A' : 'B', m, sz, long ? 'Close Long' : 'Close Short', { tid, liq: w.addr, start: p.szi, pnl: loss }))
      ev.push(fill(HLP, p.coin, long ? 'B' : 'A', m, sz, long ? 'Open Long' : 'Open Short', { tid, liq: w.addr, crossed: false }))
    }
    w.pos = []
    w.equity = 0
    dropTriggers(w, 'reduceOnlyCanceled')
    kill(w)
    spawnReplacement(ev)
  }
  function closeAll(w, ev) {
    for (const p of w.pos) {
      const m = W.px.get(p.coin).px
      const long = p.szi > 0
      ev.push(fill(w.addr, p.coin, long ? 'A' : 'B', m, Math.abs(p.szi), long ? 'Close Long' : 'Close Short', { start: p.szi, pnl: p.szi * (m - p.entryPx) }))
    }
    w.pos = []
    dropTriggers(w, 'reduceOnlyCanceled')
    kill(w)
    spawnReplacement(ev)
  }
  // One thing a trader might do on a given tick.
  function act(w, ev, top) {
    if (!w.pos.length) return
    if (D?.plan && D.plan.addr === w.addr) return // on its way out: it does nothing that would move its liquidation price
    const p = w.pos[Math.floor(rnd() * w.pos.length)]
    const m = W.px.get(p.coin).px
    const long = p.szi > 0
    const u = rnd()
    // Paced on mainnet (a live session on 22 Dec 2026: the 32 houses printed 178 fills a minute, half of
    // them under $500, and 3 prints of $100,000 or more a minute across the whole exchange). Whales work
    // their orders in small clips: a lognormal size with a median of CLIP_USD, and now and then one clip
    // big enough for the tape.
    const clip = (frac) => Math.min(frac, (rnd() < WHALE_CLIP_P ? 120_000 * Math.exp(gauss() * 0.4) : CLIP_USD * Math.exp(gauss() * CLIP_SIGMA)) / (Math.abs(p.szi) * m))
    // closing everything at once is rare: a large wallet doing it is a print of $1M or more
    if (u < (top ? 0.0003 : 0.0002)) return closeAll(w, ev)
    if (u < 0.44) {
      // add to the position: more size on the same margin, liquidation moves closer
      const frac = clip(0.02 + rnd() * 0.08)
      const sz = Math.abs(p.szi) * frac
      ev.push(fill(w.addr, p.coin, long ? 'B' : 'A', m, sz, long ? 'Open Long' : 'Open Short', { start: p.szi }))
      p.entryPx = (p.entryPx * Math.abs(p.szi) + m * sz) / (Math.abs(p.szi) + sz)
      p.szi += long ? sz : -sz
      setLiq(p, Math.max(0.004, curD(p) * (1 - frac * 0.6)))
    } else if (u < 0.82) {
      // take some off: realise PnL, liquidation moves away
      const frac = clip(0.03 + rnd() * 0.12)
      const sz = Math.abs(p.szi) * frac
      const pnl = (long ? 1 : -1) * (m - p.entryPx) * sz
      ev.push(fill(w.addr, p.coin, long ? 'A' : 'B', m, sz, long ? 'Close Long' : 'Close Short', { start: p.szi, pnl }))
      p.szi -= long ? sz : -sz
      w.equity += pnl
      setLiq(p, curD(p) * (1 + frac * 0.8))
    } else {
      // move margin in or out: no fill, the next state refresh shows it
      setLiq(p, Math.max(0.004, curD(p) * (0.75 + rnd() * 0.75)))
    }
  }

  function tick() {
    const dt = Math.sqrt(TICK_MS / 1000)
    // Momentum bursts. `trend` and `market` are per-tick drifts that decay by
    // 1.5% a tick, so a burst of size x moves the price by x in total
    // (x * DECAY summed over the decay). The market-wide one causes cascades.
    if (rnd() < MARKET_BURST_P) W.market = (rnd() < 0.5 ? -1 : 1) * (0.004 + rnd() * 0.012) * DECAY
    W.market *= 1 - DECAY
    const zm = gauss()
    for (const c of W.coins) {
      if (rnd() < 0.002) c.trend = (rnd() < 0.5 ? -1 : 1) * (0.003 + rnd() * 0.009) * Math.sqrt(c.vol) * DECAY
      c.trend *= 1 - DECAY
      const sigma = BASE_VOL * c.vol * cfg.simSpeed * dt
      const ret = sigma * (0.6 * zm + 0.8 * gauss()) + (c.trend + W.market) * cfg.simSpeed - 0.00002 * Math.log(c.px / c.base)
      c.px *= Math.exp(ret)
    }
    if (W.bboCoins.length) {
      handlers.onMarks(W.bboCoins.map((k) => [k, W.px.get(k).px]), 'bbo')
      hit('grpcBbo', 58 * W.bboCoins.length * 2, W.bboCoins.length * 2)
    }

    const ev = []
    // anonymous flow: what the rest of the exchange is doing
    for (let i = poisson(6); i > 0; i--) {
      const c = pickCoin()
      const buy = rnd() < 0.5 + bias(c.trend + W.market)
      // under FLAKE_USD: the tape is fed by the prints below. A draw over $45,000 is drawn again, narrower.
      let usd = Math.exp(8 + gauss() * 1.6)
      if (usd > 45_000) usd = Math.min(45_000, Math.exp(8 + gauss()))
      ev.push(fill('0x' + hex(40), c.coin, buy ? 'B' : 'A', c.px, usd / c.px, buy ? 'Open Long' : 'Open Short'))
    }
    // big prints: one market order walking several price levels
    const big = rnd()
    if (big < BIG_PRINT_P) {
      const mega = big < MEGA_PRINT_P
      const c = pickCoin()
      const usd = mega ? 1_000_000 + rnd() ** 2 * 6_000_000 : 100_000 + rnd() ** 4 * 500_000
      const buy = rnd() < 0.5 + bias(c.trend + W.market)
      const user = '0x' + hex(40)
      const oid = ++W.oid
      const parts = 2 + Math.floor(rnd() * 3)
      for (let i = 0; i < parts; i++) ev.push(fill(user, c.coin, buy ? 'B' : 'A', c.px * (1 + (buy ? 1 : -1) * i * 0.00012), usd / parts / c.px, buy ? 'Open Long' : 'Open Short', { oid }))
    }
    if (rnd() < MID_PRINT_P) {
      const c = pickCoin()
      const usd = 50_000 + rnd() * 49_000
      const buy = rnd() < 0.5 + bias(c.trend + W.market)
      const user = '0x' + hex(40)
      const oid = ++W.oid
      for (let i = 0; i < 2; i++) ev.push(fill(user, c.coin, buy ? 'B' : 'A', c.px * (1 + (buy ? 1 : -1) * i * 0.00008), usd / 2 / c.px, buy ? 'Open Long' : 'Open Short', { oid }))
    }
    // the village's own traders: the biggest wallets are the most active
    const top = Math.min(W.order.length, cfg.houses + 6)
    // a few wallets do most of the trading, as on mainnet (there, 3 of the 32 houses made 60% of the fills)
    for (let i = poisson(TOP_ACTS); i > 0; i--) act(W.wallets.get(W.order[Math.floor(rnd() ** 2 * top)]), ev, true)
    for (let i = poisson(1.1); i > 0; i--) act(W.wallets.get(W.order[Math.floor(rnd() * W.order.length)]), ev, false)
    // the houses go dark on the director's schedule
    const housed = direct(ev)
    // liquidations: any position whose mark crossed its liquidation price. A house is the exception while
    // the director runs: it adds margin and stays (the one on its way out is left alone until its moment).
    let saved = null
    for (const w of W.wallets.values()) {
      for (const p of w.pos) {
        if (p.liqPx == null) continue
        const m = W.px.get(p.coin).px
        if (p.szi > 0 ? m <= p.liqPx : m >= p.liqPx) {
          if (D && housed?.has(w.addr)) {
            if (D.plan?.addr !== w.addr) {
              setLiq(p, 0.03 + rnd() * 0.05)
              ;(saved ??= []).push(w.addr)
            }
          } else liquidate(w, ev)
          break
        }
      }
    }
    if (saved) handlers.onHint?.(saved)
    // small liquidations elsewhere on the exchange, more of them in a sell-off
    if (rnd() < SMALL_LIQ_P + Math.min(0.1, Math.abs(W.market) / 0.0001 * 0.04)) {
      const c = pickCoin()
      const long = W.market <= 0 ? rnd() < 0.7 : rnd() < 0.3
      const user = '0x' + hex(40)
      const usd = Math.exp(7.8 + gauss() * 1.5)
      const tid = ++W.tid
      ev.push(fill(user, c.coin, long ? 'A' : 'B', c.px, usd / c.px, long ? 'Close Long' : 'Close Short', { tid, liq: user, pnl: -usd * 0.04 }))
      ev.push(fill(HLP, c.coin, long ? 'B' : 'A', c.px, usd / c.px, long ? 'Open Long' : 'Open Short', { tid, liq: user, crossed: false }))
    }
    // somebody places or pulls a stop
    if (rnd() < STOP_P) {
      const w = W.wallets.get(W.order[Math.floor(rnd() * Math.min(W.order.length, cfg.houses + 30))])
      if (w && w.pos.length) {
        if (w.stop) {
          if (W.tpslCoins.includes(w.stop.coin)) W.pendingTpsl.push(tpslDiff(w, w.stop, false, 'canceled'))
          w.stop = null
        } else {
          w.stop = makeTrigger(w, 'Stop Market')
          if (W.tpslCoins.includes(w.stop.coin)) W.pendingTpsl.push(tpslDiff(w, w.stop, true))
        }
      }
    }

    if (ev.length) {
      hit('grpcTrades', ev.length * 450)
      handlers.onFills(ev)
    }
    if (W.pendingTpsl.length) {
      const diffs = W.pendingTpsl
      W.pendingTpsl = []
      hit('grpcTpsl', diffs.length * 130)
      handlers.onTpsl({ snapshot: false, coins: W.tpslCoins, diffs })
    }
  }

  function emitAllMids() {
    handlers.onMarks(W.coins.map((c) => [c.coin, c.px]), 'mids')
    hit('info', 60_000)
  }

  // ---- backend interface --------------------------------------------------
  function start(h) {
    if (running) return
    running = true
    handlers = h
    buildWorld()
    emitAllMids()
    timers.push(setInterval(tick, TICK_MS))
    timers.push(setInterval(emitAllMids, cfg.midsPollMs))
  }
  function stop() {
    running = false
    for (const t of timers) clearInterval(t)
    timers = []
    handlers = null
  }
  async function seedCandidates() {
    hit('sql', 50_000)
    return { users: W.order.slice(0, cfg.seedLimit), source: 'sim' }
  }
  function stateOf(w) {
    const zero = { accountValue: '0.0', totalNtlPos: '0.0', totalRawUsd: '0.0', totalMarginUsed: '0.0' }
    if (!w || !w.pos.length) return { marginSummary: zero, crossMarginSummary: zero, crossMaintenanceMarginUsed: '0.0', withdrawable: '0.0', assetPositions: [], time: Date.now() }
    let ntl = 0
    let upnl = 0
    let margin = 0
    const assetPositions = w.pos.map((p) => {
      const c = W.px.get(p.coin)
      const value = Math.abs(p.szi) * c.px
      const u = p.szi * (c.px - p.entryPx)
      ntl += value
      upnl += u
      margin += value / p.lev
      return { type: 'oneWay', position: { coin: p.coin, szi: fmt(p.szi), leverage: { type: p.cross ? 'cross' : 'isolated', value: p.lev }, entryPx: fmt(p.entryPx), positionValue: fmt(value), unrealizedPnl: fmt(u), returnOnEquity: fmt(u / (value / p.lev)), liquidationPx: fmt(p.liqPx), marginUsed: fmt(value / p.lev), maxLeverage: c.maxLev } }
    })
    const ms = { accountValue: fmt(Math.max(0, w.equity + upnl)), totalNtlPos: fmt(ntl), totalRawUsd: fmt(w.equity), totalMarginUsed: fmt(margin) }
    return { marginSummary: ms, crossMarginSummary: ms, crossMaintenanceMarginUsed: fmt(margin / 2), withdrawable: '0.0', assetPositions, time: Date.now() }
  }
  // `watch` in sim: any address a visitor types exists, with a position sized
  // by its last hex digits, so the lookup path can be exercised without
  // credentials. Addresses ending in 0 have no position, ending in 1 a tiny one.
  function conjure(a) {
    if (W.wallets.has(a) || W.gone.has(a) || !/^0x[0-9a-f]{40}$/.test(a)) return
    const last = a.slice(-1)
    if (last === '0') return
    const k = parseInt(a.slice(-6, -1), 16) / 0xfffff
    makeWallet(last === '1' ? 2_500 : 40_000 * Math.pow(60, k), a)
  }
  async function fetchStates(addrs, opt) {
    // SIM_FAIL_STATES=N: the first N batch calls fail, to exercise the relay's retry and give-up paths
    if (++statesCalls <= cfg.simFailStates) throw new Error(`simulated failure ${statesCalls} of ${cfg.simFailStates}`)
    const out = new Map()
    if (opt?.watch) addrs.forEach(conjure)
    for (const a of addrs) out.set(a, stateOf(W.wallets.get(a)))
    hit('batchStates', addrs.length * 3_200)
    return out
  }
  function setBboCoins(want) {
    if (running && want.length) W.bboCoins = want.slice(0, Math.max(0, cfg.bboMaxCoins))
  }
  // Same rule as live (stream.js): the coins are chosen once and kept; they
  // change only when fewer than half of the lit houses are covered and
  // TPSL_RESUB_MIN_MS has passed.
  function setTpslCoins(ranked) {
    if (!running) return
    const next = chooseTpslCoins(W.tpslCoins.length ? { coins: W.tpslCoins, subscribedAt: W.tpslAt } : null, ranked, { maxCoins: cfg.tpslMaxCoins, resubMinMs: cfg.tpslResubMinMs })
    if (!next) return
    W.tpslCoins = next
    W.tpslAt = Date.now()
    const coins = W.tpslCoins
    const world = W
    // like the real stream: a snapshot of every resting trigger on these coins.
    // Sent as two messages, both flagged `snapshot`, so the engine's handling
    // of a snapshot that arrives in pieces is always exercised.
    setTimeout(() => {
      if (!running || W !== world) return
      const diffs = []
      for (const w of W.wallets.values()) for (const k of ['stop', 'tp']) if (w[k] && coins.includes(w[k].coin)) diffs.push(tpslDiff(w, w[k], true))
      hit('grpcTpsl', diffs.length * 130, 2)
      const half = Math.ceil(diffs.length / 2)
      handlers.onTpsl({ snapshot: true, first: true, coins, diffs: diffs.slice(0, half) })
      handlers.onTpsl({ snapshot: true, first: false, coins, diffs: diffs.slice(half) })
    }, 300)
  }
  async function fetchBackstory(addrs) {
    hit('sql', 4_000)
    const out = new Map()
    for (const a of addrs) {
      const h = parseInt(a.slice(2, 10), 16)
      const liqs = [0, 0, 0, 0, 1, 1, 2, 3, 5, 9, 14, 27][h % 12]
      out.set(a, {
        name: h % 7 === 0 ? NAMES[(h >>> 3) % NAMES.length] : null,
        liqsYear: liqs,
        liqUsdYear: liqs ? Math.round(liqs * (20_000 + (h % 977) * 900)) : 0,
        lastLiq: liqs ? Math.min(Date.now(), Date.UTC(cfg.backstoryYear, (h >>> 4) % 12, 1 + ((h >>> 8) % 27))) : null,
      })
    }
    return out
  }
  // 24 hours of liquidations in ten-minute buckets, like the live query, so
  // the engine's aging of the total runs in sim too. The sum is fixed.
  async function fetchLiqBaseline() {
    hit('sql', 300)
    const asof = Date.now()
    const first = Math.floor((asof - 86_400_000) / 600_000) * 600_000
    const buckets = []
    for (let i = 0; i < 145; i++) buckets.push([first + i * 600_000, 97 + (i === 0 ? 40 : 0), 236_263 + (i === 0 ? 100_017 : 0)])
    return { asof, count: buckets.reduce((a, b) => a + b[1], 0), usd: buckets.reduce((a, b) => a + b[2], 0), buckets, bucketMs: 600_000 }
  }

  // Debug hooks used by the engine's command handler. Returning true means
  // "handled in the world", so the next state refresh will show it.
  function debug(m) {
    const w = W?.wallets.get(m.addr)
    if (!running || !w) return false
    if (m.cmd === 'wipe') {
      w.pos = []
      w.equity = 0
      dropTriggers(w, 'reduceOnlyCanceled')
      kill(w)
      const ev = []
      spawnReplacement(ev)
      handlers.onFills(ev)
      return true
    }
    if (m.cmd === 'close') {
      const ev = []
      closeAll(w, ev)
      handlers.onFills(ev)
      return true
    }
    if (m.cmd === 'setRisk') {
      if (!w.pos.length) return false
      pin(w, m.dist, m.pos) // pos: a test asks for another position to become the riskiest
      return true
    }
    return false
  }

  return { mode: 'sim', start, stop, sources, seedCandidates, fetchStates, fetchBackstory, fetchLiqBaseline, setBboCoins, setTpslCoins, debug }
}
