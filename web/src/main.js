/* ==========================================================================
   Silent Night: boot
   --------------------------------------------------------------------------
   Wires the relay protocol to the stage and the HUD, runs the frame loop, and
   owns pointer, search and resize. Nothing here is posed: every house state
   comes from a relay message.

   URL flags
     ?light=0x...   "find a light" on load (deep link). A wallet that is already on the page is found at once.
                    One that the relay would have to look up is looked up by itself in the simulator only: on
                    mainnet that costs credits, so the field is filled and waits for Enter.
     ?relay=ws://   another relay on this machine (loopback hosts only; default ws://127.0.0.1:8790)
     ?motion=less   behave as if prefers-reduced-motion were set
     ?awake=1       never rest: keep the relay connected with no input (recordings, kiosks)

   The page lets go of the relay when nobody is there (see net.js): a tab that
   loads hidden does not connect, a tab hidden for 10 minutes disconnects, and
   after AWAKE_MIN minutes without pointer, key or touch input the page rests.
   ========================================================================== */
import './hud.css';
import { SN } from './sn.js';
import { Stage, PUFF_MIN_USD, PUFF_GAP_S, PARCEL_BANK_USD, PARCEL_GAP_S, GUST_MIN_USD, STAR_MIN_USD } from './stage.js';
import './draw.js';
import { Hud } from './hud.js';
import { Net, relayUrl, isFramed } from './net.js';
import { Sound } from './sound.js';
import { mountInfo } from './info.js';
import { chooseRoom, modeWords, fallbackToast } from './roomswitch.js';
import { moneyFigures } from './numbers.js';
import { santaLine } from './santa.js';

const { STAGE, fmtUsd, shortAddr } = SN;
const q = new URLSearchParams(location.search);
const FONTS = ['600 20px "Fraunces"', 'italic 500 20px "Fraunces"', 'italic 600 20px "Fraunces"', '500 12px "Jost"', '600 12px "Jost"', '400 12px "Jost"', '400 12px "DM Mono"'];
// Backing store. A desktop is capped at 1.5 px per CSS px and 2880 px wide. A phone is held closer to the
// eye, so it may go to 2.5, as long as the canvas stays at or under 2.4 million pixels; past that the
// ratio is lowered until it fits.
const MAX_DPR = 1.5, MAX_DPR_PHONE = 2.5, MAX_PHONE_PX = 2_400_000, MAX_BACKING_W = 2880;
const WATCH_WHY = {
  bad_address: 'That is not a wallet address', not_ready: 'The village is still being built', rate_limited: 'One lookup every 3 seconds',
  limit_reached: 'Lookup limit reached for this visit', hourly_limit: 'The village has looked up enough wallets this hour', no_position: 'That wallet has no open position', too_small: 'That position is too small to light',
  no_liquidation_price: 'That wallet cannot be liquidated at any price', watch_full: 'Too many visitors\u2019 wallets right now', lookup_failed: 'The lookup failed, try again',
};

const S = {
  hello: null, stats: null, sources: null, ready: false, net: 'connecting', goneDark: 0, alertUntil: 0,
  pinnedFar: null, pending: [], frames: [], cost: [], deepLinked: false, lastBoard: 0, lastCard: 0, lastAmbient: 0, lastWatch: 0,
  seed: '', swap: null, openUntil: 0, lastOpenTick: 0, lastTag: 0,
  // Whose village is on the stage: { session, mode } of the hello it arrived under, or null while the
  // stage is empty. Nothing from one relay session or room is ever shown under another's name.
  onStage: null,
  greeted: false,        // has this connection said hello yet? Nothing is taken from it before
  forcedNow: false,      // the message being handled was forced by a debug command (live relay with DEBUG=1)
  switching: null,       // { to, at }: a room switch that has been asked for and not answered yet
  switchAt: -1e9, askedRoom: false,
  shown: false, cleared: false, away: false, lastLightsOn: null,   // why the next village's lights come on (see showVillage)
};
let stage, hud, net, sound, canvas, ghost, info, size;
// What the info panel may talk about: each is switched on when that feature is in the build.
const FEATURES = { santa: true, switcher: true, aurora: true, strings: true, flakes: true, train: true, sledders: false, nameTag: false };
/* The legend pictures of the features that live in their own files: (ctx, w, h, env), drawn by the same code
   that draws the stage. */
const SAMPLES = {
  santa: (ctx, w, h) => stage.santa.drawSample(ctx, w, h),
  aurora: (ctx, w, h) => stage.aurora.drawSample(ctx, w, h),
  flake: (ctx, w, h) => stage.bigFlakes.drawSample(ctx, w, h),
  train: (ctx, w, h) => stage.train.drawSample(ctx, w, h),
};

/* ------------------------------ layout ---------------------------------- */
/* G9: the safe-area insets, in CSS px. hud.css sets --sat, --sar, --sab and --sal from env(); a probe element
   resolves them (a custom property that holds env() is not resolved by getComputedStyle on its own). */
let insetProbe = null;
function insets() {
  if (!insetProbe) {
    insetProbe = document.createElement('div');
    insetProbe.className = 'inset-probe';
    insetProbe.setAttribute('aria-hidden', 'true');
    document.body.appendChild(insetProbe);
  }
  const cs = getComputedStyle(insetProbe), px = (v) => Math.max(0, parseFloat(v) || 0);
  return { t: px(cs.paddingTop), r: px(cs.paddingRight), b: px(cs.paddingBottom), l: px(cs.paddingLeft) };
}
/* The size the page really has: the visual viewport where there is one (a phone's browser bars), else the window. */
function viewSize() {
  const v = window.visualViewport;
  return v ? { vw: Math.round(v.width * (v.scale || 1)), vh: Math.round(v.height * (v.scale || 1)) } : { vw: window.innerWidth, vh: window.innerHeight };
}
const coarse = () => window.matchMedia('(pointer: coarse)').matches;
function fit() {
  const { vw, vh } = viewSize(), ins = insets();
  SN.setLayout(vw, vh, ins);
  // the phone's pixel budget: a phone held upright, and a phone on its side (a short layout under a coarse pointer, G9)
  const phone = STAGE.kind === 'phone' || (STAGE.short && coarse());
  const dpr = Math.min(window.devicePixelRatio || 1, phone ? MAX_DPR_PHONE : MAX_DPR);
  let k = STAGE.scale * dpr;                                    // backing-store px per stage unit
  if (STAGE.W * k > MAX_BACKING_W) k = MAX_BACKING_W / STAGE.W;
  if (phone) { const px = STAGE.W * k * STAGE.H * k; if (px > MAX_PHONE_PX) k *= Math.sqrt(MAX_PHONE_PX / px); }
  SN.setDPR(k);
  canvas.width = Math.round(STAGE.W * k);
  canvas.height = Math.round(STAGE.H * k);
  canvas.style.width = STAGE.W * STAGE.scale + 'px';
  canvas.style.height = STAGE.H * STAGE.scale + 'px';
  canvas.style.left = (STAGE.offsetX || 0) + 'px';
  return { vw, vh, ins };
}
function toStage(e) {
  const r = canvas.getBoundingClientRect();
  return [(e.clientX - r.left) / STAGE.scale, (e.clientY - r.top) / STAGE.scale - STAGE.YO];
}

/* A phone either way up: the portrait layout, or a short one (G1). */
const phoneLike = () => STAGE.kind === 'phone' || !!STAGE.short;
/* The HUD's layout, then the moon guard (G2): if the stat tags still come within 8 CSS px of the moon after the
   HUD has done what it can (compact tags, a smaller tagline), the moon is hung lower, by up to 60 units. */
function layoutHud() {
  hud.layout(size.vw, size.vh, size.ins);
  const d = hud.moonGuard();
  if (d > 0) {
    STAGE.MOON.y += d;
    stage.build();
    setShed(budget.shed);
    hud.layout(size.vw, size.vh, size.ins);
  }
}
/* The phone ticker's idle lines (G6), in order. The history sentence is the one the desktop shows under the tagline. */
function idleLines() {
  const out = ['Tap a house to see its wallet'];
  // (on the simulator the rotator says so every third turn, in the words of the desktop's simulated-market line)
  const sim = S.hello && S.hello.mode === 'sim' ? 'Simulated market: nothing here is real' : null;
  if (!S.hello || !S.ready) return { lines: out, sim };
  const s = S.stats || {}, isLive = S.hello.mode === 'live';
  if (isLive && typeof s.tradeRate === 'number' && s.tradeRate >= 1) { const n = Math.round(s.tradeRate); out.push(`${n.toLocaleString('en-US')} ${n === 1 ? 'trade' : 'trades'} a second across Hyperliquid`); }
  if (s.notional > 0) out.push(`${moneyFigures(s.notional)} in open positions on screen`);
  if (s.liq24hUsd > 0 && s.liq24hSource === 'sql+live') out.push(`${moneyFigures(s.liq24hUsd)} liquidated on Hyperliquid in 24 hours`);
  if (isLive && hud.historyText) out.push(hud.historyText);
  return { lines: out, sim };
}

