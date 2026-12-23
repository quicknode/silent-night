// Silent Night: engine checks.
//
//   npm run check
//
// No network and no credentials: the engine (village.js) runs against a stub
// backend, and the stream rules (stream.js) against fake streams. These are
// the credit-safety rules that a smoke test cannot reach, because a real
// endpoint will not fail on demand:
//
//   - the seed batch is tried six times with a growing pause, then given up
//   - a stream that keeps dropping keeps backing off; a TP/SL stream may buy
//     its snapshot three times per window and then stays off
//   - the TP/SL coins are chosen once and change only under the stated rule
//   - fill-triggered refreshes have a hard cap, urgent ones included
//   - a TP/SL snapshot that arrives in pieces loses nothing
//   - a house whose riskiest position changes is sent again
//   - the 24 hour liquidation total ages between two baselines
//   - the verified pool survives a relay restart
//   - nothing is streamed while a failed seed batch waits; a kept pool that
//     yields no house is thrown away; a full watch list is known without a call
//   - other people's text is cleaned on whole characters; a fill whose user is
//     not an address goes nowhere
//   - a stream whose open() throws backs off like any other failure
//   - what a debug command forces on a live relay is marked synthetic and
//     kept out of the real figures
//   - the simulator's houses go dark on the stated schedule
//   - the two rooms: who is in which, the idle grace, the cap on starts of
//     the live room, and that lookups and debug commands never cross
//   - stats.btc, stats.top and stats.trades1s from the trades stream, per room;
//     tape from FLAKE_USD; the carry of closed profit that was not forwarded
//   - the audit of spend and secrets: a yes or a no in the environment and
//     nothing else; which handshake is let in and how far; a connection that
//     sends nothing is closed; the caps survive a restart; the refusal names
//     the wait that applies; a credential cut in two never reaches a log line
//   - a deployed relay (gate.js): the ticket (good once, and not when it is
//     expired, used, altered, signed by another relay or absurdly long), the
//     proxy secret compared, sessions per visitor and minute in bounded
//     memory, what a visitor is counted by, the two HTTP routes, the settings
//     that stop the relay, and that no line it prints holds the secret
//
// One check starts the relay itself for a moment, on this machine only, to read
// the lines it prints when it starts: CHECK_PORT (default: any free port).

import { EventEmitter } from 'node:events'
import { spawn, spawnSync } from 'node:child_process'
import { createHmac, randomBytes } from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { createVillage, backstoryYearFor, seedBackoffMs, cleanText, waitText, DEBUG_COMMANDS, DEBUG_MAX } from './village.js'
import { subscribe, snapshotBudget, chooseTpslCoins } from './stream.js'
import { createSimBackend, simDirector, SIM_FIRST_OUT_S, SIM_NEXT_OUT_S, SIM_FRONT_ROW, SIM_STEPS } from './sim.js'
import { createRooms, MODE_GAP_MS, WATCH_PER_CONN } from './rooms.js'
import { flagValue, readSwitch, makeAccess, makeRefusalLog, seatFree, hasNoOrigin, makeScrub, crashLine, contained, keyMatches } from './guard.js'
import { readHost, isLoopbackAddr, visitorKey, makeTickets, makeWindowLimiter, makeTally, makeApi, overBuffered, debugOn, PROXY_HEADER, CLIENT_IP_HEADER, MIN_PROXY_SECRET, TICKET_TTL_MS, MAX_TICKET_CHARS } from './gate.js'
import { makeCache, keptTimes, timesInWindow } from './cache.js'
import { createLiveBackend } from './live.js'

const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const results = []
const check = (name, ok, detail = '') => {
  results.push({ name, ok: Boolean(ok), detail })
  console.log(`  ${ok ? 'ok  ' : 'FAIL'}  ${name}${detail ? `  [${detail}]` : ''}`)
}
const until = async (pred, ms = 3000) => {
  const t0 = Date.now()
  while (Date.now() - t0 < ms) {
    if (pred()) return true
    await sleep(10)
  }
  return false
}

// ---- a small world ---------------------------------------------------------
const addr = (i) => '0x' + i.toString(16).padStart(40, '0')
const pos = (coin, szi, px, liqPx, lev = 10) => ({ position: { coin, szi: String(szi), entryPx: String(px), positionValue: String(Math.abs(szi) * px), liquidationPx: liqPx == null ? null : String(liqPx), leverage: { type: 'cross', value: lev } } })
const state = (positions, accountValue = 50_000) => ({ marginSummary: { accountValue: String(accountValue) }, assetPositions: positions })

function makeCfg(over = {}) {
  return {
    mode: 'live', houses: 4, farMax: 6, seedLimit: 20, minNotional: 10_000, creditsPerState: 10,
    houseRefreshMs: 3_600_000, farRefreshMs: 3_600_000, poolReuseMs: 1_800_000, reserveRefresh: 0,
    fillRefreshDebounceMs: 0, fillRefreshCooldownMs: 0, fillRefreshPerMin: 3, fillRefreshUrgentPerMin: 2,
    midsPollMs: 3_600_000, bboMaxCoins: 0, tradeMarks: false, tpslMaxCoins: 4, tpslResubMinMs: 1_800_000,
    riskMs: 30, statsMs: 3_600_000, tapeUsd: 250_000, megaUsd: 1_000_000, liqMinUsd: 0, fillMaxPerSec: 3, discoverMinUsd: 50_000,
    darkMs: 3_600_000, asleepMs: 3_600_000, farDarkMs: 3_600_000, watchMax: 4, liqDarkFrac: 0.2, banMs: 1_800_000,
    backstory: false, backstoryReserve: 0, liqBaselineMs: 3_600_000, discoverWarmupMs: 20_000, backstoryYear: 2026,
    ...over,
  }
}
// 12 wallets, largest first. Wallet i holds BTC long (10% from liquidation at a mark of 100)
// and ETH long (12% away at a mark of 50).
function makeWorld(n = 12) {
  const states = new Map()
  for (let i = 0; i < n; i++) states.set(addr(i + 1), state([pos('BTC', 1_000 - i * 50, 100, 90), pos('ETH', 200, 50, 44)]))
  return states
}
function makeBackend(states, over = {}) {
  const b = {
    handlers: null, failStates: 0, statesCalls: [], tpsl: [], baseline: null,
    start(h) { b.handlers = h },
    stop() { b.handlers = null },
    sources: () => ({ s: {}, credits: { api: 0, sql: 0 } }),
    seedCandidates: async () => ({ users: [...states.keys()], source: 'sim' }),
    async fetchStates(addrs) {
      b.statesCalls.push(addrs.length)
      if (b.failStates-- > 0) throw new Error('upstream down')
      return new Map(addrs.map((a) => [a, states.get(a) ?? state([])]))
    },
    fetchBackstory: async () => new Map(),
    fetchLiqBaseline: async () => b.baseline,
    setBboCoins() {},
    setTpslCoins(ranked) { b.tpsl.push(ranked) },
    ...over,
  }
  return b
}
function makeVillage({ cfg = makeCfg(), states = makeWorld(), backend = makeBackend(states), ...rest } = {}) {
  const msgs = []
  const logs = []
  const village = createVillage({ cfg, backend, broadcast: (m) => msgs.push(m), log: (s) => logs.push(s), ...rest })
  return { village, backend, msgs, logs, cfg, states }
}
let tid = 0
const fill = (user, coin, side, px, usd, extra = {}) => [user, { coin, px: String(px), sz: String(usd / px), side, time: Date.now(), dir: side === 'A' ? 'Close Long' : 'Open Long', closedPnl: '0', oid: ++tid, tid: ++tid, crossed: true, ...extra }]

// ---------------------------------------------------------------------------
async function seedRetry() {
  console.log('\nseed batch retry (S1)')
  const ladder = [0, 1, 2, 3, 4].map(seedBackoffMs)
  check('the pause grows from 10 s to 5 min', ladder[0] === 10_000 && ladder[4] === 300_000 && ladder.every((x, i) => i === 0 || x > ladder[i - 1]), ladder.map((x) => Math.round(x / 1000) + ' s').join(', '))

  const waits = []
  const a = makeVillage({ seedAttempts: 6, seedBackoff: (i) => (waits.push(i), 5) })
  a.backend.failStates = 99
  let err = null
  await a.village.start().catch((e) => (err = e))
  check('a seed batch that keeps failing is tried exactly 6 times', a.backend.statesCalls.length === 6, `${a.backend.statesCalls.length} calls, pauses asked for attempts ${waits.join(',')}`)
  check('then start() gives up with code "unreachable"', err && err.code === 'unreachable', err ? err.message : 'start() resolved')
  check('clients were told about every retry', a.msgs.filter((m) => m.t === 'status' && /trying again/.test(m.detail)).length === 5)
  a.village.stop()
  await sleep(40)
  check('no further call after giving up', a.backend.statesCalls.length === 6)

  const b = makeVillage({ seedAttempts: 6, seedBackoff: () => 5 })
  b.backend.failStates = 2
  await b.village.start()
  check('a seed batch that recovers on the third try builds the village', b.village.phase() === 'ready' && b.backend.statesCalls.length === 3, `${b.backend.statesCalls.length} calls`)
  b.village.stop()
}

async function chunkedSnapshot() {
  console.log('\nTP/SL snapshot in pieces (S5)')
  const v = makeVillage()
  await v.village.start()
  const houses = v.msgs.find((m) => m.t === 'village').houses
  const [h0, h1] = houses
  const stop = (h, oid) => ({ user: h.addr.toUpperCase().replace('0X', '0x'), oid, diff_type: 'TPSL_DIFF_TYPE_ADD', coin: 'BTC', side: 'A', trigger_px: '95', order_type: 'Stop Market' })
  v.msgs.length = 0
  v.backend.handlers.onTpsl({ snapshot: true, first: true, coins: ['BTC'], diffs: [stop(h0, 1)] })
  await sleep(120)
  check('nothing is announced while the snapshot may still be arriving', v.msgs.filter((m) => m.t === 'stop').length === 0)
  v.backend.handlers.onTpsl({ snapshot: true, first: false, coins: ['BTC'], diffs: [stop(h1, 2)] })
  v.backend.handlers.onTpsl({ snapshot: false, coins: ['BTC'], diffs: [] })
  const stops = v.msgs.filter((m) => m.t === 'stop')
  const of = (h) => stops.filter((m) => m.id === h.id)
  check('the stop from the first piece survives the second piece', of(h0).length === 1 && of(h0)[0].hasStop === true, JSON.stringify(of(h0)))
  check('the stop from the second piece is known too', of(h1).length === 1 && of(h1)[0].hasStop === true, JSON.stringify(of(h1)))
  check('houses without a stop read false, not unknown', stops.filter((m) => m.hasStop === false).length === houses.length - 2)
  // a new snapshot after a reconnect starts over
  v.msgs.length = 0
  v.backend.handlers.onTpsl({ snapshot: true, first: true, coins: ['BTC'], diffs: [stop(h1, 2)] })
  v.backend.handlers.onTpsl({ snapshot: false, coins: ['BTC'], diffs: [] })
  check('a snapshot after a resubscribe replaces the old one', v.msgs.some((m) => m.t === 'stop' && m.id === h0.id && m.hasStop === false))
  // the stream is switched off: nothing is known any more
  v.msgs.length = 0
  v.backend.handlers.onTpslOff()
  check('when the stream is switched off every stop reads null', v.msgs.filter((m) => m.t === 'stop').length >= 2 && v.msgs.filter((m) => m.t === 'stop').every((m) => m.hasStop === null))
  v.village.stop()
}

async function riskiestChange() {
  console.log('\nriskiest position changes (m1)')
  const v = makeVillage()
  await v.village.start()
  const h = v.msgs.find((m) => m.t === 'village').houses[0]
  check('the house starts with BTC as its riskiest position', h.risk.coin === 'BTC' && Math.abs(h.risk.dist - 0.1) < 1e-6 && h.risk.notional === 100_000, JSON.stringify(h.risk))
  v.msgs.length = 0
  v.backend.handlers.onMarks([['ETH', 48.5]], 'mids') // ETH is now 9.3% from its liquidation price, BTC still 10%
  await until(() => v.msgs.some((m) => m.t === 'house' && m.house.id === h.id))
  const m = v.msgs.find((x) => x.t === 'house' && x.house.id === h.id)
  check('a silent house refresh carries the new coin, side, leverage and liquidation price', m && m.reason === 'refresh' && m.house.risk.coin === 'ETH' && m.house.risk.liqPx === 44 && m.house.risk.lev === 10 && m.house.risk.side === 'long', m ? JSON.stringify(m.house.risk) : 'no house message')
  const before = v.msgs.filter((x) => x.t === 'house').length
  await sleep(150)
  check('and it is sent once, not on every tick', v.msgs.filter((x) => x.t === 'house').length === before, `${before} house messages`)
  v.village.stop()
}

async function fillRefreshCap() {
  console.log('\nfill refresh hard cap (m7)')
  const v = makeVillage({ cfg: makeCfg({ houses: 8, farMax: 2 }) })
  await v.village.start()
  const houses = v.msgs.find((m) => m.t === 'village').houses
  const seedCalls = v.backend.statesCalls.length
  // every house fills; three of them are also partly liquidated, which makes their refresh urgent
  const ev = houses.map((h) => fill(h.addr, 'BTC', 'A', 100, 500))
  for (const h of houses.slice(0, 3)) ev.push(fill(h.addr, 'BTC', 'A', 100, 300, { liquidation: { liquidatedUser: h.addr, method: 'market' } }))
  v.backend.handlers.onFills(ev)
  await sleep(1300)
  const refreshed = v.backend.statesCalls.slice(seedCalls).reduce((a, n) => a + n, 0)
  check('8 houses want a refresh, 3 of them urgently: 3 + 2 addresses are refreshed, no more', refreshed === 5, `${refreshed} addresses in ${v.backend.statesCalls.length - seedCalls} calls (FILL_REFRESH_PER_MIN=3, FILL_REFRESH_URGENT_PER_MIN=2)`)
  v.backend.handlers.onFills(houses.map((h) => fill(h.addr, 'BTC', 'A', 100, 500, { liquidation: { liquidatedUser: h.addr, method: 'market' } })))
  await sleep(1300)
  const again = v.backend.statesCalls.slice(seedCalls).reduce((a, n) => a + n, 0)
  check('more urgent refreshes inside the same minute get nothing', again === 5, `${again} addresses`)
  v.village.stop()
}

async function darkHouse() {
  console.log('\na dark house carries no stale numbers (m3)')
  const v = makeVillage()
  await v.village.start()
  const h = v.msgs.find((m) => m.t === 'village').houses[0]
  v.msgs.length = 0
  v.backend.handlers.onFills([fill(h.addr, 'BTC', 'A', 100, 90_000, { liquidation: { liquidatedUser: h.addr, method: 'market' } })])
  const m = v.msgs.find((x) => x.t === 'house' && x.house.id === h.id)
  const d = m && m.house
  check('the house goes dark', d && d.state === 'dark' && m.reason === 'liquidated')
  check('account value, PnL and positions are no longer sent', d && d.accountValue === 0 && d.uPnl === 0 && d.positions.length === 0 && d.nPositions === 0, d ? `accountValue ${d.accountValue}, positions ${d.positions.length}` : '')
  check('what was liquidated is', d && d.liquidated && d.liquidated.coin === 'BTC' && d.liquidated.side === 'long' && d.liquidated.notional === 90_000, d ? JSON.stringify(d.liquidated) : '')
  v.village.stop()
}

async function baselineAges() {
  console.log('\nthe 24 hour total ages (m6)')
  const v = makeVillage()
  const t = Date.now()
  // the old bucket leaves the 24 hours 400 ms from now
  v.backend.baseline = { asof: t, count: 6, usd: 6_000, bucketMs: 600_000, buckets: [[t - 86_400_000 - 600_000 + 400, 1, 1_000], [t - 3_600_000, 5, 5_000]] }
  await v.village.start()
  const stats = () => v.village.snapshot().find((m) => m.t === 'stats')
  const s0 = stats()
  check('with a SQL baseline the source is sql+live', s0.liq24hSource === 'sql+live' && s0.liq24hUsd === 6_000 && s0.liq24hCount === 6, `${s0.liq24hUsd} in ${s0.liq24hCount}`)
  await sleep(600)
  const s1 = stats()
  check('a bucket older than 24 hours drops out without a new query', s1.liq24hUsd === 5_000 && s1.liq24hCount === 5, `${s1.liq24hUsd} in ${s1.liq24hCount}`)
  v.village.stop()
  const w = makeVillage()
  await w.village.start()
  const s2 = w.village.snapshot().find((m) => m.t === 'stats')
  check('without a baseline the source is live and the window starts at the start', s2.liq24hSource === 'live' && Math.abs(s2.liq24hSince - Date.now()) < 5_000, `since ${Date.now() - s2.liq24hSince} ms ago`)
  w.village.stop()
}

