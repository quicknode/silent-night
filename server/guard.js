// Silent Night: who may use the relay, and how it reads a yes or a no.
//
// Small pure functions with no network and no process state of their own, so
// check.js can run every one of them:
//
//   flagValue    1 / true / yes / on, 0 / false / no / off, or neither
//   readSwitch   one switch from the environment, with its default
//   readOrigins  the ALLOWED_ORIGINS list, in the form a browser writes an Origin
//   makeAccess   which handshake is let in, and how far
//   makeRefusalLog  the log line for a page whose Origin was refused
//   seatFree     half the sockets are held back for pages
//   makeScrub    takes the credentials out of a line before it is printed
//   crashLine    the one line printed for an error that nothing caught
//
// An Origin header is not authentication. It keeps other web pages out,
// because a browser writes it and a page cannot change it. A program that is
// not a browser can send any Origin it likes, or none. That is why the relay
// listens on 127.0.0.1 only, and why it must not be put behind a proxy or a
// tunnel as it stands (see the README).

import { createHash, timingSafeEqual } from 'node:crypto'

export const YES = ['1', 'true', 'yes', 'on']
export const NO = ['0', 'false', 'no', 'off']

/** true for a yes, false for a no (unset and empty are a no), null for a value that is neither. Any case. */
export function flagValue(v) {
  const s = String(v ?? '').trim().toLowerCase()
  if (!s) return false
  return YES.includes(s) ? true : NO.includes(s) ? false : null
}

/** One switch as written in the environment: unset or empty, it keeps its default; a yes or a no in any
 *  case; null for a value that is neither. The relay stops on a null: it never guesses what was meant. */
export function readSwitch(raw, dflt = false) {
  if (raw === undefined || raw === null || String(raw).trim() === '') return dflt
  return flagValue(raw)
}

// An entry is compared the way a browser writes an Origin header: scheme and
// host in lower case, no trailing slash, no default port. Entries are brought
// to that form here; one that could never match any browser (no scheme, a
// path, a wildcard, a scheme that is not http or https) is left out and named
// in a warning when the relay starts. There is no "any origin" entry: every
// origin that may connect is written out.
export function readOrigins(raw) {
  const list = []
  const bad = []
  for (const entry of String(raw || '').split(',').map((s) => s.trim()).filter(Boolean)) {
    let u = null
    try {
      u = new URL(entry)
    } catch {
      /* not a URL */
    }
    const why = entry.includes('*')
      ? 'a wildcard is not supported: write out each origin that may connect'
      : !u
        ? 'it is not a URL: write the scheme too, for example https://village.example'
        : u.protocol !== 'http:' && u.protocol !== 'https:'
          ? 'only http and https pages have an origin a relay can match'
          : u.pathname !== '/' || u.search || u.hash
            ? 'an origin has no path: write only scheme, host and port'
            : u.username || u.password
              ? 'an origin carries no user name'
              : null
    if (why) bad.push({ entry: entry.slice(0, 80), why })
    else if (!list.includes(u.origin)) list.push(u.origin)
  }
  return { list, bad }
}

/** The pages that may connect when ALLOWED_ORIGINS is unset: this machine, on the web port only. */
export const defaultOrigins = (ports) => ports.flatMap((p) => [`http://127.0.0.1:${p}`, `http://localhost:${p}`])

const digest = (s) => createHash('sha256').update(String(s)).digest()
/** Is this the relay's key? Compared in constant time; an empty or missing value never matches. */
export const keyMatches = (presented, key) => typeof presented === 'string' && presented.length > 0 && typeof key === 'string' && key.length > 0 && timingSafeEqual(digest(presented), digest(key))

/**
 * Who gets in.
 *
 *   allowedRaw  ALLOWED_ORIGINS as written. Set (even to nothing usable), it replaces the default list.
 *   webPorts    the ports the default list is made of
 *   key         RELAY_KEY, or '' for none
 *
 * access(headers, presentedKey) answers
 *   'full'  a page whose Origin is on the list, or a client with no Origin that presented the key
 *   'sim'   a client with no Origin header (a script, not a browser): the simulator only
 *   null    refused: an Origin that is not on the list, whatever else the handshake carries
 *
 * Both spellings of the header are read (Sec-WebSocket-Origin is what a version 8 handshake carries), and
 * every one that is present has to be on the list. Two Origin headers reach here joined by a comma, which
 * is on no list.
 */