/* ------------------------------ data in --------------------------------- */
const sideOf = (m) => (/Long/.test(m.dir || '') ? 'long' : /Short/.test(m.dir || '') ? 'short' : m.side === 'A' ? 'long' : 'short');
const labelOf = (addr, name) => name || shortAddr(addr);
/** One position as text: its own value beside its own coin. The wallet's total never stands next to one coin. */
const posText = (d) => { const r = d && d.risk; return r && r.notional > 0 ? `${fmtUsd(r.notional)} ${r.coin} ${r.side}` : d ? fmtUsd(d.notional) : ''; };

/* What belongs to a village: dropped while there is none on the stage and none on its way. */
const OF_VILLAGE = { risk: 1, house: 1, fill: 1, tape: 1, stop: 1, far: 1, liq: 1, stats: 1 };
/* Back to the empty stage. Called when a hello names another relay session or another room than the one
   whose village is showing: the houses, far lights, ticker, banners, board, card and figures all belonged
   to that village. The lights come on again when the new one arrives. */
function clearStage() {
  if (S.onStage) leaveVillage();
  if (S.santaUp) { S.santaUp = false; clearTimeout(S.santaT); sound.santaStop(); }   // he leaves with the village
  S.swap = null; S.ready = false; S.stats = null; S.sources = null; S.onStage = null;
  S.cleared = true;
  S.goneDark = 0; S.alertUntil = 0; S.seed = ''; S.pinnedFar = null; S.hoverFar = null; S.openUntil = 0;
  stage.pinned = null; stage.hovered = null;
  stage.clear();
  hud.clear();
  canvas.classList.remove('swap');
}
/* The village on stage is about to be taken away (another room, or the relay began a new session). Nothing
   pops, tolls or rings: a still of it is laid over the stage and fades out in 400 ms, linear, while the stage
   underneath already stands unlit, with its snow falling. Reduced motion: a cut. The next village's lights do
   not come on before 600 ms have passed (see `village`). */
const LEAVE_MS = 400, ARRIVE_MIN_MS = 600;
function leaveVillage() {
  S.leftAt = performance.now();
  if (stage.reduced || !ghost || document.hidden || canvas.classList.contains('resting')) return;
  try {
    ghost.width = canvas.width; ghost.height = canvas.height;
    ghost.style.width = canvas.style.width; ghost.style.height = canvas.style.height; ghost.style.left = canvas.style.left;
    ghost.getContext('2d').drawImage(canvas, 0, 0);
  } catch (e) { return; }
  ghost.classList.remove('is-out');
  ghost.classList.add('is-on');
  void ghost.offsetWidth;                          // the still is shown at full strength first, then let go
  ghost.classList.add('is-out');
  clearTimeout(S.ghostT);
  S.ghostT = setTimeout(() => { ghost.classList.remove('is-on', 'is-out'); ghost.width = ghost.height = 0; }, LEAVE_MS + 40);
}
function onMessage(m) {
  // hello is the first message of a connection and of a room. Whatever comes before it is not from a relay this page knows.
  if (m.t === 'hello') S.greeted = true;
  else if (!S.greeted) return;
  // The lights are about to come on (see `village`): what arrives in those 200 ms is about the new village, and waits for it.
  if (S.swap && m.t !== 'hello' && m.t !== 'village' && m.t !== 'status' && m.t !== 'ack') { S.swap.queue.push(m); return; }
  if (OF_VILLAGE[m.t] && !S.onStage) return;
  // A live relay with DEBUG=1 marks whatever a debug command forced: the ticker line it causes says "Test event".
  S.forcedNow = !!(m.synthetic || (m.t === 'house' && m.house.synthetic));
  switch (m.t) {
    case 'hello': {
      // The same relay session and room as the village on stage (a reconnect): it stays until the new one
      // arrives. Anything else (the relay was restarted, or this is the other room): the stage is cleared now.
      const same = S.onStage && m.session && S.onStage.session === m.session && S.onStage.mode === m.mode;
      // this is the room the visitor chose a moment ago: the page says "Joining" until its village is here
      const picked = !!((S.switching && S.switching.to === m.mode) || S.wantMode === m.mode);
      if (!same) clearStage();
      S.hello = m;
      S.ready = false;
      S.stats = null;
      stage.setTape(m.config.flakeUsd, m.config.tapeUsd);
      if (S.switching && S.switching.to === m.mode) S.switching = null;
      S.wantMode = null;
      S.joining = picked && !same;
      // the relay gave the room that was picked: it is the choice to come back to (a reload, a reconnect)
      if (picked) { S.askedRoom = true; local.set(ROOM_KEY, ROOM_OF[m.mode]); }
      rememberAwake();
      modeTag(true);
      history();
      hud.setYear(m.config.backstoryYear);
      if (m.phase !== 'ready') hud.status('Waking the village', '', 'finding wallets');
      arrived(m);
      roomShow();
      // while a room is being joined the ticker holds one line that says so
      if (S.joining) hud.tick('', modeWords({ room: m.mode, state: 'switching' }).text, '', '', '');
      break;
    }
    case 'status': {
      if (S.ready) break;
      // the relay could not reach Quicknode: it is retrying on its own, or it has given up until the page reloads
      const stuck = m.phase === 'retrying' || m.phase === 'unreachable';
      // the relay has stopped trying: the switch is let go, so the visitor can choose the other room
      if (m.phase === 'unreachable' && S.joining) { S.joining = false; modeTag(true); roomShow(); }
      const line = m.detail ? m.detail.charAt(0).toUpperCase() + m.detail.slice(1) : stuck ? 'Quicknode is not answering' : 'Waking the village';
      hud.status(line, stuck ? 'warn' : '', m.phase === 'unreachable' ? 'stopped trying' : m.phase);
      break;
    }
    case 'village':
      // The first scene. The placeholder houses fade out (200 ms), the real village is seated behind the
      // fade, and it comes back with its lights coming on. A newer village replaces one still waiting.
      // (a village belongs to the hello it came under: that is remembered with it)
      if (S.swap) { S.swap.village = m; S.swap.queue = []; S.swap.from = S.hello; break; }
      S.swap = { village: m, queue: [], from: S.hello };
      canvas.classList.add('swap');
      // after a room was left, the new lights wait until its fade is over
      setTimeout(showVillage, Math.max(stage.reduced ? 0 : 200, stage.reduced ? 0 : (S.leftAt || -1e9) + ARRIVE_MIN_MS - performance.now()));
      break;
    case 'risk':
      stage.applyRisk(m);
      // closed profit of fills the relay did not forward and that no later fill took along: [id, usd, forced]
      for (const [id, usd, forced] of m.carry || []) {
        const h = stage.houses[id];
        if (!h || !h.addr) continue;
        stage.onFill({ id, closedPnl: usd, notional: 0, synthetic: forced });
        stage.santa.onFill(h.addr, usd, forced);
      }
      break;
    case 'house':
      S.forcedNow = S.forcedNow || m.synthetic;
      stage.applyHouse(m.house, m.reason, m.prev);
      // what the card and the board say about this house may have changed (a new riskiest position, a new state)
      if (hud.card && hud.card.house && hud.card.house.id === m.house.id) hud.refreshCard(!!stage.pinned);
      board(true);
      history();
      break;
    case 'fill': {
      // `carry` is closed profit of earlier fills for this house that the relay did not forward (more than
      // fillMaxPerSec in a second): the house's bank and Santa's tally count every closed dollar
      const extra = m.carry || 0, forced = !!(m.synthetic || (extra && m.carrySynthetic));
      const pnl = (m.closedPnl || 0) + extra;
      stage.onFill(extra ? Object.assign({}, m, { closedPnl: pnl, synthetic: forced }) : m);
      stage.santa.onFill(m.addr, pnl, forced);
      break;
    }
    case 'tape': stage.onTape(m); break;
    case 'stop': stage.onStop(m); break;
    case 'far': {
      const before = stage.far[m.idx];
      const was = before && before.state, wasAddr = before && before.addr;
      stage.onFar(m);
      if (was === 'lit' && m.state === 'dark' && wasAddr === m.addr && !(live() && m.synthetic)) { S.goneDark++; stats(); }   // a forced one is not counted
      // another wallet took this far light: a card that was describing the old one closes
      if (before && wasAddr !== m.addr && (S.pinnedFar === before || S.hoverFar === before || (hud.card && hud.card.far === before))) {
        if (S.pinnedFar === before) { S.pinnedFar = null; stage.marker = null; }
        if (S.hoverFar === before) S.hoverFar = null;
        hud.showCard(null);
      }
      break;
    }
    case 'liq':
      stage.onLiq(m);
      // the same floor as the falling star: every star that comes down has its line
      if (!m.tracked && m.notional >= STAR_MIN_USD) hud.tick('liq', said(`${shortAddr(m.addr)} liquidated`), `${fmtUsd(m.notional)} ${m.coin} ${sideOf(m)}`, 'liq', 'elsewhere on Hyperliquid');
      break;
    case 'stats': S.stats = m; stage.setMarket(m); stats(); modeTag(); pulseBars(m); break;
    case 'sources': S.sources = m; hud.setFeeds(m.s, m.now, S.seed); break;
    case 'ack':
      if (m.cmd === 'watch') watched(m);
      else if (m.cmd === 'mode') switched(m);
      else { const p = S.pending.shift(); if (p) p(m); }
      break;
    default: break;
  }
  S.forcedNow = false;
}

