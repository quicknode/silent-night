// Silent Night: live data relay
//
// A snowy village at night where every lit house is a real Hyperliquid wallet
// with an open leveraged perp position. This process bridges Quicknode's
// Hyperliquid products to a local WebSocket, because a browser cannot speak
// gRPC and must never see credentials.
//
//   relay.js    this file: config, the HTTP and WebSocket server
//   guard.js    who may connect, yes and no in the environment, scrubbing
//   gate.js     a deployed relay: the proxy secret, tickets, per-visitor limits, the two HTTP routes
//   rooms.js    the two rooms (live, sim), who is in which, the idle lifecycle
//   village.js  the engine: wallet pool, houses, far lights, risk, lifecycle
//   live.js     Quicknode adapters (gRPC streams, JSON-RPC, Info, SQL Explorer)
//   sim.js      a seedable simulated exchange with the identical interface
//
// Rooms (each a village of its own, see rooms.js):
//   live  exists when HL_GRPC_ENDPOINT + HL_GRPC_TOKEN are set in server/.env
//   sim   always exists, costs nothing
// A connection starts in the live room when there is one, else in the
// simulator, and may ask to move ({cmd: "mode"}). SIM=1: the simulator only.
//
// Wire protocol: see ../PROTOCOL.md

import http from 'node:http'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import dotenv from 'dotenv'
import { WebSocketServer } from 'ws'
import { createVillage, backstoryYearFor, TOP_UP_ROUNDS, TOP_UP_BATCH } from './village.js'
import { createRooms } from './rooms.js'
import { createLiveBackend } from './live.js'
import { createSimBackend } from './sim.js'
import { makeCache, keptTimes } from './cache.js'
import { readSwitch, makeAccess, makeRefusalLog, seatFree, hasNoOrigin, makeScrub, crashLine, contained, YES, NO } from './guard.js'
import { readHost, makeTickets, makeWindowLimiter, makeTally, makeApi, overBuffered, debugOn, MIN_PROXY_SECRET, TICKET_TTL_MS } from './gate.js'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
// Load server/.env regardless of the directory the process was started from.
dotenv.config({ path: path.join(__dirname, '.env'), quiet: true })

const env = process.env
const num = (k, d) => (env[k] !== undefined && env[k] !== '' && Number.isFinite(Number(env[k])) ? Number(env[k]) : d)
// Every switch is read here, and only here. 1, true, yes or on is a yes and 0, false, no or off is a no, in
// any case; unset or empty, a switch keeps its default. A value that is neither stops the relay: SIM=yse
// must never quietly mean "mainnet", and BACKSTORY=off or SQL_DISABLE=yse must not leave a paid query on.
// The value itself is not printed.
const SWITCHES = ['SIM', 'LIVE_REHEARSAL', 'DEBUG', 'SQL_DISABLE', 'BACKSTORY', 'POOL_PERSIST', 'TRADE_MARKS', 'SIM_DIRECTOR', 'SIM_FAST_RETRY']
const wrongSwitches = SWITCHES.filter((k) => readSwitch(env[k]) === null)
for (const k of wrongSwitches) console.error(`[relay] ${k} is set to a value that is neither a yes (${YES.join(', ')}) nor a no (${NO.join(', ')}). The relay stops here and does not guess what was meant. Correct ${k} or remove it.`)
if (wrongSwitches.length) process.exit(2)
const flag = (k, dflt = false) => {
  if (!SWITCHES.includes(k)) throw new Error(`${k} is read as a switch but is not listed in SWITCHES`)
  return readSwitch(env[k], dflt) === true
}

const ENDPOINT = (env.HL_GRPC_ENDPOINT || '').trim()
const TOKEN = (env.HL_GRPC_TOKEN || '').trim()
const HAS_CREDS = Boolean(ENDPOINT && TOKEN)
const SIM_ONLY = flag('SIM')
// SILENTNIGHT_PROXY_SECRET set makes this a deployed relay. Its rules are further down, with the other
// settings that open or close the relay. It is read here because what a room accepts depends on it.
const PROXY_SECRET = (env.SILENTNIGHT_PROXY_SECRET || '').trim()
const DEPLOYED = Boolean(PROXY_SECRET)
const DEBUG_ASKED = flag('DEBUG')
// LIVE_REHEARSAL=1 (tests): the live room runs on a second simulator. It spends nothing, uses no
// credential, and the page says "Rehearsal" where it would say live. This is how the room switch is
// tested without an endpoint.
const REHEARSAL = flag('LIVE_REHEARSAL') && !SIM_ONLY
const MODES = SIM_ONLY || !(HAS_CREDS || REHEARSAL) ? ['sim'] : ['live', 'sim']
const LIVE_OFF = MODES.includes('live') ? null : SIM_ONLY ? 'sim_only' : 'no_credentials'
const PORT = num('RELAY_PORT', 8790)

