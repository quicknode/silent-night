// Silent Night: rooms
//
// One relay, two rooms: "live" (the Quicknode adapters) and "sim" (the
// simulator). A room is a whole village of its own: its engine, its session
// id, its counters, its idle stop and the list of connections it broadcasts
// to. A connection is in exactly one room at a time and can ask to move with
// {cmd: "mode", mode}. Nothing crosses from one room to the other.
//
// What costs credits happens in the live room only, and these are the rules
// that keep a page with a switch on it from running up a bill:
//
//   - A room's engine starts when its first connection joins and stops
//     IDLE_GRACE_MS after its last one leaves, exactly as the single village
//     always did. Leaving the live room for the simulator and coming back
//     inside the grace starts nothing.
//   - Joining a live room that has stopped is a resume or a cold start, and
//     both are paid. Those starts are capped for the whole relay, whatever the
//     connection: LIVE_STARTS_PER_HOUR an hour, and never two inside
//     LIVE_START_GAP_MS. Past the cap the connection stays where it is (a new
//     connection is put in the simulator) and is told why. The times of the
//     starts are kept on disk (startStore), so a relay that is restarted does
//     not begin with a fresh cap.
//   - A connection that sends no known command for silenceMs is closed, as an ordinary
//     leave. A page that is awake pings every 20 s; one that is frozen, kept
//     in the browser's page cache or simply forgotten does not, and must not
//     hold a room open.
//   - A client that sent no Origin header (simOnly) is never put in the live
//     room.
//   - One switch per MODE_GAP_MS per connection.
//   - The lookup limits (`watch`) are kept per room. A lookup in the simulator
//     is answered by the simulator and uses no live slot; switching rooms does
//     not hand a connection a fresh allowance in the room it left.
//   - Debug commands follow the room: always on in the simulator, in the live
//     room only with DEBUG=1, and they act on the room the connection is in.
//
// relay.js owns the socket server and the configuration; this file has no
// network code of its own, so check.js can run it with stand-in sockets. All
// it asks of a socket is readyState, send(), close() and terminate().

import { randomUUID } from 'node:crypto'
import { waitText, DEBUG_COMMANDS } from './village.js'
import { timesInWindow } from './cache.js'

export const MODE_GAP_MS = 2_000 // one switch per connection in this long
export const WATCH_GAP_MS = 3_000
export const WATCH_PER_CONN = 5
// Starting a village. A start that fails must not leave the page waiting for
// ever, and must not be retried in a tight loop either: each attempt can cost
// a seed batch. So: tell the clients, try again with a backoff from 10 s to
// 5 min, and after START_ATTEMPTS give up until a client reconnects.
export const START_ATTEMPTS = 6
const ADDR_RE = /^0x[0-9a-fA-F]{40}$/
const CACHEABLE = new Set(['no_position', 'too_small', 'no_liquidation_price'])
// what a client without an Origin header is told when it asks for the live room
const NO_ORIGIN = { ok: false, reason: 'no_origin', error: 'a client that sends no Origin header may use the simulator only', retryMs: 0 }

const send = (ws, msg) => {
  if (ws.readyState === 1) ws.send(JSON.stringify(msg))
}

/**
 * modes     the rooms that exist, the default first: ['live', 'sim'] or ['sim']
 * liveOff   why there is no live room ('no_credentials' | 'sim_only'), else null
 * build     (mode, { broadcast, log, seedBackoff }) => { cfg, village, publicConfig, retryScale }
 * startCap  { perHour, gapMs, windowMs } for starts of the live room
 * startStore { load(), save(times) }: where the times of those starts are kept between two runs of the relay
 * silenceMs a connection that sends no known command for this long is closed
 */