/* The village message, once the fade has hidden the stage. */
function showVillage() {
  const sw = S.swap;
  if (!sw) return;
  S.swap = null;
  const m = sw.village, from = sw.from || S.hello;
  // the relay said hello again (another session or room) while this village waited behind the fade: it is not shown
  if (!from || from !== S.hello) return;
  S.seed = m.seed;
  stage.setVillage(m, true);
  stage.santa.reset('lights');                  // his tally starts at 0; the first pass comes 50 to 75 s after the lights
  S.ready = true;
  S.onStage = { session: from.session, mode: from.mode };
  S.joining = false;
  roomShow();
  // on a live relay, what a debug command put out is not counted among the lights that went dark
  const counts = (x) => x.state === 'dark' && !(from.mode === 'live' && x.synthetic);
  S.goneDark = m.houses.filter(counts).length + m.far.filter(counts).length;
  stage.pinned = null; S.pinnedFar = null; stage.marker = null;
  hud.showCard(null);
  hud.status(null);
  board(true);
  S.openUntil = performance.now() + 2600;       // "Lights on" counts up with them
  canvas.classList.remove('swap');
  // why these lights came on. A reconnect that brings the same village back is not an occasion.
  const why = !S.shown ? 'opening' : S.cleared ? 'room' : S.away ? 'wake' : 'reconnect';
  S.shown = true; S.cleared = false; S.away = false;
  S.lastLightsOn = why;
  if (why !== 'reconnect') cue.lightsOn(why);
  for (const x of sw.queue) onMessage(x);
  stats();
  modeTag(true);
  history();
  if (!S.deepLinked && q.get('light')) { S.deepLinked = true; hud.input.value = q.get('light'); hud.search.classList.add('has-text'); setTimeout(() => search(q.get('light'), true), 600); }
  inviteSound();
}

function stats() {
  const s = S.stats;
  if (!s || !S.onStage) return;
  const on = (s.lit || 0) + (s.farLit || 0);
  stage.pop = on;
  const share = stage.openShare();               // while the lights are coming on, the counter counts them
  hud.setStats({ on: share == null ? on : Math.round(on * share), dark: S.goneDark, watched: s.notional || 0, liq24: s.liq24hUsd || 0, liqSource: s.liq24hSource, alert: performance.now() < S.alertUntil });
}
/* The mode tag. It says what the relay's hello said this connection is in, never what the page asked for.
   Simulator: "Simulated market". Live: "Live from Hyperliquid" and, once the relay has a reading, the
   trades a second it is seeing, refreshed every 2 s. A live relay that accepts debug commands (DEBUG=1):
   "Test mode: forced events possible", in gold, from the first moment, because what is on screen may have
   been forced. A live room that is a simulator (LIVE_REHEARSAL=1, tests): "Rehearsal". Nothing while the
   page is not connected. */
const live = () => !!(S.hello && S.hello.mode === 'live');
/* The live tag's pulse bars: one bar a second. The relay's count for the last second when it sends one
   (stats.trades1s), otherwise its 10 s average. */
function pulseBars(m) {
  const now = performance.now();
  if (now - (S.lastPulse || 0) < 1000) return;
  S.lastPulse = now;
  hud.pulse.push(typeof m.trades1s === 'number' ? m.trades1s : m.tradeRate);
}
function modeTag(force) {
  const now = performance.now();
  if (!force && now - S.lastTag < 2000) return;
  S.lastTag = now;
  // the page let go of the relay: the tag says so, and the switch above it keeps the room it was in
  if (S.net === 'resting') { const w = modeWords({ state: 'resting' }); return hud.mode(w.kind, w.text); }
  if (!S.hello || S.net !== 'open') return hud.mode(null);
  // between rooms: asked for and not yet answered, or answered and the village not here yet
  if (S.switching || S.joining) { const w = modeWords({ room: S.switching ? S.switching.to : S.hello.mode, state: 'switching' }); return hud.mode(w.kind, w.text); }
  if (S.hello.mode === 'sim') return hud.mode('sim', 'Simulated market');
  if (S.hello.config.rehearsal === true) return hud.mode('test', S.hello.config.debug === true ? 'Rehearsal. Test mode: forced events possible' : 'Rehearsal: the live room is simulated');
  if (S.hello.config.debug === true) return hud.mode('test', 'Test mode: forced events possible');
  if (!S.ready) return hud.mode(null);
  const r = S.stats ? S.stats.tradeRate : null, n = r == null ? 0 : Math.round(r);
  hud.mode('live', n >= 1 ? `Live from Hyperliquid: ${n.toLocaleString('en-US')} ${n === 1 ? 'trade' : 'trades'} a second` : 'Live from Hyperliquid');
}
/* The history line (live mode only): what the relay's SQL Explorer backstory says about the wallets that
   are on screen as houses. It waits until at least half of them have their backstory. */
function history() {
  if (!S.hello || S.hello.mode !== 'live' || !S.ready || S.net !== 'open') return hud.history(null);
  const year = S.hello.config.backstoryYear;
  const hs = stage.houses.filter((h) => h.d && h.d.addr), known = hs.filter((h) => Number.isInteger(h.d.liqsYear));
  if (!year || !known.length || known.length * 2 < hs.length) return hud.history(null);
  const n = known.reduce((a, h) => a + h.d.liqsYear, 0), k = known.length;
  const times = `${n.toLocaleString('en-US')} ${n === 1 ? 'time' : 'times'}`;
  hud.history(k === 1 ? `The wallet in this house was liquidated ${times} in ${year}.` : `The wallets in these ${k} houses were liquidated ${times} in ${year}.`);
}
function board(force) {
  const now = performance.now();
  if (!force && now - S.lastBoard < 1000) return;
  S.lastBoard = now;
  const top = stage.houses.filter((h) => h.state === 'lit' && h.phase === 'idle' && h.dist != null && h.d && h.d.risk).sort((a, b) => a.dist - b.dist).slice(0, STAGE.kind === 'desktop' && window.innerWidth < 1280 ? 3 : 5);
  hud.setBoard(top);
}

/* ------------------------------ stage hooks ------------------------------ */
const xOf = (h) => h.wallet.x + stage.rowDx(h.row.depth);
/* Was this liquidation forced by a debug command on a live relay? The relay says so on the message. */
const isTest = (h, m) => !!(S.hello && S.hello.mode === 'live' && ((m && m.synthetic) || (h.d && h.d.synthetic)));
/* A ticker line about something a debug command forced on a live relay says so first. */
const said = (text, forced = S.forcedNow) => (forced && live() ? 'Test event: ' + text : text);
/* What was liquidated: the liquidation's own amount and coin, or what the relay recorded on the house. */
function liqText(h, m, ntl) {
  if (m) return `${fmtUsd(m.notional)} ${m.coin} ${sideOf(m)}`.trim();
  const l = h.d && h.d.liquidated;
  return l && l.notional > 0 ? `${fmtUsd(l.notional)} ${l.coin || ''} ${l.side || ''}`.replace(/\s+/g, ' ').trim() : fmtUsd(ntl);
}
/* While the lights are coming on the ticker stays empty and the village makes one sound: its chime. */
const opening = () => performance.now() < S.openUntil;
/* What the page tells the sound module besides the stage's own hooks below. Each is one line; sound.js is
   reached through these and through `hooks`, nowhere else. (x is a stage x, for panning.) */