// Every interval and threshold is an env knob. Defaults follow the credit
// budget described in estimateCredits() below. Each room gets its own copy.
const cfgFor = (MODE) => ({
  mode: MODE,
  port: PORT,
  debug: debugOn({ asked: DEBUG_ASKED, mode: MODE, deployed: DEPLOYED }), // on in the simulator on this machine; on a deployed relay only with DEBUG=1
  idleGraceMs: num('IDLE_GRACE_MS', 60_000),

  // village shape
  houses: num('HOUSES', 32), // the desktop stage has 8 + 11 + 13 plots
  farMax: num('FAR_MAX', 400),
  seedLimit: num('SEED_LIMIT', 900), // SQL candidates verified with one batch call
  minNotional: num('MIN_NOTIONAL', 10_000), // smaller positions are not worth a light

  // polling (Quicknode JSON-RPC hl_batchClearinghouseStates)
  // What one address in a batch call costs. The pricing docs list 5 credits per
  // address; billed usage measured on 22 Dec 2026 was 10 (a call with exactly 10
  // addresses billed exactly 100 credits). The estimate and the session counter
  // both use this number.
  creditsPerState: num('CREDITS_PER_STATE', 10),
  houseRefreshMs: num('HOUSE_REFRESH_MS', 60_000),
  farRefreshMs: num('FAR_REFRESH_MS', 1_200_000),
  poolReuseMs: num('POOL_REUSE_MS', 1_800_000), // a resume inside this window reuses the verified pool
  reserveRefresh: num('RESERVE_REFRESH', 20), // extra candidates verified with each far refresh
  fillRefreshDebounceMs: num('FILL_REFRESH_DEBOUNCE_MS', 1_500),
  fillRefreshCooldownMs: num('FILL_REFRESH_COOLDOWN_MS', 10_000),
  // Hard caps, in addresses refreshed in any 60 seconds. Nothing bypasses them.
  fillRefreshPerMin: num('FILL_REFRESH_PER_MIN', 20), // fill-triggered refreshes
  fillRefreshUrgentPerMin: num('FILL_REFRESH_URGENT_PER_MIN', 6), // extra headroom for urgent ones only: a partial liquidation, a new arrival

  // marks
  midsPollMs: num('MIDS_POLL_MS', 10_000), // Info allMids, 20 credits per request
  bboMaxCoins: num('BBO_MAX_COINS', 0), // gRPC StreamBboBook is the priciest feed (~10,500 cr/h per major): off by default
  tradeMarks: flag('TRADE_MARKS', true), // last trade price as a free mark between polls
  tpslMaxCoins: num('TPSL_MAX_COINS', 4),
  // The TP/SL coins are chosen once per start and kept. They change only when
  // fewer than half of the lit houses are covered AND this long has passed.
  tpslResubMinMs: num('TPSL_RESUB_MIN_MS', 1_800_000),
  // Every (re)subscribe re-buys the snapshot (~5,050 credits), reconnects after
  // an error included: at most TPSL_SNAPSHOT_MAX of them per window. Beyond
  // that the stream stays off and hasStop is null until the window passes.
  tpslSnapshotMax: num('TPSL_SNAPSHOT_MAX', 3),
  tpslSnapshotWindowMs: num('TPSL_SNAPSHOT_WINDOW_MS', 900_000),
  tpslWatchdogMs: num('TPSL_WATCHDOG_MS', 600_000), // reopen a TP/SL stream that has been silent this long

  // cadence of derived messages
  riskMs: num('RISK_MS', 1_000),
  statsMs: num('STATS_MS', 2_000),

  // events
  tapeUsd: num('TAPE_USD', 100_000), // the page's threshold for the breeze; a ticker line needs $250,000 or this, whichever is more
  flakeUsd: num('FLAKE_USD', 50_000), // the relay sends a tape message from here up
  megaUsd: num('MEGA_USD', 1_000_000),
  liqMinUsd: num('LIQ_MIN_USD', 0), // untracked liquidations below this are counted but not sent
  fillMaxPerSec: num('FILL_MAX_PER_SEC', 3), // per house; market makers fill many times a second
  discoverMinUsd: num('DISCOVER_MIN_USD', 50_000),

  // lifecycle
  darkMs: num('DARK_MS', 180_000),
  asleepMs: num('ASLEEP_MS', 120_000),
  farDarkMs: num('FAR_DARK_MS', 120_000),
  watchMax: num('WATCH_MAX', 32), // far lights added by visitors looking up their own wallet
  watchPerHour: num('WATCH_PER_HOUR', 40), // metered lookups an hour, all connections together
  watchCacheMs: num('WATCH_CACHE_MS', 300_000), // a repeated lookup of the same address inside this is answered from memory
  liqDarkFrac: num('LIQ_DARK_FRAC', 0.2), // share of a wallet's notional that must be liquidated to go dark
  banMs: num('BAN_MS', 1_800_000), // a replaced wallet stays out of the village this long

  // SQL Explorer
  sqlDisable: flag('SQL_DISABLE'), // forces the "discover wallets from live trades" fallback
  seedCacheMs: num('SEED_CACHE_MS', 1_800_000),
  backstory: flag('BACKSTORY', true),
  backstoryYear: Math.floor(num('BACKSTORY_YEAR', backstoryYearFor(new Date()))), // the year "liquidated N times in ..." counts
  backstoryReserve: num('BACKSTORY_RESERVE', 16),
  backstoryTtlMs: num('BACKSTORY_TTL_MS', 7 * 86_400_000),
  backstoryMinIntervalMs: num('BACKSTORY_MIN_INTERVAL_MS', 600_000),
  liqBaselineMs: num('LIQ_BASELINE_MS', 1_800_000),
  discoverWarmupMs: num('DISCOVER_WARMUP_MS', 20_000),

  // sim
  simSeed: num('SIM_SEED', 1225),
  simSpeed: num('SIM_SPEED', 1),
  simDirector: flag('SIM_DIRECTOR', true), // the houses go dark on a schedule (sim.js); 0 = only when the price says so
  simFailStates: MODE === 'sim' ? num('SIM_FAIL_STATES', 0) : 0, // the first N batch calls fail: exercises retry and give-up

  // the page pauses itself after this many minutes without input (0 = never)
  awakeMin: num('AWAKE_MIN', 30),
  // keep the verified pool on disk, so a relay restart inside POOL_REUSE_MS resumes instead of cold starting
  poolPersist: flag('POOL_PERSIST', MODE === 'live' && !REHEARSAL),

  cacheDir: env.CACHE_DIR ? path.resolve(env.CACHE_DIR) : path.join(__dirname, 'cache'),
  protoDir: path.join(__dirname, 'proto'),
})

// Starts of the live room are capped for the whole relay (rooms.js): each one is a resume or a cold start.
const START_CAP = { perHour: Math.max(1, Math.floor(num('LIVE_STARTS_PER_HOUR', 6))), gapMs: Math.max(0, num('LIVE_START_GAP_MS', 60_000)) }