async function poolOnDisk() {
  console.log('\nthe pool survives a restart (m8)')
  let file = null
  const store = { load: () => file, save: (p) => (file = JSON.parse(JSON.stringify(p))) }
  const a = makeVillage({ store })
  await a.village.start()
  check('the pool is written when seeding completes', file && file.v === 1 && file.addrs.length === 10 && file.reserve.length === 2, file ? `${file.addrs.length} addresses, ${file.reserve.length} in reserve` : 'nothing saved')
  const builtAt = file.verifiedAt
  await sleep(60)
  a.village.stop()
  check("the pool's age counts from the stop, not from the cold start: the village kept it fresh while it ran", file.verifiedAt >= builtAt + 50 && Math.abs(file.verifiedAt - Date.now()) < 2_000, `${file.verifiedAt - builtAt} ms after it was built`)
  // a new process: nothing in memory, the file is all there is
  file.addrs.push('not an address', 42, '0xZZ')
  file.verifiedAt -= 20 * 60_000 // it stopped 20 minutes ago: inside POOL_REUSE_MS
  const b = makeVillage({ store })
  await b.village.start()
  const line = b.logs.find((l) => /resume: reusing the pool/.test(l)) || ''
  check('a new relay process resumes from the file', /kept on disk/.test(line) && b.backend.statesCalls[0] === 10, `first batch call: ${b.backend.statesCalls[0]} addresses (a cold start asks for ${b.states.size})`)
  check('anything in the file that is not an address is ignored', b.village.phase() === 'ready' && b.msgs.find((m) => m.t === 'village').houses.every((h) => /^0x[0-9a-f]{40}$/.test(h.addr)))
  check('a resume fetched every wallet again, so the pool is verified as of now', Math.abs(file.verifiedAt - Date.now()) < 2_000, `${Math.round((Date.now() - file.verifiedAt) / 1000)} s old`)
  b.village.stop()
  file.verifiedAt -= 2 * 3_600_000
  const c = makeVillage({ store })
  await c.village.start()
  check('a file older than POOL_REUSE_MS is not used', !c.logs.some((l) => /resume:/.test(l)) && c.backend.statesCalls[0] === c.states.size)
  c.village.stop()
}

function year() {
  console.log('\nbackstory year (m9)')
  const y = (s) => backstoryYearFor(new Date(s))
  check('the current UTC year from 1 February on', y('2027-02-01T00:00:00Z') === 2027 && y('2026-12-22T12:00:00Z') === 2026)
  check('the previous year while it is still January', y('2027-01-01T00:00:00Z') === 2026 && y('2027-01-31T23:59:59Z') === 2026)
}

// ---- the second audit ---------------------------------------------------------
async function seedPause() {
  console.log('\nnothing runs while a failed seed batch waits (N13, N14)')
  const calls = []
  const states = makeWorld()
  const backend = makeBackend(states)
  const start0 = backend.start
  const stop0 = backend.stop
  backend.start = (h) => (calls.push('start'), start0(h))
  backend.stop = () => (calls.push('stop'), stop0())
  let during = null
  const v = makeVillage({ states, backend, seedAttempts: 6, seedBackoff: () => (setTimeout(() => (during = backend.handlers), 10), 40) })
  backend.failStates = 2
  await v.village.start()
  check('the streams are stopped for each pause and started again after it', calls.join(' ') === 'start stop start stop start' && during === null && backend.handlers !== null, calls.join(' '))
  check('the village is built once the batch answers', v.village.phase() === 'ready')
  v.village.stop()
  check('a pause under a second is not announced as "0 s"', waitText(40) === 'under a second' && waitText(10_000) === '10 s' && !/in 0 s/.test(v.msgs.map((m) => m.detail || '').join('|')), v.msgs.find((m) => /trying again/.test(m.detail || ''))?.detail)

  // a pool file whose wallets all hold nothing: no village of 0 houses
  let file = { v: 1, verifiedAt: Date.now() - 60_000, addrs: Array.from({ length: 10 }, (_, i) => addr(900 + i)), reserve: [], seedSource: 'sql' }
  const store = { load: () => file, save: (x) => (file = JSON.parse(JSON.stringify(x))) }
  const w = makeVillage({ store })
  await w.village.start()
  const vm = w.msgs.filter((m) => m.t === 'village')
  check('a kept pool that yields no house is thrown away and the village is seeded afresh', w.village.phase() === 'ready' && vm.length === 1 && vm[0].houses.filter((h) => h.state === 'lit').length === 4 && w.backend.statesCalls.join(',') === '10,12', `batch calls: ${w.backend.statesCalls.join(', ')}; houses lit: ${vm[0]?.houses.filter((h) => h.state === 'lit').length}`)
  check('the file is replaced by the pool that worked', file.addrs.every((a) => w.states.has(a)))
  w.village.stop()
}

async function hostileText() {
  console.log('\nother people\'s text (N2, N3)')
  const fam = '\u{1F468}\u200D\u{1F469}\u200D\u{1F467}\u200D\u{1F466}'
  const cut = cleanText('a'.repeat(39) + fam + 'zz', 40)
  check('the 40 character cap never splits an emoji', cut === 'a'.repeat(39) + fam && cleanText('a'.repeat(40) + fam, 40) === 'a'.repeat(40) && !/[\ud800-\udbff]$/.test(cleanText('\u{1F600}'.repeat(60), 40)))
  check('a name of 40 wide emoji stays 40 characters', [...new Intl.Segmenter().segment(cleanText(fam.repeat(60), 40))].length <= 40 && cleanText(fam.repeat(60), 40).length <= 160)
  check('invisible and direction characters are removed', cleanText('ab\u061Ccd\u2028ef\u2029gh\u2060ij\u00ADkl\u202Emn\uFEFFop\u200Bq\u2066r\u200Es') === 'abcdefghijklmnopqrs')
  check('a joiner or selector outside an emoji is removed, inside one it stays', cleanText('al\u200Dice \u2764\uFE0F x\uFE0F') === 'alice \u2764\uFE0F x')
  check('half a surrogate pair and piled-up accents are removed', cleanText('x\uD83Dy\uDE00z') === 'xyz' && cleanText('Z' + '\u0301'.repeat(200) + 'algo').length === 7)
  check('blank look-alikes are removed: a name made of them is no name', cleanText('\u2800\u3164\u115F\uFFA0') === '' && cleanText('a\u2800b') === 'ab', JSON.stringify(cleanText('\u2800\u3164\u115F\uFFA0')))

  const v = makeVillage({ cfg: makeCfg({ tapeUsd: 1_000, discoverMinUsd: 1_000 }) })
  await v.village.start()
  const n0 = v.msgs.length
  const bad = '0x' + 'ab'.repeat(20) + '\u202E\u0007<img src=x>'.repeat(20)
  v.backend.handlers.onFills([fill(bad, 'BTC', 'B', 100, 900_000), fill(bad.toUpperCase(), 'BTC', 'A', 100, 900_000, { liquidation: { liquidatedUser: bad, method: 'market' } })])
  const good = addr(0xabc)
  v.backend.handlers.onFills([fill(good.toUpperCase().replace('0X', '0x'), 'BTC', 'B', 100, 900_000)])
  await sleep(60)
  const sent = v.msgs.slice(n0)
  const tapes = sent.filter((m) => m.t === 'tape')
  check('a fill whose user is not an address goes nowhere', !JSON.stringify(sent).includes('img src') && sent.every((m) => m.addr === undefined || /^0x[0-9a-f]{40}$/.test(m.addr)) && tapes.length === 1 && tapes[0].addr === good, `${tapes.length} tape message(s), addr ${tapes[0]?.addr?.slice(0, 12)}`)
  v.village.stop()
}

async function watchList() {
  console.log('\na full watch list is known without a call (F4)')
  const states = makeWorld(12)
  for (let i = 0; i < 6; i++) states.set(addr(500 + i), state([pos('BTC', 400, 100, 90)]))
  const backend = makeBackend(states, { seedCandidates: async () => ({ users: [...states.keys()].slice(0, 12), source: 'sim' }) })
  const v = makeVillage({ states, backend, cfg: makeCfg({ watchMax: 2 }) })
  await v.village.start()
  check('not full at the start', v.village.watchFull(addr(500)) === false)
  const r1 = await v.village.watch(addr(500))
  const r2 = await v.village.watch(addr(501))
  const before = backend.statesCalls.length
  check('full after WATCH_MAX wallets were added', r1.ok && r2.ok && v.village.watchFull(addr(502)) === true)
  const r3 = await v.village.watch(addr(502))
  check('the refusal itself makes no call', r3.reason === 'watch_full' && backend.statesCalls.length === before)
  v.village.stop()
}

async function openThrows() {
  console.log('\na stream whose open() throws (N11)')
  const logs = []
  let n = 0
  const opened = []
  const open = () => {
    n++
    if (n <= 3) throw new Error('channel could not be built')
    const c = new EventEmitter()
    c.cancel = () => {}
    opened.push(Date.now())
    return c
  }
  const tries = []
  let threw = null
  const onErr = (e) => (threw = e)
  process.once('uncaughtException', onErr)
  const t0 = Date.now()
  const realOpen = open
  const s = subscribe('t', () => (tries.push(Date.now() - t0), realOpen()), () => {}, { log: (l) => logs.push(l), baseMs: 20, maxMs: 200, healthyMs: 10_000 })
  await until(() => opened.length === 1, 2000)
  process.removeListener('uncaughtException', onErr)
  const gaps = tries.slice(1).map((x, i) => x - tries[i])
  check('nothing is thrown out of the reconnect timer', threw === null && opened.length === 1, `${tries.length} tries`)
  check('each failed open waits longer than the one before', gaps.length === 3 && gaps[0] >= 15 && gaps[1] > gaps[0] && gaps[2] > gaps[1], gaps.map((g) => g + ' ms').join(', '))
  check('the failure is logged without a stack', logs.length === 3 && logs.every((l) => /could not open/.test(l) && !/\n/.test(l)))
  s.stop()
}

// ---- stream rules ------------------------------------------------------------
function fakeStream() {
  const opened = []
  const open = () => {
    const c = new EventEmitter()
    c.cancel = () => {}
    c.at = Date.now()
    opened.push(c)
    return c
  }
  return { open, opened }
}

async function backoff() {
  console.log('\nstream reconnect backoff (S2)')
  const { open, opened } = fakeStream()
  // every stream delivers one message and dies 5 ms later
  const kill = setInterval(() => {
    const c = opened[opened.length - 1]
    if (c && !c.dead && Date.now() - c.at >= 5) {
      c.dead = true
      c.emit('data', {})
      c.emit('error', new Error('dropped'))
    }
  }, 2)
  const sub = subscribe('test', open, () => {}, { baseMs: 20, maxMs: 160, healthyMs: 400 })
  await sleep(700)
  clearInterval(kill)
  const gaps = opened.slice(1).map((c, i) => c.at - opened[i].at)
  check('a stream that delivers and dies keeps backing off (the pause is not reset by the first message)', gaps.length >= 4 && gaps.length <= 7 && gaps[3] >= 150, `pauses between opens: ${gaps.join(', ')} ms`)
  // now the stream stays up: after healthyMs the backoff is forgiven
  await sleep(900)
  const n = opened.length
  const live = opened[n - 1]
  const dropAt = Date.now()
  live.dead = true
  live.emit('error', new Error('dropped'))
  await until(() => opened.length > n, 1000)
  check('a stream that stayed up for healthyMs starts again from the shortest pause', Boolean(opened[n]) && opened[n].at - dropAt < 100, opened[n] ? `it had been up ${dropAt - live.at} ms; reopened ${opened[n].at - dropAt} ms after the drop` : 'not reopened')
  sub.stop()
}

async function budget() {
  console.log('\nTP/SL snapshot budget (S2)')
  const { open, opened } = fakeStream()
  let offs = 0
  const sub = subscribe('tpsl', open, () => {}, { baseMs: 5, maxMs: 5, healthyMs: 10_000, gate: snapshotBudget(3, 500), onOff: () => offs++ })
  const kill = setInterval(() => {
    const c = opened[opened.length - 1]
    if (c && !c.dead) {
      c.dead = true
      c.emit('error', new Error('dropped'))
    }
  }, 10)
  await sleep(350)
  check('a stream that keeps dropping is opened 3 times, then left off', opened.length === 3 && offs === 1 && sub.isOff(), `${opened.length} opens, switched off ${offs} time(s)`)
  await sleep(400)
  check('when the window has passed it is opened again', opened.length > 3 && opened.length <= 6, `${opened.length} opens after 750 ms (3 per 500 ms)`)
  clearInterval(kill)
  sub.stop()
  const n = opened.length
  await sleep(120)
  check('a stopped stream is not reopened', opened.length === n)
}

function coins() {
  console.log('\nTP/SL coin set (S3)')
  const opt = { maxCoins: 2, resubMinMs: 1_800_000 }
  const t = 10_000_000
  const first = chooseTpslCoins(null, [['BTC', 5], ['ETH', 3], ['SOL', 1]], opt, t)
  check('chosen at the first call: the top coins', first && first.join() === 'BTC,ETH')
  const st = { coins: first, subscribedAt: t }
  check('kept when the ranking shuffles but half the houses are still covered', chooseTpslCoins(st, [['SOL', 4], ['BTC', 3], ['ETH', 1]], opt, t + 3_600_000) === null)
  check('kept for 30 minutes even when coverage falls under half', chooseTpslCoins(st, [['SOL', 6], ['HYPE', 2], ['BTC', 1]], opt, t + 1_799_000) === null)
  const next = chooseTpslCoins(st, [['SOL', 6], ['HYPE', 2], ['BTC', 1]], opt, t + 1_800_000)
  check('changed when under half are covered and 30 minutes have passed', next && next.join() === 'SOL,HYPE')
  check('off when TPSL_MAX_COINS is 0', chooseTpslCoins(null, [['BTC', 5]], { maxCoins: 0, resubMinMs: 0 }, t) === null)
}

