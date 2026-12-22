/* ==========================================================================
   Silent Night: relay connection
   --------------------------------------------------------------------------
   One WebSocket to the local relay (see PROTOCOL.md). The browser never talks
   to Quicknode and never sees a credential: the relay does that. Every message
   goes through validate() (protocol.js) before the page sees it.

   A relay with a client attached spends credits, so the page lets go of it
   whenever nobody is looking:

   - a tab that loads in the background does not connect at all; it connects
     the first time it becomes visible
   - when the tab has been hidden for 10 minutes the socket is closed, so the
     relay can go idle; it reconnects when the tab is visible again. Not
     sooner: waking the relay costs about as much as eight minutes of streaming
     (a states refresh and the TP/SL snapshot), so a shorter wait would cost
     more than it saves
   - rest(): the page calls it after AWAKE_MIN minutes without any input
     (main.js). Any input wakes it. A page that is loaded again after that time
     is up (opt.rest) starts resting and does not connect until somebody is there.
   - a page that is left (a navigation, a closed tab, the browser's back and
     forward cache) or frozen by the browser closes the socket at once, and
     opens it again only when it is shown again
   - while it is connected and awake by these rules it sends {cmd: "ping"}
     every 20 s. The relay closes a connection it has heard nothing from for
     75 s, so a page whose scripts no longer run cannot hold the village open,
     whatever the reason.

   It reconnects with a backoff, and the page rebuilds from the next `village`.

   A deployed page (built with VITE_RELAY_TICKET=1 and VITE_RELAY_URL) talks to a
   relay on another host, which lets no WebSocket in without a ticket. Before
   every connection, the first and each one after, the page asks its own site
   for one (GET /api/session, which the site's proxy passes to the relay) and
   opens the socket with it. A ticket lives 60 s and opens one socket. If the
   site says no (429, 503), answers with something that is not a ticket, or
   does not answer, that is a failed attempt like any other: the same backoff,
   never a faster one.
   ========================================================================== */
import { validate } from './protocol.js';

const HIDDEN_CLOSE_MS = 600_000;
const PING_MS = 20_000;
/* Ticket mode is decided when the page is built (VITE_RELAY_TICKET, read and checked in vite.config.js,
   which hands it over as this constant), never by the address bar. */
const TICKET_MODE = typeof __SN_TICKET__ !== 'undefined' && __SN_TICKET__ === true;
const SESSION_URL = '/api/session';
const TICKET_WAIT_MS = 8000;             // how long the site may take to answer before the attempt counts as failed
const RETRY_AFTER_MAX_MS = 60_000;       // a 429 may ask for a longer wait than the backoff, up to this
const TICKET_RE = /^[\w-]{8,400}\.[\w-]{16,100}$/;   // what a ticket looks like; the relay decides what it is worth

/* Is the page inside somebody else's frame? A framed copy has the app's own origin, which the relay
   accepts, so any website could start the village (and spend credits) just by embedding it. A framed
   page therefore never connects and never reads ?relay= or ?light= (main.js shows a note instead).
   Reading window.top can throw in a sandboxed or cross-origin frame: that counts as framed. */
export function isFramed() {
  try { return window.top !== window.self; } catch (e) { return true; }
}
// Not [::1]: a Content Security Policy cannot name an IPv6 literal, so the page could never connect to it
// (vite.config.js), and the relay listens on 127.0.0.1 only.
const LOOPBACK = ['127.0.0.1', 'localhost'];

/** ws://<loopback host>[:port][/path], normalised, or null. Nothing else may come from the address bar. */
export function loopbackWs(s) {
  let u;
  try { u = new URL(String(s)); } catch (e) { return null; }
  if (u.protocol !== 'ws:' || !LOOPBACK.includes(u.hostname) || u.username || u.password || u.search || u.hash) return null;
  if (!/^[\w\-./]*$/.test(u.pathname)) return null;
  return `ws://${u.host}${u.pathname === '/' ? '' : u.pathname}`;
}

/* Where the relay is.
   1. ?relay=ws://127.0.0.1:8791 picks another relay on this machine. Only a
      loopback host over ws: is accepted: a link must not be able to point the
      page at somebody else's server.
   2. VITE_RELAY_URL, set when the page is built, is how a deployed front end
      names a relay on another host (the build adds it to the page's CSP).
   3. Otherwise ws://127.0.0.1:8790, the relay's default on this machine. */