// ---------------------------------------------------------------------------
// Credit budget. Estimated Quicknode API credits per hour WHILE A CLIENT IS
// CONNECTED. With no client for IDLE_GRACE_MS every poll and stream stops, so
// an idle relay costs nothing.
//
// Prices from the Hyperliquid pricing docs, volumes measured on mainnet
// (22 Dec 2026, a quiet hour: 13 blocks/s, 103 fills/s):
//
//   R = CREDITS_PER_STATE, the price of one address in a batch states call.
//   The docs list 5; billing measured 10 on 22 Dec 2026, so 10 is the default.
//
//   houses   HOUSES x R x (3600 / HOUSE_REFRESH_S)            32 x 10 x 60 = 19,200
//   far      (FAR_MAX + RESERVE_REFRESH) x R x (3600 / FAR_REFRESH_S)
//                                                             420 x 10 x 3 = 12,600
//   fills    (FILL_REFRESH_PER_MIN + FILL_REFRESH_URGENT_PER_MIN) x 60 x R. A
//            hard cap, urgent refreshes included; a quiet five minutes on
//            mainnet used about half of it                    26 x 60 x 10 = 15,600
//   lookups  WATCH_PER_HOUR x R: visitors looking up a wallet (`watch`). A hard
//            cap across every connection; zero when nobody asks      40 x 10 =    400
//   allMids  20 cr x (3600 / MIDS_POLL_S)                         20 x 360 =  7,200
//   trades   one unfiltered gRPC TRADES stream, measured 45 KB/s = 163 MB/h
//            at 10 cr per 0.1 MB                                           ~ 16,300
//            (scales with market activity; the liquidation-only stream is ~0)
//   bbo      off by default (BBO_MAX_COINS=0): marks come from the trades
//            stream and allMids. 58 bytes per update at 10 cr per 0.00165 MB,
//            measured 8 updates/s for BTC: roughly 10,500 cr/h per major coin
//            if you switch it on.                                                0
//   tpsl     live diffs are tiny (~500 cr/h); the cost is the snapshot
//            (see cold start, resume and the worst case below)             ~    500
//                                                                   total ~ 71,800 / h
//
//   Slower polls only delay noticing a quiet position change: risk moves every
//   second from marks against the cached liquidation prices, and a fill by a
//   house triggers a refresh of that house.
//
//   A wallet a visitor added costs R more per far refresh while it stays.
//
//   cold start (first client, or a village that stopped more than
//   POOL_REUSE_MS ago): the seed batch SEED_LIMIT x R = 9,000, plus the TP/SL
//   snapshot (8.3 MB for BTC+ETH+HYPE+SOL at 10 cr per 0.0165 MB = ~5,050):
//   ~14,050.
//
//   resume (a client returns less than POOL_REUSE_MS after the village
//   stopped; the pool's age counts from the stop, or from the last time it
//   was built or resumed if the relay was killed): only the houses and far
//   lights it already had are fetched again, (HOUSES + FAR_MAX) x R = 4,320,
//   plus the TP/SL snapshot: ~9,370. That is about eight minutes of streaming,
//   which is why the page waits ten minutes before it lets a hidden tab
//   disconnect.
//
//   worst cases, each bounded:
//   - TP/SL snapshots. Every (re)subscribe re-buys the snapshot. The coin set
//     is fixed at start and changes at most once per TPSL_RESUB_MIN_MS (two an
//     hour, ~10,100). A stream that keeps dropping is re-opened at most
//     TPSL_SNAPSHOT_MAX times per TPSL_SNAPSHOT_WINDOW_MS, coin changes
//     included: 3 x 4 x 5,050 = ~60,600 an hour on top, then it stays off.
//   - A failing cold start. The seed batch is tried at most 6 times with a
//     backoff from 10 s to 5 min, then the relay gives up until a client
//     reconnects. If failed calls were billed that is 6 x 9,000 = 54,000.
//   - A thin seed (the trades fallback, or a list whose wallets have mostly
//     closed) is topped up from the wallets seen trading: at most 12 batches
//     of 100 addresses per start, 12,000.
//   - A trades stream that reconnects after an error refreshes the houses at
//     once, at most once per HOUSE_REFRESH_MS: 19,200 an hour if it never
//     stops dropping.
//   - Starts. Every time the live room goes from stopped to running (a visitor
//     returns after the idle stop, or switches back from the simulator after
//     it) is a resume or a cold start. At most LIVE_STARTS_PER_HOUR of them an
//     hour for the whole relay and never two inside LIVE_START_GAP_MS:
//     6 x 14,050 = 84,300 an hour if every one were a cold start. Beyond that
//     a connection is given the simulator and told why.
//
// SQL Explorer is billed from its own pool (the response reports it) and is in
// none of the figures above; estimateSql() below prints its ceiling:
//   seed       ~380 per cold start (kept for SEED_CACHE_MS)
//   baseline   ~450 for the 24 hour liquidation total, every LIQ_BASELINE_MS
//   backstory  ~4,000 a run. It runs at a start, when a house is replaced and
//              after a successful lookup, but only when a wallet it wants has
//              no fresh entry in the disk cache, and never more often than
//              BACKSTORY_MIN_INTERVAL_MS: at most six runs an hour.
// ---------------------------------------------------------------------------
const SEED_ATTEMPTS = 6 // see village.js: the seed batch is tried this often, then the relay gives up
function estimateCredits(c) {
  const R = c.creditsPerState
  const perHour = {
    houses: Math.round(c.houses * R * (3_600_000 / c.houseRefreshMs)),
    far: Math.round((c.farMax + c.reserveRefresh) * R * (3_600_000 / c.farRefreshMs)),
    fillRefreshCap: (c.fillRefreshPerMin + c.fillRefreshUrgentPerMin) * 60 * R,
    lookupsCap: c.watchPerHour * R,
    allMids: Math.round(20 * (3_600_000 / c.midsPollMs)),
    trades: 16_300,
    bbo: c.bboMaxCoins * 10_500,
    tpsl: c.tpslMaxCoins > 0 ? 500 : 0,
  }
  const tpslSnapshot = c.tpslMaxCoins > 0 ? 5_050 : 0
  const oneOff = { seedBatch: c.seedLimit * R, tpslSnapshot } // a cold start
  const resume = { states: (c.houses + c.farMax) * R, tpslSnapshot } // a client returns after the idle stop
  // Bounded worst cases, not part of the totals: a TP/SL stream that keeps
  // dropping re-buys its snapshot at the cap, and a cold start whose batch call
  // keeps failing is tried SEED_ATTEMPTS times.
  const worstCase = {
    tpslSnapshotsPerHour: tpslSnapshot * c.tpslSnapshotMax * Math.max(1, Math.round(3_600_000 / c.tpslSnapshotWindowMs)),
    tpslCoinChangesPerHour: tpslSnapshot * Math.max(1, Math.round(3_600_000 / c.tpslResubMinMs)),
    failedColdStart: c.seedLimit * R * SEED_ATTEMPTS,
    // a thin seed (no SQL Explorer, or few of its wallets still hold a position) is topped up from the
    // wallets seen trading: at most TOP_UP_ROUNDS batches of TOP_UP_BATCH addresses per start
    thinSeedTopUp: TOP_UP_ROUNDS * TOP_UP_BATCH * R,
    // a trades stream that keeps dropping buys one extra refresh of the houses per HOUSE_REFRESH_MS at most
    gapRefreshPerHour: Math.round(c.houses * R * (3_600_000 / c.houseRefreshMs)),
    // every allowed start of the live room in one hour, each priced as a cold start
    startsPerHour: START_CAP.perHour * (c.seedLimit * R + tpslSnapshot),
  }
  const sum = (o) => Object.values(o).reduce((a, b) => a + b, 0)
  return { creditsPerState: R, perHour, perHourTotal: sum(perHour), oneOff, oneOffTotal: sum(oneOff), resume, resumeTotal: sum(resume), worstCase }
}
const estimate = MODES.includes('live') && !REHEARSAL ? estimateCredits(cfgFor('live')) : null
// SQL Explorer credits an hour while the live room runs, at the very most. Not part of `estimate`.
function estimateSql(c) {
  const sqlOn = Boolean((env.QN_SQL_API_KEY || '').trim()) && !c.sqlDisable
  const backstoryRun = sqlOn && c.backstory ? 4_000 : 0
  const backstoryRunsPerHour = Math.max(1, Math.ceil(3_600_000 / Math.max(1, c.backstoryMinIntervalMs)))
  const baseline = sqlOn ? 450 : 0
  const baselinesPerHour = Math.max(1, Math.ceil(3_600_000 / Math.max(1, c.liqBaselineMs)))
  return { on: sqlOn, seed: sqlOn ? 380 : 0, backstoryRun, backstoryRunsPerHour, baseline, baselinesPerHour, perHourMax: backstoryRun * backstoryRunsPerHour + baseline * baselinesPerHour }
}