// ---- round C and D ---------------------------------------------------------------
async function forcedEvents() {
  console.log('\nforced events on a live relay are marked and kept out of the figures (M1, m1, m2)')
  const v = makeVillage({ cfg: makeCfg({ tapeUsd: 1_000, statsMs: 3_600_000 }) })
  await v.village.start()
  const vm = v.msgs.find((m) => m.t === 'village')
  const stats = () => v.village.snapshot().find((m) => m.t === 'stats')
  const [h0, h1, h2, h3] = vm.houses
  const lastHouse = (id) => v.msgs.filter((m) => m.t === 'house' && m.house.id === id).pop()
  v.backend.handlers.onMarks([['BTC', 100], ['ETH', 50]], 'mids')

  // a real liquidation first, of somebody who is not in the village: it counts
  v.backend.handlers.onFills([fill(addr(900), 'BTC', 'A', 100, 7_000, { liquidation: { liquidatedUser: addr(900), method: 'market' } }), fill(addr(902), 'BTC', 'B', 100, 3_000)])
  const s0 = stats()
  check('a real liquidation is in the 24 hour total', s0.liq24hCount === 1 && s0.liq24hUsd === 7_000, `${s0.liq24hUsd} in ${s0.liq24hCount}`)

  v.msgs.length = 0
  const a1 = v.village.command({ cmd: 'liquidate', id: h0.id })
  const liq = v.msgs.find((m) => m.t === 'liq' && m.id === h0.id)
  const dark = lastHouse(h0.id)
  check('liquidate: the liq message and the dark house both say synthetic', a1.ok && liq && liq.synthetic === true && dark && dark.house.state === 'dark' && dark.house.synthetic === true, liq ? `liq.synthetic ${liq.synthetic}, house.synthetic ${dark?.house.synthetic}` : 'no liq message')
  const a2 = v.village.command({ cmd: 'bigBuy', usd: 400_000 })
  const tape = v.msgs.find((m) => m.t === 'tape' && !m.liq)
  check('bigBuy: the print says synthetic', a2.ok && tape && tape.synthetic === true && tape.notional === 400_000, tape ? JSON.stringify(tape).slice(0, 120) : 'no tape message')
  const a3 = v.village.command({ cmd: 'profitFill', id: h1.id, usd: 900 })
  const fl = v.msgs.find((m) => m.t === 'fill' && m.id === h1.id)
  check('profitFill: the fill says synthetic', a3.ok && fl && fl.synthetic === true && fl.closedPnl === 900, fl ? JSON.stringify(fl).slice(0, 120) : 'no fill message')
  await sleep(1100) // the figures leave out the second still being filled
  const s1 = stats()
  check('none of it is in the 24 hour total or the buy share: $3,000 bought of $10,000 really traded', s1.liq24hCount === 1 && s1.liq24hUsd === 7_000 && s1.buyRatio === 0.3, `${s1.liq24hUsd} in ${s1.liq24hCount}, buy share ${s1.buyRatio}`)

  v.msgs.length = 0
  const a4 = v.village.command({ cmd: 'setRisk', id: h1.id, dist: 0.02, secs: 0.15 })
  const forced = lastHouse(h1.id)
  check('setRisk: the house is sent again at once, marked, with the forced distance', a4.ok && forced && forced.house.synthetic === true && forced.house.risk.dist === 0.02, forced ? `dist ${forced.house.risk.dist}, synthetic ${forced.house.synthetic}` : 'no house message')
  v.msgs.length = 0
  await until(() => lastHouse(h1.id), 1500)
  const back = lastHouse(h1.id)
  check('when the forced distance runs out the house is sent again without the mark', back && back.house.synthetic === undefined && back.house.risk.dist !== 0.02, back ? `dist ${back.house.risk.dist}, synthetic ${back.house.synthetic}` : 'no house message')

  v.msgs.length = 0
  const a5 = v.village.command({ cmd: 'sleep', id: h2.id })
  const asleep = lastHouse(h2.id)
  check('sleep: the sleeping house says synthetic', a5.ok && asleep && asleep.house.state === 'asleep' && asleep.house.synthetic === true)
  v.msgs.length = 0
  const a6 = v.village.command({ cmd: 'arrive', id: h2.id })
  const arr = lastHouse(h2.id)
  check('arrive: the arrival says synthetic, the wallet that moved in does not', a6.ok && arr && arr.reason === 'arrival' && arr.synthetic === true && arr.house.synthetic === undefined && arr.house.state === 'lit', arr ? `message.synthetic ${arr.synthetic}, house.synthetic ${arr.house.synthetic}` : 'no arrival')
  v.msgs.length = 0
  const f0 = vm.far.find((f) => f.state === 'lit')
  const a7 = v.village.command({ cmd: 'liquidate', far: f0.idx })
  const fliq = v.msgs.find((m) => m.t === 'liq' && m.farIdx === f0.idx)
  const fdark = v.msgs.find((m) => m.t === 'far' && m.idx === f0.idx)
  check('liquidate a far light: the liq message and the dark light say synthetic', a7.ok && fliq && fliq.synthetic === true && fdark && fdark.state === 'dark' && fdark.synthetic === true, fdark ? JSON.stringify(fdark).slice(0, 140) : 'no far message')
  const s2 = stats()
  check('the figures are still the real ones', s2.liq24hCount === 1 && s2.liq24hUsd === 7_000, `${s2.liq24hUsd} in ${s2.liq24hCount}`)
  v.village.stop()

  // the simulator: everything is simulated and the page says so once, so nothing is marked
  const s = makeVillage({ cfg: makeCfg({ mode: 'sim', tapeUsd: 1_000 }) })
  await s.village.start()
  const sh = s.msgs.find((m) => m.t === 'village').houses[0]
  s.msgs.length = 0
  s.village.command({ cmd: 'liquidate', id: sh.id })
  s.village.command({ cmd: 'bigSell', usd: 300_000 })
  check('in the simulator nothing is marked synthetic', s.msgs.some((m) => m.t === 'liq') && !s.msgs.some((m) => m.synthetic || m.house?.synthetic))

  // what a debug command may ask for: a room is shared, so its figures are held to a range
  s.msgs.length = 0
  const capped = s.village.command({ cmd: 'bigBuy', usd: 1e308 })
  const oddSizes = [Infinity, '1e999', -5, null, {}, [7], 'x', NaN, true].map((usd) => s.village.command({ cmd: 'bigSell', usd }))
  check('a debug trade past the cap is cut to it; a size that is no positive finite number gets the usual one', capped.ok && capped.usd === DEBUG_MAX.usd && oddSizes.every((a) => a.ok && Number.isFinite(a.usd) && a.usd < 1_000_000), `${capped.usd}; ${oddSizes.map((a) => a.usd).join(' ')}`)
  const lit = s.msgs.filter((m) => m.t === 'house').map((m) => m.house).concat(s.village.snapshot().find((m) => m.t === 'village')?.houses ?? []).find((h) => h.state === 'lit' && h.id !== sh.id)
  const oddPnl = lit ? [1e308, Infinity, '1e999'].map((usd) => s.village.command({ cmd: 'profitFill', id: lit.id, usd })) : []
  check('the same for a forced profit', oddPnl.length === 3 && oddPnl.every((a) => a.ok && Number.isFinite(a.closedPnl) && a.closedPnl <= DEBUG_MAX.usd), oddPnl.map((a) => a.closedPnl ?? a.error).join(' '))
  const oddDist = lit ? [1e308, Infinity, '1e999', -1, null, '', ' ', {}, [0], true, DEBUG_MAX.dist + 0.001].map((dist) => s.village.command({ cmd: 'setRisk', id: lit.id, dist })) : []
  check('setRisk: a distance outside 0 to the cap, or that is no number, is refused', oddDist.length === 11 && oddDist.every((a) => a.ok === false && /dist must be a number from 0 to/.test(a.error)), oddDist.map((a) => a.ok).join(' '))
  const finite = (x) => (typeof x === 'number' ? Number.isFinite(x) : x && typeof x === 'object' ? Object.values(x).every(finite) : true)
  check('every figure sent because of those commands is a finite number', s.msgs.length > 0 && s.msgs.every(finite) && s.village.snapshot().every(finite))

  // What JSON can carry where a number or a name belongs. Number() throws on an object whose toString
  // is not a function, and a relay that throws on a message stops for everybody: nothing here may throw.
  const threw = []
  let tried = 0
  for (const cmd of [...DEBUG_COMMANDS, 'nope']) {
    for (const f of HOSTILE_FIELDS) {
      for (const val of hostileValues()) {
        for (const base of [{}, { id: lit?.id }, { id: 0, far: 0 }]) {
          tried++
          try {
            s.village.command({ cmd, ...base, [f]: val })
          } catch (e) {
            threw.push(`${cmd} ${f}=${JSON.stringify(val)}: ${e.message}`)
          }
        }
      }
    }
  }
  check('no debug command throws on what JSON can carry: an object, a list or null where a number or a name belongs', tried > 2000 && threw.length === 0, threw.length ? `${threw.length} of ${tried}: ${threw.slice(0, 3).join('; ')}` : `${tried} commands`)
  check('and every figure sent after them is still a finite number', s.msgs.every(finite) && s.village.snapshot().every(finite))
  s.village.stop()
  void h3
}

async function schedule() {
  console.log('\nthe simulator\'s houses go dark on a schedule (round C item 5)')
  const N = 4000
  const d = simDirector(1225)
  const first = d.first()
  const gaps = Array.from({ length: N }, () => d.next())
  const mean = gaps.reduce((a, b) => a + b, 0) / N
  const bins = [0, 0, 0, 0, 0, 0]
  for (const g of gaps) bins[Math.min(5, Math.floor((g - SIM_NEXT_OUT_S[0]) / 10))]++
  check('the first goes dark 26 to 36 s after the village is built', first >= SIM_FIRST_OUT_S[0] && first <= SIM_FIRST_OUT_S[1] && SIM_FIRST_OUT_S[0] >= 25 && SIM_FIRST_OUT_S[1] <= 40, `${first.toFixed(1)} s with seed 1225`)
  check('then one every 60 to 120 s: never two inside 45 s', Math.min(...gaps) >= 60 && Math.max(...gaps) <= 120, `${N} draws: ${Math.min(...gaps).toFixed(1)} to ${Math.max(...gaps).toFixed(1)} s`)
  check('drawn evenly', Math.abs(mean - 90) < 1.5 && bins.every((b) => b > N / 6 * 0.85 && b < N / 6 * 1.15), `mean ${mean.toFixed(1)} s, per 10 s: ${bins.join(' ')}`)
  const again = simDirector(1225)
  const other = simDirector(7)
  check('the same seed gives the same times, another seed other times', again.first() === first && again.next() === gaps[0] && other.first() !== first)
  const danger = SIM_STEPS[0][0] - SIM_STEPS[1][0]
  const critical = SIM_STEPS[1][0]
  check('each is in danger for at least 10 s and critical for at least 4 s first', SIM_STEPS[0][1] < 0.08 && SIM_STEPS[0][1] >= 0.03 && SIM_STEPS[1][1] < 0.03 && danger >= 10 && critical >= 4, `danger ${danger} s at ${SIM_STEPS[0][1] * 100}%, critical ${critical} s from ${SIM_STEPS[1][1] * 100}%`)
  const houses = Array.from({ length: 32 }, (_, id) => ({ id }))
  const p = simDirector(1225)
  const picks = Array.from({ length: N }, () => p.pick(houses).id)
  const per = houses.map((h) => picks.filter((x) => x === h.id).length)
  let twice = 0
  for (let i = 1; i < N; i++) if (picks[i] < SIM_FRONT_ROW && picks[i - 1] < SIM_FRONT_ROW) twice++
  const front = picks.filter((x) => x < SIM_FRONT_ROW).length / N
  check('the front row is never chosen twice running, and every house has its turn', twice === 0 && Math.min(...per) > 0 && front < 0.5, `front row ${(front * 100).toFixed(0)}% of ${N}, each house ${Math.min(...per)} to ${Math.max(...per)} times`)
  const q = simDirector(1225)
  const q2 = simDirector(1225)
  q.pick([])
  q2.pick(houses)
  check('a pick always takes one draw, so the times do not depend on who was there', q.pick([]) === null && q.next() !== undefined && (() => { const a = simDirector(3), b = simDirector(3); a.pick([]); b.pick(houses); return a.next() === b.next() })())

  // the same director inside the simulator, on a schedule of a few seconds
  const cfg = makeCfg({
    mode: 'sim', houses: 12, farMax: 20, seedLimit: 100, simSeed: 1225, simSpeed: 1, simFailStates: 0, riskMs: 50, houseRefreshMs: 3_600_000, midsPollMs: 500, tradeMarks: true,
    fillRefreshPerMin: 0, fillRefreshUrgentPerMin: 0, tpslMaxCoins: 0, darkMs: 3_600_000,
    simSchedule: { first: [1.6, 1.8], next: [1.5, 1.6], steps: [[1.2, 0.055], [0.6, 0.016], [0.25, 0.005]] },
  })
  const backend = createSimBackend({ cfg })
  const v = makeVillage({ cfg, backend })
  const tStart = Date.now()
  await v.village.start()
  const ready = Date.now()
  const stamp = []
  const seen = (m) => stamp.push([Date.now() - ready, m])
  const orig = v.msgs.push.bind(v.msgs)
  v.msgs.push = (m) => (seen(m), orig(m))
  await sleep(5200)
  v.village.stop()
  const darks = stamp.filter(([, m]) => m.t === 'house' && m.reason === 'liquidated')
  const liqs = stamp.filter(([, m]) => m.t === 'liq' && m.tracked && m.id != null)
  check('in the simulator: the first house goes dark on time', darks.length >= 2 && darks[0][0] >= 1500 && darks[0][0] <= 2300, darks.length ? `at ${darks.map((d) => (d[0] / 1000).toFixed(2)).join(', ')} s (drawn 1.6 to 1.8, a tick is 0.25 s; ready ${ready - tStart} ms after start)` : 'no house went dark')
  const gap = darks.length >= 2 ? darks[1][0] - darks[0][0] : 0
  check('the next one follows after the drawn pause, not sooner', gap >= 1400 && gap <= 2100, `${(gap / 1000).toFixed(2)} s later`)
  const id0 = darks[0]?.[1].house.id
  const walk = stamp.filter(([t, m]) => m.t === 'house' && m.house.id === id0 && m.reason === 'refresh' && t < darks[0][0]).map(([t, m]) => [t, m.house.risk?.dist])
  const sawDanger = walk.some(([, d]) => d != null && d < 0.08 && d >= 0.03)
  const sawCritical = walk.some(([, d]) => d != null && d < 0.03)
  check('it was sent in danger, then critical, before it went dark (with the fill refresh budget at zero: a hint is its own path)', sawDanger && sawCritical, walk.map(([t, d]) => `${(t / 1000).toFixed(2)} s ${d == null ? '-' : (d * 100).toFixed(1) + '%'}`).join(', '))
  check('these are ordinary simulated liquidations: nothing is synthetic', liqs.length >= 2 && !stamp.some(([, m]) => m.synthetic || m.house?.synthetic))
  check('no two of them are the front row twice running here either', darks.length < 2 || !(darks[0][1].house.id < SIM_FRONT_ROW && darks[1][1].house.id < SIM_FRONT_ROW), darks.map((d) => 'house ' + d[1].house.id).join(', '))

  // a house whose price reaches its liquidation price off the schedule adds margin and stays
  const cfg2 = { ...cfg, simSchedule: { first: [600, 600], next: [600, 600], steps: SIM_STEPS } }
  const b2 = createSimBackend({ cfg: cfg2 })
  const w = makeVillage({ cfg: cfg2, backend: b2 })
  await w.village.start()
  const hs = w.msgs.find((m) => m.t === 'village').houses.filter((h) => h.state === 'lit')
  w.msgs.length = 0
  for (const h of hs.slice(0, 4)) b2.debug({ cmd: 'setRisk', addr: h.addr, dist: -0.01 }) // the price is already past it
  await sleep(900)
  const hit = w.msgs.filter((m) => m.t === 'liq' && m.tracked && m.id != null)
  const saved = hs.slice(0, 4).map((h) => w.msgs.filter((m) => m.t === 'house' && m.house.id === h.id).pop()).filter(Boolean)
  check('a house that touches its liquidation price off the schedule adds margin and stays lit', hit.length === 0 && saved.length === 4 && saved.every((m) => m.house.state === 'lit' && m.house.risk.dist >= 0.02), `${hit.length} liquidated, new distances ${saved.map((m) => (m.house.risk.dist * 100).toFixed(1) + '%').join(' ')}`)
  w.village.stop()
  // with the director off, the price decides, as for far lights
  const cfg3 = { ...cfg, simDirector: false }
  const b3 = createSimBackend({ cfg: cfg3 })
  const x = makeVillage({ cfg: cfg3, backend: b3 })
  await x.village.start()
  const hx = x.msgs.find((m) => m.t === 'village').houses.filter((h) => h.state === 'lit')[0]
  x.msgs.length = 0
  b3.debug({ cmd: 'setRisk', addr: hx.addr, dist: -0.01 })
  await sleep(700)
  check('SIM_DIRECTOR=0: a house is liquidated when the price says so', x.msgs.some((m) => m.t === 'liq' && m.id === hx.id))
  x.village.stop()
}

// A stand-in for a WebSocket: what the relay sent it, in order.
const sock = () => ({ readyState: 1, sent: [], send(d) { this.sent.push(JSON.parse(d)) }, close(code) { this.closed = code; this.readyState = 3 }, terminate() { this.cut = true } })
// What a client can put in a message where the relay expects a number, a name or an address.
const HOSTILE_FIELDS = ['id', 'far', 'coin', 'usd', 'mega', 'dist', 'pos', 'secs', 'addr', 'mode', 'cmd']
const hostileValues = () => ['{"toString":1}', '{"valueOf":1}', '{"toString":null,"valueOf":null}', '[{"toString":1}]', '[[]]', '[]', '{}', '{"length":5}', '{"__proto__":{"x":1}}', '""', '" "', '"0x"', '"__proto__"', 'null', 'true', '0', '-1', '1e400', '-1e400'].map((j) => JSON.parse(j))

function makeRooms({ modes = ['live', 'sim'], liveOff = null, startCap = { perHour: 3, gapMs: 1_000 }, debug = false, slowWatch = 0, startStore = null, silenceMs = 75_000, clock = { t: 1_000_000 }, logs = [] } = {}) {
  const made = {}
  const rooms = createRooms({
    modes, liveOff, startCap, startStore, silenceMs, now: () => clock.t, log: (mode, ...a) => logs.push(`${mode}: ${a.join(' ')}`),
    build(mode, { broadcast, log }) {
      const cfg = makeCfg({ mode, debug: mode === 'sim' || debug, idleGraceMs: 60, watchPerHour: 3, watchCacheMs: 300_000, minNotional: 10_000 })
      const states = makeWorld()
      // a wallet that is in neither village: wallet 77 holds a position in both worlds
      states.set(addr(77), state([pos('BTC', 900, 100, 90)]))
      const backend = makeBackend(states)
      const inner = backend.fetchStates
      backend.watchCalls = 0
      backend.fetchStates = async (addrs, opt) => {
        if (opt?.watch) {
          backend.watchCalls++
          if (slowWatch) await sleep(slowWatch)
        }
        return inner(addrs)
      }
      backend.seedCandidates = async () => ({ users: [...states.keys()].filter((a) => a !== addr(77)), source: 'sim' })
      const village = createVillage({ cfg, backend, broadcast, log })
      made[mode] = { cfg, backend, village }
      return { cfg, village, publicConfig: { debug: cfg.debug } }
    },
  })
  const ready = (mode) => until(() => rooms.peek(mode).phase === 'ready')
  const cmd = (ws, m) => rooms.message(ws, m)
  return { rooms, made, clock, ready, cmd, logs }
}
const types = (ws) => ws.sent.map((m) => m.t)
const lastAck = (ws, c) => ws.sent.filter((m) => m.t === 'ack' && m.cmd === c).pop()