export function relayUrl() {
  const q = isFramed() ? null : new URLSearchParams(location.search).get('relay');
  // A deployed page has one relay, the one it was built for, and its Content Security Policy names no
  // other: ?relay= is not read at all.
  if (q && TICKET_MODE) console.warn('Silent Night: ?relay= ignored. This page was built for one relay.');
  else if (q) {
    const local = loopbackWs(q);
    if (local) return local;
    console.warn('Silent Night: ?relay= ignored. It only accepts a relay on this machine over ws:, as ws://127.0.0.1:<port> or ws://localhost:<port>. Set VITE_RELAY_URL when building to use another host.');
  }
  const env = import.meta.env.VITE_RELAY_URL;
  if (env && /^wss?:\/\/[^\s]+$/.test(env)) return env;
  // The relay listens on IPv4 loopback only, whichever name the page was served under, and that is
  // all the page's Content Security Policy lets it reach without VITE_RELAY_URL.
  return 'ws://127.0.0.1:8790';
}

/* Ticket mode: ask the page's own site for a ticket, then connect with it. Anything but a ticket (a 429,
   a 503, a body that is not one, no answer in TICKET_WAIT_MS, no network) is a failed attempt and takes
   the same backoff as a relay that cannot be reached; a 429 that names a longer wait gets it.
   A page built without the flag does not contain this function. */
const askForTicket = !TICKET_MODE ? null : function (net) {
  const ask = net.asking = { stop: new AbortController() };
  const timer = setTimeout(() => ask.stop.abort(), TICKET_WAIT_MS);
  // The one way out of an attempt: with a ticket, or without (minWait: a wait the site asked for).
  const done = (ticket, minWait) => {
    clearTimeout(timer);
    if (net.asking !== ask) return;            // closed or paused meanwhile, or done already: a ticket that came is not used
    net.asking = null;
    if (ticket) { if (net.want && !net.ws) net.connect(ticket); return; }
    net.stats.ticketFails++;
    if (net.want) net.retry(minWait);
  };
  net.stats.tickets++;
  fetch(SESSION_URL, { cache: 'no-store', credentials: 'omit', signal: ask.stop.signal }).then((r) => {
    if (!r.ok) {
      const after = r.status === 429 ? Number(r.headers.get('retry-after')) : 0;
      return done(null, after > 0 ? Math.min(RETRY_AFTER_MAX_MS, after * 1000) : 0);
    }
    return r.json().then((j) => done(j && typeof j.ticket === 'string' && TICKET_RE.test(j.ticket) ? j.ticket : null, 0));
  }).catch(() => done(null, 0));
};

export class Net {
  /** on: { message(m), state(name, detail) }. States: waiting, connecting, open, retry, paused, resting.
   *  In ticket mode "connecting" covers asking the site for a ticket as well as opening the socket.
   *  opt.rest: start in the resting state, without connecting (the tab is past its rest already).
   *  opt.awake(): asked before each ping. The page applies its own rules there (it may rest); false means no ping.
   *  opt.query(): asked each time the socket opens: { name: value } to add to the relay's address, or null.
   *  The page names the room it wants this way (?mode=sim), so the relay need not start the other one first. */
  constructor(url, on, opt) {
    this.url = url;
    this.on = on;
    this.opt = opt || {};
    this.ws = null;
    this.asking = null;          // ticket mode: the request for a ticket that is under way, or null
    this.tries = 0;
    this.want = false;
    this.paused = null;          // why the socket is deliberately closed: 'hidden', 'rest', or null
    this.hiddenTimer = null;
    this.retryTimer = null;
    this.hiddenAt = document.hidden ? Date.now() : 0;   // since when the tab has been hidden, by the wall clock
    this.lastPing = 0;
    this.stats = { opened: 0, messages: 0, dropped: 0, bytes: 0, closedHidden: 0, rested: 0, pings: 0, pongs: 0, closedAway: 0, tickets: 0, ticketFails: 0 };
    document.addEventListener('visibilitychange', () => this.visibility());
    // Left or frozen: let go now. Shown or running again: the usual rules decide (back()).
    window.addEventListener('pagehide', () => this.away());
    document.addEventListener('freeze', () => this.away());
    window.addEventListener('pageshow', () => this.back());
    document.addEventListener('resume', () => this.back());
    // The ping is due every PING_MS. It is looked at on a timer and on every message from the relay, because
    // a browser may hold the timers of a hidden tab back for a minute at a time.
    setInterval(() => this.beat(), 5000);
    if (document.hidden) {
      // Loaded in a background tab (a link opened with Cmd-click, a restored session):
      // nobody is watching, so the relay is left asleep until the tab is first shown.
      this.paused = 'hidden';
      this.on.state('waiting');
    } else if (opt && opt.rest) {
      // Loaded again (a reload, a second navigation of the same tab) after its time without input was up:
      // it comes back resting, and the first input connects it.
      this.paused = 'rest';
      this.on.state('resting');
    } else {
      this.want = true;
      this.open();
    }
  }

  open() {
    clearTimeout(this.retryTimer);
    if (isFramed()) return;                    // never from inside a frame, whoever asks
    if (!this.want || this.ws || this.asking) return;
    this.on.state('connecting', this.tries);
    if (askForTicket) askForTicket(this); else this.connect(null);
  }