// Never let a credential reach a log line, even inside an upstream error.
// Quicknode error bodies echo the endpoint name ("instance"), so the bare name
// is scrubbed as well as the full host.
// RELAY_KEY (below) and SILENTNIGHT_PROXY_SECRET (read above) are treated the same way.
const RELAY_KEY_RAW = (env.RELAY_KEY || '').trim()
const scrub = makeScrub([TOKEN, (env.QN_SQL_API_KEY || '').trim(), ENDPOINT.replace(/:\d+$/, ''), ENDPOINT.split('.')[0], RELAY_KEY_RAW, PROXY_SECRET])
const log = (...a) => console.log('[relay]', scrub(a.join(' ')))
const roomLog = (room, ...a) => console.log(`[relay:${room}]`, scrub(a.join(' '))) // a room's own lines say which room

// ---------------------------------------------------------------------------
// WebSocket server
// ---------------------------------------------------------------------------

// Who may connect (guard.js has the rules and check.js tests them).
//   - A page whose Origin is on the list. Unset ALLOWED_ORIGINS: this
//     machine's own page and nothing else, http://127.0.0.1 and
//     http://localhost on the web port. `npm run dev` passes that port
//     (WEB_PORT); a relay started alone takes 5173 and 4173, where Vite serves
//     and previews. Any other local port, another dev server or a tool with a
//     page of its own, is refused like a public website, and so is the literal
//     origin "null" (a sandboxed frame, a data: or file: page).
//   - ALLOWED_ORIGINS set: exactly the listed origins, comma-separated, in
//     place of the default. There is no wildcard.
//   - A handshake with no Origin header is not a browser (the smoke test, a
//     script). It is let in to the simulator only. With RELAY_KEY set in the
//     relay's environment, a client without an Origin that presents the key
//     (ws://127.0.0.1:8790/?key=...) may use the live room too. The key is
//     never logged and never sent to anybody.
//
// None of this is authentication: see guard.js and the README.
const WEB_PORT_RAW = (env.WEB_PORT || '').trim()
const WEB_PORT_OK = /^\d{1,5}$/.test(WEB_PORT_RAW) && Number(WEB_PORT_RAW) >= 1 && Number(WEB_PORT_RAW) <= 65535
const WEB_PORTS = WEB_PORT_OK ? [Number(WEB_PORT_RAW)] : [5173, 4173]
const RELAY_KEY = RELAY_KEY_RAW.length >= 16 ? RELAY_KEY_RAW : ''
const ACCESS = makeAccess({ allowedRaw: env.ALLOWED_ORIGINS, webPorts: WEB_PORTS, key: RELAY_KEY })
// what the handshake asked for: the room (?mode=), for a client without an Origin the key (?key=), and
// on a deployed relay the ticket (?ticket=). None of it is ever logged.
const asked = (req) => {
  try {
    const u = new URL(req.url || '/', 'ws://relay')
    const q = u.searchParams
    return { path: u.pathname, mode: q.get('mode') || undefined, key: q.get('key') || undefined, ticket: q.get('ticket') ?? undefined }
  } catch {
    return {}
  }
}