const cue = {
  // a chimney puff from house h (3, 5 or 7 discs) for a fill of `usd`. An arrival's puff has no size and is silent.
  puff(h, discs, usd) { if (usd != null) sound.puff(usd, xOf(h)); },
  star(x) { sound.star(x); },  // a paper star leaves its thread: a liquidation somewhere else on the exchange
  farBell(f, m) {},            // a far light went out (the tower bell already answers through hooks.bell)
  // A village's lights have come on: 'opening' (the first one), 'room' (the stage was emptied for another room
  // or relay session) or 'wake' (back from the rest or from a hidden tab). Never called for a plain reconnect,
  // where the same village comes back. Played under reduced motion too.
  lightsOn(why) { sound.lightsOn(); },
  wake() {},                   // the page woke from its rest (setQuiet(false, true) plays the two notes itself)
  quiet(resting) { sound.setQuiet(resting, true); },   // the rest. A hidden tab the module hears about itself
  roomSwitch(mode) { sound.roomSwitch(); },             // the visitor asked for the other room ('live' | 'sim')
};
/* The stage calls these (stage.js: this.hooks.<name>). Sound is played from here and nowhere else, through
   the Sound object's own methods, so sound.js can be replaced without the stage knowing. */
const hooks = {
  puff(h, discs, usd) { cue.puff(h, discs, usd); },
  star(x) { cue.star(x); },
  /* 0.35 s in: the banner and the ticker line, with the ring and the bell (stage.moment). The banner is two
     lines: "Light out" and the wallet with what was liquidated. */
  liqMoment(h, m, ntl) {
    const test = isTest(h, m), what = liqText(h, m, ntl);
    hud.flag(h, `${h.label} · ${what}`, { head: test ? 'Test event' : 'Light out' });
    hud.tagEvent(h, 'liq');                         // the phone's name tag goes to it at once (G6)
    hud.tick('liq', said(`${h.label} liquidated`, test), what, 'liq', test ? 'test event' : 'light out');
  },
  /* The last bulb has gone: the house is dark and the counter moves (not for a forced one). */
  lightOut(h, m) {
    if (!isTest(h, m)) { S.goneDark++; S.alertUntil = performance.now() + 20_000; }
    stats();
    if (stage.pinned === h || stage.hovered === h) hud.refreshCard(stage.pinned === h);
  },
  farOut(f, m) { cue.farBell(f, m); hud.tick('liq', said(`${shortAddr(f.addr)} liquidated`, !!m.synthetic), `${fmtUsd(m.notional)} ${m.coin} ${sideOf(m)}`, 'liq', m.fatal ? 'far light out' : 'a far light'); },
  pop(h, x) { sound.pop(x); },
  bell(voice, ntl, toll) { sound.bell(voice, ntl, toll, stage.bellAt.x); },
  bellTap() { sound.bellTap(stage.bellAt.x); },
  parcel(h, pnl, coin, tier, forced) {
    if (opening()) return;
    hud.tagEvent(h, 'event');
    if (pnl > 0) hud.tick('gift', said(`${h.label} closed`, !!forced), '+' + fmtUsd(pnl), 'up', 'present');
    else hud.tick('coal', said(`${h.label} closed`, !!forced), fmtUsd(pnl), 'down', 'coal');
  },
  land(kind, x, size) { sound.land(kind, x, size); },   // the landing sound, then the next phrase of the carol
  thud(x) { sound.thud(x, true); },
  rustle() { sound.rustle(); },
  wreath(h, up) { if (opening()) return; hud.tagEvent(h, 'event'); hud.tick('stop', h.label, '', '', up ? 'wreath up' : 'wreath down'); sound.rustle(xOf(h)); },
  arrival(h) {
    if (opening()) return;
    hud.tick('new', said(`${h.label} moved in`), posText(h.d), '', 'lights on');
    hud.tagEvent(h, 'event');
    sound.arrive(xOf(h));
  },
  // ntl is market orders only: the stage leaves liquidation prints out of it, they have their own line
  gust(v, ntl, forced) { if (opening()) return; sound.gust(v); hud.tick('gust', said(v > 0 ? 'Market buy' : 'Market sell', !!forced), fmtUsd(ntl), v > 0 ? 'up' : 'down', v > 0 ? 'gust from the west' : 'gust from the east'); },
  /* Santa (santa.js). The ticker, the screen reader and the card say the same words (santaLine). Sleigh bells
     while he flies, panned to where he is (see frame()); the gift's own sound when it lands. */
  santa(phase, info) {
    if (phase === 'enter') {
      sound.santaStart(info.x);
      S.santaUp = true;
      // reduced motion: he is a still picture, and the bells stop after 5 s
      clearTimeout(S.santaT);
      if (stage.reduced) S.santaT = setTimeout(() => { S.santaUp = false; sound.santaStop(); }, 5000);
    } else if (phase === 'exit') { S.santaUp = false; clearTimeout(S.santaT); sound.santaStop(); }
    if (phase === 'land') sound.gift(info.houseX);
    if (phase !== 'land' && phase !== 'miss') return;
    const l = santaLine(info);
    hud.tick('santa', l.text, l.amt, l.tone, l.note);
    hud.live.textContent = l.full;
    if (hud.card && hud.card.house && hud.card.house.id === info.id) hud.refreshCard(!!stage.pinned);
  },
  /* A new wallet took a plot. A card that described the wallet that left closes: it must never
     go on showing under a house that now belongs to somebody else. */
  replaced(old) {
    if (hud.card && hud.card.house === old) hud.showCard(null);
    board(true);
  },
};

/* ------------------------------ rooms ------------------------------------ */
/* One relay, two rooms: 'live' (called Mainnet on the page) and 'sim' (Simulator). hello says which one this
   connection is in and which exist; {cmd: 'mode'} asks to move. The page remembers the visitor's last choice
   and names it as it connects, so that somebody who chose the free room is not put in the paid one first. */
const ROOM_KEY = 'sn.room';
const ROOM_OF = { live: 'mainnet', sim: 'simulator' }, MODE_OF = { mainnet: 'live', simulator: 'sim' };
const local = {
  get(k) { try { return localStorage.getItem(k); } catch (e) { return null; } },
  set(k, v) { try { localStorage.setItem(k, v); } catch (e) { /* private mode: nothing is remembered */ } },
};
/** The room the visitor last chose, as the relay names it ('live' | 'sim'), or null. An unknown value is ignored. */
const chosenMode = () => MODE_OF[local.get(ROOM_KEY)] || null;
/* A link may make the page cheaper, never dearer: ?room=simulator is honoured, ?room=mainnet is ignored. And
   once the visitor has used the switch on this page, the switch outranks the link. */
const linkRoom = () => (!S.pickedRoom && q.get('room') === 'simulator' ? 'simulator' : null);
/** The room to name as the socket opens, before the relay has said what it offers: 'live' | 'sim' | null. */
const hintMode = () => S.wantMode || MODE_OF[linkRoom()] || chosenMode();
const waitWords = (ms) => (ms >= 90_000 ? `${Math.round(ms / 60_000)} minutes` : `${Math.max(1, Math.round(ms / 1000))} seconds`);
function whyNot(reason, retryMs, cap) {
  // two rules cap the starts of the live room, and the relay says which one refused: so many an hour, or one a minute
  if (reason === 'start_cap' && cap === 'hour') return ['Mainnet has had its starts for this hour', retryMs ? `try again in ${waitWords(retryMs)}` : 'try again later'];
  if (reason === 'start_cap') return ['Mainnet was started a moment ago', retryMs ? `try again in ${waitWords(retryMs)}` : 'try again shortly'];
  if (reason === 'rate_limited') return ['One switch every 2 seconds', ''];
  if (reason === 'no_credentials') return ['Mainnet needs a Quicknode endpoint', 'see the README'];
  if (reason === 'sim_only') return ['This relay runs the simulator only', ''];
  return ['That room is not available', ''];
}
/* The switch (roomswitch.js, mounted by the HUD) shows what the relay said: the room in hello, the rooms it
   offers, and whether the page is between rooms or resting. After a click it shows the picked room by itself;
   every call here puts it back on the truth. */