  connect(ticket) {
    let ws, url = this.url;
    try {
      const q = this.opt.query && this.opt.query();
      const u = new URL(url);
      if (q) for (const k of Object.keys(q)) u.searchParams.set(k, q[k]);
      if (ticket) u.searchParams.set('ticket', ticket);
      if (q || ticket) url = u.toString();
    } catch (e) { url = this.url; }
    try { ws = new WebSocket(url); } catch (e) { return this.retry(); }
    this.ws = ws;
    ws.onopen = () => { this.tries = 0; this.stats.opened++; this.lastPing = performance.now(); this.on.state('open'); };
    ws.onmessage = (ev) => {
      this.stats.messages++;
      if (typeof ev.data !== 'string') return;
      this.stats.bytes += ev.data.length;
      let raw;
      try { raw = JSON.parse(ev.data); } catch (e) { return; }
      const m = validate(raw);
      if (!m) this.stats.dropped++;
      else if (m.t === 'pong') this.stats.pongs++;      // the answer to a ping: nothing for the page to do
      else this.on.message(m);
      this.beat();
    };
    ws.onclose = () => {
      if (this.ws !== ws) return;
      this.ws = null;
      if (this.want) this.retry();
    };
    ws.onerror = () => { /* onclose follows */ };
  }

  /** minWait: a wait the site asked for (a 429's retry-after). It can lengthen the backoff, never shorten it. */
  retry(minWait) {
    this.tries++;
    const wait = Math.max(minWait || 0, Math.min(8000, 800 * Math.pow(1.6, Math.min(this.tries, 6))));
    this.on.state('retry', this.tries);
    clearTimeout(this.retryTimer);
    this.retryTimer = setTimeout(() => this.open(), wait);
  }

  close(why) {
    this.want = false;
    clearTimeout(this.retryTimer);
    if (this.asking) { const a = this.asking; this.asking = null; try { a.stop.abort(); } catch (e) { /* done already */ } }
    const ws = this.ws;
    this.ws = null;
    if (ws) { ws.onclose = null; try { ws.close(1000, why || ''); } catch (e) { /* already gone */ } }
  }

  /** Let go of the relay on purpose. why: 'hidden' (the tab) or 'rest' (no input for a long time). */
  pause(why) {
    this.paused = why;
    this.close(why);
    this.on.state(why === 'rest' ? 'resting' : 'paused');
  }
  /** Connect again after a pause. */
  resume() {
    if (!this.paused) return;
    this.paused = null;
    this.want = true;
    this.tries = 0;
    this.open();
  }
  rest() {
    if (this.paused) return;
    this.stats.rested++;
    this.pause('rest');
  }

  /** The sign of life the relay waits for: {cmd: "ping"} every PING_MS, and only from a page that is awake
   *  by its own rules. A tab hidden past its limit lets go here if the timer that should have done it was
   *  held back; opt.awake() lets the page rest first if its time without input is up. */
  beat() {
    if (!this.ws || this.ws.readyState !== 1) return;
    const t = performance.now();
    if (t - this.lastPing < PING_MS) return;
    if (document.hidden && this.hiddenAt && Date.now() - this.hiddenAt >= (this.hiddenCloseMs || HIDDEN_CLOSE_MS)) {
      clearTimeout(this.hiddenTimer);
      this.stats.closedHidden++;
      return this.pause('hidden');
    }
    if (this.opt.awake && this.opt.awake() === false) return;
    if (!this.ws || this.ws.readyState !== 1) return;        // it went to rest just now
    this.lastPing = t;
    this.stats.pings++;
    this.ws.send('{"cmd":"ping"}');
  }

  /** The page is being left (pagehide: a navigation, a closed tab, the back and forward cache) or frozen by
   *  the browser: it lets go at once, as if its time in a hidden tab were up. */
  away() {
    clearTimeout(this.hiddenTimer);
    if (this.paused) return;                                 // resting, or already let go
    this.stats.closedAway++;
    this.pause('hidden');
  }
  /** Shown again (pageshow) or running again (resume). A visible tab reconnects; a hidden one waits until it
   *  is shown, like a tab that loaded in the background; a resting one waits for input. */
  back() {
    if (this.paused === 'hidden' && !document.hidden) this.resume();
  }

  visibility() {
    clearTimeout(this.hiddenTimer);
    this.hiddenAt = document.hidden ? Date.now() : 0;
    if (document.hidden) {
      if (this.paused) return;                               // already let go
      this.hiddenTimer = setTimeout(() => {
        if (!document.hidden || this.paused) return;
        this.stats.closedHidden++;
        this.pause('hidden');
      }, this.hiddenCloseMs || HIDDEN_CLOSE_MS);
    } else if (this.paused === 'hidden') this.resume();        // a resting page waits for input, not for the tab
  }

  send(cmd) {
    if (!this.ws || this.ws.readyState !== 1) return false;
    this.ws.send(JSON.stringify(cmd));
    return true;
  }
}