// ---------------------------------------------------------------------------
// Where the relay listens, and whether it is deployed (gate.js).
//
// RELAY_HOST unset: 127.0.0.1, this machine only, and everything below is off.
//
// SILENTNIGHT_PROXY_SECRET set: a deployed relay. The site's own proxy is the
// only caller that knows the secret. A page asks it for GET /api/session and
// is handed a ticket that lives 60 s and opens one WebSocket; a WebSocket
// without a ticket is refused before anything else is looked at. Then every
// rule above still applies: the Origin list, the simulator for a client with
// no Origin, the cap on sockets.
//
// The settings that would leave a reachable relay open stop it instead, with
// exit code 2 and a line that names the setting. No value is printed.
// ---------------------------------------------------------------------------
const HOST_READ = readHost(env.RELAY_HOST)
const wrongSettings = []
if (HOST_READ.error) wrongSettings.push(`RELAY_HOST is set, and ${HOST_READ.error}.`)
if (PROXY_SECRET && PROXY_SECRET.length < MIN_PROXY_SECRET) wrongSettings.push(`SILENTNIGHT_PROXY_SECRET is shorter than ${MIN_PROXY_SECRET} characters. It is all that stands between the internet and GET /api/session: use a long random value (openssl rand -hex 32), the same one the site's proxy sends.`)
if (!HOST_READ.error && !HOST_READ.loopback && !PROXY_SECRET) wrongSettings.push('RELAY_HOST is not a loopback address, so other machines can reach the relay, and SILENTNIGHT_PROXY_SECRET is not set. A relay that can be reached needs the secret (and with it tickets and per-visitor limits). Set SILENTNIGHT_PROXY_SECRET, or remove RELAY_HOST to listen on this machine only.')
if (DEPLOYED && (!ACCESS.set || !ACCESS.list.length)) wrongSettings.push(`SILENTNIGHT_PROXY_SECRET is set (a deployed relay) and ALLOWED_ORIGINS ${ACCESS.set ? 'has no entry that could match a page' : 'is not set'}. The default list is this machine's own page, which a deployed page can never be. Set ALLOWED_ORIGINS to the origin of the site, for example https://your-site.vercel.app.`)
for (const line of wrongSettings) console.error(`[relay] ${line} The relay stops here.`)
if (wrongSettings.length) process.exit(2)
const HOST = HOST_READ.host
const SESSION_PER_MIN = Math.max(1, Math.floor(num('SESSION_PER_MIN', 20)))
const CONNS_PER_VISITOR = Math.max(1, Math.floor(num('CONNS_PER_VISITOR', 3)))
// A connection whose far end has stopped reading is cut when this much is waiting to be sent to it.
// Never under 256 KiB: what a client is sent as it connects (the village, 74 KB of JSON in one message,
// 122 KB in its first seconds) must not look like a backlog. 1 MiB by default: a page that reads has
// nothing waiting, and MAX_CLIENTS times this is the most that clients which do not read can hold.
const BUFFER_MAX = Math.max(262_144, Math.floor(num('CLIENT_BUFFER_MAX', 1_048_576)))
// 60 s. A setting so that a test need not wait a minute for a ticket to run out: leave it alone.
const TICKET_TTL = Math.min(300_000, Math.max(1_000, Math.floor(num('TICKET_TTL_MS', TICKET_TTL_MS))))
const tickets = makeTickets({ ttlMs: TICKET_TTL })
const sessions = makeWindowLimiter({ perWindow: SESSION_PER_MIN })
const healthAsks = makeWindowLimiter({ perWindow: 60 }) // GET /api/health through the proxy, per visitor

const MAX_CLIENTS = num('MAX_CLIENTS', 16)
const MSG_PER_SEC = 30
// A page that is refused for its Origin sees only "Relay unreachable" (a browser does not tell a page why
// a handshake failed), so the relay says it in its log: one line a minute per origin at most, the origin
// only. The query string, which may carry a key, is never printed.
// On a deployed relay only a handshake that came with a good ticket gets this far, and at most 8 origins
// a minute are named (64 on this machine): the text is the sender's own, cut and cleaned (guard.js).
const refusedOrigin = makeRefusalLog({
  log: (line) => log(line),
  hint: ACCESS.set ? 'To let it in, add that origin to ALLOWED_ORIGINS and start the relay again' : `The relay lets in the app's own page on this machine at port ${WEB_PORTS.join(' or ')} (WEB_PORT). To let another page in, list its origin in ALLOWED_ORIGINS and start the relay again`,
  max: DEPLOYED ? 8 : 64,
})
// Every other refusal of a deployed relay is counted, not written out: one line a minute with the totals,
// and nobody is named (gate.js).
const tally = makeTally({ log: (line) => log(line) })
// What a client sends must never stop the relay. Each way in (a request, a handshake, a new connection,
// a message, a disconnect) runs inside contained(): an error its code throws is counted, named in at most
// one line a minute (what was thrown, never what was sent), and that client is dropped.
let threwAt = -Infinity
let threwSince = 0
const clientThrew = (what, e) => {
  if (DEPLOYED) tally.add(`${what}s that raised an error in the relay`)
  threwSince++
  const t = performance.now()
  if (t - threwAt < 60_000) return
  const thrown = String(e?.stack || e).split('\n').slice(0, 3).join(' | ').replace(/[\x00-\x1f\x7f]+/g, ' ').slice(0, 400)
  log(`a ${what} raised an error in the relay and was dropped (${threwSince} since the last line like this): ${thrown}`)
  threwAt = t
  threwSince = 0
}
const TICKET_REFUSED = { shape: 'upgrades with a ticket that is not one', signature: 'upgrades with a ticket this relay did not sign', expired: 'upgrades with an expired ticket', used: 'upgrades with a ticket that was used before' }
// Half the sockets are held back for pages with an allowed Origin: programs that send no Origin (scripts,
// with the key or without) share the other half, so they cannot fill the relay and lock the page out.
const noOriginNow = () => {
  let n = 0
  for (const c of wss.clients) if (c.noOrigin) n++
  return n
}
// May this handshake have a socket? 0 for yes, else the HTTP status it is refused with.
function mayConnect(req) {
  const q = asked(req)
  let visitor = null
  if (DEPLOYED) {
    // the ticket first, and it is used up whatever comes after: a ticket opens one handshake, not one socket
    if (q.path !== '/ws' && q.path !== '/') return tally.add('upgrades on a path that does not exist'), 404
    if (q.ticket === undefined) return tally.add('upgrades without a ticket'), 401
    const t = tickets.take(q.ticket)
    if (!t.ok) return tally.add(TICKET_REFUSED[t.why]), 401
    visitor = t.visitor
  }
  if (ACCESS.access(req.headers, q.key) === null) {
    refusedOrigin(req.headers)
    return 401
  }
  if (!seatFree({ total: wss.clients.size, noOrigin: noOriginNow(), max: MAX_CLIENTS }, hasNoOrigin(req.headers))) {
    if (DEPLOYED) tally.add('upgrades while every socket was taken')
    return 401
  }
  if (DEPLOYED) {
    // Counted by the address the ticket was made for. The socket's own address is not compared with it: a
    // visitor may reach the site over IPv6 and the relay over IPv4.
    let n = 0
    for (const c of wss.clients) if (c.visitor === visitor) n++
    if (n >= CONNS_PER_VISITOR) return tally.add('upgrades over the socket limit for one visitor'), 429
    req.visitor = visitor
  }
  return 0
}