function roomShow() {
  const h = S.hello;
  if (!h || !hud.roomSwitch) return;
  const between = !!(S.switching || S.joining || S.wantMode);
  hud.roomSwitch.set({
    room: ROOM_OF[S.switching ? S.switching.to : S.wantMode || h.mode],
    rooms: h.modes.map((x) => ROOM_OF[x]),
    liveOff: h.modes.includes('live') ? null : h.liveOff || 'unavailable',
    state: S.net === 'resting' ? 'resting' : between ? 'switching' : 'on',
  });
}
/** Ask for a room: 'live' or 'sim'. Returns false when nothing was asked (and says why). */
function pickRoom(mode) {
  if (mode !== 'live' && mode !== 'sim') return false;
  S.pickedRoom = true;
  // resting: choosing a room wakes the page into that room. The socket names it as it opens
  if (net.paused === 'rest') { S.wantMode = mode; activity(); return true; }
  const no = (text, sub) => { hud.note(text, sub || ''); roomShow(); return false; };
  if (!S.hello || S.net !== 'open') return no('The relay is not connected');
  if (!S.hello.modes.includes(mode)) return no(...whyNot(S.hello.liveOff || 'unavailable'));
  if (mode === S.hello.mode && !S.switching) { roomShow(); return false; }
  const now = performance.now();
  if (now - S.switchAt < 2000) return no(...whyNot('rate_limited'));
  if (!net.send({ cmd: 'mode', mode })) return no('The relay is not connected');
  S.switchAt = now;
  S.switching = { to: mode, at: now };
  S.askedRoom = true;                                      // the visitor has spoken: nothing is asked on their behalf any more
  // The relay answers at once (an ack, then the hello of the other room). If nothing comes in 20 s the
  // switch goes back to the room the page is in and says so.
  setTimeout(() => {
    if (!S.switching || S.switching.at !== now) return;
    S.switching = null;
    const f = fallbackToast(ROOM_OF[mode]);
    hud.note(f.text, '', f.ms);
    modeTag(true);
    roomShow();
  }, 20_000);
  cue.roomSwitch(mode);                                    // the music stops
  if (stage.pinned || S.pinnedFar || hud.card) unpin();    // the card closes, a pinned house is let go
  modeTag(true);
  roomShow();
  return true;
}
/* The relay's answer to {cmd: 'mode'}. A yes is followed by the hello of the other room, which is what
   changes the page. A no leaves everything as it is: the switch goes back and a note says why. */
function switched(m) {
  if (m.ok) return;
  S.switching = null;
  hud.note(...whyNot(m.reason, m.retryMs, m.cap), 6000);
  modeTag(true);
  roomShow();
}
/* After a hello. The relay could not give this connection the room it asked for (the cap on starts of the
   live room): say so. Otherwise, if the page is not in the room it should be in (the link, then the last
   choice, then mainnet if it is offered, then the simulator), ask once. */
function arrived(m) {
  if (m.refused) { hud.note(...whyNot(m.refused.reason, m.refused.retryMs, m.refused.cap), 8000); S.askedRoom = true; return; }
  if (S.askedRoom || S.switching) return;
  // with nothing asked for and nothing stored, the relay's own choice stands
  if (!linkRoom() && !chosenMode()) return;
  const want = MODE_OF[chooseRoom({ search: linkRoom() ? '?room=simulator' : '', stored: local.get(ROOM_KEY), rooms: m.modes.map((x) => ROOM_OF[x]) })];
  if (want && want !== m.mode && m.modes.includes(want)) {
    S.askedRoom = true;
    if (net.send({ cmd: 'mode', mode: want })) { S.switchAt = performance.now(); S.switching = { to: want, at: S.switchAt }; }
  }
}

/* ------------------------------ sound ------------------------------------ */
/* One invitation, once per browser: 12 s after the lights first come on, if sound is still off, a note
   above the bell. */
const SOUND_ASKED = 'sn.sound.asked';
let inviteT = 0;
function inviteSound() {
  if (inviteT || local.get(SOUND_ASKED)) return;
  inviteT = setTimeout(() => {
    if (sound.on || local.get(SOUND_ASKED) || S.net !== 'open' || document.hidden) { inviteT = 0; return; }
    local.set(SOUND_ASKED, '1');
    hud.invite('Turn the sound on. A music box plays the carols.', 6000);
  }, 12_000);
}

/* ------------------------------ find a light ----------------------------- */
function focusHouse(h, note) {
  stage.pinned = h; S.pinnedFar = null;
  stage.mark({ house: h });
  stage.focusOn(h.wallet.x);
  if (note) hud.foldSearch();
  hud.showCard({ house: h }, true);
  if (note) hud.note(`Found ${h.label}`, 'a house in the ' + (h.row.id === 'front' ? 'front' : h.row.id === 'back' ? 'back' : 'middle') + ' row', STAGE.kind === 'phone' ? 2500 : 0);
}
function focusFar(f, note) {
  stage.pinned = null; S.pinnedFar = f;
  stage.mark({ far: f });
  stage.focusOn(f.x);
  if (note) hud.foldSearch();
  hud.showCard({ far: f }, true);
  if (note) hud.note(note === true ? `Found ${shortAddr(f.addr)}` : note, 'a far light on the hills', STAGE.kind === 'phone' ? 2500 : 0);
}
function unpin() {
  stage.pinned = null; S.pinnedFar = null; stage.marker = null;
  hud.showCard(stage.hovered ? { house: stage.hovered } : null, false);
}
/* fromLink: the text came from ?light= and nobody has pressed Enter. Finding a wallet that is already on the
   page costs nothing and is done; asking the relay for one that is not costs credits in the live room, so
   there the page only says what Enter would do. A link may make the page cheaper, never dearer. */
function search(text, fromLink) {
  const s = String(text || '').trim().toLowerCase();
  if (!s) return;
  if (!S.ready) return hud.note('The village is still being built');
  const hs = stage.houses.filter((h) => h.addr), fs = stage.far.filter((f) => f.addr && f.state !== 'off');
  const name = (h) => ((h.d && h.d.name) || '').toLowerCase();
  const h = hs.find((x) => x.addr === s) || hs.find((x) => name(x) === s);
  if (h) return focusHouse(h, true);
  const f = fs.find((x) => x.addr === s);
  if (f) return focusFar(f, true);
  if (/^0x[0-9a-f]{40}$/.test(s)) {
    // a whole address that is not in the village yet: ask the relay to look it up (it allows one every 3 s)
    if (fromLink && !(S.hello && S.hello.mode === 'sim')) {
      if (!coarse()) hud.input.focus();                    // Enter then goes to the field (no keyboard is opened on a phone)
      // a phone has no key called Enter: the field asks its keyboard for a Search key (enterkeyhint, hud.js)
      return hud.note(coarse() ? 'Tap the field, then Search, to look this wallet up' : 'Press Enter to look this wallet up', `${shortAddr(s)} is not in the village yet`, 20000);
    }
    if (Date.now() - S.lastWatch < 3000) return hud.note(WATCH_WHY.rate_limited);
    if (!net.send({ cmd: 'watch', addr: s })) return hud.note('The relay is not connected');
    S.lastWatch = Date.now();
    return hud.note('Looking for that wallet', shortAddr(s), 8000);
  }
  if (s.length >= 3) {
    const h2 = hs.find((x) => name(x).includes(s)) || hs.find((x) => x.addr.startsWith(s)) || hs.find((x) => x.addr.includes(s.replace(/^0x/, '')) && s.replace(/^0x/, '').length >= 4);
    if (h2) return focusHouse(h2, true);
    const f2 = fs.find((x) => x.addr.startsWith(s)) || fs.find((x) => x.addr.includes(s.replace(/^0x/, '')) && s.replace(/^0x/, '').length >= 4);
    if (f2) return focusFar(f2, true);
  }
  hud.note('No light by that name', 'paste a full address to look a wallet up');
}
function watched(m) {
  if (!m.ok) return hud.note(WATCH_WHY[m.reason] || 'No light by that name', m.reason === 'too_small' && m.notional != null ? `open positions: ${fmtUsd(m.notional)}` : '');
  if (m.kind === 'house' && stage.houses[m.id]) return focusHouse(stage.houses[m.id], true);
  if (m.kind === 'far') {
    if (m.far && (!stage.far[m.idx] || stage.far[m.idx].addr !== m.far.addr)) stage.onFar(m.far);
    const f = stage.far[m.idx];
    if (f) return focusFar(f, f.watched ? 'Your light is on the hill' : true);
  }
  hud.note('No light by that name');
}

