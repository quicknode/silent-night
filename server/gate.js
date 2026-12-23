// Silent Night: the gate of a deployed relay.
//
// On your own machine the relay listens on loopback and lets in the app's own
// page (guard.js). Deployed, it sits behind a reverse proxy that anyone can
// reach, and an Origin header is not authentication. So a deployed relay
// (SILENTNIGHT_PROXY_SECRET set) asks for more:
//
//   page  --GET /api/session-->  the site's own proxy  --adds the secret-->  relay
//   page  <-----{ ticket }-----
//   page  --wss://relay/ws?ticket=...-------------------------------------->  relay
//
// The site's proxy is the only caller that knows the secret, and it names the
// visitor's address in a header of its own. The relay hands out a ticket that
// lives 60 s and opens one WebSocket, counts tickets per visitor and minute,
// and counts open sockets per visitor. A WebSocket without a ticket is refused
// before anything else is looked at.
//
// Small functions with no process state of their own, so check.js can run
// every one of them without a network:
//
//   readHost         RELAY_HOST: an IP address; is it loopback?
//   isLoopbackAddr   is this socket address this machine?
//   visitorKey       what a visitor is counted by: an IPv4 address, or an IPv6 /64
//   makeTickets      issue and take: signed, short-lived, single-use
//   makeWindowLimiter  N per fixed window per key, in bounded memory
//   makeTally        refusals counted per minute; nobody is named
//   overBuffered     the sockets that have stopped reading
//   makeApi          GET /api/health and GET /api/session
//
// Nothing here logs a secret, a ticket, a URL or a visitor's address.

import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto'
import net from 'node:net'
import { keyMatches } from './guard.js'

export const PROXY_HEADER = 'x-silentnight-proxy'
export const CLIENT_IP_HEADER = 'x-silentnight-client-ip'
export const MIN_PROXY_SECRET = 32
export const TICKET_TTL_MS = 60_000
export const MAX_TICKET_CHARS = 512

/**
 * RELAY_HOST as written. Unset or empty: 127.0.0.1. It has to be an IP address: a name such as
 * "localhost" can resolve to either family, and the page would then look for the relay in the wrong one.
 * Answers { host, loopback } or { error }.
 */
export function readHost(raw) {
  const s = String(raw ?? '').trim()
  if (!s) return { host: '127.0.0.1', loopback: true }
  if (!net.isIP(s)) return { error: 'it is not an IP address (write 127.0.0.1 for this machine only, or 0.0.0.0 inside a container)' }
  return { host: s, loopback: isLoopbackAddr(s) }
}