// One HTTP server for both: GET /api/health and GET /api/session (gate.js), and the WebSocket upgrade.
// Every other request is a 404. No request body is read; a request that does not arrive whole in 10 s, or
// is not answered in 15 s, is dropped. An upgraded socket is no longer a request: these limits do not
// apply to it.
const STARTED = Date.now()
let stopping = false
const health = () => ({ ok: !stopping, ...(stopping ? { stopping: true } : {}), uptimeS: Math.round((Date.now() - STARTED) / 1000), deployed: DEPLOYED, clients: wss.clients.size, maxClients: MAX_CLIENTS, rooms: rooms.health() })
const api = makeApi({ secret: PROXY_SECRET, tickets, sessions, healthAsks, tally, health })
const answerApi = contained(api, (e, _req, res) => {
  clientThrew('request', e)
  if (res.writableEnded) return
  if (res.headersSent) return void res.end()
  res.writeHead(500, { 'content-type': 'application/json', 'cache-control': 'no-store', 'x-content-type-options': 'nosniff', connection: 'close' })
  res.end('{"error":"internal"}')
})
const server = http.createServer({ headersTimeout: 10_000, requestTimeout: 15_000, keepAliveTimeout: 2_000, connectionsCheckingInterval: 5_000 }, answerApi)
const wss = new WebSocketServer({
  server,
  perMessageDeflate: true, // the feed is repetitive JSON
  maxPayload: 4096, // clients only ever send tiny commands
  // the request's own headers are read, not the one value the library picks out of them
  verifyClient: ({ req }, done) => {
    // a handshake the code did not expect is refused with 500, never thrown past this point
    let refused = 500
    try {
      refused = mayConnect(req)
    } catch (e) {
      clientThrew('handshake', e)
    }
    done(!refused, refused || undefined, undefined, { 'cache-control': 'no-store', 'x-content-type-options': 'nosniff' })
  },
})
// RELAY_HOST: 127.0.0.1 unless said otherwise, and never another address without the proxy secret (above).
// On this machine the relay is not to be put behind a proxy or a tunnel as it stands: an Origin is not
// authentication. A deployed relay asks for a ticket as well.
server.listen(PORT, HOST)

// The verified pool survives a relay restart (server/cache/, addresses only: public data). So do the
// times of the last starts of the live room, so that restarting the relay does not hand out a fresh cap.
// A rehearsal keeps its own file: a test must not use up the real room's starts.
const cache = makeCache(cfgFor('sim').cacheDir, log)
const START_STORE = MODES.includes('live') ? keptTimes(cache, REHEARSAL ? 'live-starts-rehearsal.json' : 'live-starts.json', log) : null
// A connection that sends nothing for this long is closed (rooms.js). A page that is awake pings every 20 s.
const SILENCE_MS = Math.max(1_000, num('CLIENT_SILENCE_MS', 75_000))
// SIM_FAST_RETRY=1 (sim only) divides every retry pause by 100, so the smoke test can walk the whole ladder.
const SEED_BACKOFF_SCALE = flag('SIM_FAST_RETRY') ? 0.01 : 1

// One room: its configuration, its backend, its engine, and what a client may know about it.
function buildRoom(mode, { broadcast, log: rlog, seedBackoff }) {
  const cfg = cfgFor(mode)
  const rehearsal = mode === 'live' && REHEARSAL
  // the rehearsal's simulator has another seed, so the two villages can be told apart
  if (rehearsal) cfg.simSeed += 1
  const backend =
    mode === 'live' && !rehearsal
      ? createLiveBackend({ cfg, endpoint: ENDPOINT, token: TOKEN, sqlKey: (env.QN_SQL_API_KEY || '').trim(), log: rlog, scrub })
      : createSimBackend({ cfg, log: rlog })
  const poolFile = mode === 'live' && !rehearsal ? 'pool.json' : `pool-sim-${cfg.simSeed}.json`
  const store = cfg.poolPersist ? { load: () => cache.read(poolFile), save: (pool) => cache.write(poolFile, pool) } : null
  const village = createVillage({ cfg, backend, broadcast, log: rlog, store, seedAttempts: SEED_ATTEMPTS, seedBackoff })
  // What a client may know about this room. No endpoint, no token, no key.
  const publicConfig = {
    version: 1,
    houses: cfg.houses,
    farMax: cfg.farMax,
    riskMs: cfg.riskMs,
    darkMs: cfg.darkMs,
    asleepMs: cfg.asleepMs,
    farDarkMs: cfg.farDarkMs,
    tapeUsd: cfg.tapeUsd,
    flakeUsd: cfg.flakeUsd,
    megaUsd: cfg.megaUsd,
    houseRefreshMs: cfg.houseRefreshMs,
    farRefreshMs: cfg.farRefreshMs,
    statsMs: cfg.statsMs,
    minNotional: cfg.minNotional,
    fillMaxPerSec: cfg.fillMaxPerSec,
    bboMaxCoins: cfg.bboMaxCoins,
    tpslMaxCoins: cfg.tpslMaxCoins,
    debug: cfg.debug,
    backstoryYear: cfg.backstoryYear,
    awakeMin: cfg.awakeMin,
    simSeed: mode === 'sim' ? cfg.simSeed : undefined,
    rehearsal: rehearsal ? true : undefined, // the live room is a simulator (LIVE_REHEARSAL=1): the page says so
    credits: mode === 'live' ? (estimate ?? undefined) : undefined,
  }
  return { cfg, village, publicConfig, retryScale: mode === 'sim' || rehearsal ? SEED_BACKOFF_SCALE : 1 }
}

