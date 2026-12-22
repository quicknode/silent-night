// Silent Night: Quicknode adapters (live mode).
//
// Six Quicknode Hyperliquid products feed the village:
//
//   grpcTrades   gRPC StreamData TRADES     every fill on the exchange, plus a
//                                           second stream filtered server-side
//                                           to liquidations only
//   grpcTpsl     gRPC StreamTpslUpdates     resting stop / take-profit orders
//   grpcBbo      gRPC StreamBboBook         live mids for the coins houses are at risk on
//   batchStates  JSON-RPC hl_batchClearinghouseStates   positions and margin, many wallets per call
//   info         Info API allMids           mids for every other coin
//   sql          SQL Explorer               seed wallets, this year's liquidation history, display names
//
// Credentials stay in this file's closure. They are sent only to Quicknode, as
// the x-token / x-api-key headers, and every log line goes through scrub().

import path from 'node:path'
import grpc from '@grpc/grpc-js'
import protoLoader from '@grpc/proto-loader'
import { makeCache, keptTimes } from './cache.js'
import { cleanText } from './village.js'
import { subscribe as subscribeStream, snapshotBudget, chooseTpslCoins } from './stream.js'

// API credits per byte, from the Hyperliquid pricing docs (1 MB taken as 1e6 bytes).
const CREDITS_PER_BYTE = {
  StreamData: 10 / 100_000, // 10 credits per 0.1 MB
  StreamTpslUpdates: 10 / 16_500, // 10 credits per 0.0165 MB
  StreamBboBook: 10 / 1_650, // 10 credits per 0.00165 MB
}
const SQL_URL = 'https://api.quicknode.com/sql/rest/v1/query'
const SQL_CLUSTER = 'hyperliquid-core-mainnet'