export function createRooms({ modes, liveOff = null, build, log, scrub = String, startCap = {}, startStore = null, silenceMs = 75_000, now = Date.now }) {
  const cap = { perHour: 6, gapMs: 60_000, windowMs: 3_600_000, ...startCap }
  const rooms = new Map()
  // When each start of the live room in the last window was made. Read from the store once: only the
  // times inside the window, and none from more than a minute in the future (timesInWindow in cache.js).
  const liveStarts = timesInWindow(startStore?.load() ?? [], now(), cap.windowMs)

  for (const mode of modes) {
    const room = {
      mode, session: randomUUID(), clients: new Set(), downTimer: null, restartTimer: null, startFails: 0, starts: 0,
      watchCache: new Map(), // addr -> { t, r }: the last definite answer
      watchTimes: [], // when each metered lookup of the last hour was made
      log: (...a) => log(mode, ...a),
    }
    room.broadcast = (msg) => {
      const data = JSON.stringify(msg)
      for (const c of room.clients) if (c.readyState === 1) c.send(data)
    }
    room.backoff = (i) => Math.min(300_000, Math.round(10_000 * 30 ** (i / 4))) * (room.retryScale ?? 1) // 10 s, 23 s, 55 s, 128 s, 5 min
    Object.assign(room, build(mode, { broadcast: room.broadcast, log: room.log, seedBackoff: (i) => room.backoff(i) }))
    rooms.set(mode, room)
  }

  // Polls and streams run only while somebody is in the room.
  function scheduleDown(room) {
    clearTimeout(room.downTimer)
    room.downTimer = setTimeout(() => {
      room.downTimer = null
      if (room.clients.size > 0) return
      room.log(`no clients for ${room.cfg.idleGraceMs / 1000}s: stopping all polls and streams`)
      clearTimeout(room.restartTimer)
      room.restartTimer = null
      room.startFails = 0
      room.village.stop()
    }, room.cfg.idleGraceMs)
  }

  function startVillage(room) {
    clearTimeout(room.restartTimer)
    room.restartTimer = null
    room.village
      .start()
      .then(() => {
        if (room.village.phase() === 'ready') room.startFails = 0
      })
      .catch((e) => {
        room.log(`start failed: ${e.stack && e.code !== 'unreachable' ? e.stack : e.message}`)
        room.village.stop()
        room.startFails++
        if (e.code === 'unreachable' || room.startFails >= START_ATTEMPTS || room.clients.size === 0) {
          // the seed batch already used its own six attempts: do not multiply them
          room.startFails = 0
          room.log('giving up until a client reconnects: nothing is polled or streamed')
          return room.broadcast({ t: 'status', phase: 'unreachable', detail: 'Quicknode did not answer. Reload the page to try again.' })
        }
        const wait = room.backoff(room.startFails - 1)
        room.log(`trying again in ${waitText(wait)} (attempt ${room.startFails + 1} of ${START_ATTEMPTS})`)
        room.broadcast({ t: 'status', phase: 'retrying', detail: `the village could not be built, trying again in ${waitText(wait)}` })
        room.restartTimer = setTimeout(() => {
          room.restartTimer = null
          if (room.clients.size > 0) startVillage(room)
        }, wait)
      })
  }

  // May the live room be started now? null when it may, else the refusal. `cap` says which rule it was
  // ('hour' or 'gap') and retryMs is the wait that really applies: when both rules refuse, the longer one.
  function capRefusal() {
    const t = now()
    while (liveStarts.length && t - liveStarts[0] >= cap.windowMs) liveStarts.shift()
    // A start is allowed again when fewer than perHour are left in the window. With more than perHour on
    // file (the cap was lowered since), that is when the perHour-th newest has aged out, not the oldest.
    const last = liveStarts.length ? liveStarts[liveStarts.length - 1] : -Infinity
    const gapWait = Math.ceil(cap.gapMs - (t - last))
    if (liveStarts.length >= cap.perHour) return { ok: false, reason: 'start_cap', cap: 'hour', error: `at most ${cap.perHour} start${cap.perHour === 1 ? '' : 's'} of the live village an hour`, retryMs: Math.max(gapWait, Math.ceil(cap.windowMs - (t - liveStarts[liveStarts.length - cap.perHour]))) }
    if (gapWait > 0) return { ok: false, reason: 'start_cap', cap: 'gap', error: `the live village was started less than ${waitText(cap.gapMs)} ago`, retryMs: gapWait }
    return null
  }

  function leave(ws) {
    const room = ws.room
    if (!room) return
    ws.room = null
    room.clients.delete(ws)
    if (room.clients.size === 0) scheduleDown(room)
  }

  // This connection said something the relay understands (message() decides): its silence starts again.
  // Bytes that are not a known command do not count, so a junk byte now and then keeps no room. Nothing
  // for silenceMs and it is closed. It leaves its room at once, so the idle stop does not wait for a peer that may never answer
  // the close; a socket that is still open two seconds later is cut.
  function heard(ws) {
    clearTimeout(ws.silence)
    ws.silence = setTimeout(() => {
      ws.silence = null
      ws.room?.log(`a client sent no command for ${Math.round(silenceMs / 1000)} s: closing it`)
      leave(ws)
      try {
        ws.close(4408, 'silent')
      } catch {
        /* already gone */
      }
      const cut = setTimeout(() => {
        try {
          if (ws.readyState !== 3) ws.terminate()
        } catch {
          /* already gone */
        }
      }, 2_000)
      cut.unref?.()
    }, silenceMs)
    ws.silence.unref?.()
  }
  // The socket has closed, whoever closed it.
  function closed(ws) {
    clearTimeout(ws.silence)
    ws.silence = null
    leave(ws)
  }

  // Put a connection in a room: hello first, then the village if there is one, else the start of one.
  // Returns { ok: true }, or the refusal with nothing sent and nothing changed.
  function enter(ws, mode, extra, before) {
    const room = rooms.get(mode)
    const idle = room.village.phase() === 'idle'
    const starts = idle && !room.restartTimer
    if (starts && mode === 'live') {
      const no = capRefusal()
      if (no) return no
    }
    leave(ws)
    clearTimeout(room.downTimer)
    room.downTimer = null
    room.clients.add(ws)
    ws.room = room
    before?.()
    // hello is always the first message a connection receives in a room
    send(ws, { t: 'hello', mode, modes: [...modes], ...(liveOff ? { liveOff } : {}), ...extra, session: room.session, now: now(), phase: idle ? 'seeding' : room.village.phase(), config: room.publicConfig })
    if (idle && room.restartTimer) {
      // a failed start is waiting out its backoff: a new connection does not shorten it
      send(ws, { t: 'status', phase: 'retrying', detail: 'the village could not be built, trying again shortly' })
    } else if (idle) {
      room.log('client connected: starting polls and streams')
      room.starts++
      if (mode === 'live') {
        liveStarts.push(now())
        startStore?.save(liveStarts)
      }
      // start() broadcasts `status` and, once built, `village` to everyone in the room
      startVillage(room)
    } else {
      for (const m of room.village.snapshot()) send(ws, m)
    }
    return { ok: true }
  }

  /** A new connection. `wanted` is the room the page asked for when it connected; anything else is ignored.
   *  simOnly: the client sent no Origin header (and no key): it never enters the live room. */
  function connect(ws, wanted, { simOnly = false } = {}) {
    ws.room = null
    ws.simOnly = simOnly
    heard(ws)
    const mode = modes.includes(wanted) ? wanted : modes[0]
    const r = simOnly && mode === 'live' ? NO_ORIGIN : enter(ws, mode)
    if (r.ok) return
    // the live room is not for this client, or may not be started right now: the simulator, with the reason in hello
    enter(ws, 'sim', { refused: { mode, reason: r.reason, ...(r.cap ? { cap: r.cap } : {}), error: r.error, retryMs: r.retryMs } })
  }

  // {cmd: "mode", mode}: move this connection to the other room.
  function onMode(ws, m) {
    const cur = ws.room.mode
    const reply = (r) => send(ws, { t: 'ack', cmd: 'mode', ...r })
    if (m.mode !== 'live' && m.mode !== 'sim') return reply({ ok: false, mode: cur, reason: 'bad_mode', error: 'mode is "live" or "sim"' })
    if (!rooms.has(m.mode)) return reply({ ok: false, mode: cur, reason: liveOff || 'unavailable', error: liveOff === 'sim_only' ? 'this relay runs the simulator only (SIM=1)' : 'this relay has no Quicknode credentials' })
    if (m.mode === cur) return reply({ ok: true, mode: cur, same: true })
    if (m.mode === 'live' && ws.simOnly) return reply({ mode: cur, ...NO_ORIGIN })
    const t = now()
    if (t - (ws.modeAt ?? -Infinity) < MODE_GAP_MS) return reply({ ok: false, mode: cur, reason: 'rate_limited', error: 'one switch every 2 seconds', retryMs: Math.ceil(MODE_GAP_MS - (t - ws.modeAt)) })
    const r = enter(ws, m.mode, null, () => {
      ws.modeAt = t
      reply({ ok: true, mode: m.mode })
    })
    if (!r.ok) reply({ mode: cur, ...r })
  }

  // `watch {addr}`: a visitor asks for their own wallet. Not a debug command.
  // In the live room each lookup is a metered call, so it is validated and
  // limited here, in the order below. Only the last step spends credits. The
  // simulator's room runs the same rules on counters of its own and never
  // calls out.
  //   1. a wallet that is already in the village is found for free
  //   2. an address looked up in the last WATCH_CACHE_MS is answered from memory
  //   3. per connection: one lookup per WATCH_GAP_MS, WATCH_PER_CONN in all
  //   4. for the whole room, whatever the connection: one lookup per
  //      WATCH_GAP_MS and WATCH_PER_HOUR an hour. A reconnect loop resets step 3
  //      but not this one.
  async function onWatch(ws, m) {
    const room = ws.room
    const { cfg, village } = room
    // an answer that arrives after the connection has moved on belongs to a village it no longer shows
    const reply = (r) => ws.room === room && send(ws, { t: 'ack', cmd: 'watch', ...r })
    if (typeof m.addr !== 'string' || !ADDR_RE.test(m.addr)) return reply({ ok: false, reason: 'bad_address', error: 'an address is 0x followed by 40 hex characters' })
    const addr = m.addr.toLowerCase()
    if (village.phase() !== 'ready') return reply({ ok: false, addr, reason: 'not_ready', error: 'the village is not built yet' })
    // 1. a wallet that is already in the village costs nothing to find
    const known = village.locate(addr)
    if (known) return reply({ ok: true, addr, ...known })
    // 2. asked a moment ago: the same answer, no new call
    const t = now()
    const hit = room.watchCache.get(addr)
    if (hit && t - hit.t < cfg.watchCacheMs) {
      // it was added to the village and has left since (liquidated, closed, or replaced)
      if (hit.r.ok) return reply({ ok: false, addr, reason: 'no_position', error: 'this wallet is no longer in the village', cached: true })
      return reply({ addr, ...hit.r, cached: true })
    }
    // 3. the watch list is full: refused without a call upstream, so it uses no slot of any kind
    if (village.watchFull(addr)) return reply({ ok: false, addr, reason: 'watch_full', error: 'too many watched wallets right now' })
    // 4. this connection, in this room
    const w = ((ws.watch ??= {})[room.mode] ??= { n: 0, last: 0 })
    if (t - w.last < WATCH_GAP_MS) return reply({ ok: false, addr, reason: 'rate_limited', error: 'one lookup every 3 seconds', retryMs: WATCH_GAP_MS - (t - w.last) })
    if (w.n >= WATCH_PER_CONN) return reply({ ok: false, addr, reason: 'limit_reached', error: 'at most ' + WATCH_PER_CONN + ' lookups per connection' })
    // 5. every connection together. The slot is taken before the call and kept if the call fails:
    //    a call that fails may still have been billed.
    const times = room.watchTimes
    while (times.length && t - times[0] >= 3_600_000) times.shift()
    const lastAny = times.length ? times[times.length - 1] : 0
    if (t - lastAny < WATCH_GAP_MS) return reply({ ok: false, addr, reason: 'rate_limited', error: 'one lookup every 3 seconds', retryMs: WATCH_GAP_MS - (t - lastAny) })
    if (times.length >= cfg.watchPerHour) return reply({ ok: false, addr, reason: 'hourly_limit', error: 'at most ' + cfg.watchPerHour + ' lookups an hour', retryMs: 3_600_000 - (t - times[0]) })
    times.push(t)
    w.last = t
    w.n++
    try {
      const r = await village.watch(addr)
      if (r.ok || CACHEABLE.has(r.reason)) {
        room.watchCache.set(addr, { t: now(), r })
        if (room.watchCache.size > 2_000) for (const [k, v] of room.watchCache) if (room.watchCache.size > 1_000 || now() - v.t >= cfg.watchCacheMs) room.watchCache.delete(k)
      }
      reply({ addr, ...r })
    } catch (e) {
      room.log('watch failed: ' + scrub(e.message))
      reply({ ok: false, addr, reason: 'lookup_failed', error: 'the lookup failed, try again' })
    }
  }

  /** One parsed message from a connection. */
  function message(ws, m) {
    const room = ws.room
    if (!room || !m || typeof m.cmd !== 'string') return
    // A known command is the sign of life the silence rule waits for (heard). Anything else is answered,
    // where it has an answer, but does not keep the connection: an unknown command, or a debug command in a
    // room where they are off.
    const known = m.cmd === 'ping' || m.cmd === 'mode' || m.cmd === 'watch' || (room.cfg.debug && DEBUG_COMMANDS.includes(m.cmd))
    if (known) heard(ws)
    if (m.cmd === 'ping') return send(ws, { t: 'pong', now: now() })
    if (m.cmd === 'mode') return onMode(ws, m)
    if (m.cmd === 'watch') return void onWatch(ws, m)
    // everything else is a debug command, and acts on the room this connection is in
    if (!room.cfg.debug) return send(ws, { t: 'ack', cmd: m.cmd.slice(0, 24), ok: false, error: 'debug commands are off (set DEBUG=1)' })
    send(ws, { t: 'ack', cmd: m.cmd.slice(0, 24), ...room.village.command(m) })
  }

  function stopAll() {
    for (const room of rooms.values()) {
      clearTimeout(room.restartTimer)
      clearTimeout(room.downTimer)
      room.village.stop()
    }
  }

  /** One line per running room for the once-a-minute log. */
  function heartbeat() {
    for (const room of rooms.values()) if (room.village.phase() !== 'idle') room.log(`${room.clients.size} client${room.clients.size === 1 ? '' : 's'} | ${room.village.heartbeat()}`)
  }

  /** What GET /api/health says about each room: how many are in it and how its village is doing. No
   *  address, no session id. `retrying` and `failedStarts` are the upstream's state as far as the relay
   *  knows it: the last start of this room failed and another try is waiting. */
  const health = () => Object.fromEntries([...rooms].map(([mode, r]) => [mode, { clients: r.clients.size, phase: r.village.phase(), retrying: r.restartTimer != null, failedStarts: r.startFails }]))

  /** What a test may look at. */
  const peek = (mode) => {
    const r = rooms.get(mode)
    return r ? { session: r.session, clients: r.clients.size, starts: r.starts, phase: r.village.phase(), lookups: r.watchTimes.length, stopping: r.downTimer != null } : null
  }

  return { connect, message, close: closed, stopAll, heartbeat, health, peek, cap, room: (mode) => rooms.get(mode) }
}