async function twoRooms() {
  console.log('\ntwo rooms: join, switch, grace, the start cap, nothing crosses (round D)')
  const R = makeRooms()
  const { rooms, made, clock, ready, cmd } = R
  const a = sock()
  rooms.connect(a)
  await ready('live')
  const helloA = a.sent[0]
  check('a connection starts in the live room: hello first, with the room, the rooms and its session', helloA.t === 'hello' && helloA.mode === 'live' && helloA.modes.join() === 'live,sim' && helloA.session === rooms.peek('live').session && helloA.liveOff === undefined && a.sent.some((m) => m.t === 'village'), `${types(a).slice(0, 4).join(', ')}`)
  check('the simulator has not started: nobody is in it', rooms.peek('sim').phase === 'idle' && rooms.peek('sim').starts === 0 && made.sim.backend.handlers === null)
  check('the two rooms have sessions of their own', rooms.peek('live').session !== rooms.peek('sim').session && /^[0-9a-f-]{36}$/.test(rooms.peek('sim').session))

  // switch to the simulator
  const n0 = a.sent.length
  cmd(a, { cmd: 'mode', mode: 'sim' })
  await ready('sim')
  const after = a.sent.slice(n0)
  const helloS = after.find((m) => m.t === 'hello')
  check('switch: ack, then the hello of the other room, then its village', after[0].t === 'ack' && after[0].ok === true && after[0].mode === 'sim' && after[1] === helloS && helloS.mode === 'sim' && helloS.session === rooms.peek('sim').session && after.some((m) => m.t === 'village'), types({ sent: after }).slice(0, 4).join(', '))
  check('the connection is in one room only', rooms.peek('live').clients === 0 && rooms.peek('sim').clients === 1)
  const n1 = a.sent.length
  rooms.room('live').broadcast({ t: 'tape', coin: 'BTC' })
  made.live.backend.handlers?.onFills([fill(addr(901), 'BTC', 'B', 100, 900_000)])
  check('nothing from the room it left reaches it', a.sent.length === n1 || a.sent.slice(n1).every((m) => m.t !== 'tape'), `${a.sent.length - n1} messages`)

  // back inside the grace: no new start
  cmd(a, { cmd: 'mode', mode: 'live' })
  const tooSoon = lastAck(a, 'mode')
  check('a second switch inside 2 s is refused and nothing moves', tooSoon.ok === false && tooSoon.reason === 'rate_limited' && tooSoon.mode === 'sim' && tooSoon.retryMs > 0 && tooSoon.retryMs <= MODE_GAP_MS && rooms.peek('sim').clients === 1, JSON.stringify(tooSoon))
  clock.t += MODE_GAP_MS
  const n2 = a.sent.length
  cmd(a, { cmd: 'mode', mode: 'live' })
  const back = a.sent.slice(n2)
  check('back inside the idle grace: the live village is still running and is not started again', lastAck(a, 'mode').ok === true && rooms.peek('live').starts === 1 && rooms.peek('live').phase === 'ready' && back.some((m) => m.t === 'village') && back.find((m) => m.t === 'hello').session === helloA.session && back.find((m) => m.t === 'hello').phase === 'ready', `live starts: ${rooms.peek('live').starts}`)
  cmd(a, { cmd: 'mode', mode: 'live' })
  check('asking for the room it is in changes nothing', lastAck(a, 'mode').ok === true && lastAck(a, 'mode').same === true && a.sent.slice(n2).filter((m) => m.t === 'hello').length === 1)
  await sleep(140)
  check('the room that was left stops after its own grace, the other runs on', rooms.peek('sim').phase === 'idle' && made.sim.backend.handlers === null && rooms.peek('live').phase === 'ready')

  // the cap on starts of the live room
  clock.t += MODE_GAP_MS
  cmd(a, { cmd: 'mode', mode: 'sim' })
  await ready('sim')
  await sleep(140)
  check('the live room stops after its grace when its last connection has left', rooms.peek('live').phase === 'idle' && made.live.backend.handlers === null)
  // from here on the 2 s rule, tested above, is taken out of the way before each switch
  const sw = (ws, mode) => {
    ws.modeAt = -Infinity
    cmd(ws, { cmd: 'mode', mode })
  }
  clock.t = 1_000_000 + 900 // 0.9 s after the first start of the live room: inside LIVE_START_GAP_MS
  const n3 = a.sent.length
  sw(a, 'live')
  const capped = lastAck(a, 'mode')
  check('a start of the live room inside the gap is refused: the connection stays in the simulator, nothing is started', capped.ok === false && capped.reason === 'start_cap' && capped.mode === 'sim' && capped.retryMs > 0 && capped.retryMs <= 1_000 && rooms.peek('live').starts === 1 && rooms.peek('live').phase === 'idle' && rooms.peek('sim').clients === 1 && !a.sent.slice(n3).some((m) => m.t === 'hello'), JSON.stringify(capped))
  const b = sock()
  rooms.connect(b)
  check('a new connection at that moment is put in the simulator and told why', b.sent[0].t === 'hello' && b.sent[0].mode === 'sim' && b.sent[0].refused?.mode === 'live' && b.sent[0].refused.reason === 'start_cap' && b.sent[0].refused.retryMs > 0 && rooms.peek('live').starts === 1, JSON.stringify(b.sent[0].refused))
  rooms.close(b)
  clock.t = 1_000_000 + 60_000
  sw(a, 'live')
  await ready('live')
  check('after the gap it starts: start 2', lastAck(a, 'mode').ok === true && rooms.peek('live').starts === 2)
  // a third start, then the hourly cap
  clock.t += 60_000
  sw(a, 'sim')
  await sleep(140)
  sw(a, 'live')
  await ready('live')
  const third = rooms.peek('live').starts
  clock.t += 60_000
  sw(a, 'sim')
  await sleep(140)
  sw(a, 'live')
  const hourly = lastAck(a, 'mode')
  check('the cap for an hour (3 here) holds whatever the gap: the fourth start is refused', third === 3 && rooms.peek('live').starts === 3 && hourly.ok === false && hourly.reason === 'start_cap' && hourly.retryMs > 3_000_000 && rooms.peek('live').phase === 'idle', `${rooms.peek('live').starts} starts, then: ${hourly.error}, retry in ${Math.round(hourly.retryMs / 60_000)} min`)
  clock.t = 1_000_000 + 3_600_000 + 1
  sw(a, 'live')
  await ready('live')
  check('an hour after the first start one more is allowed', lastAck(a, 'mode').ok === true && rooms.peek('live').starts === 4)
  rooms.stopAll()

  // lookups and debug commands never cross
  const Q = makeRooms({ slowWatch: 60 })
  const c = sock()
  Q.rooms.connect(c, 'sim')
  await Q.ready('sim')
  check('a connection that asks for the simulator as it connects never starts the live room', c.sent[0].mode === 'sim' && Q.rooms.peek('live').starts === 0 && Q.made.live.backend.handlers === null && Q.made.live.backend.statesCalls.length === 0)
  const e = sock()
  Q.rooms.connect(e, 'somewhere')
  await Q.ready('live')
  check('an unknown room in the request is ignored: the default', e.sent[0].mode === 'live')
  Q.cmd(c, { cmd: 'watch', addr: addr(77) })
  await until(() => lastAck(c, 'watch'))
  const w1 = lastAck(c, 'watch')
  check('a lookup in the simulator is answered by the simulator and never calls out', w1.ok === true && Q.made.sim.backend.watchCalls === 1 && Q.made.live.backend.watchCalls === 0 && Q.rooms.peek('live').lookups === 0 && Q.rooms.peek('sim').lookups === 1, `sim backend ${Q.made.sim.backend.watchCalls} lookup, live backend ${Q.made.live.backend.watchCalls}`)
  check('and the wallet is a light in the simulator only', Q.made.sim.village.locate(addr(77)) !== null && Q.made.live.village.locate(addr(77)) === null)
  // the same connection, moved to the live room, still has its whole allowance there
  Q.clock.t += 5_000
  Q.cmd(c, { cmd: 'mode', mode: 'live' })
  Q.cmd(c, { cmd: 'watch', addr: addr(77) })
  await until(() => c.sent.filter((m) => m.t === 'ack' && m.cmd === 'watch').length === 2)
  check('the live room counts its own lookups', lastAck(c, 'watch').ok === true && Q.made.live.backend.watchCalls === 1 && Q.rooms.peek('live').lookups === 1 && c.watch.live.n === 1 && c.watch.sim.n === 1)
  // switching rooms does not hand out a fresh allowance
  c.watch.live.n = WATCH_PER_CONN
  Q.clock.t += 5_000
  Q.cmd(c, { cmd: 'mode', mode: 'sim' })
  Q.clock.t += 5_000
  Q.cmd(c, { cmd: 'mode', mode: 'live' })
  Q.clock.t += 5_000
  Q.cmd(c, { cmd: 'watch', addr: addr(78) })
  await sleep(20)
  check('leaving and coming back does not reset a connection\'s lookups in the live room', lastAck(c, 'watch').ok === false && lastAck(c, 'watch').reason === 'limit_reached' && Q.made.live.backend.watchCalls === 1)
  // an answer that arrives after the connection has moved is dropped
  const g = sock()
  Q.rooms.connect(g, 'sim')
  Q.clock.t += 5_000
  Q.cmd(g, { cmd: 'watch', addr: addr(79) })
  Q.cmd(g, { cmd: 'mode', mode: 'live' })
  await sleep(150)
  check('a lookup answered after the connection has changed rooms is not delivered there', Q.made.sim.backend.watchCalls === 2 && !lastAck(g, 'watch') && g.sent.filter((m) => m.t === 'hello').pop().mode === 'live')
  // debug commands
  const lid = Q.made.live.village.snapshot().find((m) => m.t === 'village').houses[0].id
  Q.cmd(e, { cmd: 'liquidate', id: lid })
  const off = lastAck(e, 'liquidate')
  check('debug commands are refused in the live room without DEBUG=1', off.ok === false && /debug commands are off/.test(off.error))
  const h = sock()
  Q.rooms.connect(h, 'sim')
  await Q.ready('sim')
  Q.cmd(h, { cmd: 'liquidate', id: lid })
  const on = lastAck(h, 'liquidate')
  const liveHouse = Q.made.live.village.snapshot().find((m) => m.t === 'village').houses.find((x) => x.id === lid)
  const simHouse = Q.made.sim.village.snapshot().find((m) => m.t === 'village').houses.find((x) => x.id === lid)
  check('in the simulator they work, and act on that room only', on.ok === true && simHouse.state === 'dark' && liveHouse.state === 'lit', `sim house ${lid}: ${simHouse.state}, live house ${lid}: ${liveHouse.state}`)
  const liveStats = Q.made.live.village.snapshot().find((m) => m.t === 'stats')
  const simStats = Q.made.sim.village.snapshot().find((m) => m.t === 'stats')
  check('the rooms count for themselves', liveStats.dark === 0 && simStats.dark === 1 && liveStats.liq24hCount === 0 && simStats.liq24hCount >= 1, `live: ${liveStats.dark} dark, ${liveStats.liq24hCount} liquidations; sim: ${simStats.dark} dark, ${simStats.liq24hCount}`)
  e.sent.length = 0
  Q.cmd(e, { nothing: 1 })
  Q.cmd(e, null)
  Q.cmd(e, { cmd: 'ping' })
  check('a frame without a command is ignored, ping is answered', e.sent.filter((m) => m.t !== 'pong' && m.t !== 'ack').every((m) => m.t !== 'ack') && e.sent.some((m) => m.t === 'pong') && !e.sent.some((m) => m.t === 'ack'))
  Q.rooms.stopAll()

  // a relay with no credentials: one room, and it says why
  const S = makeRooms({ modes: ['sim'], liveOff: 'no_credentials' })
  const s = sock()
  S.rooms.connect(s, 'live')
  S.cmd(s, { cmd: 'mode', mode: 'live' })
  const no = lastAck(s, 'mode')
  check('with no credentials there is only the simulator, hello says why, and live is refused', s.sent[0].mode === 'sim' && s.sent[0].modes.join() === 'sim' && s.sent[0].liveOff === 'no_credentials' && no.ok === false && no.reason === 'no_credentials' && no.mode === 'sim', JSON.stringify(no))
  S.cmd(s, { cmd: 'mode', mode: 'moon' })
  check('a room that does not exist by name is refused', lastAck(s, 'mode').ok === false && lastAck(s, 'mode').reason === 'bad_mode')
  S.rooms.stopAll()
}