export function makeAccess({ allowedRaw = '', webPorts = [], key = '' } = {}) {
  const parsed = readOrigins(allowedRaw)
  const set = Boolean(String(allowedRaw || '').trim())
  // a list whose every entry was unusable allows no page at all: it never falls back to "this machine"
  const list = set ? parsed.list : defaultOrigins(webPorts)
  function access(headers = {}, presented) {
    const seen = [headers.origin, headers['sec-websocket-origin']].filter((o) => o !== undefined)
    if (!seen.length) return key && keyMatches(presented, key) ? 'full' : 'sim'
    return seen.every((o) => list.includes(o)) ? 'full' : null
  }
  return { access, list, bad: parsed.bad, set }
}

/** Does this handshake carry no Origin at all (a program, not a browser)? */
export const hasNoOrigin = (headers = {}) => headers.origin === undefined && headers['sec-websocket-origin'] === undefined

/**
 * The log line for a page that was refused because of its Origin. Such a page shows only "Relay
 * unreachable": a browser does not tell a page why a handshake failed. So the relay says it, here.
 *
 * At most one line a minute per origin. Only the Origin is printed, never the request's query string
 * (which may carry a key). An Origin is text from outside: it is cut to 120 printable characters. At
 * most `max` origins are followed at a time; beyond that the rest share one line a minute, so a program
 * that invents origins cannot flood the log.
 *
 * refused(headers) returns true when it logged a line.
 */
export function makeRefusalLog({ log, hint = '', now = Date.now, everyMs = 60_000, max = 64 }) {
  const last = new Map()
  let lastOther = -Infinity
  const clean = (o) => {
    const s = String(o).replace(/[^\x20-\x7e]/g, '?')
    return s.length > 120 ? s.slice(0, 120) + '...' : s
  }
  return function refused(headers = {}) {
    const t = now()
    for (const [k, at] of last) if (t - at >= everyMs) last.delete(k)
    const origin = clean([headers.origin, headers['sec-websocket-origin']].filter((o) => o !== undefined).join(', '))
    if (last.has(origin)) return false
    if (last.size >= max) {
      if (t - lastOther < everyMs) return false
      lastOther = t
      log(`refused pages from more origins than are named one by one here: none of them is on the list of pages that may connect. ${hint}`)
      return true
    }
    last.set(origin, t)
    log(`refused a page from ${JSON.stringify(origin)}: that Origin is not on the list of pages that may connect. ${hint}`)
    return true
  }
}

/**
 * May this handshake have a socket? There are `max` of them, and half are held back for pages with an
 * allowed Origin: programs that send no Origin (scripts, with the key or without) share the other half,
 * so they cannot fill the relay and lock the page out.
 */
export const seatFree = ({ total, noOrigin, max }, isNoOrigin) => total < max && (!isNoOrigin || noOrigin < Math.max(1, Math.floor(max / 2)))

/** scrub(text): the text with every secret of 6 characters or more replaced. The longest goes first. */
export function makeScrub(secrets) {
  const list = [...new Set(secrets.map((s) => String(s || '')).filter((s) => s.length >= 6))].sort((a, b) => b.length - a.length)
  return (s) => list.reduce((acc, sec) => acc.split(sec).join('<redacted>'), String(s))
}

/** What is printed when an error reaches the top of the process: scrubbed first, like every other line. */
/**
 * Wrap a handler for something a client caused: a request, a handshake, a connection, a message, a
 * disconnect. An error the handler throws ends there. fail(error, ...args) is told and the relay runs
 * on. Without this, one message the code did not expect reaches the uncaught-exception handler, which
 * stops the relay for everybody. An error fail itself throws is dropped.
 */
export const contained =
  (fn, fail) =>
  (...args) => {
    try {
      return fn(...args)
    } catch (e) {
      try {
        fail?.(e, ...args)
      } catch {
        /* nothing more can be done for this client */
      }
      return undefined
    }
  }

export const crashLine = (scrub, what, e) => `[relay] ${what}: ${scrub(e?.stack || e)}`