/* ------------------------------ pointer ---------------------------------- */
function wirePointer() {
  let down = null;
  // the cursor classes only: the canvas also carries `swap` (resize) and `resting`
  const cls = (name) => { for (const c of ['grab', 'grabbing', 'point']) canvas.classList.toggle(c, c === name); };
  canvas.addEventListener('pointerdown', (e) => {
    if (e.button) return;
    if (performance.now() - wokeAt < 500) return;     // this press woke the page: it throws nothing and grabs nothing
    const [x, y] = toStage(e);
    const touch = e.pointerType === 'touch';
    down = { x, y, cx: e.clientX, cy: e.clientY, moved: false, drag: false, touch, t: performance.now() };
    // A finger (G8): the string is caught within 22 CSS px, and only once the finger has moved 10 px, so a tap
    // on a house behind a string is still a tap. A mouse catches it at once, as before.
    if (touch) down.near = !!stage.nodeNear(x, y, 22 / STAGE.scale);
    else if (stage.grab(x, y, 15)) { down.drag = true; cls('grabbing'); }
    canvas.setPointerCapture(e.pointerId);
  });
  canvas.addEventListener('pointermove', (e) => {
    const [x, y] = toStage(e);
    if (down) {
      if (Math.hypot(e.clientX - down.cx, e.clientY - down.cy) > (down.touch ? 10 : 6)) {
        down.moved = true;
        if (down.near && !down.drag) { down.near = false; if (stage.grab(down.x, down.y, 22 / STAGE.scale)) { down.drag = true; stage.moveDrag(x, y); } }
      }
      if (down.drag) { stage.moveDrag(x, y); if (!stage.drag) { down.drag = false; cls(''); } }
      return;
    }
    if (e.pointerType === 'touch') return;
    if (!stage.reduced && STAGE.kind !== 'phone') stage.camPtrTo = (e.clientX / window.innerWidth - 0.5) * 2;
    const node = stage.nodeNear(x, y, 14);
    const h = node ? null : stage.pick(x, y);
    const f = h || node ? null : stage.pickFar(x, y, 9);
    cls(node ? 'grab' : h || f ? 'point' : '');
    if (h !== stage.hovered || f !== S.hoverFar) {
      stage.hovered = h; S.hoverFar = f;
      if (!stage.pinned && !S.pinnedFar) hud.showCard(h ? { house: h } : f ? { far: f } : null, false);
    }
  });
  const up = (e) => {
    if (!down) return;
    const d = down;
    down = null;
    cls('');
    if (d.drag) stage.letGo();
    if (d.moved) return;                                           // a drag, not a click
    if (d.touch && performance.now() - d.t > 300) return;          // a long press is not a tap (G8)
    // a tap on the scene while the board, the search field or the info panel is open only closes it (G8)
    if (d.touch && hud.closeOpen()) return;
    const h = stage.pick(d.x, d.y), f = h ? null : stage.pickFar(d.x, d.y, d.touch ? 22 / STAGE.scale : 9);
    if (h && h.state !== 'empty') { if (stage.pinned === h) unpin(); else focusHouse(h, false); stage.marker = null; }
    else if (f) focusFar(f, false);
    else if (stage.pinned || S.pinnedFar || hud.card) unpin();     // a click on empty snow with a card open lets the card go, and throws nothing
    else stage.throwSnowball(d.x, d.y);
  };
  canvas.addEventListener('pointerup', up);
  canvas.addEventListener('pointercancel', () => { if (down && down.drag) stage.letGo(); down = null; cls(''); });
  canvas.addEventListener('pointerleave', () => { if (!down) { stage.hovered = null; S.hoverFar = null; stage.camPtrTo = 0; if (!stage.pinned && !S.pinnedFar) hud.showCard(null); } });
  window.addEventListener('keydown', (e) => { if (e.key === 'Escape') unpin(); });
}

/* ------------------------------ inactivity ------------------------------- */
/* A connected page costs credits for as long as it stays open, so after AWAKE_MIN minutes (the relay's
   setting, 30 by default) with no pointer, key or touch input it closes the socket and says so. Any input,
   or showing the tab again, reconnects.

   ?awake=1 asks for the rest to be switched off (a recording, a kiosk). The link alone changes nothing, and
   neither does an ordinary click: the page shows a note that says what the link asks, and the rest goes off
   only when somebody presses the "Stay awake" button on that note. While it is off the note says so, with a
   button that turns the rest back on.

   The clock of the last input is kept for the tab (sessionStorage), so a page that is loaded again does
   not start a fresh half hour: one that was already past its time comes back resting. */
const AWAKE_ASKED = q.get('awake') === '1';
const IDLE_KEY = 'silent-night.lastInput', REST_KEY = 'silent-night.awakeMin';
const stored = (k) => { try { const s = sessionStorage.getItem(k); const v = s == null || s === '' ? NaN : Number(s); return Number.isFinite(v) && v >= 0 ? v : null; } catch (e) { return null; } };
const store = (k, v) => { try { sessionStorage.setItem(k, String(v)); } catch (e) { /* no storage: the clock starts with the page */ } };
let awakeOn = false, awakeDeclined = false;
let lastInput = Math.min(Date.now(), stored(IDLE_KEY) || Date.now()), lastStored = 0, lastXY = '', wokeAt = -1e9;
/** Minutes without input before the page rests. The relay's setting once it has said hello, else what it said last time in this tab. */
function awakeMin() {
  const m = S.hello && S.hello.config.awakeMin;
  if (typeof m === 'number') return m;
  const kept = stored(REST_KEY);
  return kept == null ? 30 : kept;
}
const awakeMs = () => awakeMin() * 60_000;                       // AWAKE_MIN=0 on the relay also switches it off
/* The note: nothing; 'ask' (the link asks, nobody has answered); or true (the rest is off). */
function showAwake() { const min = awakeMin(); if (hud) hud.awake(min > 0 && (awakeOn ? true : AWAKE_ASKED && !awakeDeclined ? 'ask' : false), Math.round(min)); }
function rememberAwake() {
  const m = S.hello && S.hello.config.awakeMin;
  if (typeof m === 'number') store(REST_KEY, m);
  showAwake();
}
function setAwake(on) {
  awakeOn = on;
  if (!on) { awakeDeclined = true; lastInput = Date.now(); }
  showAwake();
}
/** Is the page already past its time without input as it loads? */
const startsResting = () => { const ms = awakeMs(); return ms > 0 && Date.now() - lastInput >= ms; };
function activity(e) {
  // Resting, and the input is on the room switch: it does not wake the page by itself. The pick does, into
  // the room that was picked (pickRoom), so that choosing the simulator never starts mainnet first.
  if (e && net && net.paused === 'rest' && e.target && e.target.closest && e.target.closest('.rs')) return;
  if (e && (e.type === 'pointermove' || e.type === 'mousemove')) {
    // a browser can send a move when the page changes under a pointer that has not moved
    const xy = e.screenX + ',' + e.screenY;
    if (xy === lastXY) return;
    lastXY = xy;
  }
  lastInput = Date.now();
  if (lastInput - lastStored > 1000) { lastStored = lastInput; store(IDLE_KEY, lastInput); }
  if (net && net.paused === 'rest') {
    // the input that wakes the page does only that: the stage ignores the rest of this press (no snowball)
    if (e && (e.type === 'pointerdown' || e.type === 'touchstart')) wokeAt = performance.now();
    net.resume();
    cue.wake();
  }
}
function restCheck() {
  const ms = awakeMs();
  if (awakeOn || !net || net.paused || ms <= 0) return;
  if (Date.now() - lastInput >= ms) net.rest();
}
function wireActivity() {
  for (const ev of ['pointerdown', 'pointermove', 'keydown', 'touchstart', 'wheel']) window.addEventListener(ev, activity, { passive: true, capture: true });
  document.addEventListener('visibilitychange', () => { if (!document.hidden) activity(); });
  window.addEventListener('pagehide', () => store(IDLE_KEY, lastInput));
  setInterval(restCheck, 2000);
}

