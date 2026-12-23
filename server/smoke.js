// Silent Night: smoke test.
//
//   SMOKE_LIVE=1 npm run smoke   live endpoint, ~25 s. This starts the paid live room, so it has to
//                             be asked for: without SMOKE_LIVE=1 the script stops before it starts
//                             anything when the relay would find credentials. With no credentials
//                             `npm run smoke` runs the simulator. The start counts against the same
//                             cap as any other (LIVE_STARTS_PER_HOUR, kept in server/cache/).
//   npm run smoke:sim         simulated village
//   npm run smoke:lifecycle   sim + forced events: liquidation, dark, arrival, sleep, prints,
//                             lookup limits, resume, relay restart, a failing start, the
//                             simulator's schedule, the two rooms, who may enter the live room,
//                             the caps across a restart, a deployed relay (tickets, the proxy
//                             secret, per-visitor limits) and the silent connection (about three minutes)
//
//   SMOKE_PORT (default 8799) is the port the relay under test listens on. If something is
//   already listening there the test stops at once and says so. SMOKE_SECS is how long the
//   plain smoke listens (default 25).
//
// Starts the relay as a child process on its own port, connects like the
// front end would, and prints what arrived. Exits non-zero if a required
// stream delivered nothing. Prints no credentials: the relay never sends any.

import { spawn } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import http from 'node:http'
import net from 'node:net'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import dotenv from 'dotenv'
import WebSocket from 'ws'
import { flagValue } from './guard.js'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const args = process.argv.slice(2)
const arg = (name, d) => {
  const i = args.indexOf(`--${name}`)
  return i >= 0 && args[i + 1] !== undefined ? args[i + 1] : d
}
const LIFECYCLE = args.includes('--lifecycle')
const SECS = Number(arg('secs', process.env.SMOKE_SECS || 25))
const PORT = Number(process.env.SMOKE_PORT || 8799)
const QUIET = args.includes('--quiet')
const WAIT = Number(arg('wait', 90)) // seconds to wait for the village before giving up

// This script is a program, not a browser page: it sends no Origin header, and a client like that gets
// the simulator only unless it presents the relay's key. The relay under test is given a key made for
// this run, and every connection below presents it. It is never printed.
const KEY = randomBytes(24).toString('hex')
// The relay under test is the one on this machine, whatever server/.env says about a deployed one: both
// settings are given empty here, and a value in the environment is never replaced from the file. The
// deployed relay has a part of its own further down (deployedCheck).
const env = { ...process.env, RELAY_PORT: String(PORT), RELAY_KEY: KEY, RELAY_HOST: '', SILENTNIGHT_PROXY_SECRET: '' }

// Would this run start the paid live room? The relay decides from its environment and server/.env; the
// same two are read here, and no value from either is printed.
const fileEnv = (() => {
  try {
    return dotenv.parse(fs.readFileSync(path.join(__dirname, '.env'), 'utf8'))
  } catch {
    return {}
  }
})()
const setting = (k) => String((process.env[k] !== undefined ? process.env[k] : fileEnv[k]) ?? '').trim()
const WOULD_BE_LIVE = Boolean(setting('HL_GRPC_ENDPOINT') && setting('HL_GRPC_TOKEN')) && flagValue(setting('SIM')) === false && flagValue(setting('LIVE_REHEARSAL')) === false
if (WOULD_BE_LIVE && process.env.SMOKE_LIVE !== '1') {
  console.error('RESULT: FAIL (not started: this run would start the live room on your Quicknode endpoint, which costs credits. Ask for it with SMOKE_LIVE=1 npm run smoke, or run the simulator: npm run smoke:sim)')
  process.exit(1)
}
// Lifecycle runs need the debug commands and short timers. They keep the pool
// on disk in a directory of their own, so the restart check does not touch
// server/cache/, and they allow few lookups an hour so the cap can be reached.
const tmpCache = LIFECYCLE ? fs.mkdtempSync(path.join(os.tmpdir(), 'silent-night-smoke-')) : null
// SIM_DIRECTOR=0: while events are forced one at a time, the simulator's own schedule of houses going
// dark is off, so that it cannot put out the house a step is about to use. The schedule has a part of
// its own further down (directorCheck), with the director on.
if (LIFECYCLE) Object.assign(env, { DEBUG: '1', DARK_MS: '4000', ASLEEP_MS: '4000', FAR_DARK_MS: '4000', IDLE_GRACE_MS: '1500', POOL_PERSIST: '1', CACHE_DIR: tmpCache, WATCH_PER_HOUR: '9', SIM_DIRECTOR: '0' })
// A live run with a cache directory of its own still counts against the real caps: the two files that
// hold them are brought along, and taken back when the run ends (cleanUp).
const CAP_FILES = ['live-starts.json', 'tpsl-opens.json']
const realCache = process.env.CACHE_DIR ? path.resolve(process.env.CACHE_DIR) : path.join(__dirname, 'cache')
const moveCaps = (from, to) => {
  for (const f of CAP_FILES) {
    try {
      fs.mkdirSync(to, { recursive: true })
      fs.copyFileSync(path.join(from, f), path.join(to, f))
    } catch {
      /* no such file yet */
    }
  }
}
if (WOULD_BE_LIVE && tmpCache) moveCaps(realCache, tmpCache)

// The relay under test needs the port to itself. A relay left running there (an earlier test, or a
// village somebody is watching) would answer instead, and every check below would be about the wrong
// process: stop now, before anything is started.
const portFree = () =>
  new Promise((resolve) => {
    const probe = net.createServer()
    probe.once('error', (e) => resolve(e.code === 'EADDRINUSE' ? false : true))
    probe.once('listening', () => probe.close(() => resolve(true)))
    probe.listen(PORT, '127.0.0.1')
  })
