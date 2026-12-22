// Silent Night: the parts of stream handling that decide what gets bought.
//
// Kept apart from live.js so they can be exercised without a network
// (see check.js): the reconnect wrapper and its backoff, the budget for TP/SL
// snapshots, and the rule for when the TP/SL coin set may change.

import { timesInWindow } from './cache.js'

// Reconnect wrapper for one gRPC server stream.
//
//   open()        returns a new call (an EventEmitter with data/error/end and cancel())
//   onData(u)     every message
//   watchdogMs    reopen a stream that has been silent this long (0 = never)
//   onGap()       the first message after an error: something may have been missed
//   gate()        asked before every open. Returns 0 to go ahead, or the
//                 milliseconds to stay closed. Used for streams whose every
//                 (re)subscribe costs a snapshot.
//   onOff()       the gate refused: the stream is off for now
//
// The backoff doubles from baseMs to maxMs and is forgiven only after a stream
// has stayed up for healthyMs. A stream that connects, delivers and dies again
// straight away therefore keeps backing off instead of reconnecting every
// second for ever.
export function subscribe(name, open, onData, { watchdogMs = 0, onGap = null, gate = null, onOff = null, log = () => {}, baseMs = 1_000, maxMs = 30_000, healthyMs = 60_000 } = {}) {
  let attempt = 0
  let stopped = false
  let call = null
  let timer = null
  let wd = null
  let healthy = null
  let last = 0
  let hadError = false
  let off = false
  const clear = () => {
    clearTimeout(timer)
    clearInterval(wd)
    clearTimeout(healthy)
  }
  const run = () => {
    if (stopped) return
    clear()
    const wait = gate ? gate() : 0
    if (wait > 0) {
      if (!off) {
        off = true
        log(`${name}: too many subscribes, staying off for ${Math.ceil(wait / 1000)}s`)
        onOff?.()
      }
      timer = setTimeout(run, wait)
      return
    }
    off = false
    let settled = false
    // open() can throw (a channel that cannot be built): that is a failed attempt like any other, with the
    // same backoff, never an exception out of a timer
    let c
    try {
      c = call = open()
    } catch (e) {
      last = Date.now()
      const wait = Math.min(maxMs, baseMs * 2 ** attempt++) * (0.85 + Math.random() * 0.3)
      log(`${name}: could not open (${e && e.message ? e.message : e}), retrying in ${Math.round(wait / 1000)}s`)
      timer = setTimeout(run, wait)
      return
    }
    last = Date.now()
    healthy = setTimeout(() => {
      attempt = 0
    }, healthyMs)
    const retry = (err) => {
      if (settled || stopped || call !== c) return
      settled = true
      clear()
      try {
        c.cancel()
      } catch {
        /* already closed */
      }
      hadError = true
      const delay = Math.min(maxMs, baseMs * 2 ** attempt++)
      log(`${name} ${err ? `error: ${err.details || err.message}` : 'ended'}; reconnecting in ${delay / 1000}s`)
      timer = setTimeout(run, delay)
    }
    c.on('data', (u) => {
      if (call !== c) return
      last = Date.now()
      if (hadError) {
        hadError = false
        onGap?.()
      }
      try {
        onData(u)
      } catch (e) {
        log(`${name} handler error: ${e.message}`)
      }
    })
    c.on('error', retry)
    c.on('end', () => retry())
    if (watchdogMs)
      wd = setInterval(() => {
        if (Date.now() - last > watchdogMs) retry(new Error(`no data for ${watchdogMs / 1000}s`))
      }, Math.min(5_000, Math.max(50, watchdogMs / 4)))
  }
  run()
  return {
    isOff: () => off,
    write: (m) => {
      try {
        call?.write(m)
      } catch {
        /* stream is reconnecting */
      }
    },
    stop() {
      stopped = true
      clear()
      try {
        call?.cancel()
      } catch {
        /* already closed */
      }
    },
    // drop the current call and open a new one (new coin list); the gate still decides whether it may
    restart() {
      if (stopped) return
      const old = call
      call = null
      try {
        old?.removeAllListeners('error')
        old?.removeAllListeners('end')
        old?.removeAllListeners('data')
        old?.on('error', () => {})
        old?.cancel()
      } catch {
        /* already closed */
      }
      run()
    },
  }
}

// At most `max` opens in any `windowMs`. Returns a gate() for subscribe().
// store { load(), save(times) }: where the times of the opens are kept between two runs of the relay, so
// that a relay which is restarted does not start with a fresh budget. Only the times inside the window are
// kept, and one that lies more than a minute in the future is dropped (timesInWindow in cache.js).
export function snapshotBudget(max, windowMs, now = Date.now, store = null) {
  const opens = timesInWindow(store?.load() ?? [], now(), windowMs)
  return () => {
    const t = now()
    while (opens.length && t - opens[0] >= windowMs) opens.shift()
    // the gate opens when fewer than max are left in the window: with more than max on file (the cap was
    // lowered), that is when the max-th newest has aged out, not the oldest
    if (opens.length >= max) return opens[opens.length - max] + windowMs - t + 50
    opens.push(t)
    store?.save(opens)
    return 0
  }
}

// Which coins should the TP/SL stream carry?
//
//   ranked   [[coin, lit houses whose riskiest position is on it], ...] best first
//   state    { coins, subscribedAt } of the current subscription, or null
//
// The set is chosen at the first call and kept. It changes only when fewer
// than half of the lit houses have their riskiest coin covered AND resubMinMs
// has passed since the last subscribe. Returns the new coin list, or null to
// leave the stream alone.
export function chooseTpslCoins(state, ranked, { maxCoins, resubMinMs }, t = Date.now()) {
  if (maxCoins <= 0 || !ranked.length) return null
  const want = ranked.slice(0, maxCoins).map((x) => x[0])
  if (!state || !state.coins.length) return want
  let total = 0
  let covered = 0
  for (const [coin, n] of ranked) {
    total += n
    if (state.coins.includes(coin)) covered += n
  }
  if (covered * 2 >= total) return null
  if (t - state.subscribedAt < resubMinMs) return null
  return want
}