/* ------------------------------ frame loop ------------------------------- */
let last = 0, raf = 0;
/* Start the loop, or start it again. While the page rests the loop is off: frame() draws once (the canvas is
   dimmed by then) and asks for no further frame, so a resting page uses no CPU either. */
function startLoop() {
  cancelAnimationFrame(raf);
  last = performance.now();
  raf = requestAnimationFrame(frame);
}
/* F8, the frame budget. Every 2 s: the average script time of a frame (step, draw, HUD) and the average time
   between frames. More than 14 ms of script, or fewer than 40 frames a second, sheds the next extra, in this
   order: the aurora's ripples, the train's steam, the spin of the large flakes, Santa's glitter. After 10 s
   under 10 ms (and at 50 frames a second or more) they all come back. */
const SHED = [() => stage.aurora, () => stage.train, () => stage.bigFlakes, () => stage.santa];
const budget = { t0: 0, n: 0, script: 0, gap: 0, shed: 0, goodSince: 0, last: null, changes: 0 };
function setShed(n) {
  budget.shed = n;
  SHED.forEach((get, i) => { const o = get(); if (o && o.shed) o.shed(i < n); });
}
function watchBudget(now, scriptMs, gapMs) {
  if (gapMs > 250) return;                                   // the tab was away: not a frame
  if (!budget.t0) budget.t0 = now;
  budget.n++; budget.script += scriptMs; budget.gap += gapMs;
  if (now - budget.t0 < 2000) return;
  const script = budget.script / budget.n, gap = budget.gap / budget.n;
  budget.t0 = now; budget.n = 0; budget.script = 0; budget.gap = 0;
  budget.last = { script: +script.toFixed(2), gap: +gap.toFixed(2) };
  if (script > 14 || gap > 25) {
    budget.goodSince = 0;
    if (budget.shed < SHED.length) { setShed(budget.shed + 1); budget.changes++; }
  } else if (script < 10 && gap < 20) {
    if (!budget.shed) return;
    if (!budget.goodSince) budget.goodSince = now;
    else if (now - budget.goodSince >= 10_000) { setShed(0); budget.changes++; budget.goodSince = 0; }
  } else budget.goodSince = 0;
}
function frame(now) {
  raf = S.net === 'resting' ? 0 : requestAnimationFrame(frame);
  const gap = now - last;
  const dt = Math.min(0.1, gap / 1000 || 0.016);
  last = now;
  const c0 = performance.now();
  stage.advance(dt);
  const c1 = performance.now();
  stage.draw();
  if (S.burn) { const until = performance.now() + S.burn; while (performance.now() < until); }   // tests only (__sn.burn): a slow machine
  const c2 = performance.now();
  hud.frame(dt);
  watchBudget(now, performance.now() - c0, gap);
  if (now < S.openUntil + 400 && now - S.lastOpenTick > 180) { S.lastOpenTick = now; stats(); }   // "Lights on" rolls up with the lights
  S.frames.push(now);
  S.cost.push([c1 - c0, c2 - c1]);
  while (S.frames.length > 2 && now - S.frames[0] > 5000) { S.frames.shift(); S.cost.shift(); }
  if (now - S.lastBoard > 1000) board();
  if (now - S.lastCard > 1000) { S.lastCard = now; if (hud.card) hud.refreshCard(!!(stage.pinned || S.pinnedFar)); if (performance.now() > S.alertUntil && S.alertUntil) { S.alertUntil = 0; stats(); } }
  if (now - S.lastAmbient > 120) {
    S.lastAmbient = now;
    let lv = 0, cx = null;
    for (const h of stage.houses) if (h.state === 'lit' && h.band === 'critical' && h.light && h.light.level > lv) { lv = h.light.level; cx = xOf(h); }
    sound.ambient(Math.abs(stage.wind), lv, cx);
    // the sleigh bells follow the sleigh
    if (S.santaUp && !stage.reduced) { const b = stage.santa.state().bodies; if (b) sound.santaMove(b[3][0]); }
  }
}
function fps() {
  const f = S.frames;
  if (f.length < 3) return { avg: 0, min: 0, frames: f.length, windowSecs: 0 };
  let worst = 0;
  for (let i = 1; i < f.length; i++) worst = Math.max(worst, f[i] - f[i - 1]);
  const span = f[f.length - 1] - f[0];
  // script time per frame (simulation, then canvas calls); raster happens on the GPU process and is not in here
  let st = 0, dr = 0, top = 0, slow = 0;
  for (const c of S.cost) { st += c[0]; dr += c[1]; top = Math.max(top, c[0] + c[1]); }
  for (let i = 1; i < f.length; i++) if (f[i] - f[i - 1] > 25) slow++;
  const n = Math.max(1, S.cost.length);
  return { avg: +(((f.length - 1) * 1000) / span).toFixed(1), min: +(1000 / worst).toFixed(1), frames: f.length, windowSecs: +(span / 1000).toFixed(2), stepMs: +(st / n).toFixed(2), drawMs: +(dr / n).toFixed(2), worstScriptMs: +top.toFixed(1), p95ScriptMs: +(S.cost.map((c) => c[0] + c[1]).sort((a, b) => a - b)[Math.floor(S.cost.length * 0.95)] || 0).toFixed(2), framesOver25ms: slow };
}

/* ------------------------------ boot ------------------------------------- */
/* Inside another page's frame the app does not start: no relay connection, no ?light= lookup, no scene.
   It says so, and offers itself in a tab of its own (without the frame's query string). */
function refuseFrame() {
  document.documentElement.classList.add('framed');
  const box = document.createElement('div'), h = document.createElement('p'), a = document.createElement('a');
  box.className = 'framed-note';
  h.textContent = 'Silent Night does not run inside another page.';
  a.textContent = 'Open it in its own tab';
  a.href = location.origin + location.pathname;
  a.target = '_blank';
  a.rel = 'noopener noreferrer';
  box.append(h, a);
  document.getElementById('hud').replaceChildren(box);
}