if (!Number.isInteger(PORT) || PORT < 1 || PORT > 65535) {
  console.error(`RESULT: FAIL (SMOKE_PORT must be a port number, got ${JSON.stringify(process.env.SMOKE_PORT)})`)
  process.exit(1)
}
if (!(await portFree())) {
  console.error(`RESULT: FAIL (port ${PORT} is already in use: the smoke test starts its own relay there. Stop what is listening on it, or choose another port: SMOKE_PORT=8798 npm run smoke:sim)`)
  if (tmpCache) fs.rmSync(tmpCache, { recursive: true, force: true })
  process.exit(1)
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const relayLog = []
let relay = null
let exiting = false
function startRelay(extra = {}) {
  const child = spawn(process.execPath, [path.join(__dirname, 'relay.js')], { env: { ...env, ...extra }, stdio: ['ignore', 'pipe', 'pipe'] })
  for (const s of [child.stdout, child.stderr])
    s.on('data', (d) => {
      for (const line of String(d).split('\n').filter(Boolean)) {
        relayLog.push(line)
        if (!QUIET) console.log('   ' + line)
      }
    })
  child.on('exit', (code) => {
    if (!exiting && relay === child) {
      console.error(`relay exited early with code ${code}`)
      process.exit(1)
    }
  })
  relay = child
}
// Stop the relay this test started and wait until it has gone.
async function stopRelay() {
  const child = relay
  relay = null
  if (!child || child.exitCode !== null) return
  const gone = new Promise((r) => child.once('exit', r))
  child.kill('SIGTERM')
  await gone
}
startRelay()
const counts = {}
const all = []
const waiters = []
let hello = null
let village = null
let lastStats = null
let lastSources = null
let firstSources = null
let villageAt = 0
const current = new Map() // house id -> latest House, kept up to date like a front end would
const t0 = Date.now()

function onMsg(m) {
  counts[m.t] = (counts[m.t] || 0) + 1
  if (LIFECYCLE) all.push(m)
  if (m.t === 'hello') hello = m
  else if (m.t === 'village') {
    village = m
    villageAt = Date.now()
    for (const h of m.houses) current.set(h.id, h)
  } else if (m.t === 'house') current.set(m.house.id, m.house)
  else if (m.t === 'stop') {
    const h = current.get(m.id)
    if (h) Object.assign(h, { hasStop: m.hasStop, stopPx: m.stopPx })
  } else if (m.t === 'stats') lastStats = m
  else if (m.t === 'sources') {
    // baseline for rates: the first sample taken 8 s after the village is up,
    // i.e. after the one-off seed batch and the TP/SL snapshot have landed
    if (!firstSources && villageAt && Date.now() - villageAt >= 8000) firstSources = m
    lastSources = m
  }
  for (let i = waiters.length - 1; i >= 0; i--)
    if (waiters[i].pred(m)) {
      waiters[i].resolve(m)
      waiters.splice(i, 1)
    }
}
// Resolve with the first future message matching pred, or null on timeout.
function waitFor(pred, ms) {
  return new Promise((resolve) => {
    const w = { pred, resolve }
    waiters.push(w)
    setTimeout(() => {
      const i = waiters.indexOf(w)
      if (i >= 0) {
        waiters.splice(i, 1)
        resolve(null)
      }
    }, ms)
  })
}

// A connection the way this script makes one: no Origin header, the run's key, and a ping every 20 s
// like a page that is awake (a connection that sends nothing for 75 s is closed by the relay).
// opt.key false: without the key. opt.beat false: without the pings. opt.origin: with that Origin header.
const withKey = (query) => `${query || '?'}${query ? '&' : ''}key=${KEY}`
async function connect(query = '', opt = {}) {
  for (let i = 0; i < 40; i++) {
    try {
      return await new Promise((resolve, reject) => {
        const ws = new WebSocket(`ws://127.0.0.1:${PORT}/${opt.key === false ? query : withKey(query)}`, opt.origin ? { origin: opt.origin } : {})
        ws.once('open', () => {
          if (opt.beat !== false) {
            const beat = setInterval(() => ws.readyState === 1 && ws.send('{"cmd":"ping"}'), 20_000)
            ws.once('close', () => clearInterval(beat))
          }
          resolve(ws)
        })
        ws.once('error', reject)
      })
    } catch {
      await sleep(150)
    }
  }
  throw new Error('could not connect to the relay')
}
// One handshake with a given Origin header: 'open', or 'refused 401'.
function handshake(origin) {
  return new Promise((resolve) => {
    const ws = new WebSocket(`ws://127.0.0.1:${PORT}`, origin === undefined ? {} : { origin })
    ws.once('open', () => {
      ws.close()
      resolve('open')
    })
    ws.once('unexpected-response', (req, res) => resolve(`refused ${res.statusCode}`))
    ws.once('error', (e) => resolve(`error ${e.message}`))
  })
}
// Who may connect. The relay under test runs with ALLOWED_ORIGINS and WEB_PORT unset
// unless your environment or .env sets one, in which case this check is skipped.
async function originChecks() {
  if (setting('ALLOWED_ORIGINS') || setting('WEB_PORT')) return console.log('origin checks skipped: ALLOWED_ORIGINS or WEB_PORT is set')
  const want = [
    [undefined, 'open'], ['http://127.0.0.1:5173', 'open'], ['http://localhost:5173', 'open'], ['http://127.0.0.1:4173', 'open'], ['http://localhost:4173', 'open'],
    // this machine, but not the app's own page: another dev server, any port, no port, IPv6 loopback
    ['http://localhost:3000', 'refused'], ['http://127.0.0.1:8080', 'refused'], ['http://localhost', 'refused'], ['http://[::1]:4173', 'refused'],
    ['null', 'refused'], ['file://', 'refused'], ['https://localhost:5173', 'refused'], ['http://evil.example', 'refused'], ['https://evil.example', 'refused'],
    ['http://localhost.evil.example:5173', 'refused'], ['http://127.0.0.1.evil.example', 'refused'], ['http://127.0.0.1:5173/', 'refused'], ['http://user@127.0.0.1:5173', 'refused'],
  ]
  const got = []
  for (const [o, expect] of want) {
    const r = await handshake(o)
    got.push({ o, expect, r, ok: r.startsWith(expect) })
  }
  const show = (list) => list.map((x) => `${x.o === undefined ? '(no Origin header)' : x.o}: ${x.r}`).join('; ')
  const bad = got.filter((x) => !x.ok)
  check("origin: no Origin header and the app's own page (ports 5173 and 4173) are accepted", got.filter((x) => x.expect === 'open').every((x) => x.ok), show(got.filter((x) => x.expect === 'open')))
  const local = got.filter((x) => x.expect === 'refused' && /^http:\/\/(localhost|127\.0\.0\.1|\[::1\])(:\d+)?$/.test(x.o))
  check('origin: any other page on this machine is refused', local.length === 4 && local.every((x) => x.ok), show(local))
  check('origin: "null" and file:// are refused', got.filter((x) => x.o === 'null' || x.o === 'file://').every((x) => x.ok), show(got.filter((x) => x.o === 'null' || x.o === 'file://')))
  check('origin: foreign and look-alike origins are refused', bad.length === 0, bad.length ? 'wrong: ' + show(bad) : `${got.filter((x) => x.expect === 'refused').length} refused`)
  // A refused page shows only "Relay unreachable", so the relay's log has to say what happened: one line
  // per origin, naming it and the setting to change, and no second line when the page tries again.
  await handshake('http://localhost:3000')
  await handshake('http://localhost:3000')
  await sleep(300)
  const named = relayLog.filter((l) => /refused a page from "http:\/\/localhost:3000"/.test(l))
  check('origin: the relay log names a refused origin and the setting to change, once', named.length === 1 && /ALLOWED_ORIGINS/.test(named[0]) && !named[0].includes(KEY) && !/key=|mode=/.test(named[0]), named.length ? named[0].replace(/^\[relay\]\s*/, '').slice(0, 140) : 'no such line')
}

const results = []
const check = (name, ok, detail = '', required = true) => results.push({ name, ok: Boolean(ok), detail, required })
const usd = (n) => (n == null ? 'n/a' : '$' + Math.round(n).toLocaleString('en-US'))

async function lifecycle(ws) {
  const cmd = (c) => ws.send(JSON.stringify(c))
  const step = async (name, c, pred, ms = 8000) => {
    const p = waitFor(pred, ms)
    cmd(c)
    const m = await p
    check(name, m, m ? JSON.stringify(m).slice(0, 150) : 'no matching message')
    return m
  }
  const lit = village.houses.filter((h) => h.state === 'lit')
  const [a, b, c, d] = lit.map((h) => h.id)

  // Infosec's message, to a running relay: Number() throws on an object whose toString is not a function.
  // The relay answers and is still there for the steps below.
  await step('bigBuy with an object where the size belongs -> an ordinary print, and the relay runs on', JSON.parse('{"cmd":"bigBuy","coin":"BTC","usd":{"toString":1}}'), (m) => m.t === 'ack' && m.cmd === 'bigBuy' && m.ok === true && Number.isFinite(m.usd))
  await step('setRisk with an object where the distance belongs -> refused', JSON.parse(`{"cmd":"setRisk","id":${a},"dist":{"toString":1}}`), (m) => m.t === 'ack' && m.cmd === 'setRisk' && m.ok === false)
  await step('bigBuy -> tape (buy)', { cmd: 'bigBuy', coin: 'BTC' }, (m) => m.t === 'tape' && m.side === 'B' && !m.mega && m.coin === 'BTC')
  await step('bigSell mega -> tape (mega)', { cmd: 'bigSell', coin: 'ETH', mega: true }, (m) => m.t === 'tape' && m.side === 'A' && m.mega === true && m.coin === 'ETH')
  await step(`profitFill house ${b} -> fill, closedPnl > 0`, { cmd: 'profitFill', id: b }, (m) => m.t === 'fill' && m.id === b && m.closedPnl > 0)
  await sleep(1100) // the per-house fill rate cap is per second
  await step(`lossFill house ${b} -> fill, closedPnl < 0`, { cmd: 'lossFill', id: b }, (m) => m.t === 'fill' && m.id === b && m.closedPnl < 0)

  const near = (x) => x != null && Math.abs(x - 0.011) < 0.004
  await step(`setRisk house ${c} to 1.1% -> risk/house update`, { cmd: 'setRisk', id: c, dist: 0.011 }, (m) => (m.t === 'risk' && m.houses.some((r) => r[0] === c && near(r[1]))) || (m.t === 'house' && m.house.id === c && near(m.house.risk?.dist)), 12_000)

  const before = village.houses[a].addr
  const pLiq = waitFor((m) => m.t === 'liq' && m.id === a && m.tracked && m.fatal, 8000)
  const pDark = waitFor((m) => m.t === 'house' && m.house.id === a && m.house.state === 'dark', 8000)
  const pArr = waitFor((m) => m.t === 'house' && m.reason === 'arrival' && m.house.id === a, 16_000)
  cmd({ cmd: 'liquidate', id: a })
  const liq = await pLiq
  check(`liquidate house ${a} -> liq {tracked, fatal}`, liq, liq ? `${liq.coin} ${usd(liq.notional)}` : 'no liq message')
  const dark = await pDark
  check(`house ${a} goes dark`, dark, dark ? `reason=${dark.reason}` : 'no dark house message')
  const arr = await pArr
  check(`house ${a} is replaced after DARK_MS, same slot id, new wallet`, arr && arr.house.addr !== before && arr.house.state === 'lit' && arr.prev === before, arr ? `prev=${arr.prev?.slice(0, 10)} new=${arr.house.addr.slice(0, 10)} ${(Date.now() - (dark?.house.since ?? Date.now())) / 1000}s after dark` : 'no arrival')

  const pSleep = waitFor((m) => m.t === 'house' && m.house.id === d && m.house.state === 'asleep', 12_000)
  const pArr2 = waitFor((m) => m.t === 'house' && m.reason === 'arrival' && m.house.id === d, 20_000)
  cmd({ cmd: 'sleep', id: d })
  const asleep = await pSleep
  check(`sleep house ${d} -> asleep`, asleep, asleep ? `reason=${asleep.reason}` : 'no asleep house message')
  const arr2 = await pArr2
  check(`house ${d} is replaced after ASLEEP_MS`, arr2 && arr2.house.state === 'lit', arr2 ? `new=${arr2.house.addr.slice(0, 10)}` : 'no arrival')

  const f = village.far.find((x) => x.state === 'lit' && x.idx >= 5)
  if (f) {
    const pFarLiq = waitFor((m) => m.t === 'liq' && m.farIdx === f.idx, 8000)
    const pFarDark = waitFor((m) => m.t === 'far' && m.idx === f.idx && m.state === 'dark', 8000)
    const pFarBack = waitFor((m) => m.t === 'far' && m.idx === f.idx && m.state !== 'dark', 16_000)
    cmd({ cmd: 'liquidate', far: f.idx })
    check(`liquidate far light ${f.idx} -> liq {farIdx}`, await pFarLiq)
    check(`far light ${f.idx} goes dark`, await pFarDark)
    const back = await pFarBack
    check(`far light ${f.idx} slot is reused or switched off after FAR_DARK_MS`, back, back ? `state=${back.state} addr=${back.addr?.slice(0, 10) ?? 'none'}` : 'no far message')
  }
  const debugAcks = all.filter((m) => m.t === 'ack')

  // watch: a visitor looks up a wallet. In sim every address exists; one ending
  // in 0 has no position and one ending in 1 has a position that is too small.
  // In live mode these made-up addresses have no position at all.
  const ackFor = (addr) => waitFor((m) => m.t === 'ack' && m.cmd === 'watch' && (m.addr === addr || (!m.addr && addr === null)), 8000)
  const fresh = '0x' + '5a17'.repeat(9) + 'c0d7'
  const pFar = waitFor((m) => m.t === 'far' && m.addr === fresh && m.watched, 8000)
  let p = ackFor(fresh)
  cmd({ cmd: 'watch', addr: fresh.toUpperCase().replace('0X', '0x') })
  const w1 = await p
  if (hello.mode === 'sim') {
    check('watch a new wallet -> ack ok, far light flagged watched', w1 && w1.ok && w1.kind === 'far' && w1.far.watched && w1.far.addr === fresh, w1 ? JSON.stringify(w1).slice(0, 200) : 'no ack')
    check('watched wallet is broadcast as a far message', await pFar)
  } else {
    check('watch an address with no position -> refused with a reason', w1 && !w1.ok && w1.reason === 'no_position', w1 ? JSON.stringify(w1) : 'no ack')
  }
  p = ackFor('0x' + '5a17'.repeat(9) + 'c0d1')
  cmd({ cmd: 'watch', addr: '0x' + '5a17'.repeat(9) + 'c0d1' })
  const w2 = await p
  check('a second lookup inside 3 s is rate limited', w2 && !w2.ok && w2.reason === 'rate_limited', w2 ? `${w2.reason}: ${w2.error}` : 'no ack')
  p = ackFor(null)
  cmd({ cmd: 'watch', addr: '0x1234' })
  const w3 = await p
  check('watch with a malformed address -> bad_address', w3 && !w3.ok && w3.reason === 'bad_address', w3 ? w3.reason : 'no ack')
  const h0 = village.houses[6] // a house none of the steps above touched
  p = ackFor(h0.addr)
  cmd({ cmd: 'watch', addr: h0.addr })
  const w4 = await p
  check('watch a wallet that is already a house -> found without a lookup', w4 && w4.ok && (w4.kind === 'house' || w4.kind === 'far'), w4 ? `${w4.kind} ${w4.id ?? w4.idx}` : 'no ack')
  if (hello.mode === 'sim') {
    await new Promise((r) => setTimeout(r, 3100))
    const none = '0x' + '5a17'.repeat(9) + 'c0d0'
    p = ackFor(none)
    cmd({ cmd: 'watch', addr: none })
    const w5 = await p
    check('watch a wallet with no position -> no_position', w5 && !w5.ok && w5.reason === 'no_position', w5 ? `${w5.reason}: ${w5.error}` : 'no ack')
    await new Promise((r) => setTimeout(r, 3100))
    const small = '0x' + '5a17'.repeat(9) + 'c0d1'
    p = ackFor(small)
    cmd({ cmd: 'watch', addr: small })
    const w6 = await p
    check('watch a wallet under the size floor -> too_small', w6 && !w6.ok && w6.reason === 'too_small', w6 ? `${w6.reason}: ${w6.error}` : 'no ack')
    // five lookups per connection: three used above, two more, then the limit
    let last = null
    for (let i = 0; i < 3; i++) {
      await new Promise((r) => setTimeout(r, 3100))
      const a = '0x' + '5a17'.repeat(9) + 'c0e' + (i + 2)
      p = ackFor(a)
      cmd({ cmd: 'watch', addr: a })
      last = await p
    }
    check('the sixth lookup on one connection -> limit_reached', last && !last.ok && last.reason === 'limit_reached', last ? `${last.reason}: ${last.error}` : 'no ack')
    await watchBudget(none)
  }

  // one command above is refused on purpose: the setRisk whose distance is an object
  const meant = debugAcks.filter((x) => !x.ok && x.cmd === 'setRisk' && /dist must be a number/.test(x.error || ''))
  const acks = debugAcks.filter((x) => !meant.includes(x))
  check('every command was acknowledged ok, but for the one refused on purpose', acks.length >= 8 && acks.every((x) => x.ok) && meant.length === 1, acks.filter((x) => !x.ok).map((x) => `${x.cmd}: ${x.error}`).join('; ') || `${acks.length} acks, ${meant.length} refused on purpose`)
}

// The limits that a reconnect cannot reset. Five metered lookups were made
// above (WATCH_PER_HOUR is 9 in this run).
async function watchBudget(askedBefore) {
  // one lookup on a connection of its own; resolves with the ack
  const once = (addr) =>
    new Promise((resolve) => {
      const ws = new WebSocket(`ws://127.0.0.1:${PORT}`)
      const done = (m) => {
        clearTimeout(to)
        ws.close()
        resolve(m)
      }
      const to = setTimeout(() => done(null), 5000)
      ws.on('message', (raw) => {
        const m = JSON.parse(raw)
        if (m.t === 'village') ws.send(JSON.stringify({ cmd: 'watch', addr }))
        else if (m.t === 'ack' && m.cmd === 'watch') done(m)
      })
      ws.on('error', () => done(null))
    })
  const rnd = () => '0x' + Array.from({ length: 39 }, () => '0123456789abcdef'[Math.floor(Math.random() * 16)]).join('') + '0'

  const again = await once(askedBefore)
  check('an address asked again within 5 minutes is answered from memory', again && again.cached === true && again.reason === 'no_position', again ? JSON.stringify(again) : 'no ack')

  // a reconnect loop: a new connection for every lookup, as fast as they open
  await sleep(3100)
  const t0 = Date.now()
  const reasons = {}
  let metered = 0
  for (let i = 0; i < 30; i++) {
    const m = await once(rnd())
    const k = m ? (m.cached ? 'cached' : m.reason || 'ok') : 'none'
    reasons[k] = (reasons[k] || 0) + 1
    if (m && !m.cached && m.reason === 'no_position') metered++
  }
  const secs = (Date.now() - t0) / 1000
  const allowed = Math.floor(secs / 3) + 1
  check('a reconnect loop gets one metered lookup per 3 s, whatever the connection', metered >= 1 && metered <= allowed && reasons.rate_limited >= 30 - allowed, `30 connections in ${secs.toFixed(1)} s: ${metered} reached the backend (at most ${allowed} allowed), ${JSON.stringify(reasons)}`)

  // keep going, one every 3.1 s, until the hourly budget of 9 is spent
  let hourly = null
  let more = 0
  for (let i = 0; i < 6 && !hourly; i++) {
    await sleep(3100)
    const m = await once(rnd())
    if (m && m.reason === 'hourly_limit') hourly = m
    else if (m && m.reason === 'no_position') more++
  }
  check('after WATCH_PER_HOUR lookups the relay refuses with hourly_limit', hourly && 5 + metered + more === 9, hourly ? `5 earlier + ${metered} + ${more} = ${5 + metered + more} metered, then: ${hourly.error}` : `no hourly_limit after ${5 + metered + more} metered lookups`)
}

// A client that returns after the idle stop, while the verified pool is still
// fresh, must get its village back without the whole seed list being verified again.
async function resumeCheck(ws) {
  const from = relayLog.length
  const cfg0 = hello.config
  const session0 = hello.session
  check('hello carries a session id, the room and the rooms there are', /^[A-Za-z0-9-]{8,64}$/.test(session0 || '') && hello.mode === 'sim' && Array.isArray(hello.modes) && hello.modes.join() === 'sim' && hello.liveOff === 'sim_only', `session ${String(session0).slice(0, 8)}..., mode ${hello.mode}, modes ${hello.modes}, liveOff ${hello.liveOff}`)
  ws.close()
  for (let i = 0; i < 80 && !relayLog.slice(from).some((l) => /stopping all polls and streams/.test(l)); i++) await sleep(100)
  check('the relay stops when the last client leaves', relayLog.slice(from).some((l) => /stopping all polls and streams/.test(l)))
  const pVillage = waitFor((m) => m.t === 'village', 30_000)
  const ws2 = await connect()
  ws2.on('message', (raw) => onMsg(JSON.parse(raw)))
  const v = await pVillage
  const line = relayLog.slice(from).find((l) => /resume: reusing the pool/.test(l))
  const m = line && line.match(/refreshing (\d+) wallets \(a cold start verifies (\d+)\)/)
  check('a reconnect after the idle stop reuses the verified pool', Boolean(m) && +m[1] < +m[2] && +m[1] <= cfg0.houses + cfg0.farMax + 40, line ? line.replace(/^\[relay[^\]]*\]\s*/, '') : 'no resume line in the relay log')
  const lit = v ? v.houses.filter((h) => h.state === 'lit').length : 0
  check('the village is rebuilt after the resume', v && lit >= cfg0.houses * 0.8, v ? `${lit} lit houses, ${v.far.length} far lights` : 'no village message')
  check('a second connection to the same relay gets the same session id', hello.session === session0, `${String(hello.session).slice(0, 8)}... and ${String(session0).slice(0, 8)}...`)
  return ws2
}