const rooms = createRooms({ modes: MODES, liveOff: LIVE_OFF, build: buildRoom, log: roomLog, scrub, startCap: START_CAP, startStore: START_STORE, silenceMs: SILENCE_MS })

wss.on('connection', contained((ws, req) => {
  // The page may say which room it wants as it connects (ws://host:port/?mode=sim), so that a visitor who
  // chose the simulator last time does not start the live room, which is paid, only to leave it at once.
  // Anything but "live" or "sim" is ignored. A client without an Origin gets the simulator whatever it asks.
  const q = asked(req)
  ws.noOrigin = hasNoOrigin(req.headers) // counted by mayConnect: such clients share half the sockets
  ws.visitor = req.visitor ?? null // a deployed relay: who the ticket was made for, counted by mayConnect
  // hello is always the first message a client receives
  rooms.connect(ws, q.mode, { simOnly: ACCESS.access(req.headers, q.key) !== 'full' })

  // A page that is awake sends {cmd: "ping"} every 20 s, and a command on a click. One that sends no
  // command the relay knows for CLIENT_SILENCE_MS (75 s) is frozen, cached or forgotten: rooms.js closes
  // it, as an ordinary leave, so the idle stop follows. Only a known command counts (rooms.message), so
  // a junk byte now and then keeps no room. Anything that talks faster than MSG_PER_SEC is not a page.
  // The window slides: at most MSG_PER_SEC messages in any one second,
  // measured on a clock that never jumps.
  const stamps = []
  ws.on('message', contained((raw) => {
    const t = performance.now()
    while (stamps.length && t - stamps[0] >= 1000) stamps.shift()
    if (stamps.length >= MSG_PER_SEC) return void ws.close(1008, 'too many messages')
    stamps.push(t)
    let m
    try {
      m = JSON.parse(raw)
    } catch {
      return
    }
    rooms.message(ws, m)
  }, (e) => {
    clientThrew('message', e)
    ws.close(1011, 'error')
  }))
  ws.on('error', () => {})
  ws.on('close', contained(() => rooms.close(ws), (e) => clientThrew('disconnect', e)))
}, (e, ws) => {
  clientThrew('connection', e)
  ws.terminate()
}))