// The 8 groups of an IPv6 address as numbers, or null. A zone (%eth0) is dropped; a dotted tail is read.
function groups6(ip) {
  let s = String(ip).split('%')[0].toLowerCase()
  const dotted = s.match(/^(.*:)(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/)
  if (dotted) s = `${dotted[1]}${((Number(dotted[2]) << 8) | Number(dotted[3])).toString(16)}:${((Number(dotted[4]) << 8) | Number(dotted[5])).toString(16)}`
  const halves = s.split('::')
  if (halves.length > 2) return null
  const head = halves[0] ? halves[0].split(':') : []
  const tail = halves.length === 2 ? (halves[1] ? halves[1].split(':') : []) : null
  const all = tail === null ? head : [...head, ...Array(Math.max(0, 8 - head.length - tail.length)).fill('0'), ...tail]
  if (all.length !== 8 || all.some((g) => !/^[0-9a-f]{1,4}$/.test(g))) return null
  return all.map((g) => parseInt(g, 16))
}
// An IPv4 address written inside an IPv6 one (::ffff:203.0.113.5), as IPv4; else null.
function mapped4(g) {
  if (!g || g[0] || g[1] || g[2] || g[3] || g[4] || g[5] !== 0xffff) return null
  return `${g[6] >> 8}.${g[6] & 255}.${g[7] >> 8}.${g[7] & 255}`
}

/** Is this address this machine (127.0.0.0/8, ::1, or either written the other family's way)? */
export function isLoopbackAddr(addr) {
  const s = String(addr ?? '').trim()
  const kind = net.isIP(s)
  if (kind === 4) return s.startsWith('127.')
  if (kind !== 6) return false
  const g = groups6(s)
  if (!g) return false
  const v4 = mapped4(g)
  if (v4) return v4.startsWith('127.')
  return g.slice(0, 7).every((x) => x === 0) && g[7] === 1
}

/**
 * What a visitor is counted by. An IPv4 address counts as itself. An IPv6 address counts as its /64: one
 * line or one phone is handed a whole /64, so counting single addresses would let one visitor pass for as
 * many visitors as it likes. Anything that is not an address is one visitor called "unknown".
 */
export function visitorKey(addr) {
  const s = String(addr ?? '').trim()
  const kind = net.isIP(s)
  if (kind === 4) return s
  if (kind !== 6) return 'unknown'
  const g = groups6(s)
  if (!g) return 'unknown'
  return mapped4(g) ?? `${g.slice(0, 4).map((x) => x.toString(16)).join(':')}::/64`
}

/**
 * Tickets. One is base64url(payload) + '.' + base64url(HMAC-SHA256 of that first part). The payload holds
 * when it expires, a random number used once, and who it was made for (the visitor's key, used only for
 * counting sockets: a visitor may reach the site over IPv6 and the relay over IPv4, so the socket's own
 * address is not compared with it).
 *
 *   issue(visitor)  { ticket, ttlMs }
 *   take(ticket)    { ok: true, visitor } once, inside ttlMs. Else { ok: false, why }:
 *                   'shape' | 'signature' | 'expired' | 'used'
 *
 * The key is 32 random bytes made when the relay starts, so a restart ends every ticket. Tickets that were
 * issued and not yet taken are remembered, at most `max` of them: past that the oldest is forgotten, and
 * taking it later answers 'used'. Taking is what makes a ticket single-use, so it is taken as soon as it
 * verifies, whatever happens to the handshake after that.
 */
export function makeTickets({ ttlMs = TICKET_TTL_MS, max = 4096, now = Date.now, key = randomBytes(32) } = {}) {
  const out = new Map() // nonce -> expiry, oldest first (every ticket lives equally long)
  const sign = (body) => createHmac('sha256', key).update(body).digest('base64url')
  const no = (why) => ({ ok: false, why })
  function issue(visitor) {
    const t = now()
    for (const [n, e] of out) {
      if (e > t) break
      out.delete(n)
    }
    while (out.size >= max) out.delete(out.keys().next().value)
    const n = randomBytes(16).toString('base64url')
    const e = t + ttlMs
    const body = Buffer.from(JSON.stringify({ e, n, a: String(visitor) })).toString('base64url')
    out.set(n, e)
    return { ticket: `${body}.${sign(body)}`, ttlMs }
  }
  function take(ticket) {
    if (typeof ticket !== 'string' || ticket.length > MAX_TICKET_CHARS) return no('shape')
    const m = ticket.match(/^([A-Za-z0-9_-]{8,})\.([A-Za-z0-9_-]{43})$/)
    if (!m) return no('shape')
    const want = Buffer.from(sign(m[1]))
    const got = Buffer.from(m[2])
    if (want.length !== got.length || !timingSafeEqual(want, got)) return no('signature')
    let p = null
    try {
      p = JSON.parse(Buffer.from(m[1], 'base64url').toString('utf8'))
    } catch {
      /* signed by us, so this does not happen; refused all the same */
    }
    if (!p || typeof p.e !== 'number' || typeof p.n !== 'string' || typeof p.a !== 'string') return no('shape')
    if (!(p.e > now())) {
      out.delete(p.n)
      return no('expired')
    }
    if (!out.delete(p.n)) return no('used')
    return { ok: true, visitor: p.a }
  }
  return { issue, take, size: () => out.size }
}

/**
 * At most `perWindow` hits per key in a window of windowMs that starts with the key's first hit (a fixed
 * window, not a sliding one). hit(key) answers { ok: true } or { ok: false, retryMs }.
 *
 * Memory is bounded: at most `max` keys are remembered. When a new key arrives and the table is full, the
 * windows that have ended go first, then the oldest window that has not. A key pushed out that way starts
 * a fresh window, which needs `max` other visitors inside one window to bring about.
 */
export function makeWindowLimiter({ perWindow, windowMs = 60_000, max = 10_000, now = Date.now }) {
  const seen = new Map() // key -> { start, n }, oldest window first
  function hit(key) {
    const t = now()
    let w = seen.get(key)
    if (w && t - w.start >= windowMs) {
      seen.delete(key)
      w = null
    }
    if (!w) {
      for (const [k, v] of seen) {
        if (t - v.start < windowMs) break
        seen.delete(k)
      }
      while (seen.size >= max) seen.delete(seen.keys().next().value)
      w = { start: t, n: 0 }
      seen.set(key, w)
    }
    if (w.n >= perWindow) return { ok: false, retryMs: Math.max(1, w.start + windowMs - t) }
    w.n++
    return { ok: true }
  }
  return { hit, size: () => seen.size }
}

/**
 * Refusals, counted. A deployed relay is reachable by anyone, so a line per refusal would be a log that
 * anyone can fill, and a line that names who was refused would be a record of visitors. add(what) counts;
 * flush() prints one line with the totals since the last one, if there were any. `what` is one of the
 * relay's own fixed phrases, never text from a request.
 */
export function makeTally({ log, now = Date.now }) {
  const n = new Map()
  let since = now()
  return {
    add(what) {
      n.set(what, (n.get(what) || 0) + 1)
    },
    flush() {
      const t = now()
      if (n.size) log(`refused in the last ${Math.max(1, Math.round((t - since) / 1000))} s: ${[...n].map(([what, k]) => `${what}: ${k}`).join('; ')}`)
      n.clear()
      since = t
    },
    counts: () => Object.fromEntries(n),
  }
}

/** The sockets with more than `max` bytes waiting to be sent: their far end has stopped reading. */
/**
 * Where debug commands are accepted. They force events in a room (liquidate, bigBuy, setRisk and the
 * rest), for tests and recordings. On this machine the simulator's room takes them and the live room
 * takes them with DEBUG=1. A deployed relay shares each room among every visitor, so there neither room
 * takes them unless DEBUG=1 says so.
 */
export const debugOn = ({ asked, mode, deployed }) => Boolean(asked) || (mode === 'sim' && !deployed)

export const overBuffered = (clients, max) => [...clients].filter((c) => Number(c.bufferedAmount) > max)

/**
 * The relay's two HTTP routes. Everything else is 404; a method other than GET on either is 405. No request
 * body is ever read, and every answer closes its connection.
 *
 *   GET /api/health   200 { ok: true, ... } while the relay serves, 503 { ok: false, ... } while it stops.
 *                     Not deployed: answered to anyone who can reach the port (loopback). Deployed: to a
 *                     request from this machine (a container's health check), or to one with the proxy
 *                     header, and then at most `healthAsks` times a minute per visitor (429); 403 otherwise.
 *   GET /api/session  Deployed only (404 otherwise). Needs the proxy header (403). Answers
 *                     { ticket, ttlMs }, or 429 with retry-after when the visitor has had its sessions
 *                     for this minute.
 *
 * The visitor is the address in the proxy's own header when the proxy header is valid and the value is an
 * IP address; otherwise it is the socket's address. No other header is ever believed (no X-Forwarded-For).
 *
 *   secret    the proxy secret, '' when the relay is not deployed
 *   tickets   makeTickets(); sessions, healthAsks  makeWindowLimiter(); tally  makeTally()
 *   health()  the body of /api/health; ok false means 503
 */
export function makeApi({ secret = '', tickets, sessions, healthAsks = null, tally, health }) {
  const deployed = Boolean(secret)
  return function api(req, res) {
    const answer = (status, body, extra = {}) => {
      const data = JSON.stringify(body)
      res.writeHead(status, {
        'content-type': 'application/json; charset=utf-8',
        'content-length': Buffer.byteLength(data),
        'cache-control': 'no-store',
        'x-content-type-options': 'nosniff',
        connection: 'close',
        ...extra,
      })
      res.end(data)
    }
    let route = ''
    try {
      route = new URL(req.url || '/', 'http://relay').pathname
    } catch {
      /* not a path: 404 below */
    }
    if (route !== '/api/health' && !(deployed && route === '/api/session')) {
      tally.add('requests for a path that does not exist')
      return answer(404, { error: 'not_found' })
    }
    if (req.method !== 'GET') {
      tally.add('requests with a method other than GET')
      return answer(405, { error: 'method_not_allowed' }, { allow: 'GET' })
    }
    const viaProxy = deployed && keyMatches(req.headers[PROXY_HEADER], secret)
    // who is asking: the proxy's own header when the proxy header is valid, else the socket. Nothing else.
    const named = req.headers[CLIENT_IP_HEADER]
    const visitor = visitorKey(viaProxy && typeof named === 'string' && net.isIP(named.trim()) ? named.trim() : req.socket?.remoteAddress)
    const tooMany = (turn) => answer(429, { error: 'too_many_requests', retryMs: turn.retryMs }, { 'retry-after': String(Math.ceil(turn.retryMs / 1000)) })
    if (route === '/api/health') {
      if (deployed && !viaProxy && !isLoopbackAddr(req.socket?.remoteAddress)) {
        tally.add('health requests without the proxy header')
        return answer(403, { error: 'forbidden' })
      }
      if (viaProxy && healthAsks) {
        const turn = healthAsks.hit(visitor)
        if (!turn.ok) return tally.add('health requests over the limit for one visitor'), tooMany(turn)
      }
      const h = health()
      return answer(h.ok ? 200 : 503, h)
    }
    if (!viaProxy) {
      tally.add('session requests without the proxy header')
      return answer(403, { error: 'forbidden' })
    }
    const turn = sessions.hit(visitor)
    if (!turn.ok) return tally.add('session requests over the limit for one visitor'), tooMany(turn)
    answer(200, tickets.issue(visitor))
  }
}