// The relay process is stopped and started again: the pool it wrote to disk
// must give the village back without a cold start.
async function restartCheck(ws) {
  const session0 = hello.session
  ws.close()
  await stopRelay()
  const from = relayLog.length
  startRelay()
  const pVillage = waitFor((m) => m.t === 'village', 30_000)
  const ws2 = await connect()
  ws2.on('message', (raw) => onMsg(JSON.parse(raw)))
  const v = await pVillage
  const line = relayLog.slice(from).find((l) => /resume: reusing the pool/.test(l))
  const m = line && line.match(/refreshing (\d+) wallets \(a cold start verifies (\d+)\)/)
  check('a restarted relay resumes from the pool on disk', Boolean(m) && /kept on disk/.test(line) && +m[1] < +m[2], line ? line.replace(/^\[relay[^\]]*\]\s*/, '') : 'no resume line in the relay log')
  const lit = v ? v.houses.filter((h) => h.state === 'lit').length : 0
  check('the village is rebuilt after the restart', v && lit >= hello.config.houses * 0.8, v ? `${lit} lit houses, ${v.far.length} far lights` : 'no village message')
  check('a restarted relay has a new session id', /^[A-Za-z0-9-]{8,64}$/.test(hello.session || '') && hello.session !== session0, `${String(hello.session).slice(0, 8)}... was ${String(session0).slice(0, 8)}...`)
  return ws2
}