wss.on('listening', () => {
  const cfg = cfgFor(MODES[0])
  log(`ws://${HOST.includes(':') ? `[${HOST}]` : HOST}:${PORT}  rooms=${MODES.join(',')}  mode=${MODES[0]}  houses=${cfg.houses}  farMax=${cfg.farMax}  debug=${MODES.map((m) => `${m}:${cfgFor(m).debug ? 'on' : 'off'}`).join(',')}`)
  if (REHEARSAL) log(`WARNING: LIVE_REHEARSAL=1: the live room is a second simulator (seed ${cfg.simSeed + 1}). It spends nothing and the page says "Rehearsal". For tests only`)
  if (!MODES.includes('live')) {
    log(SIM_ONLY ? `SIM=1: simulated village only (seed ${cfg.simSeed})` : `no HL_GRPC_ENDPOINT/HL_GRPC_TOKEN: simulated village only (seed ${cfg.simSeed})`)
  } else if (estimate) {
    log(`two rooms: a connection starts in the live room and may switch to the simulator (seed ${cfg.simSeed}), which costs nothing`)
    const p = estimate.perHour
    const n = (x) => x.toLocaleString('en-US')
    log(
      `estimated credits/hour while a client is connected: ${n(estimate.perHourTotal)} ` +
        `(houses ${p.houses}, far ${p.far}, fill refresh cap ${p.fillRefreshCap}, lookup cap ${p.lookupsCap}, allMids ${p.allMids}, trades ~${p.trades}, bbo ~${p.bbo}, tpsl ~${p.tpsl}); ` +
        `cold start ~${n(estimate.oneOffTotal)}, resume (back less than ${Math.round(cfg.poolReuseMs / 60_000)} min after the village stopped) ~${n(estimate.resumeTotal)}; idle = 0 ` +
        `(batch states priced at ${estimate.creditsPerState} credits per address)`,
    )
    const wc = estimate.worstCase
    log(
      `worst cases, not in the total: a TP/SL stream that keeps dropping re-buys its snapshot at most ${cfg.tpslSnapshotMax} times per ${Math.round(cfg.tpslSnapshotWindowMs / 60_000)} min, ` +
        `up to ~${n(wc.tpslSnapshotsPerHour)}/h (a coin-set change alone: at most ~${n(wc.tpslCoinChangesPerHour)}/h); ` +
        `a cold start that keeps failing is tried ${SEED_ATTEMPTS} times, up to ~${n(wc.failedColdStart)} if failed calls are billed; ` +
        `a thin seed is topped up with at most ${TOP_UP_ROUNDS} batches of ${TOP_UP_BATCH} wallets, up to ~${n(wc.thinSeedTopUp)} per start; ` +
        `a trades stream that keeps dropping refreshes the houses once more per ${Math.round(cfg.houseRefreshMs / 1000)} s at most, up to ~${n(wc.gapRefreshPerHour)}/h; ` +
        `the live room is started at most ${START_CAP.perHour} times an hour and never twice inside ${Math.round(START_CAP.gapMs / 1000)} s, up to ~${n(wc.startsPerHour)}/h if every start were a cold start`,
    )
    const sq = estimateSql(cfg)
    if (!sq.on) log(`SQL Explorer is off (${cfg.sqlDisable ? 'SQL_DISABLE' : 'QN_SQL_API_KEY not set'}): wallets will be discovered from live trades, backstory fields stay null`)
    else
      log(
        `SQL Explorer, billed from its own pool and not in the figures above: at most ~${n(sq.perHourMax)} credits/hour while the live room runs ` +
          `(backstory ~${n(sq.backstoryRun)} a run, at a start, when a house is replaced or after a lookup, only for wallets with no fresh entry in the disk cache and at most once per ${Math.round(cfg.backstoryMinIntervalMs / 60_000)} min; ` +
          `24 hour liquidation baseline ~${sq.baseline} every ${Math.round(cfg.liqBaselineMs / 60_000)} min), plus the seed query ~${sq.seed} per cold start`,
      )
  }
  // who may connect: said in both modes, because a simulated relay left open is still an open relay
  for (const b of ACCESS.bad) log(`WARNING: ALLOWED_ORIGINS entry ${JSON.stringify(b.entry)} can never match and is ignored: ${b.why}`)
  if (ACCESS.set && !ACCESS.list.length) log('WARNING: no usable entry in ALLOWED_ORIGINS: no web page can connect')
  if (WEB_PORT_RAW && !WEB_PORT_OK) log('WARNING: WEB_PORT is not a port number and is ignored')
  log(`pages that may connect: ${ACCESS.list.length ? ACCESS.list.join(', ') : 'none'}${ACCESS.set ? ' (ALLOWED_ORIGINS)' : ''}. An Origin is not authentication: ${DEPLOYED ? 'this relay asks for a ticket as well' : 'keep this relay on this machine'}`)
  if (DEPLOYED) {
    log(`deployed (SILENTNIGHT_PROXY_SECRET is set): a WebSocket needs a ticket from GET /api/session, which answers only the site's proxy. One visitor gets at most ${SESSION_PER_MIN} tickets a minute and ${CONNS_PER_VISITOR} connections at a time. Refusals are counted and printed once a minute; nobody is named`)
    if (!HOST_READ.loopback) log(`listening on ${HOST}, which other machines can reach: publish this port to the reverse proxy only, never to the internet`)
    log(DEBUG_ASKED ? 'WARNING: DEBUG=1 on a deployed relay: any visitor can force events in the room they are in. For tests only' : 'debug commands are off in both rooms: on a deployed relay every visitor shares a room (DEBUG=1 turns them on, for tests)')
  }
  if (RELAY_KEY_RAW && !RELAY_KEY) log('WARNING: RELAY_KEY is shorter than 16 characters and is ignored')
  log(`a client that sends no Origin header (a script) gets the simulator only${MODES.includes('live') ? (RELAY_KEY ? ', or the live room too when it presents RELAY_KEY' : '; set RELAY_KEY to let one use the live room') : ''}`)
  log(`at most ${MAX_CLIENTS} connections at a time, and at most ${Math.max(1, Math.floor(MAX_CLIENTS / 2))} of them for clients with no Origin`)
  log(`a connection that sends no command for ${Math.round(SILENCE_MS / 1000)} s is closed`)
  log('waiting for a client; nothing is polled or streamed until one connects')
})
wss.on('error', (e) => {
  console.error('[relay] websocket server error:', scrub(e.message))
  process.exit(1)
})

// A heartbeat line once a minute for each room whose village is running.
setInterval(() => rooms.heartbeat(), 60_000).unref()
// A deployed relay: the refusals of the last minute, counted.
if (DEPLOYED) setInterval(() => tally.flush(), 60_000).unref()
// A connection whose far end has stopped reading (it may still ping) would queue the feed in this process
// for as long as it liked. Past CLIENT_BUFFER_MAX waiting bytes it is cut.
setInterval(() => {
  for (const c of overBuffered(wss.clients, BUFFER_MAX)) {
    c.terminate()
    if (DEPLOYED) tally.add('connections cut because they had stopped reading')
    else log('a connection had stopped reading and was cut')
  }
}, 5_000).unref()

// A failed background query must never take the relay down: its line is scrubbed like every other and
// the relay runs on.
process.on('unhandledRejection', (e) => log(`unhandled rejection: ${e?.stack || e}`))
// An error nothing caught does take it down, but through the same scrub: Node's own crash print would
// write the message as it is, and an upstream error can carry the endpoint's name.
process.on('uncaughtException', (e) => {
  try {
    console.error(crashLine(scrub, 'uncaught exception, stopping', e))
  } finally {
    process.exit(1)
  }
})

// SIGTERM (docker stop) and SIGINT (Ctrl-C): polls and streams stop, every connection is told the relay
// is going (close code 1001), nothing new is accepted, and the process ends with code 0 when the last
// socket has closed, or after a second if a peer does not answer.
function shutdown(signal) {
  if (stopping) return
  stopping = true // GET /api/health answers 503 from here on
  log(`${signal}: stopping. ${wss.clients.size} connection${wss.clients.size === 1 ? '' : 's'} to close`)
  rooms.stopAll()
  if (DEPLOYED) tally.flush()
  for (const c of wss.clients) {
    try {
      c.close(1001, 'relay stopping')
    } catch {
      /* already gone */
    }
  }
  wss.close()
  server.close(() => process.exit(0))
  server.closeIdleConnections()
  setTimeout(() => {
    for (const c of wss.clients) c.terminate()
    process.exit(0)
  }, 1_000).unref()
}
process.on('SIGINT', () => shutdown('SIGINT'))
process.on('SIGTERM', () => shutdown('SIGTERM'))