export function createLiveBackend({ cfg, endpoint, token, sqlKey, log, scrub }) {
  const httpBase = 'https://' + endpoint.replace(/:\d+$/, '')
  const sqlOk = Boolean(sqlKey) && !cfg.sqlDisable

  // ---- per-product counters (the `sources` message) -----------------------
  // They run for the life of the relay process: the idle stop and a resume do
  // not reset them, so "credits this session" keeps adding up.
  const mk = () => ({ n: 0, t: 0, bytes: 0, credits: 0 })
  let src = null
  let sqlCredits = 0
  const resetSources = () => {
    src = { grpcTrades: mk(), grpcTpsl: mk(), grpcBbo: mk(), batchStates: mk(), sql: mk(), info: mk() }
    src.grpcTrades.liqStream = 0 // messages that arrived on the liquidation-only stream
    sqlCredits = 0
  }
  resetSources()
  function hit(name, bytes = 0, credits = 0, n = 1) {
    const s = src[name]
    s.n += n
    s.t = Date.now()
    s.bytes += bytes
    s.credits += credits
  }
  function sources() {
    const s = {}
    let api = 0
    for (const [k, v] of Object.entries(src)) {
      s[k] = { n: v.n, t: v.t, bytes: v.bytes }
      if (k !== 'sql') api += v.credits
    }
    s.grpcTrades.liqStream = src.grpcTrades.liqStream
    // credits are estimates from documented prices, not a billing statement
    return { s, credits: { api: Math.round(api), sql: Math.round(sqlCredits) } }
  }

  // ---- HTTP ---------------------------------------------------------------
  async function post(url, headers, body, timeoutMs) {
    const r = await fetch(url, { method: 'POST', headers: { 'content-type': 'application/json', ...headers }, body: JSON.stringify(body), signal: AbortSignal.timeout(timeoutMs) })
    const text = await r.text()
    // scrubbed first, cut second: a cut that falls inside a credential would leave a piece scrub cannot match
    if (!r.ok) throw new Error(`HTTP ${r.status}: ${scrub(text).slice(0, 240)}`)
    return text
  }

  // JSON-RPC hl_batchClearinghouseStates: up to 1000 wallets per request on the
  // native DEX, cfg.creditsPerState credits per address (docs list 5, billing
  // measured 10 on 22 Dec 2026). Returns Map(addr -> clearinghouseState).
  async function fetchStates(addrs) {
    const out = new Map()
    for (let i = 0; i < addrs.length; i += 1000) {
      const users = addrs.slice(i, i + 1000)
      // counted when the call is made: a call that times out or fails may still be billed
      src.batchStates.credits += users.length * cfg.creditsPerState
      const text = await post(httpBase + '/hypercore', { 'x-token': token }, { jsonrpc: '2.0', method: 'hl_batchClearinghouseStates', params: { users }, id: 1 }, 30_000)
      const j = JSON.parse(text)
      if (j.error) throw new Error(`hl_batchClearinghouseStates: ${scrub(JSON.stringify(j.error)).slice(0, 240)}`)
      for (const [addr, st] of j.result?.successful_states ?? []) out.set(String(addr).toLowerCase(), st)
      hit('batchStates', text.length, 0)
    }
    return out
  }

  // Info allMids: one request returns the mid of every native perp. 20 credits.
  async function pollMids() {
    try {
      src.info.credits += 20 // counted per attempt, like the batch call
      const text = await post(httpBase + '/info', { 'x-token': token }, { type: 'allMids' }, 8_000)
      const j = JSON.parse(text)
      const pairs = []
      for (const k in j) if (k[0] !== '@' && k[0] !== '#') pairs.push([k, Number(j[k])])
      hit('info', text.length, 0)
      handlers?.onMarks(pairs, 'mids')
    } catch (e) {
      log(`allMids failed: ${e.message}`)
    }
  }

  // ---- SQL Explorer -------------------------------------------------------
  async function sql(query, timeoutMs) {
    const text = await post(SQL_URL, { accept: 'application/json', 'x-api-key': sqlKey }, { query, clusterId: SQL_CLUSTER }, timeoutMs)
    const j = JSON.parse(text)
    sqlCredits += Number(j.credits) || 0
    hit('sql', text.length)
    return j.data ?? []
  }
  const cache = makeCache(cfg.cacheDir, log)
  const { read: readCache, write: writeCache } = cache
  // SQL timestamps are 'YYYY-MM-DD HH:MM:SS.ffffff' in UTC (the fraction is optional).
  const sqlTime = (s) => {
    if (!s) return null
    const t = Date.parse(String(s).replace(' ', 'T').replace(/Z$/, '').slice(0, 23) + 'Z')
    return Number.isFinite(t) ? t : null
  }
  // display names are other people's text: no control or direction characters, and not long
  const cleanName = (s) => (cleanText(s ?? '', 40) || '').trim() || null
  const nat = (x) => (Number.isFinite(Number(x)) ? Math.max(0, Math.round(Number(x))) : 0)
  const inList = (addrs) => addrs.filter((a) => /^0x[0-9a-f]{40}$/.test(a)).map((a) => `'${a}'`).join(',')

  // The most active native perp wallets by notional over the last 24 hours.
  // Decimal(38,18) x Decimal(38,18) overflows, hence toFloat64.
  async function seedCandidates() {
    if (cfg.sqlDisable) return null // testing the live-trades discovery fallback
    const cached = readCache('seed.json')
    if (cached && Date.now() - cached.t < cfg.seedCacheMs && cached.users?.length >= cfg.seedLimit * 0.5) return { users: cached.users.slice(0, cfg.seedLimit), source: 'cache', t: cached.t }
    if (!sqlOk) return null
    try {
      const rows = await sql(
        `SELECT user, sum(toFloat64(price) * toFloat64(size)) AS ntl FROM hyperliquid_fills ` +
          `WHERE block_time > now() - INTERVAL 24 HOUR AND coin NOT LIKE '@%' AND coin NOT LIKE '#%' AND coin NOT LIKE '%/%' AND coin NOT LIKE '%:%' ` +
          `GROUP BY user ORDER BY ntl DESC LIMIT ${Math.floor(cfg.seedLimit)}`,
        25_000,
      )
      const users = rows.map((r) => String(r.user).toLowerCase())
      if (users.length) writeCache('seed.json', { t: Date.now(), users })
      return { users, source: 'sql' }
    } catch (e) {
      log(`SQL seed failed: ${e.message}`)
      // a stale list of active wallets still beats starting from nothing
      if (cached?.users?.length) return { users: cached.users.slice(0, cfg.seedLimit), source: 'cache', t: cached.t }
      return null
    }
  }

  // Backstory for the houses: how often the wallet was liquidated in
  // cfg.backstoryYear and its display name. Cached on disk; one query per new
  // set of addresses, and not more often than BACKSTORY_MIN_INTERVAL_MS. Costs
  // about 4,000 SQL credits per run, which is why it is never run per arrival.
  // A cache entry remembers which year it counted (entries written before the
  // year was configurable counted 2026).
  const YEAR = cfg.backstoryYear
  const yearOf = (e) => e.y ?? 2026
  let backstoryCache = null
  let lastBackstoryQuery = 0
  async function fetchBackstory(addrs) {
    backstoryCache ??= readCache('backstory.json') ?? {}
    const t = Date.now()
    const need = addrs.filter((a) => !(backstoryCache[a] && yearOf(backstoryCache[a]) === YEAR && t - backstoryCache[a].t < cfg.backstoryTtlMs)).slice(0, 64)
    if (need.length && sqlOk && (lastBackstoryQuery === 0 || t - lastBackstoryQuery >= cfg.backstoryMinIntervalMs)) {
      lastBackstoryQuery = t
      const list = inList(need)
      const [liqs, names] = await Promise.allSettled([
        // hyperliquid_trades has one row per trade (half the rows of fills);
        // a "liquidation" is one block in which the wallet was liquidated.
        sql(
          `SELECT liquidated_user AS user, uniqExact(block_number) AS liqs, sum(toFloat64(price) * toFloat64(size)) AS usd, max(block_time) AS last_liq ` +
            `FROM hyperliquid_trades WHERE block_time >= '${YEAR}-01-01 00:00:00' AND block_time < '${YEAR + 1}-01-01 00:00:00' AND liquidated_user IN (${list}) GROUP BY liquidated_user LIMIT 1000`,
          45_000,
        ),
        sql(`SELECT user, argMax(display_name, block_number) AS name FROM hyperliquid_display_names WHERE user IN (${list}) GROUP BY user LIMIT 1000`, 20_000),
      ])
      if (liqs.status === 'rejected') log(`backstory liquidation query failed: ${liqs.reason.message}`)
      if (names.status === 'rejected') log(`backstory display-name query failed: ${names.reason.message}`)
      const L = new Map((liqs.value ?? []).map((r) => [String(r.user).toLowerCase(), r]))
      const N = new Map((names.value ?? []).map((r) => [String(r.user).toLowerCase(), r]))
      for (const a of need) {
        const prev = backstoryCache[a] && yearOf(backstoryCache[a]) === YEAR ? backstoryCache[a] : {}
        const entry = { name: prev.name ?? null, liqs: prev.liqs ?? prev.liqs2026 ?? null, usd: prev.usd ?? prev.liqUsd2026 ?? null, lastLiq: prev.lastLiq ?? null, y: YEAR, t: prev.t ?? 0 }
        if (liqs.status === 'fulfilled') {
          const r = L.get(a)
          entry.liqs = r ? nat(r.liqs) : 0
          entry.usd = r ? nat(r.usd) : 0
          entry.lastLiq = r ? sqlTime(r.last_liq) : null
        }
        if (names.status === 'fulfilled') entry.name = cleanName(N.get(a)?.name)
        // only a complete answer is cached for the full TTL
        if (liqs.status === 'fulfilled' && names.status === 'fulfilled') entry.t = t
        backstoryCache[a] = entry
      }
      writeCache('backstory.json', backstoryCache)
    }
    const out = new Map()
    for (const a of addrs) {
      const b = backstoryCache[a]
      if (!b) continue
      const same = yearOf(b) === YEAR // a count for another year is not shown as this year's
      out.set(a, { name: cleanName(b.name), liqsYear: same ? (b.liqs ?? b.liqs2026 ?? null) : null, liqUsdYear: same ? (b.usd ?? b.liqUsd2026 ?? null) : null, lastLiq: same ? (b.lastLiq ?? null) : null })
    }
    return out
  }

  // Liquidations over the last 24 hours, counted once per trade (the fill that
  // belongs to the liquidated wallet). The stream adds what happens after `asof`.
  // Asked for in ten-minute buckets, so the engine can let the oldest ones drop
  // out between two refreshes and the total stays a true 24 hours. If the
  // bucketed query is refused, the plain total is used and is not aged.
  async function fetchLiqBaseline() {
    if (cfg.sqlDisable) return null
    const cached = readCache('liq24h.json')
    if (cached && Date.now() - cached.t < 600_000) return cached.v
    if (!sqlOk) return null
    const cols = `uniqExact(tid) AS n, sum(toFloat64(price) * toFloat64(size)) AS usd, max(block_time) AS latest`
    const from = `FROM hyperliquid_fills WHERE block_time > now() - INTERVAL 24 HOUR AND is_liquidation = 1 AND user = liquidated_user`
    let v = null
    try {
      const rows = await sql(`SELECT toStartOfTenMinutes(block_time) AS b, ${cols} ${from} GROUP BY b ORDER BY b LIMIT 200`, 25_000)
      if (!rows.length) return null
      const buckets = rows.map((r) => [sqlTime(r.b), nat(r.n), Number(r.usd) || 0])
      const latest = Math.max(0, ...rows.map((r) => sqlTime(r.latest) ?? 0))
      v = { asof: latest || Date.now(), count: buckets.reduce((a, x) => a + x[1], 0), usd: buckets.reduce((a, x) => a + x[2], 0) }
      if (buckets.every((x) => x[0] > 0)) Object.assign(v, { buckets, bucketMs: 600_000 })
      else log('24h liquidation buckets carry no usable time: the total will not be aged between refreshes')
    } catch (e) {
      log(`bucketed 24h liquidation query failed (${e.message}): asking for the plain total`)
      const r = (await sql(`SELECT ${cols} ${from} LIMIT 1`, 25_000))[0]
      if (!r) return null
      v = { asof: sqlTime(r.latest) ?? Date.now(), count: nat(r.n), usd: Number(r.usd) || 0 }
    }
    writeCache('liq24h.json', { t: Date.now(), v })
    return v
  }

  // ---- gRPC ---------------------------------------------------------------
  let handlers = null
  let running = false
  let clients = []
  let subs = []
  let timers = []
  let bbo = null // { coins: [], sub, changedAt }
  let tpsl = null // { coins: [], sub, subscribedAt }

  // Count wire bytes per method by wrapping the generated deserializers. gRPC
  // streaming is billed on bytes received, so this is what the estimate uses.
  function loadCounted(file) {
    const def = protoLoader.loadSync(path.join(cfg.protoDir, file), { keepCase: true, longs: String, enums: String, defaults: true, oneofs: true })
    for (const svc of Object.values(def)) {
      if (!svc || typeof svc !== 'object' || svc.format) continue
      for (const [name, m] of Object.entries(svc)) {
        if (typeof m?.responseDeserialize !== 'function') continue
        const orig = m.responseDeserialize
        m.responseDeserialize = (buf) => {
          const key = name === 'StreamData' ? 'grpcTrades' : name === 'StreamTpslUpdates' ? 'grpcTpsl' : name === 'StreamBboBook' ? 'grpcBbo' : null
          if (key) {
            src[key].bytes += buf.length
            src[key].credits += buf.length * CREDITS_PER_BYTE[name]
          }
          return orig(buf)
        }
      }
    }
    return grpc.loadPackageDefinition(def).hyperliquid
  }

  const GRPC_OPTS = {
    'grpc.max_receive_message_length': 256 * 1024 * 1024,
    // The HTTP/2 flow-control window defaults to 65 KB. A TP/SL snapshot is one
    // message of several megabytes: at 65 KB per round trip it took 32 s to
    // arrive from here and the server then closed the call with
    // "DEADLINE_EXCEEDED: slow client receiver". With a 32 MB window the same
    // snapshot lands in under 4 s and the stream stays up.
    'grpc-node.flow_control_window': 32 * 1024 * 1024,
  }
  const metadata = () => {
    const md = new grpc.Metadata()
    md.add('x-token', token)
    return md
  }

  // The reconnect wrapper lives in stream.js. Every handle is kept so the
  // streams can be cancelled when the relay goes idle.
  function subscribe(name, open, onData, { watchdogMs = 0, gapName = null, gate = null, onOff = null } = {}) {
    const handle = subscribeStream(name, open, onData, { watchdogMs, gate, onOff, log, onGap: gapName ? () => handlers?.onGap(gapName) : null })
    subs.push(handle)
    return handle
  }

  function start(h) {
    if (running) return
    running = true
    handlers = h
    lastBackstoryQuery = 0
    const core = loadCounted('hyperliquid.proto')
    const book = loadCounted('orderbook.proto')
    const creds = grpc.credentials.createSsl()
    const coreClient = new core.Streaming(endpoint, creds, GRPC_OPTS)
    const bboClient = new book.OrderBookStreaming(endpoint, creds, GRPC_OPTS)
    // TP/SL gets its own TCP connection so its multi-megabyte snapshot cannot
    // hold up trades or prices behind it.
    const tpslClient = new book.OrderBookStreaming(endpoint, creds, { ...GRPC_OPTS, 'grpc.use_local_subchannel_pool': 1 })
    clients = [coreClient, bboClient, tpslClient]

    // TRADES, unfiltered: liquidations, tracked-wallet fills, big prints and
    // exchange-wide flow from one stream. See PROTOCOL.md / the report for why.
    const openTrades = (filters) => () => {
      const call = coreClient.StreamData(metadata())
      call.write({ subscribe: { stream_type: 'TRADES', filters } })
      return call
    }
    const onTrades = (isLiqStream) => (u) => {
      if (!u.data?.data) return // pong
      src.grpcTrades.n++
      src.grpcTrades.t = Date.now()
      if (isLiqStream) src.grpcTrades.liqStream++
      let ev
      try {
        ev = JSON.parse(u.data.data).events
      } catch (e) {
        return log(`trades payload parse error: ${e.message}`)
      }
      if (ev && ev.length) handlers?.onFills(ev)
    }
    // ~13 block messages arrive per second even when empty, so 15 s of silence
    // means the stream is dead.
    subscribe('trades', openTrades({}), onTrades(false), { watchdogMs: 15_000, gapName: 'trades' })
    // TRADES filtered to {"liquidation": ["*"]}: a near-free safety net. If the
    // broad stream is reconnecting when a wallet is liquidated, the lights
    // still go out. The engine dedupes by trade id.
    const liq = subscribe('trades(liquidations)', openTrades({ liquidation: { values: ['*'] } }), onTrades(true))
    // The filtered stream can be silent for minutes; pings keep it open.
    timers.push(setInterval(() => liq.write({ ping: { timestamp: Date.now() } }), 30_000))

    bbo = { coins: [], sub: null, changedAt: 0 }
    tpsl = { coins: [], sub: null, subscribedAt: 0, client: tpslClient, fresh: false }
    bbo.open = () => bboClient.StreamBboBook({ coins: bbo.coins }, metadata())
    bbo.onData = (u) => {
      if (!u.bid || !u.ask) return
      src.grpcBbo.n++
      src.grpcBbo.t = Date.now()
      handlers?.onMarks([[u.coin, (Number(u.bid.px) + Number(u.ask.px)) / 2]], 'bbo')
    }

    pollMids()
    timers.push(setInterval(pollMids, cfg.midsPollMs))
  }

  // gRPC BBO for at most BBO_MAX_COINS coins. Sticky: a coin stays subscribed
  // while it is still wanted, and the stream is reopened at most once a minute.
  function setBboCoins(want) {
    if (!running || cfg.bboMaxCoins <= 0) return
    want = want.slice(0, cfg.bboMaxCoins)
    const same = want.length === bbo.coins.length && want.every((c) => bbo.coins.includes(c))
    if (same || !want.length) return
    if (bbo.sub && Date.now() - bbo.changedAt < 60_000) return
    bbo.coins = want
    bbo.changedAt = Date.now()
    log(`gRPC BBO coins: ${want.join(', ')}`)
    if (!bbo.sub) bbo.sub = subscribe('bbo', bbo.open, bbo.onData, { watchdogMs: 30_000 })
    else bbo.sub.restart()
  }

  // gRPC TP/SL for the coins houses are at risk on. Every (re)subscribe
  // replays the full resting trigger book for those coins (BTC alone is ~46,000
  // orders, 6 MB, ~3,700 credits). So:
  //   - the coins are chosen at the first call and kept. They change only when
  //     fewer than half of the lit houses are covered and TPSL_RESUB_MIN_MS has
  //     passed since the last subscribe (chooseTpslCoins in stream.js);
  //   - every open, a reconnect after an error included, goes through one
  //     budget: TPSL_SNAPSHOT_MAX per TPSL_SNAPSHOT_WINDOW_MS. The times of
  //     the opens are kept in the cache directory, so the budget holds across
  //     a restart of the relay too. Beyond it the stream stays off and the
  //     engine is told, so hasStop reads null (unknown) until the window has
  //     passed.
  const tpslGate = snapshotBudget(cfg.tpslSnapshotMax, cfg.tpslSnapshotWindowMs, Date.now, keptTimes(cache, 'tpsl-opens.json', log))
  function setTpslCoins(ranked) {
    if (!running) return
    const next = chooseTpslCoins(tpsl.sub ? tpsl : null, ranked, { maxCoins: cfg.tpslMaxCoins, resubMinMs: cfg.tpslResubMinMs })
    if (!next) return
    tpsl.coins = next
    log(`gRPC TP/SL coins: ${tpsl.coins.join(', ')}`)
    const open = () => {
      tpsl.subscribedAt = Date.now()
      tpsl.fresh = true // the next snapshot message starts a new snapshot, whatever came before
      return tpsl.client.StreamTpslUpdates({ coins: tpsl.coins }, metadata())
    }
    const onData = (u) => {
      src.grpcTpsl.n++
      src.grpcTpsl.t = Date.now()
      const first = Boolean(tpsl?.fresh)
      if (tpsl) tpsl.fresh = false
      handlers?.onTpsl({ snapshot: Boolean(u.snapshot), first, coins: tpsl?.coins ?? [], diffs: u.diffs ?? [] })
    }
    if (!tpsl.sub) tpsl.sub = subscribe('tpsl', open, onData, { watchdogMs: cfg.tpslWatchdogMs, gate: tpslGate, onOff: () => handlers?.onTpslOff?.() })
    else tpsl.sub.restart()
  }

  function stop() {
    if (!running) return
    running = false
    for (const s of subs) s.stop()
    subs = []
    for (const t of timers) clearInterval(t)
    timers = []
    for (const c of clients) {
      try {
        c.close()
      } catch {
        /* ignore */
      }
    }
    clients = []
    bbo = tpsl = null
    handlers = null
  }

  return { mode: 'live', start, stop, sources, seedCandidates, fetchStates, fetchBackstory, fetchLiqBaseline, setBboCoins, setTpslCoins }
}