// ---- relay fields: btc, top, trades1s, FLAKE_USD, the carry ---------------------------
// A message is whatever JSON a client chose to send. rooms.message is where every one of them lands.
async function hostileMessages() {
  console.log('\nmessages the relay did not expect')
  for (const [name, opt, room] of [['the simulator room, debug commands on', { modes: ['sim'], liveOff: 'no_credentials' }, 'sim'], ['the live room, debug commands off', {}, 'live'], ['the live room with DEBUG=1', { debug: true }, 'live']]) {
    const R = makeRooms(opt)
    const ws = sock()
    R.rooms.connect(ws)
    await R.ready(room)
    const threw = []
    let tried = 0
    const give = (m) => {
      tried++
      try {
        R.cmd(ws, m)
      } catch (e) {
        threw.push(`${JSON.stringify(m).slice(0, 80)}: ${e.message}`)
      }
    }
    for (const whole of [null, 5, 'x', true, [], [[]], {}, ...hostileValues()]) give(whole)
    for (const cmd of ['ping', 'mode', 'watch', ...DEBUG_COMMANDS, 'nope']) for (const f of HOSTILE_FIELDS) for (const val of hostileValues()) give({ cmd, id: 0, [f]: val })
    await sleep(30) // a watch answers later: let whatever was started finish
    const n = ws.sent.length
    R.cmd(ws, { cmd: 'ping' })
    check(`${name}: no message throws, and a ping is still answered after ${tried} of them`, threw.length === 0 && ws.sent.slice(n).some((m) => m.t === 'pong'), threw.length ? `${threw.length}: ${threw.slice(0, 2).join('; ')}` : '')
    R.rooms.stopAll?.()
  }
  // and if one ever does throw, it ends at the handler it was thrown in
  const seen = []
  const ok = contained((a, b) => a + b, (e) => seen.push(e))
  const bad = contained(
    (m) => Number(m.usd),
    (e, m) => seen.push([e.constructor.name, m.cmd]),
  )
  const worse = contained(
    () => {
      throw new Error('first')
    },
    () => {
      throw new Error('second')
    },
  )
  let escaped = null
  let got
  try {
    got = [ok(2, 3), bad(JSON.parse('{"cmd":"bigBuy","usd":{"toString":1}}')), worse()]
  } catch (e) {
    escaped = e
  }
  check('contained(): a handler that throws ends there, the failure is told once with what it was given, and a failure handler that throws is dropped too', escaped === null && got[0] === 5 && got[1] === undefined && got[2] === undefined && seen.length === 1 && seen[0].join() === 'TypeError,bigBuy', escaped ? escaped.message : JSON.stringify(seen))
  const src = fs.readFileSync(path.join(path.dirname(fileURLToPath(import.meta.url)), 'relay.js'), 'utf8')
  check('relay.js runs each way in inside contained(): requests, new connections, messages and disconnects, and the handshake inside a try', /http\.createServer\([^\n]*, answerApi\)/.test(src) && /const answerApi = contained\(api,/.test(src) && /wss\.on\('connection', contained\(/.test(src) && /ws\.on\('message', contained\(/.test(src) && /ws\.on\('close', contained\(/.test(src) && /try \{\n\s+refused = mayConnect\(req\)\n\s+\} catch/.test(src))
}

async function relayFields() {
  console.log('\nrelay fields: stats.btc, stats.top, stats.trades1s, FLAKE_USD, the closed profit carry')
  const realNow = Date.now
  let T = Math.floor(realNow() / 1000) * 1000 + 100
  Date.now = () => T
  try {
    const v = makeVillage({ cfg: makeCfg({ tapeUsd: 100_000, flakeUsd: 50_000, riskMs: 3_600_000 }) })
    await v.village.start()
    const stats = () => v.village.snapshot().find((m) => m.t === 'stats')
    const on = v.backend.handlers
    T += 3_000
    const s0 = stats()
    check('btc: no BTC trade yet gives null for both, never a guess; top is null with no volume', s0.btc.r60 === null && s0.btc.r2 === null && s0.top === null && s0.trades1s === 0, JSON.stringify({ btc: s0.btc, top: s0.top, trades1s: s0.trades1s }))
    // one BTC trade a second for 70 s, the price rising 0.1 a second from 100
    const px = (i) => 100 + i * 0.1
    for (let i = 0; i < 70; i++) {
      on.onFills([fill(addr(800 + (i % 50)), 'BTC', 'B', px(i), 1_000)])
      if (i === 30) {
        T += 1_000
        const s30 = stats()
        check('btc: with 31 s of trades r2 is known and r60 is still null', s30.btc.r60 === null && s30.btc.r2 === round4((px(30) / px(28) - 1) * 100), JSON.stringify(s30.btc))
        T -= 1_000
      }
      T += 1_000
    }
    // the last trade was i = 69 in the second just ended
    const s1 = stats()
    const want60 = round4((px(69) / px(9) - 1) * 100), want2 = round4((px(69) / px(67) - 1) * 100)
    check('btc: r60 and r2 are the change from the last trade price 60 s and 2 s before, in percent', s1.btc.r60 === want60 && s1.btc.r2 === want2, `${JSON.stringify(s1.btc)}, expected r60 ${want60}, r2 ${want2}`)
    // a forced (synthetic) BTC print far off the price moves nothing; neither does an ETH trade
    on.onFills([fill(addr(900), 'BTC', 'B', 999, 1_000, { synthetic: true }), fill(addr(901), 'ETH', 'A', 50, 2_000)])
    T += 1_000
    const s2 = stats()
    check('btc: a forced print and other coins do not move it', s2.btc.r2 != null && s2.btc.r2 < 1 && s2.btc.r60 < 10, JSON.stringify(s2.btc))
    // BTC goes quiet: after more than 5 s with no BTC trade there is nothing current to measure
    T += 6_000
    on.onFills([fill(addr(902), 'ETH', 'A', 50, 2_000)])
    T += 1_000
    const s3 = stats()
    check('btc: no BTC trade for 7 s gives null for both', s3.btc.r60 === null && s3.btc.r2 === null, JSON.stringify(s3.btc))

    // top and trades1s
    const vols = [['BTC', 600_000], ['ETH', 300_000], ['SOL', 100_000], ['HYPE', 50_000], ['DOGE', 30_000], ['XRP', 15_000], ['AAVE', 5_000]]
    T += 1_000
    const batch = []
    for (const [c, u] of vols) batch.push(fill(addr(910), c, 'B', 1, u))
    on.onFills(batch)
    T += 1_000
    const s4 = stats()
    const sum = s4.top ? s4.top.reduce((a, r) => a + r[1], 0) : 2
    check('top: the five largest by dollar volume, largest first, shares of all volume rounded down', s4.top && s4.top.length === 5 && s4.top.map((r) => r[0]).join() === 'BTC,ETH,SOL,HYPE,DOGE' && sum <= 1 && s4.top[0][1] > 0.3 && s4.top[0][1] < 0.6, JSON.stringify(s4.top) + ` sum ${sum.toFixed(4)}`)
    check('trades1s: the trades of the last whole second, against the 10 s average', s4.trades1s === 7 && s4.tradeRate < 7, `trades1s ${s4.trades1s}, tradeRate ${s4.tradeRate}`)
    T += 61_000
    on.onFills([])
    const s5 = stats()
    check('top: volume older than 60 s leaves the window', s5.top === null && s5.trades1s === 0, JSON.stringify({ top: s5.top, trades1s: s5.trades1s }))

    // FLAKE_USD
    v.msgs.length = 0
    on.onFills([fill(addr(920), 'ETH', 'B', 50, 60_000), fill(addr(921), 'ETH', 'B', 50, 40_000), fill(addr(922), 'ETH', 'A', 50, 120_000)])
    const tapes = v.msgs.filter((m) => m.t === 'tape').map((m) => m.notional)
    check('tape: sent from FLAKE_USD ($50,000) up, not from TAPE_USD', tapes.join() === '60000,120000', tapes.join())
    v.village.stop()
    check('stop() clears the rings: a new start has no btc and no top', (await (async () => { await v.village.start(); T += 3_000; const s = stats(); v.village.stop(); return s.btc.r2 === null && s.btc.r60 === null && s.top === null })()))
    const w = makeVillage({ cfg: makeCfg({ tapeUsd: 100_000 }) })
    await w.village.start()
    w.msgs.length = 0
    w.backend.handlers.onFills([fill(addr(930), 'ETH', 'B', 50, 60_000), fill(addr(931), 'ETH', 'B', 50, 120_000)])
    check('tape: with no FLAKE_USD set the engine falls back to TAPE_USD', w.msgs.filter((m) => m.t === 'tape').map((m) => m.notional).join() === '120000')
    w.village.stop()

    // two rooms: two engines, their own rings
    const A = makeVillage({ cfg: makeCfg({ mode: 'live' }) }), B = makeVillage({ cfg: makeCfg({ mode: 'sim' }) })
    await A.village.start()
    await B.village.start()
    for (let i = 0; i < 5; i++) { A.backend.handlers.onFills([fill(addr(940), 'BTC', 'B', 100 + i, 50_000)]); T += 1_000 }
    const sa = A.village.snapshot().find((m) => m.t === 'stats'), sb = B.village.snapshot().find((m) => m.t === 'stats')
    check('per room: BTC trades in one room do not reach the other room\'s btc or top', sa.btc.r2 != null && sa.top?.[0][0] === 'BTC' && sb.btc.r2 === null && sb.top === null, `room A ${JSON.stringify(sa.btc)} ${JSON.stringify(sa.top)}, room B ${JSON.stringify(sb.btc)} ${JSON.stringify(sb.top)}`)
    A.village.stop()
    B.village.stop()

    // the carry, on a live relay (forced fills carry the synthetic mark there)
    const c = makeVillage({ cfg: makeCfg({ mode: 'live', riskMs: 30, fillMaxPerSec: 3 }) })
    await c.village.start()
    const ch = c.msgs.find((m) => m.t === 'village').houses.filter((h) => h.state === 'lit')
    c.backend.handlers.onMarks([['BTC', 100], ['ETH', 50]], 'mids')
    T = Math.floor(T / 1000) * 1000 + 1_000
    c.msgs.length = 0
    const six = [1234.56, 2000.01, 333.33, 4444.44, 50.5, 999.99]
    for (const u of six) c.village.command({ cmd: 'profitFill', id: ch[0].id, usd: u })
    const f6 = c.msgs.filter((m) => m.t === 'fill' && m.id === ch[0].id)
    check('carry: six fills in one second, three forwarded, no carry yet on them', f6.length === 3 && f6.every((m) => m.carry === undefined), f6.map((m) => m.closedPnl).join(', '))
    // the next forwarded fill takes the carry along
    T += 1_000
    c.village.command({ cmd: 'profitFill', id: ch[0].id, usd: 10 })
    const next = c.msgs.filter((m) => m.t === 'fill' && m.id === ch[0].id).pop()
    const sumAll = c.msgs.filter((m) => m.t === 'fill' && m.id === ch[0].id).reduce((a, m) => a + m.closedPnl + (m.carry || 0), 0)
    check('carry: the next fill for the house carries the dropped closedPnl, marked synthetic', next.closedPnl === 10 && next.carry === round2(4444.44 + 50.5 + 999.99) && next.carrySynthetic === true, JSON.stringify({ closedPnl: next.closedPnl, carry: next.carry, carrySynthetic: next.carrySynthetic }))
    check('carry: closedPnl plus carry over the fills equals the sum of every fill', Math.abs(sumAll - (six.reduce((a, b) => a + b, 0) + 10)) < 0.005, `${sumAll.toFixed(2)} vs ${(six.reduce((a, b) => a + b, 0) + 10).toFixed(2)}`)
    // no fill follows: the risk tick flushes it
    T += 1_000
    c.msgs.length = 0
    for (const u of six) c.village.command({ cmd: 'lossFill', id: ch[1].id, usd: u })
    await sleep(80)
    const rk = c.msgs.filter((m) => m.t === 'risk').pop()
    const row = rk?.carry?.find((r) => r[0] === ch[1].id)
    const fwd = c.msgs.filter((m) => m.t === 'fill' && m.id === ch[1].id).reduce((a, m) => a + m.closedPnl, 0)
    check('carry: with no fill to ride on, the next risk tick carries it as [id, usd, 1]', row && row[2] === 1 && Math.abs(fwd + row[1] + six.reduce((a, b) => a + b, 0)) < 0.005, JSON.stringify(rk?.carry))
    c.msgs.length = 0
    await sleep(80)
    check('carry: sent once only', !c.msgs.some((m) => m.t === 'risk' && m.carry))
    // a new wallet in the house: an undelivered carry is thrown away
    T += 1_000
    c.msgs.length = 0
    for (const u of six) c.village.command({ cmd: 'profitFill', id: ch[2].id, usd: u })
    c.village.command({ cmd: 'liquidate', id: ch[2].id })
    const darkLoss = c.msgs.filter((m) => m.t === 'liq' && m.id === ch[2].id)
    c.village.command({ cmd: 'arrive', id: ch[2].id })
    await sleep(80)
    check('carry: a new wallet in the house discards the old wallet\'s undelivered carry', darkLoss.length > 0 && c.msgs.some((m) => m.t === 'house' && m.reason === 'arrival' && m.house.id === ch[2].id) && !c.msgs.some((m) => m.t === 'risk' && m.carry?.some((r) => r[0] === ch[2].id)))
    // a house that went dark: the liquidation fills' closedPnl (processed after the light went out) is carried
    T += 1_000
    c.msgs.length = 0
    const av = 50_000 // the account value of every wallet in the small world
    c.village.command({ cmd: 'liquidate', id: ch[3].id })
    await sleep(80)
    const drow = c.msgs.filter((m) => m.t === 'risk' && m.carry).flatMap((m) => m.carry).find((r) => r[0] === ch[3].id)
    check('carry: the closed loss of a liquidation that put the light out arrives on the risk tick', drow && Math.abs(drow[1] + av) < 0.01 && drow[2] === 1, JSON.stringify(drow))
    c.village.stop()
    // in the simulator nothing is synthetic, so no carry is marked
    const sv = makeVillage({ cfg: makeCfg({ mode: 'sim', riskMs: 30 }) })
    await sv.village.start()
    const sh = sv.msgs.find((m) => m.t === 'village').houses[0]
    sv.backend.handlers.onMarks([['BTC', 100], ['ETH', 50]], 'mids')
    T += 1_000
    sv.msgs.length = 0
    for (const u of six) sv.village.command({ cmd: 'profitFill', id: sh.id, usd: u })
    await sleep(80)
    const srow = sv.msgs.filter((m) => m.t === 'risk' && m.carry).flatMap((m) => m.carry).find((r) => r[0] === sh.id)
    check('carry: in the simulator the row is [id, usd] with no mark', srow && srow.length === 2 && Math.abs(srow[1] - (4444.44 + 50.5 + 999.99)) < 0.005, JSON.stringify(srow))
    sv.village.stop()
  } finally {
    Date.now = realNow
  }

  // the page's validators take the new fields apart
  const { validate } = await import('../web/src/protocol.js')
  const st = (o) => validate({ t: 'stats', now: 1, ...o })
  const big = Array.from({ length: 10_000 }, (_, i) => ['C' + i, 0.0001])
  const a1 = st({ btc: { r60: 'x', r2: NaN } }), a2 = st({ btc: { r60: Infinity, r2: 1e300 } }), a3 = st({ btc: 'up' }), a4 = st({})
  check('validator: btc values that are not sane numbers become null, the message stays', a1 && a1.btc.r60 === null && a1.btc.r2 === null && a2.btc.r60 === null && a2.btc.r2 === null && a3.btc === null && a4.btc === null)
  const b1 = st({ top: big }), b2 = st({ top: [['<img src=x>', 0.5], ['ETH', 7], ['SOL', -1], 'BTC', ['HYPE', 0.2]] }), b3 = st({ top: 'BTC' })
  check('validator: top keeps five, drops HTML coins, shares out of 0..1 and odd rows', b1.top.length === 5 && b2.top.length === 1 && b2.top[0][0] === 'HYPE' && b3.top === null, JSON.stringify(b2.top))
  const c1 = st({ trades1s: 1e9 }), c2 = st({ trades1s: '5' }), c3 = st({ trades1s: 2.5 }), c4 = st({ trades1s: 12 })
  check('validator: trades1s is a whole number 0..1e6 or null', c1.trades1s === null && c2.trades1s === null && c3.trades1s === null && c4.trades1s === 12)
  const fl = (o) => validate({ t: 'fill', id: 1, side: 'A', closedPnl: 5, ...o })
  check('validator: fill.carry is a bounded number (0 when absent), a huge one drops the fill like closedPnl', fl({ carry: 12.5, carrySynthetic: true }).carry === 12.5 && fl({ carry: 12.5, carrySynthetic: true }).carrySynthetic === true && fl({}).carry === 0 && fl({ carry: 'x' }).carry === 0 && fl({ carry: 1e20 }) === null)
  const rk = validate({ t: 'risk', now: 1, houses: [], far: [], active: [], carry: [[1, 50, 1], [2, 1e20], [99, 5], ['x', 5], [3, 'y'], [4, -20]] })
  const rk2 = validate({ t: 'risk', now: 1, houses: [], far: [], active: [], carry: Array.from({ length: 10_000 }, () => [1, 1]) })
  check('validator: risk.carry rows are [id, usd, synthetic], a bad row is dropped by itself, the list is capped', JSON.stringify(rk.carry) === '[[1,50,true],[4,-20,false]]' && rk2.carry.length === 64, JSON.stringify(rk.carry))
  const h = validate({ t: 'hello', mode: 'sim', session: 'abcdefgh-1', config: { flakeUsd: -5 } }), h2 = validate({ t: 'hello', mode: 'sim', session: 'abcdefgh-1', config: { flakeUsd: 50000 } })
  check('validator: config.flakeUsd is a positive number or null', h.config.flakeUsd === null && h2.config.flakeUsd === 50000)

  // the simulator sends the same fields from its own trades, by the same code path
  const cfg = makeCfg({ mode: 'sim', houses: 12, farMax: 20, seedLimit: 100, simSeed: 1225, simSpeed: 1, simFailStates: 0, riskMs: 200, midsPollMs: 500, tradeMarks: true, fillRefreshPerMin: 0, fillRefreshUrgentPerMin: 0, tpslMaxCoins: 0, flakeUsd: 50_000, simDirector: false })
  const sim = makeVillage({ cfg, backend: createSimBackend({ cfg }) })
  await sim.village.start()
  await sleep(4_300)
  const ss = sim.village.snapshot().find((m) => m.t === 'stats')
  sim.village.stop()
  check('simulator: stats carries btc.r2, top and trades1s from its own trades', typeof ss.btc.r2 === 'number' && ss.btc.r60 === null && ss.top?.length === 5 && ss.top.reduce((a, r) => a + r[1], 0) <= 1 && ss.trades1s > 0, JSON.stringify({ btc: ss.btc, top: ss.top, trades1s: ss.trades1s, tradeRate: ss.tradeRate }))
}
const round4 = (x) => Math.round(x * 1e4) / 1e4
const round2 = (x) => Math.round(x * 100) / 100

// ---- the audit of spend and secrets ----------------------------------------------
const CANARY = { token: 'CANARYtoken9f3a71c2d8e4b6a05f1e', sql: 'CANARYsqlkey4be19a7c3d2f8e6051', name: 'canary-endpoint-7f3a9c', host: 'canary-endpoint-7f3a9c.hype-mainnet.example.invalid' }
// no piece of a canary that is long enough to recognise may be left in a line
const leaks = (line) => Object.values(CANARY).some((c) => { for (let i = 0; i + 8 <= c.length; i++) if (String(line).includes(c.slice(i, i + 8))) return true; return false })

function yesOrNo() {
  console.log('\na yes or a no, and nothing else (B6)')
  const yes = ['1', 'true', 'yes', 'on', 'TRUE', 'Yes', 'ON', ' on ', 'tRuE']
  const no = ['0', 'false', 'no', 'off', 'FALSE', 'No', 'OFF', '', '   ', undefined, null]
  const neither = ['yse', '2', 'y', 'enable', 'enabled', 'sim', '1 1', 'true!', '-1', 'null']
  check('1, true, yes and on mean yes, in any case', yes.every((v) => flagValue(v) === true))
  check('0, false, no, off, empty and unset mean no', no.every((v) => flagValue(v) === false))
  check('anything else is neither, and is not taken for a no', neither.every((v) => flagValue(v) === null), neither.filter((v) => flagValue(v) !== null).join(' '))
  // the relay itself: it stops before it listens anywhere, and names the variable without printing the value
  const dir = path.dirname(fileURLToPath(import.meta.url))
  const run = (extra) => spawnSync(process.execPath, [path.join(dir, 'relay.js')], { env: { PATH: process.env.PATH, RELAY_PORT: '8799', HL_GRPC_ENDPOINT: '', HL_GRPC_TOKEN: '', QN_SQL_API_KEY: '', ...extra }, encoding: 'utf8', timeout: 8_000 })
  // every switch the relay has, not only the three that choose the room: BACKSTORY=off must switch the paid
  // query off, and SQL_DISABLE=yse must not leave SQL Explorer on without a word
  const all = ['SIM', 'LIVE_REHEARSAL', 'DEBUG', 'SQL_DISABLE', 'BACKSTORY', 'POOL_PERSIST', 'TRADE_MARKS', 'SIM_DIRECTOR', 'SIM_FAST_RETRY']
  for (const k of all) {
    const r = run({ [k]: 'yse-7f3a' })
    check(`${k} set to neither stops the relay with an error that names it`, r.status === 2 && new RegExp(`\\[relay\\] ${k} is set to a value that is neither`).test(r.stderr) && !r.stderr.includes('yse-7f3a') && !/ws:\/\/127/.test(r.stdout), `exit ${r.status}`)
  }
  const two = run({ BACKSTORY: 'offf', SQL_DISABLE: 'yse' })
  check('two wrong switches are both named before it stops', two.status === 2 && /\[relay\] SQL_DISABLE is set/.test(two.stderr) && /\[relay\] BACKSTORY is set/.test(two.stderr))
  check('a switch that is on by default: no, off, false and 0 switch it off, in any case', ['0', 'no', 'off', 'false', 'OFF', 'No', ' false '].every((v) => readSwitch(v, true) === false))
  check('unset or empty, a switch keeps its default, whichever that is', [undefined, null, '', '  '].every((v) => readSwitch(v, true) === true && readSwitch(v, false) === false))
  check('a yes is a yes whatever the default, and a value that is neither is null, never the default', ['1', 'yes', 'ON', 'True'].every((v) => readSwitch(v, false) === true && readSwitch(v, true) === true) && ['yse', 'offf', '2', 'disable'].every((v) => readSwitch(v, true) === null && readSwitch(v, false) === null))
  // the relay's own source: no setting is compared with '0' or '1' by hand any more, and every flag() it
  // calls names a switch on the list that is checked before anything starts
  const src = fs.readFileSync(path.join(dir, 'relay.js'), 'utf8')
  const byHand = src.match(/env\.[A-Z_]+\s*[!=]==?\s*'[01]'/g) || []
  const listed = (src.match(/const SWITCHES = \[([^\]]*)\]/) || [, ''])[1].split(',').map((s) => s.trim().replace(/'/g, '')).filter(Boolean)
  const used = [...src.matchAll(/\bflag\('([A-Z_]+)'/g)].map((m) => m[1])
  check('relay.js reads no switch by comparing it with 0 or 1 itself', byHand.length === 0, byHand.join(' '))
  check('every switch relay.js reads is on the list that is checked at start, and the list has no other', used.length >= all.length && used.every((k) => listed.includes(k)) && listed.every((k) => used.includes(k)) && all.every((k) => listed.includes(k)), `listed ${listed.join(' ')}; read ${[...new Set(used)].join(' ')}`)
}

function liveSmokeGate() {
  console.log('\nthe live smoke test has to be asked for (B7)')
  const dir = path.dirname(fileURLToPath(import.meta.url))
  // Made-up credentials that point at this machine's discard port: the script must stop before it starts a
  // relay, and if it ever did not, nothing would leave the machine.
  const base = { PATH: process.env.PATH, SMOKE_PORT: '8799', HL_GRPC_ENDPOINT: '127.0.0.1:9', HL_GRPC_TOKEN: 'not-a-real-token-7f3a', QN_SQL_API_KEY: '', SIM: '', LIVE_REHEARSAL: '' }
  const run = (extra) => spawnSync(process.execPath, [path.join(dir, 'smoke.js')], { env: { ...base, ...extra }, encoding: 'utf8', timeout: 8_000 })
  const refused = (r) => r.status === 1 && /not started: this run would start the live room/.test(r.stderr) && !/\[relay\]|client connected/.test(r.stdout + r.stderr) && !(r.stdout + r.stderr).includes('not-a-real-token-7f3a')
  const r = run({})
  check('with credentials and no SMOKE_LIVE=1 it stops before it starts anything, and says how to ask', refused(r) && /SMOKE_LIVE=1 npm run smoke/.test(r.stderr), `exit ${r.status}`)
  const other = ['0', 'true', 'yes', ' 1', '']
  const bad = other.filter((v) => !refused(run({ SMOKE_LIVE: v })))
  check('only SMOKE_LIVE=1 asks for it: 0, true, yes and empty are refused the same way', bad.length === 0, bad.map((v) => JSON.stringify(v)).join(' '))
}

function refusalsAndSeats() {
  console.log('\na refused page is named in the log, and scripts cannot take every socket')
  const lines = []
  const clock = { t: 1_000_000 }
  const refused = makeRefusalLog({ log: (l) => lines.push(l), hint: 'To let it in, add that origin to ALLOWED_ORIGINS', now: () => clock.t })
  const o = (origin) => refused({ origin })
  check('the first refusal of an origin is one line that names the origin and the setting to change', o('http://127.0.0.1:3000') === true && lines.length === 1 && /refused a page from "http:\/\/127\.0\.0\.1:3000"/.test(lines[0]) && /ALLOWED_ORIGINS/.test(lines[0]), lines[0])
  for (let i = 0; i < 40; i++) { clock.t += 1_000; o('http://127.0.0.1:3000') }
  check('a page that retries is not logged again inside a minute', lines.length === 1)
  check('another origin gets its own line', o('https://evil.example') === true && lines.length === 2)
  clock.t += 20_000
  check('after a minute the same origin is logged once more', o('http://127.0.0.1:3000') === true && lines.length === 3)
  // what is printed is the Origin and nothing else from the request
  lines.length = 0
  const r2 = makeRefusalLog({ log: (l) => lines.push(l), now: () => clock.t })
  r2({ origin: 'http://x.example/\u0007\u001b[31m\n[relay] fake line ' + 'a'.repeat(400), 'sec-websocket-origin': 'https://other.example' })
  check('an Origin is cut to 120 printable characters: no control character, no second line', lines.length === 1 && !/[\u0000-\u001f\u007f-\uffff]/.test(lines[0]) && lines[0].split('\n').length === 1 && lines[0].length < 320 && /\.\.\."/.test(lines[0]), lines[0].slice(0, 110))
  // a program that invents origins cannot flood the log
  lines.length = 0
  const r3 = makeRefusalLog({ log: (l) => lines.push(l), now: () => clock.t, max: 8 })
  for (let i = 0; i < 500; i++) r3({ origin: `http://made-up-${i}.example` })
  check('at most `max` origins are named one by one in a minute, then one shared line', lines.length === 9 && /more origins than are named/.test(lines[8]), `${lines.length} lines for 500 origins`)
  clock.t += 60_000
  r3({ origin: 'http://made-up-0.example' })
  check('a minute later the list is free again', lines.length === 10 && /made-up-0/.test(lines[9]))

  // the seats: 16 sockets, at most 8 of them for clients with no Origin
  const max = 16
  check('a client with no Origin gets a socket while fewer than half are held by such clients', seatFree({ total: 7, noOrigin: 7, max }, true) && !seatFree({ total: 8, noOrigin: 8, max }, true))
  check('eight scripts cannot lock the page out: a page still gets in, up to the full sixteen', seatFree({ total: 8, noOrigin: 8, max }, false) && seatFree({ total: 15, noOrigin: 8, max }, false) && !seatFree({ total: 16, noOrigin: 8, max }, false))
  check('pages may take every socket, and then a script waits like anybody else', seatFree({ total: 15, noOrigin: 0, max }, false) && !seatFree({ total: 16, noOrigin: 0, max }, true))
  check('with MAX_CLIENTS=1 the one socket is still usable by either', seatFree({ total: 0, noOrigin: 0, max: 1 }, true) && seatFree({ total: 0, noOrigin: 0, max: 1 }, false))
  check('no Origin means neither spelling of the header', hasNoOrigin({}) && !hasNoOrigin({ origin: '' }) && !hasNoOrigin({ 'sec-websocket-origin': 'https://x.example' }) && !hasNoOrigin({ origin: 'null' }))
}

function whoGetsIn() {
  console.log('\nwho may connect (A2)')
  const A = makeAccess({ webPorts: [5173, 4173] })
  const o = (origin) => A.access({ origin })
  check('no Origin header: let in, to the simulator only', A.access({}) === 'sim' && A.access({}, 'any-key-at-all-0123456789') === 'sim')
  check("the app's own page, on the web port and the preview port, by either name", ['http://127.0.0.1:5173', 'http://localhost:5173', 'http://127.0.0.1:4173', 'http://localhost:4173'].every((x) => o(x) === 'full'), A.list.join(' '))
  const local = ['http://localhost:3000', 'http://127.0.0.1:9', 'http://[::1]:8080', 'http://[::1]:5173', 'http://localhost', 'http://127.0.0.1', 'http://127.0.0.1:51730', 'http://127.0.0.1:8790']
  check('any other page on this machine is refused: another port, no port, IPv6 loopback', local.every((x) => o(x) === null), local.filter((x) => o(x) !== null).join(' '))
  const foreign = [
    'https://evil.example', 'http://evil.example', 'http://evil.example:8790', 'null', 'file://', 'https://localhost:5173', 'http://localhost.evil.example', 'http://127.0.0.1.evil.example:5173',
    'http://evil.example#http://127.0.0.1:5173', 'http://127.0.0.1:5173@evil.example', 'http://127.0.0.1:5173/', 'HTTP://LOCALHOST:5173', 'http://127.1:5173', 'http://0.0.0.0:5173', 'chrome-extension://abcdefghijklmnop', '',
    'https://evil.example, http://127.0.0.1:5173', 'http://127.0.0.1:5173, https://evil.example', ' http://127.0.0.1:5173',
  ]
  check('public sites, look-alikes, "null", an empty Origin and two Origins in one handshake are refused', foreign.every((x) => o(x) === null), foreign.filter((x) => o(x) !== null).join(' | '))
  check('the old spelling of the header is read too: a foreign one refuses, whatever the other says', A.access({ origin: 'http://127.0.0.1:5173', 'sec-websocket-origin': 'https://evil.example' }) === null && A.access({ origin: 'https://evil.example', 'sec-websocket-origin': 'http://127.0.0.1:5173' }) === null && A.access({ 'sec-websocket-origin': 'https://evil.example' }) === null && A.access({ 'sec-websocket-origin': 'http://127.0.0.1:5173' }) === 'full')
  check('npm run dev passes its web port: that page and no other', (() => { const D = makeAccess({ webPorts: [5185] }); return D.access({ origin: 'http://127.0.0.1:5185' }) === 'full' && D.access({ origin: 'http://localhost:5185' }) === 'full' && D.access({ origin: 'http://127.0.0.1:5173' }) === null })())
  // the key
  const key = 'k3y-for-a-script-0123456789abcdef'
  const K = makeAccess({ webPorts: [5173], key })
  check('RELAY_KEY: a client with no Origin that presents it may use the live room', K.access({}, key) === 'full')
  check('a wrong key, a part of it, an empty one or none is no key', [key + 'x', key.slice(0, -1), key.toUpperCase(), '', undefined, null, 42].every((x) => K.access({}, x) === 'sim'))
  check('the key does not open the door to a page that is not on the list', K.access({ origin: 'https://evil.example' }, key) === null && K.access({ origin: 'http://localhost:3000' }, key) === null)
  // ALLOWED_ORIGINS
  const L = makeAccess({ allowedRaw: ' HTTPS://Village.Example/ , https://village.example:443, http://127.0.0.1:5199 ', webPorts: [5173] })
  check('ALLOWED_ORIGINS replaces the default list, entries brought to the form a browser writes', L.list.join() === 'https://village.example,http://127.0.0.1:5199' && L.access({ origin: 'https://village.example' }) === 'full' && L.access({ origin: 'http://127.0.0.1:5173' }) === null && L.set === true, L.list.join())
  const W = makeAccess({ allowedRaw: '*, https://*.example, village.example, ftp://x.example, https://a.example/path', webPorts: [5173] })
  check('there is no wildcard: * and unusable entries are named and left out, and then no page gets in at all', W.list.length === 0 && W.bad.length === 5 && /wildcard/.test(W.bad[0].why) && W.access({ origin: 'http://127.0.0.1:5173' }) === null && W.access({ origin: 'https://evil.example' }) === null && W.access({}) === 'sim', `${W.bad.length} bad entries`)
}

async function silentSocket() {
  console.log('\na connection that sends no command is closed (A1), and only a known command counts')
  const logs = []
  const R = makeRooms({ silenceMs: 80, logs })
  const { rooms, ready } = R
  const quiet = sock()
  const awake = sock()
  rooms.connect(quiet, 'sim')
  rooms.connect(awake, 'sim')
  await ready('sim')
  // three more that keep sending, but nothing the relay knows: junk that is no object, an unknown
  // command, and (in the live room, where debug commands are off) a debug command
  const junk = sock(), unknown = sock(), debugOff = sock(), debugOn = sock()
  rooms.connect(debugOn, 'sim')
  rooms.connect(junk, 'sim')
  rooms.connect(unknown, 'sim')
  rooms.connect(debugOff, 'live')
  await ready('live')
  const beat = setInterval(() => { rooms.message(awake, { cmd: 'ping' }); rooms.message(debugOn, { cmd: 'setRisk', id: 0, dist: 0.3 }) }, 25)
  const noise = setInterval(() => { rooms.message(junk, 'x'); rooms.message(junk, {}); rooms.message(junk, null); rooms.message(junk, { cmd: 7 }); rooms.message(unknown, { cmd: 'nonsense' }); rooms.message(debugOff, { cmd: 'liquidate', id: 0 }) }, 20)
  await sleep(220)
  clearInterval(noise)
  check('junk, an unknown command and a debug command where they are off do not keep a connection: all three are closed', junk.closed === 4408 && unknown.closed === 4408 && debugOff.closed === 4408, `close codes ${junk.closed}, ${unknown.closed}, ${debugOff.closed}`)
  check('a debug command in a room where they are on is a known command: its sender stays', debugOn.closed === undefined && debugOn.room !== null)
  rooms.close(debugOn)
  const vsrc = fs.readFileSync(path.join(path.dirname(fileURLToPath(import.meta.url)), 'village.js'), 'utf8')
  check('the list of debug commands that count is the list command() knows', (() => { const sw = vsrc.slice(vsrc.indexOf('switch (m.cmd) {'), vsrc.indexOf('unknown cmd. Try')); const cases = [...sw.matchAll(/^      case '([A-Za-z]+)':/gm)].map((x) => x[1]); return cases.length === DEBUG_COMMANDS.length && cases.every((c) => DEBUG_COMMANDS.includes(c)) && DEBUG_COMMANDS.every((c) => cases.includes(c)) })(), DEBUG_COMMANDS.join(' '))
  check('the debug command was answered (they are off) and still did not count', debugOff.sent.some((m) => m.t === 'ack' && m.ok === false && /debug commands are off/.test(m.error)))
  check('nothing for silenceMs: closed, out of its room at once, and the log says so', quiet.closed === 4408 && quiet.room === null && rooms.peek('sim').clients === 1 && logs.filter((l) => /a client sent no command/.test(l)).length === 4, `close code ${quiet.closed}, ${rooms.peek('sim').clients} left in the room`)
  check('one that pings keeps its place and its village', awake.closed === undefined && awake.room !== null && rooms.peek('sim').phase === 'ready' && awake.sent.some((m) => m.t === 'pong'))
  clearInterval(beat)
  await sleep(110)
  check('when the last one falls silent it is closed like any other leave: the idle stop follows', awake.closed === 4408 && rooms.peek('sim').clients === 0 && rooms.peek('sim').stopping === true)
  await sleep(120)
  check('and the village stops after the grace', rooms.peek('sim').phase === 'idle' && R.made.sim.backend.handlers === null)
  // a socket that closed by itself is forgotten: its timer does not close anything later
  const gone = sock()
  rooms.connect(gone, 'sim')
  rooms.close(gone)
  await sleep(120)
  check('a connection that closed by itself is not closed again', gone.closed === undefined && gone.silence === null)
  // a client with no Origin header
  const S = makeRooms()
  const script = sock()
  S.rooms.connect(script, undefined, { simOnly: true })
  const h = script.sent[0]
  check('a client without an Origin is put in the simulator, and hello says why (A2)', h.t === 'hello' && h.mode === 'sim' && h.refused?.mode === 'live' && h.refused.reason === 'no_origin' && S.rooms.peek('live').starts === 0 && S.rooms.peek('live').clients === 0, JSON.stringify(h.refused))
  S.rooms.message(script, { cmd: 'mode', mode: 'live' })
  const ack = lastAck(script, 'mode')
  check('and it cannot switch to the live room', ack.ok === false && ack.reason === 'no_origin' && ack.mode === 'sim' && S.rooms.peek('live').starts === 0 && script.room.mode === 'sim')
  const page = sock()
  S.rooms.connect(page)
  check('a page on the list starts in the live room as before', page.sent[0].mode === 'live' && !page.sent[0].refused)
  S.rooms.stopAll()
  rooms.stopAll()
}

async function capsOnDisk() {
  console.log('\nthe caps survive a restart of the relay (A3) and the refusal names the wait that applies (B5)')
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'silent-night-check-'))
  const lines = []
  const cache = makeCache(dir, (l) => lines.push(l))
  const store = keptTimes(cache, 'live-starts.json', (l) => lines.push(l))
  check('no file yet: an empty list, and nothing in the log', store.load().length === 0 && lines.length === 0)
  const clock = { t: Date.now() }
  const one = makeRooms({ startCap: { perHour: 2, gapMs: 1_000 }, startStore: store, clock })
  const a = sock()
  one.rooms.connect(a)
  await one.ready('live')
  let onDisk = null
  try { onDisk = JSON.parse(fs.readFileSync(path.join(dir, 'live-starts.json'), 'utf8')) } catch (e) { /* no file: the check below says so */ }
  check('a start of the live room is written down at once: its time and nothing else', !!onDisk && onDisk.v === 1 && onDisk.t.length === 1 && onDisk.t[0] === clock.t && Object.keys(onDisk).join() === 'v,t', JSON.stringify(onDisk))
  one.rooms.stopAll()
  // the relay is restarted half a second later: a new process, the same cache directory
  clock.t += 500
  const two = makeRooms({ startCap: { perHour: 2, gapMs: 1_000 }, startStore: keptTimes(cache, 'live-starts.json'), clock })
  const b = sock()
  two.rooms.connect(b)
  const hb = b.sent[0]
  check('the new process knows of the start: a connection inside the gap gets the simulator', hb.mode === 'sim' && hb.refused?.reason === 'start_cap' && hb.refused.cap === 'gap' && hb.refused.retryMs > 0 && hb.refused.retryMs <= 500 && two.rooms.peek('live').starts === 0, JSON.stringify(hb.refused))
  clock.t += 1_000
  two.rooms.message(b, { cmd: 'mode', mode: 'live' })
  await two.ready('live')
  check('after the gap it starts: the second start of the hour, counted across the restart', lastAck(b, 'mode').ok === true && store.load().length === 2)
  two.rooms.stopAll()
  // a third process, 300 ms after that start: the hourly cap and the gap both refuse
  clock.t += 300
  const three = makeRooms({ startCap: { perHour: 2, gapMs: 1_000 }, startStore: keptTimes(cache, 'live-starts.json'), clock })
  const c = sock()
  three.rooms.connect(c)
  const hc = c.sent[0].refused
  check('both rules refuse: the note names the hourly cap and its wait, not the 700 ms left of the gap (B5)', hc?.reason === 'start_cap' && hc.cap === 'hour' && hc.retryMs === 3_600_000 - 1_800 && /an hour/.test(hc.error), JSON.stringify(hc))
  clock.t += 3_600_000 - 1_800
  three.rooms.message(c, { cmd: 'mode', mode: 'live' })
  await three.ready('live')
  check('and that wait is the true one: at its end the start is allowed', lastAck(c, 'mode').ok === true && three.rooms.peek('live').starts === 1)
  three.rooms.stopAll()
  // a damaged file
  lines.length = 0
  for (const bad of ['{"v":1,"t":[12,', '{"v":2,"t":[1]}', '{"v":1,"t":["soon"]}', '[]', '{"v":1,"t":[-5]}']) {
    fs.writeFileSync(path.join(dir, 'live-starts.json'), bad)
    if (store.load().length !== 0) lines.push('NOT EMPTY for ' + bad)
  }
  check('a damaged file means an empty list and one line in the log each time', lines.length === 5 && lines.every((l) => /live-starts\.json is damaged/.test(l)), lines.join(' | ').slice(0, 200))
  // which kept times count (timesInWindow): those inside the window, none from far in the future
  const T = 10_000_000_000, H = 3_600_000
  check('times older than the window are left out, the rest come back oldest first', JSON.stringify(timesInWindow([T - 10, T - H - 1, T - H, T - 2 * H, T - 500], T, H)) === JSON.stringify([T - 500, T - 10]))
  check('a time more than 60 s in the future is dropped; one up to 60 s ahead counts as now', JSON.stringify(timesInWindow([T + 60_001, T + 86_400_000, T + 60_000, T + 5], T, H)) === JSON.stringify([T, T]))
  // a clock that was set back a day: the file's times lie a day ahead. They are dropped, mainnet is not refused
  const write = (t) => fs.writeFileSync(path.join(dir, 'live-starts.json'), JSON.stringify({ v: 1, t }))
  write([clock.t + 86_400_000 - 5_000, clock.t + 86_400_000])
  const four = makeRooms({ startCap: { perHour: 1, gapMs: 0 }, startStore: store, clock })
  const d = sock()
  four.rooms.connect(d)
  await four.ready('live')
  check('start times a day in the future (the clock was set back) are dropped: mainnet starts, nothing has to be deleted', d.sent[0].mode === 'live' && !d.sent[0].refused && four.rooms.peek('live').starts === 1 && store.load().length === 1 && store.load()[0] === clock.t, JSON.stringify(store.load()))
  four.rooms.stopAll()
  // a time a few seconds ahead (two clocks that disagree a little) counts as now: an hour's wait, not for ever
  write([clock.t + 30_000])
  const five = makeRooms({ startCap: { perHour: 1, gapMs: 0 }, startStore: store, clock })
  const e5 = sock()
  five.rooms.connect(e5)
  check('a start time 30 s in the future counts as now: it refuses for one hour exactly', e5.sent[0].refused?.cap === 'hour' && e5.sent[0].refused.retryMs === 3_600_000, JSON.stringify(e5.sent[0].refused))
  five.rooms.stopAll()
  // more entries on file than the cap allows (the cap was lowered): the wait is until fewer than perHour
  // are left in the window, not until the oldest has gone. Entries outside the window do not count at all.
  const m = 60_000
  write([clock.t - 3 * H, clock.t - 2 * H, clock.t - 50 * m, clock.t - 40 * m, clock.t - 30 * m, clock.t - 20 * m, clock.t - 10 * m])
  const six = makeRooms({ startCap: { perHour: 2, gapMs: 1_000 }, startStore: store, clock })
  const f6 = sock()
  six.rooms.connect(f6)
  const r6 = f6.sent[0].refused
  check('five starts on file with a cap of two: the wait is 40 minutes (when the fourth has aged out), not 10', r6?.cap === 'hour' && r6.retryMs === 40 * m, JSON.stringify(r6))
  clock.t += 40 * m - 1
  six.rooms.message(f6, { cmd: 'mode', mode: 'live' })
  const early = lastAck(f6, 'mode')
  clock.t += 2_001                                     // past the wait, and past the 2 s between two switches
  six.rooms.message(f6, { cmd: 'mode', mode: 'live' })
  await six.ready('live')
  check('and that wait is the true one: refused 1 ms before it ends, allowed after it', early.ok === false && early.cap === 'hour' && lastAck(f6, 'mode').ok === true && six.rooms.peek('live').starts === 1, JSON.stringify(early))
  six.rooms.stopAll()
  write([clock.t - 3 * H, clock.t - 2 * H, clock.t - 61 * m])
  const seven = makeRooms({ startCap: { perHour: 2, gapMs: 1_000 }, startStore: store, clock })
  const g7 = sock()
  seven.rooms.connect(g7)
  await seven.ready('live')
  check('three starts on file, all older than the window: none counts, and the file is rewritten without them', g7.sent[0].mode === 'live' && store.load().length === 1, JSON.stringify(store.load().map((x) => x - clock.t)))
  seven.rooms.stopAll()

  // the TP/SL snapshot budget
  const gateStore = keptTimes(cache, 'tpsl-opens.json')
  const t = { now: 5_000_000 }
  const g1 = snapshotBudget(3, 900_000, () => t.now, gateStore)
  const first = [g1(), g1(), g1()]
  check('TP/SL: three snapshots in the window, then the gate closes', first.every((x) => x === 0) && g1() > 0)
  t.now += 2_000
  const g2 = snapshotBudget(3, 900_000, () => t.now, keptTimes(cache, 'tpsl-opens.json'))
  const wait = g2()
  check('TP/SL: a restarted relay does not get three more: the gate is still closed, for the rest of the window', wait > 890_000 && wait <= 900_000, `wait ${wait} ms`)
  t.now += wait
  check('TP/SL: when the window has passed it opens again', g2() === 0)
  // the same two rules for this file: a time far in the future is dropped, and with more on file than the
  // budget the wait runs until fewer than max are left in the window
  const W = 900_000
  fs.writeFileSync(path.join(dir, 'tpsl-opens.json'), JSON.stringify({ v: 1, t: [t.now + 86_400_000, t.now + 86_400_001, t.now + 86_400_002] }))
  check('TP/SL: times a day in the future are dropped: the gate is open', snapshotBudget(3, W, () => t.now, keptTimes(cache, 'tpsl-opens.json'))() === 0)
  fs.writeFileSync(path.join(dir, 'tpsl-opens.json'), JSON.stringify({ v: 1, t: [t.now - 2 * W, t.now - 800_000, t.now - 600_000, t.now - 400_000, t.now - 200_000, t.now - 100_000] }))
  const w5 = snapshotBudget(3, W, () => t.now, keptTimes(cache, 'tpsl-opens.json'))()
  check('TP/SL: five snapshots on file with a budget of three: the wait runs until the third newest has aged out', w5 === W - 400_000 + 50, `wait ${w5} ms`)
  fs.rmSync(dir, { recursive: true, force: true })
}

// ---- a deployed relay (gate.js) ---------------------------------------------------------------------
async function deployedGate() {
  console.log('\na deployed relay: the ticket')
  const clock = { t: 1_800_000_000_000 }
  const now = () => clock.t
  const T = makeTickets({ now })
  const one = T.issue('203.0.113.5')
  const [body, sig] = one.ticket.split('.')
  const payload = JSON.parse(Buffer.from(body, 'base64url').toString('utf8'))
  check('a ticket is payload.signature in base64url, lives 60 s, and its payload holds an expiry, a number used once and who it is for', one.ttlMs === TICKET_TTL_MS && TICKET_TTL_MS === 60_000 && /^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]{43}$/.test(one.ticket) && payload.e === clock.t + 60_000 && typeof payload.n === 'string' && payload.n.length >= 22 && payload.a === '203.0.113.5' && Object.keys(payload).length === 3, `${one.ticket.length} characters`)
  const first = T.take(one.ticket)
  check('a good ticket is taken once, and says who it was made for', first.ok === true && first.visitor === '203.0.113.5')
  const again = T.take(one.ticket)
  check('the same ticket again: refused as used', again.ok === false && again.why === 'used')
  const late = T.issue('203.0.113.5')
  clock.t += 59_999
  const almost = makeTickets({ now, key: Buffer.alloc(32, 7) })
  const edge = almost.issue('x')
  check('a ticket is good 1 ms before its 60 s are up', T.take(late.ticket).ok === true)
  clock.t += 60_000
  const expired = almost.take(edge.ticket)
  check('and refused as expired when they are, also when it was never used', expired.ok === false && expired.why === 'expired' && almost.size() === 0)
  const exact = almost.issue('x')
  clock.t += 60_000
  check('expired at exactly 60 s, not after', almost.take(exact.ticket).why === 'expired')
  // altered: the payload says another visitor, or a later expiry, under the old signature
  const fresh = T.issue('203.0.113.5')
  const [fb, fs2] = fresh.ticket.split('.')
  const fp = JSON.parse(Buffer.from(fb, 'base64url').toString('utf8'))
  const forge = (o) => `${Buffer.from(JSON.stringify({ ...fp, ...o })).toString('base64url')}.${fs2}`
  check('a payload changed under its signature is refused: another visitor, a later expiry, another number', [forge({ a: '198.51.100.7' }), forge({ e: fp.e + 3_600_000 }), forge({ n: 'AAAAAAAAAAAAAAAAAAAAAA' })].every((t) => T.take(t).why === 'signature'))
  const flip = (s, i) => s.slice(0, i) + (s[i] === 'A' ? 'B' : 'A') + s.slice(i + 1)
  check('a signature changed in any one place is refused', [0, 10, 21, 42].every((i) => T.take(`${fb}.${flip(fs2, i)}`).why === 'signature') && T.take(`${fb}.${fs2.slice(0, 42)}`).why === 'shape' && T.take(`${fb}.${fs2}A`).why === 'shape')
  // signed with the payload's own bytes and a key that is not the relay's
  const other = makeTickets({ now })
  const foreign = other.issue('203.0.113.5').ticket
  const selfSigned = `${fb}.${createHmac('sha256', randomBytes(32)).update(fb).digest('base64url')}`
  check('a ticket signed with another key is refused: another relay, or the same relay after a restart', T.take(foreign).why === 'signature' && T.take(selfSigned).why === 'signature' && other.take(foreign).ok === true)
  check('after all of that the untouched ticket is still good, once', T.take(fresh.ticket).ok === true && T.take(fresh.ticket).why === 'used')
  const t0 = Date.now()
  const absurd = ['A'.repeat(5_000_000) + '.' + fs2, `${fb}.${'A'.repeat(5_000_000)}`, 'A'.repeat(MAX_TICKET_CHARS + 1), '', '.', `${fb}`, `${fb}.${fs2}.${fs2}`, `${fb} .${fs2}`, `${fb}.${fs2}\n`, null, undefined, 7, {}, [fresh.ticket]]
  check('absurd tickets are refused on their shape, before any arithmetic: 5 MB, empty, no dot, two dots, a space, not text', absurd.every((t) => T.take(t).why === 'shape') && Date.now() - t0 < 200, `${Date.now() - t0} ms for ${absurd.length}`)
  // memory: tickets that were issued and never used
  const small = makeTickets({ now, max: 8 })
  const many = Array.from({ length: 20 }, (_, i) => small.issue(`198.51.100.${i}`).ticket)
  check('at most `max` unused tickets are remembered: the oldest are forgotten, the newest still open a socket', small.size() === 8 && many.slice(0, 12).every((t) => small.take(t).why === 'used') && many.slice(12).every((t) => small.take(t).ok === true) && small.size() === 0)
  for (let i = 0; i < 8; i++) small.issue('x')
  clock.t += 60_001
  small.issue('y')
  check('and the ones that ran out are dropped when the next is issued', small.size() === 1)

  console.log('\na deployed relay: the proxy secret, and who a visitor is')
  const SECRET = 'proxy-secret-for-checks-0123456789abcdef'
  check('the proxy secret is compared whole: a prefix, a longer value, another case, an empty or a missing one do not match', keyMatches(SECRET, SECRET) && [SECRET.slice(0, -1), SECRET + 'x', SECRET.toUpperCase(), '', undefined, null, [SECRET], `${SECRET}, ${SECRET}`].every((v) => keyMatches(v, SECRET) === false) && keyMatches('', '') === false)
  check('a visitor on IPv4 is counted by the address', visitorKey('203.0.113.5') === '203.0.113.5' && visitorKey(' 203.0.113.5 ') === '203.0.113.5')
  check('a visitor on IPv6 is counted by the /64: two addresses of one line are one visitor, another line is another', visitorKey('2001:db8:1:2:aaaa:bbbb:cccc:dddd') === '2001:db8:1:2::/64' && visitorKey('2001:db8:1:2::1') === '2001:db8:1:2::/64' && visitorKey('2001:DB8:1:3::1') === '2001:db8:1:3::/64' && visitorKey('::1') === '0:0:0:0::/64' && visitorKey('fe80::1%lo0') === 'fe80:0:0:0::/64')
  check('an IPv4 address written as IPv6 is counted as the IPv4 address', visitorKey('::ffff:203.0.113.5') === '203.0.113.5' && visitorKey('::ffff:cb00:7105') === '203.0.113.5')
  check('what is not an address is one visitor, never many', ['', undefined, null, 'unknown', '203.0.113.5, 198.51.100.7', '999.1.1.1', 'example.com', '2001:db8::/64'].every((v) => visitorKey(v) === 'unknown'))
  check('RELAY_HOST: unset is 127.0.0.1; an address in 127.0.0.0/8 or ::1 is this machine only', readHost(undefined).host === '127.0.0.1' && ['', '127.0.0.1', '127.9.9.9', '::1', '::ffff:127.0.0.1'].every((h) => readHost(h).loopback === true))
  check('RELAY_HOST: every other address can be reached from elsewhere', ['0.0.0.0', '::', '10.0.0.5', '192.168.1.9', '203.0.113.5', '2001:db8::1', '128.0.0.1', '::ffff:10.0.0.5'].every((h) => readHost(h).loopback === false && !readHost(h).error))
  check('RELAY_HOST: a name, a port or a list is refused, not guessed at', ['localhost', 'relay.example.com', '0.0.0.0:8790', '127.0.0.1,::1', '*', '[::1]'].every((h) => typeof readHost(h).error === 'string'))
  check('a socket from this machine is known in either family', ['127.0.0.1', '127.0.0.53', '::1', '::ffff:127.0.0.1'].every(isLoopbackAddr) && ['172.17.0.1', '10.0.0.1', '::ffff:172.17.0.1', '::', '', undefined, '127.0.0.1.evil.example'].every((a) => !isLoopbackAddr(a)))

  console.log('\na deployed relay: sessions per visitor, in bounded memory')
  const L = makeWindowLimiter({ perWindow: 20, windowMs: 60_000, max: 100, now })
  const hits = Array.from({ length: 21 }, () => L.hit('203.0.113.5'))
  check('20 in a minute, and the 21st is refused with the time left of the window', hits.slice(0, 20).every((h) => h.ok) && hits[20].ok === false && hits[20].retryMs === 60_000)
  clock.t += 59_999
  const stillNo = L.hit('203.0.113.5')
  check('refused until the window ends (1 ms left), while another visitor is served', stillNo.ok === false && stillNo.retryMs === 1 && L.hit('198.51.100.7').ok === true)
  clock.t += 1
  check('and served again when it has: the window is fixed and starts with the first request', L.hit('203.0.113.5').ok === true)
  for (let i = 0; i < 5_000; i++) L.hit(`visitor-${i}`)
  check('5,000 visitors in one minute leave 100 remembered, not 5,000', L.size() === 100, `${L.size()} keys`)
  clock.t += 60_000
  L.hit('one-more')
  check('windows that have ended are forgotten at the next new visitor', L.size() === 1)
  const tight = makeWindowLimiter({ perWindow: 2, windowMs: 60_000, max: 3, now })
  tight.hit('a'); tight.hit('a')
  tight.hit('b'); tight.hit('c')
  check('a visitor over its limit stays refused while the table has room for it', tight.hit('a').ok === false && tight.size() === 3)

  console.log('\na deployed relay: refusals are counted, and a reader that has stopped is found')
  const lines = []
  const tally = makeTally({ log: (l) => lines.push(l), now })
  tally.flush()
  check('nothing refused: no line', lines.length === 0)
  for (let i = 0; i < 12; i++) tally.add('upgrades without a ticket')
  tally.add('session requests over the limit for one visitor')
  clock.t += 60_000
  tally.flush()
  tally.flush()
  check('a minute of refusals is one line of totals, then the count starts again', lines.length === 1 && lines[0] === 'refused in the last 60 s: upgrades without a ticket: 12; session requests over the limit for one visitor: 1', lines[0])
  check('a socket with more waiting than the limit is found, others are not', overBuffered([{ bufferedAmount: 0 }, { bufferedAmount: 2_097_152 }, { bufferedAmount: 2_097_153, id: 'slow' }, {}], 2_097_152).map((c) => c.id).join() === 'slow')

  console.log('\na deployed relay: GET /api/health and GET /api/session')
  const call = (api, { method = 'GET', url, headers = {}, from = '203.0.113.9' }) => {
    const out = { status: 0, headers: {}, body: null }
    api({ method, url, headers, socket: { remoteAddress: from } }, { writeHead(s, h) { out.status = s; out.headers = h }, end(d) { out.body = JSON.parse(d) } })
    return out
  }
  const mk = (secret, over = {}) => {
    const t = makeTally({ log: (l) => lines.push(l), now })
    const tk = makeTickets({ now })
    const state = { ok: true }
    const api = makeApi({ secret, tickets: tk, sessions: makeWindowLimiter({ perWindow: 20, now }), healthAsks: makeWindowLimiter({ perWindow: 60, now }), tally: t, health: () => ({ ok: state.ok, rooms: {} }), ...over })
    return { api, tally: t, tickets: tk, state }
  }
  const local = mk('')
  const lh = call(local.api, { url: '/api/health' })
  check('on this machine (no proxy secret): health answers 200, and there is no session route', lh.status === 200 && lh.body.ok === true && call(local.api, { url: '/api/session' }).status === 404 && call(local.api, { url: '/api/session', headers: { [PROXY_HEADER]: SECRET } }).status === 404)
  check('every answer says no-store, nosniff and close, with its length', lh.headers['cache-control'] === 'no-store' && lh.headers['x-content-type-options'] === 'nosniff' && lh.headers.connection === 'close' && lh.headers['content-length'] === Buffer.byteLength(JSON.stringify(lh.body)) && /^application\/json/.test(lh.headers['content-type']))
  const dep = mk(SECRET)
  const P = { [PROXY_HEADER]: SECRET }
  check('any other path is 404: /, /ws, /api, /api/session/, /api/health/x, /.env, //api/session, a path that is not one', ['/', '/ws', '/api', '/api/', '/api/session/', '/api/health/x', '/.env', '/API/SESSION', '//api/session', '/api/session%2f', 'http://[', ''].every((u) => call(dep.api, { url: u, headers: P }).status === 404))
  check('a query string does not change the route, and is not read', call(dep.api, { url: '/api/health?x=1', headers: P }).status === 200 && call(dep.api, { url: '/api/session?ip=198.51.100.7', headers: P }).status === 200)
  check('only GET: POST, PUT, DELETE, HEAD and OPTIONS are 405 and name GET', ['POST', 'PUT', 'DELETE', 'HEAD', 'OPTIONS', 'get'].every((m) => ['/api/health', '/api/session'].every((u) => { const r = call(dep.api, { method: m, url: u, headers: P }); return r.status === 405 && r.headers.allow === 'GET' })))
  check('health, deployed: 403 without the proxy header, 200 with it, 200 from this machine without it', call(dep.api, { url: '/api/health' }).status === 403 && call(dep.api, { url: '/api/health', headers: P }).status === 200 && call(dep.api, { url: '/api/health', from: '127.0.0.1' }).status === 200 && call(dep.api, { url: '/api/health', from: '::ffff:127.0.0.1' }).status === 200 && call(dep.api, { url: '/api/health', from: '172.17.0.1' }).status === 403)
  dep.state.ok = false
  check('health answers 503 when the relay says it is not serving', call(dep.api, { url: '/api/health', from: '127.0.0.1' }).status === 503 && call(dep.api, { url: '/api/health', headers: P }).body.ok === false)
  dep.state.ok = true
  check('session: 403 without the proxy header, with a wrong one, with one sent twice, and from this machine without it', [{}, { [PROXY_HEADER]: SECRET.slice(1) + 'x' }, { [PROXY_HEADER]: `${SECRET}, ${SECRET}` }, { [PROXY_HEADER]: '' }].every((h) => call(dep.api, { url: '/api/session', headers: h }).status === 403) && call(dep.api, { url: '/api/session', from: '127.0.0.1' }).status === 403)
  const s1 = call(dep.api, { url: '/api/session', headers: { ...P, [CLIENT_IP_HEADER]: '198.51.100.7' } })
  check('session with the proxy header: 200 { ticket, ttlMs }, no-store, and the ticket opens one socket for the visitor the proxy named', s1.status === 200 && s1.body.ttlMs === 60_000 && Object.keys(s1.body).sort().join() === 'ticket,ttlMs' && s1.headers['cache-control'] === 'no-store' && dep.tickets.take(s1.body.ticket).visitor === '198.51.100.7')
  const who = (headers, from) => dep.tickets.take(call(dep.api, { url: '/api/session', headers: { ...P, ...headers }, from }).body.ticket).visitor
  check('the visitor is the proxy\'s own header when it is an address, else the socket: X-Forwarded-For and its kin are never read', who({ 'x-forwarded-for': '198.51.100.99', 'x-real-ip': '198.51.100.98', forwarded: 'for=198.51.100.97' }, '10.0.0.2') === '10.0.0.2' && who({ [CLIENT_IP_HEADER]: 'not an address', 'x-forwarded-for': '198.51.100.99' }, '10.0.0.3') === '10.0.0.3' && who({ [CLIENT_IP_HEADER]: '198.51.100.1, 198.51.100.2' }, '10.0.0.4') === '10.0.0.4' && who({ [CLIENT_IP_HEADER]: '2001:db8:9:9::5' }, '10.0.0.5') === '2001:db8:9:9::/64')
  const dep2 = mk(SECRET)
  const runOf = Array.from({ length: 21 }, () => call(dep2.api, { url: '/api/session', headers: { ...P, [CLIENT_IP_HEADER]: '198.51.100.7' } }))
  check('the 21st session of one visitor in a minute is 429 with retry-after in seconds, and another visitor is still served', runOf.slice(0, 20).every((r) => r.status === 200) && runOf[20].status === 429 && runOf[20].headers['retry-after'] === '60' && runOf[20].body.retryMs === 60_000 && call(dep2.api, { url: '/api/session', headers: { ...P, [CLIENT_IP_HEADER]: '198.51.100.8' } }).status === 200)
  const hRun = Array.from({ length: 61 }, () => call(dep2.api, { url: '/api/health', headers: { ...P, [CLIENT_IP_HEADER]: '198.51.100.7' } }).status)
  check('health through the proxy is limited per visitor too (60 a minute); the check from this machine is not', hRun.slice(0, 60).every((s) => s === 200) && hRun[60] === 429 && Array.from({ length: 200 }, () => call(dep2.api, { url: '/api/health', from: '127.0.0.1' }).status).every((s) => s === 200))
  lines.length = 0
  call(dep2.api, { url: '/api/session', headers: { [CLIENT_IP_HEADER]: '198.51.100.50' }, from: '198.51.100.51' })
  call(dep2.api, { url: '/secret-path-198.51.100.52?ticket=abc', from: '198.51.100.53' })
  dep2.tally.flush()
  check('what was refused is counted in the relay\'s own words: no address, no path, no header value', lines.length === 1 && !/198\.51\.100|secret-path|ticket=|proxy-secret/.test(lines[0]) && /session requests without the proxy header: 1/.test(lines[0]) && /requests for a path that does not exist: 1/.test(lines[0]), lines[0])

  console.log('\na deployed relay: the settings that stop it, and what it prints when it starts')
  const dir = path.dirname(fileURLToPath(import.meta.url))
  // every setting this part is about is given here, empty where it is meant to be unset, so that a
  // server/.env on the machine that runs the checks cannot answer for it
  const base = { PATH: process.env.PATH, RELAY_PORT: '8799', HL_GRPC_ENDPOINT: '', HL_GRPC_TOKEN: '', QN_SQL_API_KEY: '', RELAY_HOST: '', SILENTNIGHT_PROXY_SECRET: '', ALLOWED_ORIGINS: '', RELAY_KEY: '', CACHE_DIR: fs.mkdtempSync(path.join(os.tmpdir(), 'silent-night-gate-')) }
  const run = (extra) => spawnSync(process.execPath, [path.join(dir, 'relay.js')], { env: { ...base, ...extra }, encoding: 'utf8', timeout: 8_000 })
  const stopped = (r, ...names) => r.status === 2 && names.every((n) => r.stderr.includes(n)) && !/ws:\/\//.test(r.stdout)
  const SITE = 'https://your-site.vercel.app'
  const open1 = run({ RELAY_HOST: '0.0.0.0' })
  check('RELAY_HOST=0.0.0.0 without the proxy secret: exit 2, and the line names both settings', stopped(open1, 'RELAY_HOST', 'SILENTNIGHT_PROXY_SECRET'), `exit ${open1.status}`)
  check('the same for any address that is not loopback, with ALLOWED_ORIGINS set or not', [{ RELAY_HOST: '::' }, { RELAY_HOST: '10.0.0.5', ALLOWED_ORIGINS: SITE }].every((e) => stopped(run(e), 'RELAY_HOST')))
  const name1 = run({ RELAY_HOST: 'localhost' })
  check('RELAY_HOST=localhost (a name, not an address): exit 2', stopped(name1, 'RELAY_HOST', 'not an IP address'), `exit ${name1.status}`)
  const short = 'short-secret-of-31-characters-x'
  const short1 = run({ SILENTNIGHT_PROXY_SECRET: short, ALLOWED_ORIGINS: SITE })
  check(`a proxy secret under ${MIN_PROXY_SECRET} characters: exit 2, named, and its value is not printed`, short.length === 31 && stopped(short1, 'SILENTNIGHT_PROXY_SECRET', '32 characters') && !(short1.stdout + short1.stderr).includes(short), `exit ${short1.status}`)
  const noList = run({ SILENTNIGHT_PROXY_SECRET: SECRET })
  check('the proxy secret without ALLOWED_ORIGINS: exit 2 naming it (the default list is this machine\'s page)', stopped(noList, 'ALLOWED_ORIGINS', 'is not set') && !(noList.stdout + noList.stderr).includes(SECRET), `exit ${noList.status}`)
  check('and with an ALLOWED_ORIGINS that can match no page (*, or a path): exit 2 as well', ['*', 'your-site.vercel.app', 'https://your-site.vercel.app/app'].every((v) => stopped(run({ SILENTNIGHT_PROXY_SECRET: SECRET, ALLOWED_ORIGINS: v }), 'ALLOWED_ORIGINS', 'no entry that could match')))
  const three = run({ RELAY_HOST: 'relay.example.com', SILENTNIGHT_PROXY_SECRET: short })
  check('several wrong settings are all named before it stops', three.status === 2 && /RELAY_HOST/.test(three.stderr) && /shorter than 32/.test(three.stderr) && /ALLOWED_ORIGINS/.test(three.stderr))
  // The one check that lets the relay listen: for the lines it prints at start, with every secret it has.
  const KEY = 'relay-key-for-checks-0123456789'
  const port = /^\d{1,5}$/.test(process.env.CHECK_PORT || '') ? process.env.CHECK_PORT : '0'
  const started = await new Promise((resolve) => {
    const child = spawn(process.execPath, [path.join(dir, 'relay.js')], { env: { ...base, RELAY_PORT: port, SIM: '0', LIVE_REHEARSAL: '1', DEBUG: '1', SILENTNIGHT_PROXY_SECRET: SECRET, RELAY_KEY: KEY, ALLOWED_ORIGINS: SITE }, stdio: ['ignore', 'pipe', 'pipe'] })
    let out = ''
    let asked = false
    const read = (d) => {
      out += d
      if (!asked && /waiting for a client/.test(out)) {
        asked = true
        child.kill('SIGTERM')
      }
    }
    child.stdout.on('data', read)
    child.stderr.on('data', read)
    const giveUp = setTimeout(() => child.kill('SIGKILL'), 10_000)
    child.on('exit', (code, signal) => {
      clearTimeout(giveUp)
      resolve({ out, code, signal, asked })
    })
  })
  const pieces = (s) => [s, s.slice(0, 12), s.slice(-12), Buffer.from(s).toString('base64'), encodeURIComponent(s)]
  const D = (asked, mode, deployed) => debugOn({ asked, mode, deployed })
  check('debug commands: on in the simulator on this machine, in the live room only with DEBUG=1, and on a deployed relay in neither room without it', D(false, 'sim', false) === true && D(false, 'live', false) === false && D(false, 'sim', true) === false && D(false, 'live', true) === false && D(true, 'sim', true) === true && D(true, 'live', true) === true && D(true, 'live', false) === true)
  check('a deployed relay started with DEBUG=1 says so in a warning', started.asked && /debug=live:on,sim:on/.test(started.out) && /WARNING: DEBUG=1 on a deployed relay/.test(started.out))
  check('a deployed relay starts on loopback, and says that it is deployed and what one visitor may have', started.asked && /deployed \(SILENTNIGHT_PROXY_SECRET is set\)/.test(started.out) && /at most 20 tickets a minute and 3 connections at a time/.test(started.out) && started.out.includes(SITE), started.out.split('\n').find((l) => /deployed/.test(l))?.slice(0, 120) ?? started.out.slice(0, 200))
  check('no line it prints holds the proxy secret or the relay key, whole or in part', started.asked && ![...pieces(SECRET), ...pieces(KEY)].some((x) => started.out.includes(x)))
  check('SIGTERM stops it cleanly: one line, exit code 0', started.code === 0 && started.signal === null && /SIGTERM: stopping\. 0 connections to close/.test(started.out), `code ${started.code}, signal ${started.signal}`)
  fs.rmSync(base.CACHE_DIR, { recursive: true, force: true })
}

async function canary() {
  console.log('\na credential never reaches a log line (A5)')
  const scrub = makeScrub([CANARY.token, CANARY.sql, CANARY.host, CANARY.name])
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'silent-night-check-'))
  const logs = []
  const backend = createLiveBackend({ cfg: makeCfg({ mode: 'live', cacheDir: dir, tpslSnapshotMax: 3, tpslSnapshotWindowMs: 900_000 }), endpoint: CANARY.host + ':10000', token: CANARY.token, sqlKey: CANARY.sql, log: (l) => logs.push(scrub(l)), scrub })
  const realFetch = globalThis.fetch
  const asked = []
  const answer = { ok: false, status: 500, body: '' }
  globalThis.fetch = async (url) => {
    asked.push(String(url))
    return { ok: answer.ok, status: answer.status, text: async () => answer.body }
  }
  const tryStates = async () => {
    try {
      await backend.fetchStates([addr(1)])
      return 'no error'
    } catch (e) {
      return e.message
    }
  }
  try {
    const msgs = []
    // an error body that echoes a credential, placed so that the cut at 240 characters falls inside it
    for (const secret of [CANARY.token, CANARY.name, CANARY.host])
      for (const at of [240 - 3, 240 - 8, 240 - Math.floor(secret.length / 2), 240 - secret.length + 2, 10]) {
        answer.ok = false
        answer.body = 'x'.repeat(at) + secret + ' was not found'
        msgs.push(await tryStates())
        answer.ok = true
        answer.body = JSON.stringify({ error: { code: -32000, message: 'y'.repeat(Math.max(0, at - 36)) + secret + ' was not found' } })
        msgs.push(await tryStates())
      }
    check('an upstream error that echoes the token or the endpoint name is scrubbed before it is cut, wherever the cut falls', msgs.length === 30 && msgs.every((m) => /^HTTP 500: |^hl_batchClearinghouseStates: /.test(m) && !leaks(m)), msgs.filter(leaks).map((m) => m.slice(-40)).join(' | '))
    check('and the message is still cut short', msgs.every((m) => m.length <= 290))
    check('the call went to the endpoint and nowhere else (a stub here: no network)', asked.length === 30 && asked.every((u) => u === `https://${CANARY.host}/hypercore`))
  } finally {
    globalThis.fetch = realFetch
    fs.rmSync(dir, { recursive: true, force: true })
  }
  const e = new Error(`connect ECONNREFUSED ${CANARY.host}:10000 with x-token ${CANARY.token}`)
  const line = crashLine(scrub, 'uncaught exception, stopping', e)
  check('the line printed for an error nothing caught is scrubbed too, stack included', /^\[relay\] uncaught exception, stopping: Error: connect ECONNREFUSED <redacted>:10000 with x-token <redacted>/.test(line) && !leaks(line), line.split('\n')[0].slice(0, 120))
  check('a secret that contains another is taken out whole', scrub(`a ${CANARY.host} b ${CANARY.name} c`) === 'a <redacted> b <redacted> c')
}

// ---------------------------------------------------------------------------
const t0 = Date.now()
await seedRetry()
await chunkedSnapshot()
await riskiestChange()
await fillRefreshCap()
await darkHouse()
await baselineAges()
await poolOnDisk()
await seedPause()
await hostileText()
await watchList()
year()
await backoff()
await openThrows()
await budget()
coins()
await forcedEvents()
await schedule()
await twoRooms()
await hostileMessages()
await relayFields()
yesOrNo()
liveSmokeGate()
whoGetsIn()
refusalsAndSeats()
await silentSocket()
await capsOnDisk()
await canary()
await deployedGate()
const failed = results.filter((r) => !r.ok)
console.log(`\n${results.length} checks in ${((Date.now() - t0) / 1000).toFixed(1)} s`)
console.log(failed.length ? `RESULT: FAIL (${failed.length} failed)` : 'RESULT: PASS')
process.exit(failed.length ? 1 : 0)