async function boot() {
  if (isFramed()) return refuseFrame();
  try { await Promise.all(FONTS.map((f) => document.fonts.load(f, 'Silent Night 0123'))); } catch (e) { /* fall back to system faces */ }
  canvas = document.getElementById('stage');
  const reduced = q.get('motion') === 'less' || window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  if (q.get('motion') === 'less') document.documentElement.classList.add('motion-less');   // hud.css: no HUD transitions either
  size = fit();
  SN.initGrain();
  sound = new Sound();
  stage = new Stage(canvas, { reduced, hooks });
  sound.width = STAGE.W;
  hud = new Hud(document.getElementById('hud'), stage, {
    onSearch: search,
    onSound: (on) => { if (on) { local.set(SOUND_ASKED, '1'); sound.enable(); } else sound.disable(); },
    onPick: (id) => { const h = stage.houses[id]; if (h) focusHouse(h, false); },
    onUnpin: unpin,
    onAwakeOn: () => { if (AWAKE_ASKED && !awakeDeclined) setAwake(true); },
    onAwakeOff: () => setAwake(false),
    onAwakeDecline: () => { awakeDeclined = true; showAwake(); },
    onRoom: (room) => pickRoom(MODE_OF[room]),      // the switch was used: 'mainnet' | 'simulator'
    onData: () => info && info.open({ section: 'data' }),   // the phone's footlight strip (G7)
    infoOpen: () => !!(info && info.isOpen()),
    idleLines,                                       // the phone ticker's idle lines (G6)
  });
  layoutHud();
  // the still that fades out when a room is left (leaveVillage): above the stage, under the HUD
  ghost = document.createElement('canvas');
  ghost.id = 'stage-ghost';
  ghost.setAttribute('aria-hidden', 'true');
  ghost.width = ghost.height = 0;
  canvas.after(ghost);
  // The "i" seal and its panel. Mounted before wireActivity(): its window-level listener has to come first,
  // so that using the panel does not wake a resting village.
  info = mountInfo({
    hud: document.getElementById('hud'), stageCanvas: canvas, getStage: () => stage,
    getState: () => ({ mode: S.hello ? S.hello.mode : null, resting: S.net === 'resting', ready: S.ready && performance.now() >= S.openUntil }),
    features: Object.assign({}, FEATURES, { nameTag: phoneLike() }), samples: SAMPLES,
  });
  // let the snow fall and the mobile find its swing before the first frame
  for (let i = 0; i < 150; i++) stage.step(1 / 60);
  stage.draw();
  wirePointer();

  store(IDLE_KEY, lastInput);
  net = new Net(relayUrl(), {
    message: onMessage,
    state(name, n) {
      S.net = name;
      const resting = name === 'resting';
      stage.santa.hold(resting, 'rest');
      // a new connection: nothing is taken from it before its hello, and it may be asked for a room once
      if (name === 'open') { S.greeted = false; S.askedRoom = false; S.switching = null; }
      else if (name !== 'connecting') { S.switching = null; S.joining = false; }   // (a room chosen while resting, S.wantMode, is kept for the wake)
      modeTag(true);
      history();
      hud.rest(resting);
      roomShow();
      canvas.classList.toggle('resting', resting);
      if (resting) sound.ambient(0, 0, null);                       // the wind dies down with the picture
      else if (!raf && !document.hidden) startLoop();               // awake again: the loop was off
      if (resting || name === 'paused') S.away = true;
      cue.quiet(resting);
      if (name === 'open') hud.status('Waking the village', '', 'connected');
      else if (name === 'connecting' && !n) { if (!S.ready) hud.status('Waking the village', '', 'connecting'); }
      else if (name === 'retry' || (name === 'connecting' && n > 0)) { S.ready = false; hud.status('Relay unreachable', 'warn', 'retrying'); }
      else if (name === 'paused') { S.ready = false; hud.status('Paused while the tab was hidden', '', 'reconnecting when you return'); }
      else if (name === 'waiting') { S.ready = false; hud.status('Waiting for this tab to be shown', '', 'not connected yet'); }
      else if (resting) { S.ready = false; hud.status(null); if (stage.pinned || S.pinnedFar || hud.card) unpin(); }
    },
  }, {
    rest: startsResting(),
    // before each ping the page's own clock is looked at: a page whose time without input is up rests, and sends none
    awake: () => { restCheck(); return !(net && net.paused); },
    // the room the visitor chose last time is named as the socket opens (ws://.../?mode=sim)
    query: () => { const m = hintMode(); return m ? { mode: m } : null; },
  });
  showAwake();
  wireActivity();

  // resize: rebuild the sheets for the new size behind a short cross-fade
  let rz = 0;
  const onResize = () => {
    clearTimeout(rz);
    rz = setTimeout(() => {
      const now = viewSize(), ins = insets();
      const same = now.vw === size.vw && now.vh === size.vh && ['t', 'r', 'b', 'l'].every((k) => ins[k] === (size.ins || {})[k]);
      if (same) return;
      const wasPhone = phoneLike();
      // G9: while the search field has the keyboard, the picture does not re-fit to the strip above it
      if (wasPhone && hud.searchOpen()) return;
      // a browser bar appearing or hiding (only the height changed, by less than 15%): all sky, no fade
      const bar = wasPhone && now.vw === size.vw && Math.abs(now.vh - size.vh) < 0.15 * size.vh;
      const apply = () => {
        const pinId = stage.pinned ? stage.pinned.id : null, pinAddr = stage.pinned ? stage.pinned.addr : null;
        size = fit();
        stage.build();
        setShed(budget.shed);                          // the aurora, flakes and train were built again
        sound.width = STAGE.W;
        layoutHud();
        const phoneNow = phoneLike();
        if (wasPhone || phoneNow) {
          // G9: a turn of the phone. The lights stay on, a pinned house stays pinned and its card moves to the new
          // dock, the info panel stays open, and a flying Santa ends his pass at once (his gift is set down).
          stage.santa.endNow();
          const h = pinId != null ? stage.houses[pinId] : null;
          if (h && h.addr && h.addr === pinAddr) { stage.pinned = h; stage.mark({ house: h }); stage.marker = null; hud.showCard({ house: h }, true); }
          else { hud.showCard(null); S.pinnedFar = null; }
          if (info) info.setFeatures({ nameTag: phoneNow });
        } else {
          hud.showCard(null);
          S.pinnedFar = null;
        }
        for (let i = 0; i < 30; i++) stage.step(1 / 60);
        canvas.classList.remove('swap');
        // resting: the loop is off, so the rebuilt stage is drawn here, once, under its dim
        if (!raf) { stage.draw(); hud.frame(0); }
      };
      if (bar) return apply();
      canvas.classList.add('swap');
      setTimeout(apply, 200);
    }, 250);
  };
  window.addEventListener('resize', onResize);
  if (window.visualViewport) window.visualViewport.addEventListener('resize', onResize);
  // the open search field stays pinned to the top of what is visible, whatever the keyboard does (G8)
  if (window.visualViewport) window.visualViewport.addEventListener('scroll', () => hud.placeSearch());
  // nothing is simulated or drawn while the tab is hidden
  document.addEventListener('visibilitychange', () => {
    stage.santa.hold(document.hidden, 'hidden');
    cancelAnimationFrame(raf);
    raf = 0;
    if (!document.hidden) startLoop();
  });
  startLoop();
  document.documentElement.classList.add('ready');

  /* For QA and the designer: what the scene is doing, and a way to force events. */
  window.__sn = {
    state() {
      return Object.assign(stage.summary(), {
        fps: fps(),
        net: { state: S.net, mode: S.hello && S.hello.mode, modes: S.hello && S.hello.modes, session: S.hello && S.hello.session, onStage: S.onStage, debug: !!(S.hello && S.hello.config.debug), switching: S.switching && S.switching.to, room: chosenMode(), lightsOn: S.lastLightsOn, awake: awakeOn, ready: S.ready, url: net.url.replace(/\?.*$/, ''), messages: net.stats.messages, dropped: net.stats.dropped, opened: net.stats.opened, closedWhileHidden: net.stats.closedHidden, rested: net.stats.rested, paused: net.paused, awakeMin: awakeOn ? 0 : awakeMs() / 60_000, idleSecs: Math.round((Date.now() - lastInput) / 1000) },
        hud: { card: hud.cardKey || null, pinned: !!(stage.pinned || S.pinnedFar), resting: !hud.restEl.hidden, status: hud.statusEl.classList.contains('is-open') ? hud.statusEl.textContent : null, sim: hud.simtag.classList.contains('is-on') && !hud.simtag.classList.contains('live'), tag: hud.simtag.classList.contains('is-on') ? hud.simtag.textContent : null, history: hud.historyEl.hidden ? null : hud.historyEl.textContent, k: hud.lay.k, goneDark: S.goneDark, ticker: hud.tape.children.length },
        sound: { on: sound.on, played: Object.assign({}, sound.log), note: sound.note },
        box: { kind: STAGE.kind, scale: +STAGE.scale.toFixed(4), W: STAGE.W, H: STAGE.H, YO: STAGE.YO, top: hud.lay.top, lift: hud.liftPx },
        backing: { width: canvas.width, height: canvas.height, pxPerUnit: +SN.getDPR().toFixed(3), devicePixelRatio: window.devicePixelRatio },
        thresholds: { PUFF_MIN_USD, PUFF_GAP_S, PARCEL_BANK_USD, PARCEL_GAP_S, GUST_MIN_USD, STAR_MIN_USD },
        stats: S.stats, sources: S.sources && S.sources.s,
        events: stage.events.slice(-40),
      });
    },
    /** Forward a relay command, for example {cmd:'liquidate', id:3}. Resolves with the relay's ack. */
    send(cmd) {
      return new Promise((resolve) => {
        if (!net.send(cmd)) return resolve({ ok: false, error: 'not connected' });
        if (cmd.cmd === 'watch' || cmd.cmd === 'ping') return resolve({ ok: true, sent: true });
        const done = (m) => { clearTimeout(to); resolve(m); };
        const to = setTimeout(() => { const i = S.pending.indexOf(done); if (i >= 0) S.pending.splice(i, 1); resolve({ ok: false, error: 'no ack within 5 s' }); }, 5000);
        S.pending.push(done);
      });
    },
    search, unpin,
    /** Ask for a room, as the page's own control does: 'live' or 'sim' (or 'mainnet', 'simulator'). */
    room: (r) => pickRoom(MODE_OF[r] || r),
    get stage() { return stage; }, get hud() { return hud; }, get net() { return net; }, get sound() { return sound; },
    get world() { return STAGE; },     // the stage's measurements (tests read where the moon is)
    get info() { return info; },
    get santa() { return stage.santa; },
    get budget() { return { shed: budget.shed, last: budget.last, changes: budget.changes }; },
    burn(ms) { S.burn = Math.max(0, Math.min(40, Number(ms) || 0)); },     // tests: every frame costs this much more
  };
}

boot();