// A start that fails. SIM_FAIL_STATES makes the first batch calls fail and
// SIM_FAST_RETRY shortens every pause to a hundredth, so the whole ladder
// (10 s to 5 min) is walked in about five seconds.
async function failingStartCheck(ws) {
  ws.close()
  await stopRelay()
  const fresh = { POOL_PERSIST: '0', SIM_FAST_RETRY: '1' }

  // two failures, then it works
  let from = relayLog.length
  startRelay({ ...fresh, SIM_FAIL_STATES: '2' })
  let pVillage = waitFor((m) => m.t === 'village', 20_000)
  let pStatus = waitFor((m) => m.t === 'status' && /trying again/.test(m.detail || ''), 20_000)
  let c = await connect()
  c.on('message', (raw) => onMsg(JSON.parse(raw)))
  const told = await pStatus
  const v = await pVillage
  const fails = relayLog.slice(from).filter((l) => /seed batch failed \(attempt/.test(l)).length
  check('a seed batch that fails twice is retried and the village is built', v && fails === 2 && told, `${fails} failed attempts logged, status: ${told ? told.detail : 'none'}`)
  c.close()
  await stopRelay()

  // it never works: six attempts, then the relay gives up and says so
  from = relayLog.length
  startRelay({ ...fresh, SIM_FAIL_STATES: '9' })
  let pGone = waitFor((m) => m.t === 'status' && m.phase === 'unreachable', 30_000)
  c = await connect()
  c.on('message', (raw) => onMsg(JSON.parse(raw)))
  const gone = await pGone
  const log1 = relayLog.slice(from)
  const attempts = log1.filter((l) => /seed batch failed \(attempt/.test(l)).length + log1.filter((l) => /the seed batch failed 6 times/.test(l)).length
  check('a seed batch that keeps failing is tried 6 times, then clients get status "unreachable"', gone && attempts === 6, gone ? `${attempts} attempts, status: ${gone.detail}` : `${attempts} attempts, no unreachable status`)
  const n = relayLog.length
  await sleep(2500)
  check('after giving up nothing more is tried while the client just waits', !relayLog.slice(n).some((l) => /seed batch|starting polls/.test(l)), `${relayLog.length - n} new log lines`)
  // a new connection starts a new round (the next three calls fail too, then the tenth works)
  pVillage = waitFor((m) => m.t === 'village', 30_000)
  const c2 = await connect()
  c2.on('message', (raw) => onMsg(JSON.parse(raw)))
  const v2 = await pVillage
  check('a client that reconnects starts a new round, which can succeed', v2 && relayLog.slice(n).some((l) => /client connected: starting polls and streams/.test(l)), v2 ? `${v2.houses.filter((h) => h.state === 'lit').length} lit houses` : 'no village')
  c.close()
  return c2
}

// A connection of its own, with its own record of what arrived: the parts below start other relays, and
// what they see must not be mixed into the report about the first one.
async function client(query = '', opt = {}) {
  const ws = await connect(query, opt)
  const c = { ws, got: [], waiters: [] }
  ws.on('message', (raw) => {
    const m = JSON.parse(raw)
    m.at = Date.now()
    c.got.push(m)
    for (let i = c.waiters.length - 1; i >= 0; i--)
      if (c.waiters[i].pred(m)) {
        c.waiters[i].resolve(m)
        c.waiters.splice(i, 1)
      }
  })
  c.send = (o) => ws.send(JSON.stringify(o))
  c.wait = (pred, ms) => {
    const had = c.got.find(pred)
    if (had) return Promise.resolve(had)
    return new Promise((resolve) => {
      const w = { pred, resolve }
      c.waiters.push(w)
      setTimeout(() => {
        const i = c.waiters.indexOf(w)
        if (i >= 0) {
          c.waiters.splice(i, 1)
          resolve(null)
        }
      }, ms)
    })
  }
  c.next = (pred, ms) => {
    const from = c.got.length
    return c.wait((m) => c.got.indexOf(m) >= from && pred(m), ms)
  }
  return c
}

// The simulator's schedule, with the director on (the default): the first house goes dark 25 to 40 s
// after the village arrives, and was seen in danger and then critical on the way.
async function directorCheck(ws) {
  ws.close()
  await stopRelay()
  startRelay({ POOL_PERSIST: '0', SIM_DIRECTOR: '1', DARK_MS: '180000', ASLEEP_MS: '120000' })
  const c = await client()
  const v = await c.wait((m) => m.t === 'village', 30_000)
  if (!v) {
    check('the schedule: a village to watch', false, 'no village message')
    return c.ws
  }
  const dark = await c.wait((m) => m.t === 'house' && m.reason === 'liquidated', 45_000)
  const id = dark?.house.id
  const secs = dark ? (dark.at - v.at) / 1000 : null
  check('the schedule: the first house goes dark 25 to 40 s after the village arrives', dark && secs >= 25 && secs <= 40, dark ? `house ${id} after ${secs.toFixed(1)} s` : 'no house went dark in 45 s')
  if (dark) {
    // what the page knew of its distance, in order: house messages and risk rows
    const dist = []
    for (const m of c.got) {
      if (m.at > dark.at) break
      if (m.t === 'village') dist.push([m.at, m.houses[id].risk?.dist])
      else if (m.t === 'house' && m.house.id === id && m.house.state === 'lit') dist.push([m.at, m.house.risk?.dist])
      else if (m.t === 'risk') for (const r of m.houses) if (r[0] === id) dist.push([m.at, r[1]])
    }
    const since = (pred) => {
      // how long, up to the light going out, every reading has satisfied pred
      let t = dark.at
      for (let i = dist.length - 1; i >= 0 && dist[i][1] != null && pred(dist[i][1]); i--) t = dist[i][0]
      return (dark.at - t) / 1000
    }
    const underEight = since((d) => d < 0.08)
    const underThree = since((d) => d < 0.03)
    check('the schedule: it is under 8% for at least 10 s before the light goes out, and under 3% for the last 4 s or more', underEight - underThree >= 10 && underThree >= 4, `danger ${(underEight - underThree).toFixed(1)} s, critical ${underThree.toFixed(1)} s`)
    const liq = c.got.find((m) => m.t === 'liq' && m.id === id)
    check('the schedule: an ordinary simulated liquidation, nothing synthetic', liq && liq.fatal && !liq.synthetic && !dark.house.synthetic && !dark.synthetic)
    const others = c.got.filter((m) => m.t === 'house' && m.reason === 'liquidated' && m.at <= dark.at + 500)
    check('the schedule: no other house went dark before it', others.length === 1, `${others.length} in the first ${secs.toFixed(0)} s`)
  }
  return c.ws
}

// The two rooms. LIVE_REHEARSAL=1 gives the relay a live room that is a second simulator, so the
// switch can be tested without an endpoint and without spending anything.
async function roomsCheck(ws) {
  ws.close()
  await stopRelay()
  let from = relayLog.length
  startRelay({ SIM: '0', LIVE_REHEARSAL: '1', DEBUG: '0', POOL_PERSIST: '0', IDLE_GRACE_MS: '6000', LIVE_START_GAP_MS: '40000', HL_GRPC_ENDPOINT: '', HL_GRPC_TOKEN: '', QN_SQL_API_KEY: '' })
  const liveStarts = () => relayLog.slice(from).filter((l) => /\[relay:live\] client connected: starting polls and streams/.test(l)).length
  const c = await client()
  const h1 = await c.wait((m) => m.t === 'hello', 10_000)
  const v1 = await c.wait((m) => m.t === 'village', 30_000)
  check('rooms: a connection starts in the live room, and hello names both rooms', h1 && h1.mode === 'live' && h1.modes.join() === 'live,sim' && h1.config.rehearsal === true && Boolean(v1), h1 ? `mode ${h1.mode}, modes ${h1.modes}, rehearsal ${h1.config.rehearsal}` : 'no hello')
  // who may enter the live room: a page on the list, or a program that presents the relay's key
  const k = await client('', { key: false })
  const hk = await k.wait((m) => m.t === 'hello', 5_000)
  check('access: a client with no Origin header and no key is put in the simulator, and hello says why', hk && hk.mode === 'sim' && hk.refused && hk.refused.mode === 'live' && hk.refused.reason === 'no_origin', hk ? `mode ${hk.mode}, refused ${JSON.stringify(hk.refused)}` : 'no hello')
  let pNo = k.next((m) => m.t === 'ack' && m.cmd === 'mode', 5_000)
  k.send({ cmd: 'mode', mode: 'live' })
  const no = await pNo
  check('access: it cannot switch to the live room either', no && !no.ok && no.reason === 'no_origin' && no.mode === 'sim', no ? `${no.reason}: ${no.error}` : 'no ack')
  k.ws.close()
  const wk = await client('?key=' + 'x'.repeat(48), { key: false })
  const hw = await wk.wait((m) => m.t === 'hello', 5_000)
  check('access: a wrong key is no key', hw && hw.mode === 'sim' && hw.refused && hw.refused.reason === 'no_origin', hw ? `mode ${hw.mode}` : 'no hello')
  wk.ws.close()
  if (!(setting('ALLOWED_ORIGINS') || setting('WEB_PORT'))) {
    const pg = await client('', { key: false, origin: 'http://127.0.0.1:5173' })
    const hp = await pg.wait((m) => m.t === 'hello', 5_000)
    check("access: the app's own page needs no key", hp && hp.mode === 'live' && !hp.refused, hp ? `mode ${hp.mode}` : 'no hello')
    pg.ws.close()
  }
  check('access: the key is in no line of the relay log', !relayLog.some((l) => l.includes(KEY)))
  // to the simulator
  let pAck = c.next((m) => m.t === 'ack' && m.cmd === 'mode', 5_000)
  let pHello = c.next((m) => m.t === 'hello', 5_000)
  let pVillage = c.next((m) => m.t === 'village', 30_000)
  c.send({ cmd: 'mode', mode: 'sim' })
  const a2 = await pAck
  const h2 = await pHello
  const v2 = await pVillage
  check('rooms: switch to the simulator -> ack, a hello with the other room and session, its village', a2 && a2.ok && h2 && h2.mode === 'sim' && h2.session !== h1.session && v2 && v2.houses[0].addr !== v1.houses[0].addr && c.got.indexOf(a2) < c.got.indexOf(h2), h2 ? `mode ${h2.mode}, another session, another village` : 'no hello')
  // too fast
  pAck = c.next((m) => m.t === 'ack' && m.cmd === 'mode', 5_000)
  c.send({ cmd: 'mode', mode: 'live' })
  const fast = await pAck
  check('rooms: a second switch inside 2 s is refused', fast && !fast.ok && fast.reason === 'rate_limited' && fast.mode === 'sim', fast ? `${fast.reason}: ${fast.error}` : 'no ack')
  await sleep(2100)
  // back, inside the grace: no start
  pAck = c.next((m) => m.t === 'ack' && m.cmd === 'mode', 5_000)
  pHello = c.next((m) => m.t === 'hello', 5_000)
  pVillage = c.next((m) => m.t === 'village', 10_000)
  c.send({ cmd: 'mode', mode: 'live' })
  const a3 = await pAck
  const h3 = await pHello
  const v3 = await pVillage
  check('rooms: there and back inside the idle grace starts nothing: the live village was still running', a3 && a3.ok && h3 && h3.mode === 'live' && h3.session === h1.session && h3.phase === 'ready' && Boolean(v3) && liveStarts() === 1 && !relayLog.slice(from).some((l) => /\[relay:live\].*stopping all polls/.test(l)), `live starts in the relay log: ${liveStarts()}, hello.phase ${h3?.phase}`)
  // leave for longer than the grace: the live room stops, and a start so soon after the last one is refused
  await sleep(2100)
  c.send({ cmd: 'mode', mode: 'sim' })
  for (let i = 0; i < 100 && !relayLog.slice(from).some((l) => /\[relay:live\].*stopping all polls and streams/.test(l)); i++) await sleep(100)
  check('rooms: the live room stops after its grace once nobody is in it', relayLog.slice(from).some((l) => /\[relay:live\].*stopping all polls and streams/.test(l)))
  const n = c.got.length
  pAck = c.next((m) => m.t === 'ack' && m.cmd === 'mode', 5_000)
  c.send({ cmd: 'mode', mode: 'live' })
  const capped = await pAck
  await sleep(400)
  check('rooms: a start inside LIVE_START_GAP_MS is refused, the connection stays in the simulator', capped && !capped.ok && capped.reason === 'start_cap' && capped.mode === 'sim' && capped.retryMs > 0 && !c.got.slice(n).some((m) => m.t === 'hello') && liveStarts() === 1, capped ? `${capped.reason}: ${capped.error}; retry in ${Math.round(capped.retryMs / 1000)} s` : 'no ack')
  const d = await client()
  const hd = await d.wait((m) => m.t === 'hello', 5_000)
  check('rooms: a new connection at that moment gets the simulator, and hello says why', hd && hd.mode === 'sim' && hd.refused && hd.refused.mode === 'live' && hd.refused.reason === 'start_cap' && hd.refused.cap === 'gap' && liveStarts() === 1, hd ? JSON.stringify(hd.refused) : 'no hello')
  d.ws.close()
  // debug commands follow the room
  pAck = c.next((m) => m.t === 'ack' && m.cmd === 'bigBuy', 5_000)
  c.send({ cmd: 'bigBuy' })
  const dbg = await pAck
  check('rooms: debug commands work in the simulator although DEBUG is off', dbg && dbg.ok, dbg ? JSON.stringify(dbg) : 'no ack')
  c.ws.close()
  await stopRelay()

  // The cap outlives the relay process: the times of the starts are kept in the cache directory. A new
  // relay that allows one start an hour finds the start the last one made, and refuses.
  const capFile = path.join(tmpCache, 'live-starts-rehearsal.json')
  from = relayLog.length
  startRelay({ SIM: '0', LIVE_REHEARSAL: '1', DEBUG: '0', POOL_PERSIST: '0', LIVE_STARTS_PER_HOUR: '1', HL_GRPC_ENDPOINT: '', HL_GRPC_TOKEN: '', QN_SQL_API_KEY: '' })
  const r1 = await client()
  const hr = await r1.wait((m) => m.t === 'hello', 10_000)
  check('rooms: the start cap survives a restart of the relay: the new process refuses, and names the hourly cap and its wait', hr && hr.mode === 'sim' && hr.refused && hr.refused.reason === 'start_cap' && hr.refused.cap === 'hour' && hr.refused.retryMs > 3_000_000 && liveStarts() === 0 && fs.existsSync(capFile), hr ? JSON.stringify(hr.refused) : 'no hello')
  r1.ws.close()
  await stopRelay()
  // a damaged file means an empty list and one line in the log, never a relay that will not start
  fs.writeFileSync(capFile, '{"v":1,"t":[12,')

  // a visitor who chose the simulator says so as the page connects: the live room never starts
  from = relayLog.length
  startRelay({ SIM: '0', LIVE_REHEARSAL: '1', DEBUG: '0', POOL_PERSIST: '0', HL_GRPC_ENDPOINT: '', HL_GRPC_TOKEN: '', QN_SQL_API_KEY: '' })
  const e = await client('?mode=sim')
  const he = await e.wait((m) => m.t === 'hello', 10_000)
  const ve = await e.wait((m) => m.t === 'village', 30_000)
  check('rooms: asking for the simulator while connecting never starts the live room', he && he.mode === 'sim' && Boolean(ve) && liveStarts() === 0 && !relayLog.slice(from).some((l) => /\[relay:live\]/.test(l)), `live lines in the relay log: ${relayLog.slice(from).filter((l) => /\[relay:live\]/.test(l)).length}`)
  pAck = e.next((m) => m.t === 'ack' && m.cmd === 'liquidate', 5_000)
  e.send({ cmd: 'mode', mode: 'live' })
  await e.next((m) => m.t === 'village', 30_000)
  e.send({ cmd: 'liquidate', id: 0 })
  const off = await pAck
  check('rooms: in the live room debug commands are refused without DEBUG=1', off && !off.ok && /debug commands are off/.test(off.error || ''), off ? off.error : 'no ack')
  const damaged = relayLog.slice(from).filter((l) => /live-starts-rehearsal\.json is damaged/.test(l))
  check('rooms: a damaged file of start times means an empty list and one line in the log', damaged.length === 1 && liveStarts() === 1, `${damaged.length} line(s), ${liveStarts()} start(s)`)
  return e.ws
}

// Sixteen sockets, at most eight of them for clients with no Origin header: programs cannot take every
// socket and lock the page out.
async function seatsCheck(ws) {
  ws.close()
  await stopRelay()
  startRelay({ POOL_PERSIST: '0' })
  if (setting('MAX_CLIENTS') || setting('ALLOWED_ORIGINS') || setting('WEB_PORT')) {
    console.log('seat checks skipped: MAX_CLIENTS, ALLOWED_ORIGINS or WEB_PORT is set')
    return (await client()).ws
  }
  const page = 'http://127.0.0.1:5173'
  const scripts = []
  for (let i = 0; i < 8; i++) scripts.push(await connect('?mode=sim', { beat: false }))
  const ninth = await handshake(undefined)
  const pages = []
  for (let i = 0; i < 8; i++) pages.push(await connect('?mode=sim', { key: false, beat: false, origin: page }))
  const seventeenth = await handshake(page)
  check('seats: eight clients with no Origin are let in and the ninth is refused', scripts.every((s) => s.readyState === 1) && ninth.startsWith('refused'), `the ninth: ${ninth}`)
  check("seats: the app's page still gets in, eight times over, and the seventeenth connection is refused", pages.every((s) => s.readyState === 1) && seventeenth.startsWith('refused'), `the seventeenth: ${seventeenth}`)
  for (const s of [...scripts, ...pages]) s.close()
  await sleep(400)
  const again = await handshake(undefined)
  check('seats: once they have gone a client with no Origin gets in again', again === 'open', again)
  return (await client()).ws
}

// A deployed relay, on loopback: SILENTNIGHT_PROXY_SECRET set. This script plays the site's proxy: it
// knows the secret and names the visitor. Addresses are from the ranges kept for documentation.
const get = (pathAndQuery, headers = {}, method = 'GET') =>
  new Promise((resolve) => {
    const req = http.request({ host: '127.0.0.1', port: PORT, path: pathAndQuery, method, headers, agent: false }, (res) => {
      let body = ''
      res.setEncoding('utf8')
      res.on('data', (d) => (body += d))
      res.on('end', () => {
        let json = null
        try {
          json = JSON.parse(body)
        } catch {
          /* not JSON */
        }
        resolve({ status: res.statusCode, headers: res.headers, json })
      })
    })
    req.on('error', (e) => resolve({ status: 0, error: e.code || e.message }))
    req.end(method === 'GET' ? undefined : 'x=1')
  })
// One WebSocket handshake on a path: the open socket and 101, or the status it was refused with.
const dial = (pathAndQuery, origin) =>
  new Promise((resolve) => {
    const ws = new WebSocket(`ws://127.0.0.1:${PORT}${pathAndQuery}`, origin ? { origin } : {})
    ws.once('open', () => resolve({ status: 101, ws }))
    ws.once('unexpected-response', (req, res) => {
      res.resume()
      req.destroy()
      resolve({ status: res.statusCode })
    })
    ws.once('error', (e) => resolve({ status: 0, error: e.message }))
  })
async function deployedCheck(ws) {
  ws.close()
  await stopRelay()
  const from = relayLog.length
  const SECRET = randomBytes(24).toString('hex')
  const SITE = 'https://your-site.vercel.app'
  // DEBUG=0: this relay runs as a deployed one does, whatever the rest of this script was started with
  startRelay({ SILENTNIGHT_PROXY_SECRET: SECRET, ALLOWED_ORIGINS: SITE, TICKET_TTL_MS: '2000', POOL_PERSIST: '0', IDLE_GRACE_MS: '60000', DEBUG: '0' })
  const child = relay
  for (let i = 0; i < 60 && (await get('/api/health')).status !== 200; i++) await sleep(100)
  const proxy = (visitor) => ({ 'x-silentnight-proxy': SECRET, ...(visitor ? { 'x-silentnight-client-ip': visitor } : {}) })
  const session = (visitor) => get('/api/session', proxy(visitor))
  const issued = []
  const ticket = async (visitor) => {
    const r = await session(visitor)
    if (r.json?.ticket) issued.push(r.json.ticket)
    return r.json?.ticket
  }
  const A = '198.51.100.7'
  const B = '198.51.100.8'

  const h = await get('/api/health')
  check('deployed: health answers this machine without the header: 200, ok, per room clients and phase', h.status === 200 && h.json?.ok === true && h.json.deployed === true && h.json.rooms?.sim?.phase === 'idle' && h.json.rooms.sim.clients === 0 && h.headers['cache-control'] === 'no-store' && h.headers['x-content-type-options'] === 'nosniff', JSON.stringify(h.json))
  check('deployed: and with the proxy header', (await get('/api/health', proxy(A))).status === 200)
  const noHeader = await get('/api/session')
  const wrongHeader = await get('/api/session', { 'x-silentnight-proxy': SECRET.slice(0, -1) + (SECRET.endsWith('0') ? '1' : '0') })
  check('deployed: a session without the proxy header, or with a wrong one, is 403', noHeader.status === 403 && wrongHeader.status === 403 && !noHeader.json?.ticket, `${noHeader.status}, ${wrongHeader.status}`)
  const s = await session(A)
  if (s.json?.ticket) issued.push(s.json.ticket)
  check('deployed: a session with it is 200 { ticket, ttlMs }, never stored', s.status === 200 && typeof s.json?.ticket === 'string' && s.json.ttlMs === 2000 && s.headers['cache-control'] === 'no-store', `status ${s.status}, ${s.json?.ticket ? s.json.ticket.length + ' characters' : 'no ticket'}`)
  const junk = []
  for (const p of ['/', '/ws', '/api', '/api/sessions', '/api/session/x', '/.env', '/api/health/../../etc/passwd', '/index.html']) junk.push((await get(p, proxy(A))).status)
  const posted = [(await get('/api/session', proxy(A), 'POST')).status, (await get('/api/health', {}, 'DELETE')).status]
  check('deployed: every other path is 404, and another method on the two routes is 405', junk.every((x) => x === 404) && posted.every((x) => x === 405), `${junk.join(' ')} | ${posted.join(' ')}`)

  // the WebSocket: /ws, with a ticket
  const none = await dial('/ws?mode=sim', SITE)
  const noneKey = await dial(`/ws?mode=sim&key=${KEY}`)
  const garbage = await dial('/ws?mode=sim&ticket=not-a-ticket', SITE)
  check('deployed: an upgrade without a ticket is 401, whatever its Origin or key; so is one with junk for a ticket', none.status === 401 && noneKey.status === 401 && garbage.status === 401, `${none.status} ${noneKey.status} ${garbage.status}`)
  const good = s.json?.ticket
  const first = await dial(`/ws?mode=sim&ticket=${good}`, SITE)
  const hello1 = first.ws ? await new Promise((r) => { first.ws.once('message', (raw) => r(JSON.parse(raw))); setTimeout(() => r(null), 3000) }) : null
  check('deployed: with a ticket and the site\'s Origin it is 101, and hello follows', first.status === 101 && hello1?.t === 'hello' && hello1.mode === 'sim', `status ${first.status}`)
  const forced = first.ws
    ? await new Promise((r) => {
        const on = (raw) => {
          const m = JSON.parse(raw)
          if (m.t !== 'ack' || m.cmd !== 'liquidate') return
          first.ws.off('message', on)
          r(m)
        }
        first.ws.on('message', on)
        first.ws.send(JSON.stringify({ cmd: 'liquidate', id: 0 }))
        setTimeout(() => r(null), 3000)
      })
    : null
  check('deployed: a visitor cannot force events, in the simulator either: hello says debug is off and a debug command is refused', hello1?.config?.debug === false && forced?.ok === false && /debug commands are off/.test(forced.error || ''), forced ? JSON.stringify(forced).slice(0, 120) : 'no answer')
  const second = await dial(`/ws?mode=sim&ticket=${good}`, SITE)
  check('deployed: the same ticket again is 401', second.status === 401, `status ${second.status}`)
  const old = await ticket(B)
  await sleep(2300)
  const expired = await dial(`/ws?mode=sim&ticket=${old}`, SITE)
  check('deployed: a ticket that has run out (2 s here, 60 s by default) is 401', expired.status === 401, `status ${expired.status}`)
  const elsewhere = await dial(`/socket?mode=sim&ticket=${await ticket(B)}`, SITE)
  const root = await dial(`/?mode=sim&ticket=${await ticket(B)}`, SITE)
  check('deployed: the upgrade lives on /ws and on /; any other path is 404', elsewhere.status === 404 && root.status === 101, `${elsewhere.status} ${root.status}`)
  root.ws?.close()
  // a ticket does not replace the rules that were there: the Origin list, and the simulator for a client with no Origin
  const stranger = await dial(`/ws?mode=sim&ticket=${await ticket(B)}`, 'https://evil.example')
  const script = await dial(`/ws?ticket=${await ticket(B)}`)
  const helloS = script.ws ? await new Promise((r) => { script.ws.once('message', (raw) => r(JSON.parse(raw))); setTimeout(() => r(null), 3000) }) : null
  check('deployed: a good ticket from a page that is not on the list is still 401, and a client with no Origin still gets the simulator', stranger.status === 401 && script.status === 101 && helloS?.mode === 'sim', `${stranger.status} ${script.status}`)
  script.ws?.close()
  await sleep(200)

  // one visitor: CONNS_PER_VISITOR sockets at a time (3). One is open already (first).
  const mine = [first.ws]
  for (let i = 0; i < 2; i++) mine.push((await dial(`/ws?mode=sim&ticket=${await ticket(A)}`, SITE)).ws)
  const fourth = await dial(`/ws?mode=sim&ticket=${await ticket(A)}`, SITE)
  const neighbour = await dial(`/ws?mode=sim&ticket=${await ticket(B)}`, SITE)
  check('deployed: one visitor has three sockets; the fourth is refused (429) while another visitor is let in', mine.every((w) => w?.readyState === 1) && fourth.status === 429 && neighbour.status === 101, `the fourth: ${fourth.status}; the neighbour: ${neighbour.status}`)
  mine[1].close()
  await sleep(300)
  const afterOne = await dial(`/ws?mode=sim&ticket=${await ticket(A)}`, SITE)
  check('deployed: when one of the three has closed, the visitor may open another', afterOne.status === 101, `status ${afterOne.status}`)

  // sessions: SESSION_PER_MIN (20) a minute per visitor
  const C = '2001:db8:7:7::1'
  const run = []
  for (let i = 0; i < 21; i++) run.push(await get('/api/session', proxy(i % 2 ? C : '2001:db8:7:7:ffff::9')))
  const last = run[20]
  check('deployed: the 21st session of one visitor in a minute is 429 with retry-after; an IPv6 visitor is counted by its /64', run.slice(0, 20).every((r) => r.status === 200) && last.status === 429 && Number(last.headers['retry-after']) >= 1 && Number(last.headers['retry-after']) <= 60 && !last.json?.ticket, `status ${last.status}, retry-after ${last.headers['retry-after']}`)
  for (const r of run) if (r.json?.ticket) issued.push(r.json.ticket)
  check('deployed: and another visitor is served in the same minute', (await session('203.0.113.77')).status === 200)

  // docker stop: SIGTERM. Open sockets are told (1001), the relay ends with code 0, and health is gone.
  const open = [mine[0], mine[2], neighbour.ws, afterOne.ws].filter((w) => w?.readyState === 1)
  const codes = open.map((w) => new Promise((r) => { w.once('close', (c) => r(c)); setTimeout(() => r(null), 3000) }))
  const t0 = Date.now()
  await stopRelay()
  const took = Date.now() - t0
  const closeCodes = await Promise.all(codes)
  check('deployed: SIGTERM closes every socket with code 1001 and the relay exits with code 0, inside two seconds', open.length === 4 && closeCodes.every((c) => c === 1001) && child.exitCode === 0 && took < 2000, `${open.length} sockets, close codes ${closeCodes.join(' ')}, exit ${child.exitCode} after ${took} ms`)
  check('deployed: after that nothing answers on the port', (await get('/api/health')).status === 0)
  // the log of all of the above
  const lines = relayLog.slice(from)
  const text = lines.join('\n')
  const counted = lines.find((l) => /refused in the last/.test(l)) || ''
  check('deployed: refusals are counted in one line, by kind', /upgrades without a ticket: 2/.test(counted) && /upgrades with a ticket that was used before: 1/.test(counted) && /upgrades with an expired ticket: 1/.test(counted) && /upgrades over the socket limit for one visitor: 1/.test(counted) && /session requests over the limit for one visitor: 1/.test(counted) && /session requests without the proxy header: 2/.test(counted), counted.replace(/^\[relay\]\s*/, '').slice(0, 400))
  check('deployed: the one refusal that is named is the page whose Origin is not on the list, by its Origin', lines.filter((l) => /refused a page from "https:\/\/evil\.example"/.test(l)).length === 1)
  check('deployed: no line holds the proxy secret, a ticket, a query string or a visitor\'s address', !text.includes(SECRET) && issued.length >= 25 && !issued.some((t) => text.includes(t) || text.includes(t.split('.')[0]) || text.includes(t.split('.')[1])) && !/ticket=|key=|\?mode=|198\.51\.100\.|203\.0\.113\.|2001:db8/.test(text) && !text.includes(KEY), `${lines.length} lines, ${issued.length} tickets looked for`)
  return { close() {} }
}

// A connection that sends no command is closed. A page that is awake pings every 20 s; one that is frozen,
// kept in the browser's page cache or forgotten does not, and must not hold a room open. Only a command
// the relay knows counts: a junk byte or an unknown command now and then keeps nothing.
async function silenceCheck(ws) {
  ws.close()
  await stopRelay()
  const from = relayLog.length
  startRelay({ CLIENT_SILENCE_MS: '3000' })
  const quiet = await connect('', { beat: false })
  const t = Date.now()
  let closedAfter = 0
  let code = 0
  quiet.on('close', (c) => {
    closedAfter = Date.now() - t
    code = c
  })
  const junk = await connect('', { beat: false })
  let junkAfter = 0
  let junkCode = 0
  junk.on('close', (c) => {
    junkAfter = Date.now() - t
    junkCode = c
  })
  const jv = setInterval(() => {
    if (junk.readyState !== 1) return
    junk.send('x')
    junk.send('{"cmd":"nonsense"}')
    junk.send('{"t":"ping"}')
  }, 500)
  const talker = await connect('', { beat: false })
  const iv = setInterval(() => talker.readyState === 1 && talker.send('{"cmd":"ping"}'), 1000)
  await sleep(5500)
  clearInterval(jv)
  check('silence: one that sends only junk and unknown commands is closed just the same', junkAfter >= 2800 && junkAfter < 4800 && junkCode === 4408, `closed after ${junkAfter} ms, code ${junkCode}`)
  check('silence: a connection that sends nothing is closed after CLIENT_SILENCE_MS (3 s here, 75 s by default)', closedAfter >= 2800 && closedAfter < 4800 && code === 4408 && relayLog.slice(from).some((l) => /a client sent no command for 3 s: closing it/.test(l)), `closed after ${closedAfter} ms, code ${code}`)
  check('silence: one that pings keeps its place', talker.readyState === 1 && !relayLog.slice(from).some((l) => /stopping all polls and streams/.test(l)))
  clearInterval(iv)
  // the last one falls silent too: it is closed, and the village stops after the idle grace like after any leave
  for (let i = 0; i < 80 && !relayLog.slice(from).some((l) => /stopping all polls and streams/.test(l)); i++) await sleep(100)
  check('silence: when the last connection has gone silent the village stops after the idle grace', talker.readyState !== 1 && relayLog.slice(from).some((l) => /stopping all polls and streams/.test(l)))
  return talker
}

async function main() {
  let ws = await connect()
  ws.on('message', (raw) => onMsg(JSON.parse(raw)))
  console.log(`connected to ws://127.0.0.1:${PORT}; waiting for the village...`)
  const got = village ?? (await waitFor((m) => m.t === 'village', WAIT * 1000))
  if (!got) {
    console.error(`\nRESULT: FAIL (no village message within ${WAIT} s; see the relay log lines above)`)
    return finish(ws, 1)
  }
  if (WOULD_BE_LIVE && hello?.mode !== 'live') {
    // the relay's caps apply to this script like to anything else: it was given the simulator instead
    const r = hello?.refused
    console.error(`\nRESULT: FAIL (the live room was not started${r ? `: ${r.error}${r.retryMs ? `; try again in about ${Math.ceil(r.retryMs / 60_000)} min` : ''}` : ''})`)
    return finish(ws, 1)
  }
  console.log(`village received after ${((villageAt - t0) / 1000).toFixed(1)} s; ${LIFECYCLE ? 'running lifecycle checks' : `listening for ${SECS} s`}...`)
  await originChecks()
  if (LIFECYCLE) {
    await lifecycle(ws)
    ws = await resumeCheck(ws)
    ws = await restartCheck(ws)
    if (hello.mode === 'sim') {
      ws = await failingStartCheck(ws)
      ws = await directorCheck(ws)
      ws = await roomsCheck(ws)
      ws = await seatsCheck(ws)
      ws = await deployedCheck(ws)
      ws = await silenceCheck(ws)
    }
  } else await sleep(SECS * 1000)

  const mode = hello?.mode
  const s = lastSources?.s ?? {}
  const live = mode === 'live'
  const windowS = (Date.now() - villageAt) / 1000

  console.log('\n================ Silent Night smoke report ================')
  console.log(`mode: ${mode}   seed: ${village.seed}   time to village: ${((villageAt - t0) / 1000).toFixed(1)} s   window: ${windowS.toFixed(0)} s`)
  console.log(`houses: ${village.houses.filter((h) => h.addr).length} (${village.houses.filter((h) => h.state === 'lit').length} lit)   far lights: ${village.far.length}`)
  if (lastStats) {
    const p = lastStats.pool
    console.log(`pool: ${p.houses + p.far + p.reserve} tracked wallets (houses ${p.houses}, far ${p.far}, reserve ${p.reserve}) + ${p.candidates} unverified candidates`)
    console.log(`stats: lit=${lastStats.lit} dark=${lastStats.dark} asleep=${lastStats.asleep} farLit=${lastStats.farLit} farDark=${lastStats.farDark} notional=${usd(lastStats.notional)} liq24h=${usd(lastStats.liq24hUsd)} in ${lastStats.liq24hCount} (${lastStats.liq24hSource}) tradeRate=${lastStats.tradeRate}/s buyRatio=${lastStats.buyRatio}`)
  }
  const dists = village.houses.map((h) => h.risk?.dist).filter((d) => d != null).sort((x, y) => x - y)
  if (dists.length) console.log(`house risk: closest ${(dists[0] * 100).toFixed(2)}%, median ${(dists[Math.floor(dists.length / 2)] * 100).toFixed(1)}%, ${dists.filter((d) => d < 0.1).length} within 10% of liquidation`)
  const now = [...current.values()]
  const withStop = now.filter((h) => h.hasStop === true).length
  const unknownStop = now.filter((h) => h.hasStop == null).length
  const named = now.filter((h) => h.name).length
  const everLiq = now.filter((h) => h.liqsYear > 0).length
  const backstoryKnown = now.filter((h) => h.liqsYear != null).length
  console.log('\nmessages by type:')
  console.log('  ' + Object.entries(counts).sort((x, y) => y[1] - x[1]).map(([k, v]) => `${k} ${v}`).join(', '))
  console.log('\nQuicknode products (message count, bytes, seconds since last):')
  for (const [k, v] of Object.entries(s)) {
    const extra = k === 'grpcTrades' && v.liqStream !== undefined ? `  (liquidation-only stream: ${v.liqStream})` : ''
    console.log(`  ${k.padEnd(12)} n=${String(v.n).padStart(6)}  bytes=${String(v.bytes).padStart(9)}  last=${v.t ? ((Date.now() - v.t) / 1000).toFixed(1) + 's' : 'never'}${extra}`)
  }
  if (live) {
    const e = hello.config.credits
    console.log(`\ncredits per hour, estimate: ${e.perHourTotal.toLocaleString('en-US')}  ${JSON.stringify(e.perHour)}`)
    console.log(`one-off per start, estimate: ${e.oneOffTotal.toLocaleString('en-US')}  ${JSON.stringify(e.oneOff)}`)
    if (e.worstCase) console.log(`worst cases, not in the total: ${JSON.stringify(e.worstCase)}`)
    const c = lastSources.credits
    console.log(`observed in this run (${((Date.now() - t0) / 1000).toFixed(0)} s, includes the one-off seed and TP/SL snapshot): ~${c.api.toLocaleString('en-US')} API credits, ${c.sql.toLocaleString('en-US')} SQL Explorer credits`)
    if (firstSources && lastSources.now - firstSources.now >= 5000) {
      // Streams are billed per byte, so their hourly rate can be measured
      // directly. (Polling is periodic and lumpy: for it the arithmetic above
      // is the better number.)
      const dt = (lastSources.now - firstSources.now) / 3_600_000
      const perByte = { grpcTrades: 10 / 100_000, grpcTpsl: 10 / 16_500, grpcBbo: 10 / 1_650 }
      const rate = (k) => Math.round(((lastSources.s[k].bytes - firstSources.s[k].bytes) * perByte[k]) / dt)
      const m = { trades: rate('grpcTrades'), bbo: rate('grpcBbo'), tpsl: rate('grpcTpsl') }
      const projected = e.perHour.houses + e.perHour.far + e.perHour.fillRefreshCap + (e.perHour.lookupsCap || 0) + e.perHour.allMids + m.trades + m.bbo + m.tpsl
      console.log(`measured stream rates over the last ${Math.round(dt * 3600)} s: trades ${m.trades.toLocaleString('en-US')}/h, bbo ${m.bbo.toLocaleString('en-US')}/h, tpsl ${m.tpsl.toLocaleString('en-US')}/h`)
      console.log(`projected credits per hour (polling arithmetic + measured streams): ${projected.toLocaleString('en-US')}`)
    }
  }
  const sample = now.find((h) => h.state === 'lit' && h.name && h.liqsYear > 0) ?? now.find((h) => h.state === 'lit' && h.liqsYear > 0) ?? now.find((h) => h.state === 'lit')
  console.log(`\nhouses with a stop on their riskiest position: ${withStop} yes, ${now.length - withStop - unknownStop} no, ${unknownStop} unknown`)
  console.log(`backstory: known for ${backstoryKnown} of ${now.length} houses; ${everLiq} were liquidated at least once in ${hello.config.backstoryYear}; ${named} have a display name`)
  console.log('sample house (latest state):')
  console.log(JSON.stringify(sample, null, 2))
  // public settings and totals only: nothing in these two messages is a credential
  console.log('hello, as sent:')
  console.log(JSON.stringify(hello))
  if (lastStats) {
    console.log('latest stats, as sent:')
    console.log(JSON.stringify(lastStats))
  }

  if (!LIFECYCLE) {
    check('village has houses', village.houses.some((h) => h.addr), `${village.houses.filter((h) => h.addr).length} houses`)
    check('risk messages', counts.risk > 0, `${counts.risk || 0}`)
    check('stats messages', counts.stats > 0, `${counts.stats || 0}`)
    check('sources messages', counts.sources > 0, `${counts.sources || 0}`)
    check('gRPC trades stream delivered', s.grpcTrades?.n > 0, `${s.grpcTrades?.n ?? 0} blocks`)
    check('batch clearinghouse states delivered', s.batchStates?.n > 0, `${s.batchStates?.n ?? 0} calls`)
    // a stream switched off by config (BBO_MAX_COINS=0, TPSL_MAX_COINS=0) is not required
    if (hello.config.bboMaxCoins > 0) check('gRPC BBO stream delivered', s.grpcBbo?.n > 0, `${s.grpcBbo?.n ?? 0} updates`)
    if (hello.config.tpslMaxCoins > 0) check('gRPC TP/SL stream delivered', s.grpcTpsl?.n > 0, `${s.grpcTpsl?.n ?? 0} messages`)
    check('Info allMids delivered', s.info?.n > 0, `${s.info?.n ?? 0} polls`)
    // SQL Explorer is deliberately optional: the relay falls back without it.
    check('SQL Explorer delivered (optional)', s.sql?.n > 0 || village.seed === 'cache', `${s.sql?.n ?? 0} queries, seed=${village.seed}`, false)
    check('tracked-wallet fills seen (optional in a quiet window)', counts.fill > 0, `${counts.fill || 0}`, false)
  }
  console.log('\nchecks:')
  for (const r of results) console.log(`  ${r.ok ? 'ok  ' : r.required ? 'FAIL' : 'warn'}  ${r.name}${r.detail ? `  [${r.detail}]` : ''}`)
  const failed = results.filter((r) => !r.ok && r.required)
  console.log(failed.length ? `\nRESULT: FAIL (${failed.length} required check${failed.length > 1 ? 's' : ''} failed)` : '\nRESULT: PASS')
  finish(ws, failed.length ? 1 : 0)
}

function cleanUp() {
  exiting = true
  relay?.kill('SIGTERM')
  if (WOULD_BE_LIVE && tmpCache) moveCaps(tmpCache, realCache)
  if (tmpCache) fs.rmSync(tmpCache, { recursive: true, force: true })
}
function finish(ws, code) {
  try {
    ws.close()
  } catch {
    /* ignore */
  }
  cleanUp()
  setTimeout(() => process.exit(code), 400)
}

main().catch((e) => {
  console.error('smoke test error:', e.message)
  cleanUp()
  process.exit(1)
})
