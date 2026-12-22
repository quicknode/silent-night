/* ==========================================================================
   Silent Night: Santa
   --------------------------------------------------------------------------
   A cut-paper sleigh team on threads crosses the sky over the moon every few
   minutes and leaves at most one silver gift: at the house whose wallet closed
   the most profit (net) since his last pass began. Spec: section B of
   design/SPEC-santa-info-sound.md.

   Everything about him lives here: the tally, the schedule, the path, the
   verlet chain and reins, bob, gallop, threads, glitter, the gift's fall into
   the chimney, the sequins, the reduced-motion version and the ?santa=N test
   timing. He carries no light: no glow, no additive blending, nothing that
   changes brightness. Glitter only fades and pieces only move.

   Integration (the whole surface):
     const santa = new Santa({
       now()        the stage clock, seconds (stage.t)
       houses()     the stage's house list (stage.houses)
       world(h)     the ParcelWorld of a house's row (stage.rt[h.plot.row].world)
       rowDx(d)     the stage's parallax offset for a depth (stage.rowDx)
       top()        y of the top of the frame in core space (stage.TOPY)
       wind()       the stage's wind, units/s^2 (stage.wind)
       sky()        true while a comet or a storm cloud is up (optional)
       reduced      prefers-reduced-motion
       phone()      optional; defaults to STAGE.kind === 'phone', read live
       on(phase, info)   events: enter, release, land, exit, miss
     });
     santa.onFill(addr, closedPnl, forced)   every fill the page receives
     santa.step(dt)                          on the stage's fixed step
     santa.draw(ctx)                         right after the moon (sky layer)
     santa.drawRow(ctx, row)                 in each village row, inside its translate (the falling gift and the sequins)
     santa.reset(reason)                     the lights came on: opening, wake from rest, room switch
     santa.hold(on, why)                     why: 'rest' or 'hidden'
     santa.noteLiquidation(t)                a house liquidation started at stage time t
     santa.pass()                            the next pass now (timing only)
     santa.shed(on)                          glitter off while the frame budget is tight
     santa.drawSample(ctx, w, h)             the legend still
     santa.cardLine(h)                       "Santa's last stop: ..." for a house card, or null
   The silver gift is a ParcelWorld body of kind 'gift'. Its plugin carries
   paint(ctx, alpha), which drawParcels calls instead of its own sprite code.
   It is never in h.parcels (so the per-house cap does not count it) and is
   marked landed, so the stage's own land hook does not fire for it.
   ========================================================================== */
import Matter from 'matter-js';
import { SN } from './sn.js';
import { shoveRope } from './physics.js';
import { buildReindeer, buildSleigh, buildGift, DEER, SLEIGH, COL } from './santa-sprites.js';

const { lerp, clamp, rng, STAGE } = SN;
const { Events } = Matter;

const DEPTH = 0.065;                              // parallax, rowDx(0.065)
const PATH = {
  desktop: { M: 300, A: 124, dur: 16, k: 1 },
  phone: { M: 400, A: 110, dur: 12.5, k: 1.35 },
};
const HOME = [0, 56, 112, 190];                   // each body's home on the path, units behind the lead (x k)
const REIN = [56, 56, 78];                        // distance limits between neighbours (x k)
const SPRING = 18, GRAVITY = 60, DAMP = 0.92, WIND_DEER = 0.18, WIND_SLEIGH = 0.3, WIND_CAP = 1100;
const FIRST = [50, 75], LATER = [180, 300];
const OPEN_S = 3;                                 // the opening: the last house's windows are up about 3 s after the village is seated
const RETRY_S = 1, LIQ_GAP_S = 8, SKY_GAP_S = 3, LIQ_HOLD_S = 3, HIDDEN_DELAY_S = 5, TEST_EVERY_S = 30;
const DROP_DELAY_S = 0.45, GIFT_FADE_S = 0.6, KICK = 0.6 * 7;
const STILL = { fadeIn: 0.6, hold: 5, fadeOut: 0.6, giftAt: 1, giftFade: 0.4 };
const GLITTER = { trailRate: 14, trailLife: 1.6, giftRate: 20, giftLife: 0.8, budget: 48, sequins: 12, seqLife: 0.9, seqG: 220, g: 45 };
const THREAD = 'rgba(220,230,247,0.35)', REIN_COL = 'rgba(220,230,247,0.8)';
const smooth = (x) => { x = clamp(x, 0, 1); return x * x * (3 - 2 * x); };
const usd = (v) => '$' + Math.round(Math.abs(v)).toLocaleString('en-US');

/**
 * The words for an event, in one place. info: { phase, winner, label, net, first, forced }.
 * Returns the ticker parts (text, amt, tone, note), the whole sentence (`full`, also for the screen
 * reader) and, for a gift, the card line. Pure: the integrator sets these with textContent.
 */
export function santaLine(info) {
  const since = info.first ? 'since the lights came on' : 'since his last visit';
  const test = info.forced ? 'Test event: ' : '';
  if (!info.winner || info.phase === 'miss') {
    return { text: `${test}Santa passed over:`, amt: '', tone: '', note: `nobody closed in profit ${since}`, full: `${test}Santa passed over: nobody closed in profit ${since}`, card: null };
  }
  const amt = '+' + usd(info.net);
  return { text: `${test}Santa left a gift at ${info.label}:`, amt, tone: 'up', note: `closed ${since}`, full: `${test}Santa left a gift at ${info.label}: ${amt} closed ${since}`, card: `${test}Santa's last stop: ${amt} closed` };
}

/** Put the card line under the address in a card that was just built (textContent only). null removes it. */
export function addCardLine(root, text) {
  if (!root) return;
  const old = root.querySelector('.santa-stop');
  if (old) old.remove();
  if (!text) return;
  const head = root.querySelector('header');
  if (!head) return;
  const p = document.createElement('p');
  p.className = 'label santa-stop';
  p.textContent = text;
  head.appendChild(p);
}

export class Santa {
  constructor(env) {
    this.env = env;
    this.reduced = !!env.reduced;
    this.emit = env.on || (() => {});
    const q = typeof location !== 'undefined' ? new URLSearchParams(location.search) : null;
    const n = q ? Number(q.get('santa')) : NaN;
    this.testFirst = Number.isFinite(n) && n > 0 ? n : null;   // ?santa=8: first pass 8 s after the lights, then every 30 s
    this.r = rng((Date.now() ^ 0x5a17a) >>> 0);
    this.tally = new Map();
    this.phase = 'off';
    this.nextAt = Infinity;
    this.openEnd = 0;
    this.liqT = -99; this.skyT = -99;
    this.holds = new Set(); this.heldWall = 0;
    this.first = true; this.passN = 0; this.queued = false;
    this.team = null; this.fall = null; this.gifts = [];
    this.trail = []; this.bits = [];
    this.shedding = false;
    this.spr = null; this.sprKey = '';
    this.log = [];                                              // the last events, for tests and window.__sn
    this.snapshot = null;                                       // the last tally that was read, for tests
    this.costs = []; this.c0 = 0;
  }

  /* ------------------------------------------------------------------ */
  /* IN                                                                  */
  /* ------------------------------------------------------------------ */
  /** Every fill the page receives. Profits and losses both count: the tally is the net. */
  onFill(addr, closedPnl, forced) {
    if (typeof addr !== 'string' || !addr || typeof closedPnl !== 'number' || !Number.isFinite(closedPnl)) return;
    let e = this.tally.get(addr);
    if (!e) this.tally.set(addr, (e = { net: 0, n: 0, forced: false }));
    e.net += closedPnl;
    e.n++;
    if (forced) e.forced = true;
  }
  /** The lights came on (the opening, a wake from rest, a room switch): tally to 0, first pass 50 to 75 s after the lights are on. */
  reset(reason) {
    const t = this.env.now();
    this.tally = new Map();
    this.team = null; this.fall = null; this.trail = []; this.bits = [];
    for (const g of this.gifts) if (g.fadeT0 == null) g.fadeT0 = t;
    this.first = true; this.queued = false;
    this.openEnd = t + (this.reduced ? 0 : OPEN_S);
    this.nextAt = this.openEnd + (this.testFirst != null ? this.testFirst : this.r.range(FIRST[0], FIRST[1]));
    this.phase = 'wait';
    this.liqT = -99;
    this.note('reset', { reason: reason || '' });
  }
  /** Resting or a hidden tab. A pass that came due while the tab was hidden runs 5 s after it returns. */
  hold(on, why) {
    why = why || 'rest';
    if (on) {
      if (!this.holds.size) this.heldWall = performance.now();
      this.holds.add(why);
      return;
    }
    if (!this.holds.delete(why) || this.holds.size) return;
    if (why === 'hidden' && this.phase === 'wait') {
      const t = this.env.now(), gone = (performance.now() - this.heldWall) / 1000;
      if (t + gone >= this.nextAt) this.nextAt = Math.max(this.nextAt, t + HIDDEN_DELAY_S);
    }
  }
  noteLiquidation(t) { this.liqT = Math.max(this.liqT, t == null ? this.env.now() : t); }
  /** The next pass now, for testing. Timing only: who wins is still the tally. */
  pass() {
    if (this.phase === 'wait') this.nextAt = Math.min(this.nextAt, this.env.now());
    else if (this.phase !== 'off') this.queued = true;
  }
  shed(on) {
    this.shedding = !!on;
    if (this.shedding) { this.trail = []; this.bits = []; }
  }

  /* ------------------------------------------------------------------ */
  /* STEP                                                                */
  /* ------------------------------------------------------------------ */
  step(dt) {
    const c0 = performance.now();
    const t = this.env.now();
    if (this.env.sky && this.env.sky()) this.skyT = t;
    if (this.phase === 'wait' && !this.team && t >= this.nextAt) {
      if (this.blocked(t)) this.nextAt = t + RETRY_S;
      else this.enter(t);
    }
    if (this.team) this.stepTeam(dt, t);
    if (this.fall) this.stepFall(dt, t);
    if (this.gifts.length) this.stepGifts(t);
    if (this.trail.length || this.bits.length) this.stepGlitter(dt);
    // frame cost while he is on stage: this step, plus the draws that follow it (added in draw and drawRow)
    if (this.c0) { this.costs.push(this.c0); if (this.costs.length > 6000) this.costs.splice(0, 1000); }
    this.c0 = this.busy() ? performance.now() - c0 : 0;
  }
  busy() { return !!(this.team || this.fall || this.trail.length || this.bits.length); }
  /** Why he may not enter right now, or '' if he may. */
  blocked(t) {
    if (this.holds.size) return 'held';
    if (t < this.openEnd) return 'opening';
    if (t - this.liqT < LIQ_GAP_S) return 'liquidation';
    if (t - this.skyT < SKY_GAP_S) return 'sky';
    if (!this.env.houses().some((h) => h.state === 'lit' || h.state === 'asleep')) return 'no village';
    return '';
  }
  quiet(t) { return (t == null ? this.env.now() : t) - this.liqT < LIQ_HOLD_S; }
  geo() {
    const kind = (this.env.phone ? this.env.phone() : STAGE.kind === 'phone') ? 'phone' : 'desktop';
    const P = PATH[kind], W = STAGE.W, MX = STAGE.MOON.x, MY = STAGE.MOON.y;
    const D = Math.max(MX, W - MX) + P.M;
    const A = kind === 'desktop' ? P.A * (STAGE.q || 1) : P.A;      // a phone on its side whose sky was squeezed: 124 q (G4)
    return { kind, k: P.k, M: P.M, W, MX, MY, D, A, dur: P.dur, len: W + 2 * P.M, v: (W + 2 * P.M) / P.dur };
  }
  pathY(g, x) { const u = (x - g.MX) / g.D; return g.MY - 6 + g.A * u * u; }
  slope(g, x) { return (2 * g.A * (x - g.MX)) / (g.D * g.D); }
  isValid(w) {
    const h = w.h, hs = this.env.houses();
    return hs[h.id] === h && h.addr === w.addr && (h.state === 'lit' || h.state === 'asleep') && h.phase !== 'liquidating';
  }

  /** He enters: the tally is read and cleared. */
  enter(t) {
    const w = this.pick(t);
    this.snapshot = Object.fromEntries([...this.tally].map(([a, e]) => [a, { net: +e.net.toFixed(2), n: e.n, forced: e.forced }]));
    this.tally = new Map();
    const first = this.first;
    this.first = false;
    this.passN++;
    const dir = this.passN % 2 ? 1 : -1;
    const g = this.geo();
    const tm = (this.team = { t0: t, dir, u: 0, first, winner: w, still: this.reduced, released: false, missed: false, exited: false, bodies: [], relX: null, trailAcc: 0 });
    this.phase = this.reduced ? 'still' : 'fly';
    if (!this.reduced) {
      const lead = dir > 0 ? -g.M : g.W + g.M;
      for (let i = 0; i < 4; i++) {
        const x = lead - dir * HOME[i] * g.k, y = this.pathY(g, x);
        tm.bodies.push({ x, y, px: x - dir * g.v / 60, py: y });
      }
      if (w) {
        // release when the sleigh reaches c.x - dir * 0.45 * v * Tf (chimney x on screen, at the sleigh's height)
        const h = w.h, cx = h.anchors.chimney[0] + this.env.rowDx(h.row.depth) - this.env.rowDx(DEPTH);
        let rel = cx;
        for (let i = 0; i < 2; i++) { const Tf = clamp(Math.sqrt(Math.max(0, 2 * (h.anchors.chimney[1] - this.pathY(g, rel))) / 700), 0.9, 1.5); rel = cx - dir * 0.45 * g.v * Tf; }
        tm.relX = rel;
      }
    }
    this.emitInfo('enter', t);
  }
  /** The lit or asleep house with the largest net of $1 or more. A tie goes to the larger notional. */
  pick(t) {
    let best = null;
    for (const h of this.env.houses()) {
      if (!h.addr || !(h.state === 'lit' || h.state === 'asleep') || h.phase === 'liquidating') continue;
      if (h.arriveT != null && t < h.arriveT + (h.arriveDur || 2.5)) continue;        // still arriving
      const e = this.tally.get(h.addr);
      if (!e || !(e.net >= 1)) continue;
      const ntl = (h.d && h.d.notional) || 0;
      if (!best || e.net > best.net || (e.net === best.net && ntl > best.ntl)) best = { h, id: h.id, addr: h.addr, label: h.label, net: e.net, n: e.n, forced: e.forced, ntl };
    }
    return best;
  }

  stepTeam(dt, t) {
    const tm = this.team, g = this.geo(), w = tm.winner;
    if (tm.still) {
      const a = t - tm.t0, giftAt = STILL.fadeIn + STILL.giftAt;
      if (a >= giftAt && !tm.missed && !this.quiet(t)) {
        tm.missed = true;                               // "as he passes the moon": here, 1 s into the hold
        if (!w) this.emitInfo('miss', t);
        else if (this.isValid(w)) { tm.released = true; this.emitInfo('release', t); this.dropGift(w, t, true); }
      }
      if (a >= STILL.fadeIn + STILL.hold + STILL.fadeOut) {
        tm.exited = true;
        this.emitInfo('exit', t);
        this.done(t);
      }
      return;
    }
    tm.u += dt / g.dur;
    const B = tm.bodies, k = g.k, dir = tm.dir;
    B[0].x = (dir > 0 ? -g.M : g.W + g.M) + dir * tm.u * g.len;
    B[0].y = this.pathY(g, B[0].x);
    // bodies 1 to 3: verlet points pulled to their homes on the path, with gravity and the wind
    const wind = clamp(this.env.wind(), -WIND_CAP, WIND_CAP), damp = Math.pow(DAMP, dt * 60), d2 = dt * dt;
    for (let i = 1; i < 4; i++) {
      const b = B[i], hx = B[0].x - dir * HOME[i] * k, hy = this.pathY(g, hx);
      const vx = (b.x - b.px) * damp, vy = (b.y - b.py) * damp;
      const ax = SPRING * (hx - b.x) + (i === 3 ? WIND_SLEIGH : WIND_DEER) * wind, ay = SPRING * (hy - b.y) + GRAVITY;
      b.px = b.x; b.py = b.y;
      b.x += vx + ax * d2; b.y += vy + ay * d2;
    }
    // the reins: a gap longer than its limit pulls the rear body in. Two passes.
    for (let it = 0; it < 2; it++) {
      for (let i = 1; i < 4; i++) {
        const a = B[i - 1], b = B[i], L = REIN[i - 1] * k;
        const dx = b.x - a.x, dy = b.y - a.y, d = Math.hypot(dx, dy) || 1e-4;
        if (d > L) { b.x -= (dx * (d - L)) / d; b.y -= (dy * (d - L)) / d; }
      }
    }
    const sl = B[3];
    // glitter from the rear runner
    if (!this.shedding && !tm.exited) {
      tm.trailAcc += dt * GLITTER.trailRate * (g.kind === 'phone' ? 0.5 : 1);
      while (tm.trailAcc >= 1) {
        tm.trailAcc--;
        const p = this.attach(sl, 3, SLEIGH.runner, t, g);
        this.spawn(this.trail, p[0], p[1], -dir * 20 + this.r.jit(15), 10 + this.r.jit(10), GLITTER.trailLife, null);
      }
    }
    // no winner: the line is written as he passes the moon
    if (!w && !tm.missed && dir * (sl.x - g.MX) >= 0 && !this.quiet(t)) { tm.missed = true; this.emitInfo('miss', t); }
    // the gift goes when the sleigh reaches the release point, or as soon after as the liquidation hold allows
    if (w && !tm.released && dir * (sl.x - tm.relX) >= 0 && !this.quiet(t)) {
      tm.released = true;
      if (this.isValid(w)) this.release(w, t, g);
    }
    if (!tm.exited && dir * (sl.x - (dir > 0 ? g.W + g.M : -g.M)) >= 0) {
      tm.exited = true;
      this.emitInfo('exit', t);
    }
    // once he has gone and nothing of his is still to happen, the pass is over
    if (tm.exited && ((w ? tm.released : tm.missed) || t - tm.t0 > g.dur + 12)) this.done(t);
  }
  /** The layout changed under him (a phone was turned, G9): the pass ends at once. A gift he was carrying, or
   *  one still falling, is set on the doorstep of its house in the new layout and its line is written. */
  endNow() {
    const t = this.env.now(), tm = this.team;
    if (!tm && !this.fall) return;
    let w = this.fall ? this.fall.w : tm ? tm.winner : null;
    const wasReleased = !tm || tm.released;
    this.fall = null; this.trail = []; this.bits = [];
    if (w) {
      const h = this.env.houses()[w.h.id];
      w = h && h.addr === w.addr ? Object.assign({}, w, { h }) : null;
    }
    if (w && this.isValid(w)) { if (!wasReleased) this.emitInfo('release', t); this.dropGift(w, t, true); }
    else if (tm && !tm.winner && !tm.missed) { tm.missed = true; this.emitInfo('miss', t); }
    if (tm) { tm.released = true; if (!tm.exited) { tm.exited = true; this.emitInfo('exit', t); } this.done(t); }
  }
  done(t) {
    const tm = this.team;
    this.team = null;
    this.phase = 'wait';
    if (this.queued) { this.queued = false; this.nextAt = t; return; }
    this.nextAt = this.testFirst != null ? Math.max(t, tm.t0 + TEST_EVERY_S) : t + this.r.range(LATER[0], LATER[1]);
  }

  /* ------------------------------------------------------------------ */
  /* THE GIFT                                                            */
  /* ------------------------------------------------------------------ */
  release(w, t, g) {
    const h = w.h, s = h.sp.s, S = Math.max(18, 40 * s), c = h.anchors.chimney;
    const sl = this.team.bodies[3], from = this.attach(sl, 3, SLEIGH.sack, t, g);
    // into the house's row coordinates: the fall is drawn in that row, in front of the house
    const x0 = from[0] + this.env.rowDx(DEPTH) - this.env.rowDx(h.row.depth), y0 = from[1];
    const Tf = clamp(Math.sqrt(Math.max(0, 2 * (c[1] - y0)) / 700), 0.9, 1.5);
    const sprite = buildGift(S);
    const edge = c[1] + 3 * s;                                  // the chimney's top edge (anchor is 6 s above the stack, the cap 3 s)
    this.fall = { w, h, x0, y0, cx: c[0], cy: edge + sprite.h0 * 0.62, edge, Tf, t0: t, S, sprite, dir: this.team.dir, stage: 'fall', fadeT0: null, acc: 0, x: x0, y: y0, ang: 0, sx: 1 };
    this.emitInfo('release', t);
  }
  stepFall(dt, t) {
    const f = this.fall, ok = this.isValid(f.w);
    if (!ok && f.fadeT0 == null) f.fadeT0 = t;                  // the house went dark: the gift fades as it falls, and no line
    if (f.stage === 'fall') {
      const u = clamp((t - f.t0) / f.Tf, 0, 1), e = 1 - (1 - u) * (1 - u);
      f.x = f.x0 + (f.cx - f.x0) * e;
      f.y = f.y0 + (f.cy - f.y0) * u * u;
      f.ang = f.dir * 1.6 * (1 - u) * (1 - u);
      f.sx = u < 0.85 ? 1 : lerp(1, 0.55, (u - 0.85) / 0.15);   // narrows over the last 15% and slips in
      if (!this.shedding) {
        f.acc += dt * GLITTER.giftRate * (this.geo().kind === 'phone' ? 0.5 : 1);
        while (f.acc >= 1) { f.acc--; this.spawn(this.bits, f.x, f.y, this.r.jit(12), -10 + this.r.jit(10), GLITTER.giftLife, f.h.row); }
      }
      if (u >= 1) {
        if (f.fadeT0 != null) { this.fall = null; return; }
        // into the chimney: sequins, one kick to the string, and 450 ms later the gift on the doorstep
        if (!this.shedding) for (let i = 0; i < GLITTER.sequins; i++) {
          const a = -Math.PI / 2 + this.r.jit((35 * Math.PI) / 180), v = this.r.range(60, 120);
          this.spawn(this.bits, f.cx + this.r.jit(3), f.edge - 2, Math.cos(a) * v, Math.sin(a) * v, GLITTER.seqLife, f.h.row, true);
        }
        this.kick(f.h);
        f.stage = 'chimney';
        f.t1 = t;
      }
    } else if (f.stage === 'chimney' && t - f.t1 >= DROP_DELAY_S) {
      this.fall = null;
      if (ok) this.dropGift(f.w, t, false);
    }
  }
  /** One kick to the house's string, 60% of a snowball hit. The bulbs keep their colour and level. */
  kick(h) {
    let n = 0, x = 0, y = 0;
    for (const rp of h.ropes) for (const nd of rp.nodes) { x += nd.x; y += nd.y; n++; }
    if (!n) return;
    x /= n; y /= n;
    for (const rp of h.ropes) shoveRope(rp, x, y, Math.max(90, h.sp.w * 0.6), KICK, 0);
  }
  /** The silver gift as a ParcelWorld body at the doorstep. `still`: reduced motion, it fades in where it rests. */
  dropGift(w, t, still) {
    const h = w.h, s = h.sp.s, S = Math.max(18, 40 * s), sprite = buildGift(S), world = this.env.world(h);
    if (!world) return;
    const door = h.anchors.door, H = sprite.h0;
    const ground = still && SN.RIDGE[h.row.ridge] ? SN.RIDGE[h.row.ridge](door[0]) + 9 * h.row.scale[0] : door[1];
    const y = still ? ground - H / 2 - 1 : door[1] - 30 * s;
    const rec = { w, h, addr: w.addr, label: w.label, net: w.net, forced: w.forced, first: this.team ? this.team.first : false, id: h.id, world, sprite, t0: t, fadeIn: still ? STILL.giftFade : 0.12, fadeT0: null, contact: !!still, landed: false, body: null, off: null };
    const self = this;
    const plugin = {
      house: h, landed: true, born: t, w: S, h: H, gift: true,
      paint(ctx, alpha) {
        const tt = self.env.now();
        const a = alpha * clamp((tt - rec.t0) / rec.fadeIn, 0, 1) * (rec.fadeT0 == null ? 1 : 1 - clamp((tt - rec.fadeT0) / GIFT_FADE_S, 0, 1));
        if (a <= 0) return;
        ctx.globalAlpha = a;
        SN.drawSheet(ctx, sprite, -sprite.ox, -sprite.oy);
      },
    };
    rec.body = world.add('gift', door[0], y, { w: S, h: H }, 0, 0, still ? 0 : (this.r() < 0.5 ? -1.5 : 1.5), plugin);
    if (!still && world.engine) {
      rec.off = (ev) => { for (const p of ev.pairs) if (p.bodyA === rec.body || p.bodyB === rec.body) { rec.contact = true; break; } };
      Events.on(world.engine, 'collisionStart', rec.off);
    }
    this.gifts.push(rec);
  }
  stepGifts(t) {
    for (const g of this.gifts.slice()) {
      if (!g.world.bodies.includes(g.body)) { this.forget(g); continue; }   // swept (a new wallet moved in) or the village was re-seated
      if (g.fadeT0 != null) { if (t - g.fadeT0 >= GIFT_FADE_S) { g.world.remove(g.body); this.forget(g); } continue; }
      if (!g.landed && g.contact) {
        if (!this.isValid(g.w)) { g.fadeT0 = t; g.landed = true; continue; }   // dark before the landing: no gift, no line
        if (this.quiet(t)) continue;                                        // a liquidation started less than 3 s ago: the line waits
        g.landed = true;
        if (g.off) { Events.off(g.world.engine, 'collisionStart', g.off); g.off = null; }
        // one in the whole village: the earlier one fades out over 600 ms
        for (const o of this.gifts) if (o !== g && o.fadeT0 == null) o.fadeT0 = t;
        this.emitInfo('land', t, g);
      }
    }
  }
  forget(g) {
    if (g.off && g.world.engine) Events.off(g.world.engine, 'collisionStart', g.off);
    const i = this.gifts.indexOf(g);
    if (i >= 0) this.gifts.splice(i, 1);
  }
  /** The card line while the silver gift stands at this house (for its current wallet), or null. */
  cardLine(h) {
    if (!h) return null;
    const g = this.gifts.find((o) => o.landed && o.fadeT0 == null && o.h === h && o.addr === h.addr);
    // (a gift whose sum holds a forced fill says so on the card too, as its ticker line does)
    return g ? santaLine({ phase: 'land', winner: true, net: g.net, label: g.label, first: g.first, forced: g.forced }).card : null;
  }

  /* ------------------------------------------------------------------ */
  /* GLITTER: paper squares that only fade                               */
  /* ------------------------------------------------------------------ */
  spawn(list, x, y, vx, vy, life, row, sequin) {
    const phone = this.geo().kind === 'phone', budget = GLITTER.budget * (phone ? 0.5 : 1);
    if (this.trail.length + this.bits.length >= budget) {
      if (!sequin) return;
      // sequins always go: the oldest trail square makes room
      if (this.trail.length) this.trail.shift(); else this.bits.shift();
    }
    list.push({ x, y, vx, vy, age: 0, life, row, sequin: !!sequin, size: this.r.range(1.5, 3), rot: this.r() * Math.PI, col: this.r() < 0.7 ? COL.rim : COL.shade });
  }
  stepGlitter(dt) {
    const wind = this.env.wind();
    const move = (p) => {
      p.age += dt;
      if (p.sequin) p.vy += GLITTER.seqG * dt;
      else { p.vy += GLITTER.g * dt; p.vx += (wind * 0.05 - p.vx) * Math.min(1, dt * 1.25); }   // half the snow's wind
      p.x += p.vx * dt; p.y += p.vy * dt;
    };
    for (const p of this.trail) move(p);
    for (const p of this.bits) move(p);
    if (this.trail.length) this.trail = this.trail.filter((p) => p.age < p.life);
    if (this.bits.length) this.bits = this.bits.filter((p) => p.age < p.life);
  }
  drawGlitter(ctx, list, row) {
    for (const p of list) {
      if (p.row !== row) continue;
      const a = 0.8 * (1 - p.age / p.life);
      if (a <= 0) continue;
      const h = p.size / 2, c = Math.cos(p.rot) * h, s = Math.sin(p.rot) * h;
      ctx.globalAlpha = a;
      ctx.fillStyle = p.col;
      ctx.beginPath();
      ctx.moveTo(p.x + c - s, p.y + s + c); ctx.lineTo(p.x - c - s, p.y - s + c); ctx.lineTo(p.x - c + s, p.y - s - c); ctx.lineTo(p.x + c + s, p.y + s - c);
      ctx.fill();
    }
    ctx.globalAlpha = 1;
  }

  /* ------------------------------------------------------------------ */
  /* DRAW                                                                */
  /* ------------------------------------------------------------------ */
  sprites(g) {
    const key = g.kind + '|' + SN.getDPR().toFixed(4);
    if (this.sprKey !== key) {
      this.sprKey = key;
      this.spr = { deer: buildReindeer(g.k), sleigh: buildSleigh(g.k) };
    }
    return this.spr;
  }
  /** Where a point of a body's sprite is on the stage (sky coordinates, before parallax). */
  attach(b, i, pt, t, g) {
    const tm = this.team, dir = tm.dir, k = g.k;
    const phi = this.pitch(b, g, dir);
    const lx = pt[0] * k, ly = pt[1] * k, c = Math.cos(phi), s = Math.sin(phi);
    return [b.x + dir * (lx * c - ly * s), b.y + this.bob(i, t, g) + (lx * s + ly * c)];
  }
  bob(i, t, g) { return this.team.still ? 0 : 5 * g.k * Math.sin(2 * Math.PI * 0.55 * t - 0.9 * i); }
  lean() { return 0.1 * clamp(this.env.wind() / WIND_CAP, -1, 1); }
  /** Rotation in the body's own (mirrored) frame: the path's slope, plus the wind's lean. */
  pitch(b, g, dir) { return Math.atan(dir * this.slope(g, b.x)) + dir * this.lean(); }
  /** The bodies where they are drawn this frame (the still version stands across the moon). */
  bodies(g) {
    const tm = this.team;
    if (!tm.still) return tm.bodies;
    const lead = g.MX + tm.dir * 95 * g.k;
    return HOME.map((o) => { const x = lead - tm.dir * o * g.k; return { x, y: this.pathY(g, x) }; });
  }

  /** The team and the sleigh's glitter. Called right after the moon. */
  draw(ctx) {
    const tm = this.team;
    if (!tm && !this.trail.length) return;
    const c0 = performance.now();
    const g = this.geo(), t = this.env.now(), dx = this.env.rowDx(DEPTH);
    ctx.save();
    ctx.translate(dx, 0);
    if (this.trail.length) this.drawGlitter(ctx, this.trail, null);
    if (tm && !tm.exited) {
      let alpha = 1;
      if (tm.still) {
        const a = t - tm.t0;
        alpha = a < STILL.fadeIn ? a / STILL.fadeIn : a < STILL.fadeIn + STILL.hold ? 1 : 1 - (a - STILL.fadeIn - STILL.hold) / STILL.fadeOut;
        alpha = clamp(alpha, 0, 1);
      }
      if (alpha > 0) this.drawTeam(ctx, tm, g, t, alpha);
    }
    ctx.restore();
    ctx.globalAlpha = 1;
    this.c0 += performance.now() - c0;
  }
  drawTeam(ctx, tm, g, t, alpha) {
    const S = this.sprites(g), B = this.bodies(g), dir = tm.dir, k = g.k, top = this.env.top() - 6;
    const lean = this.lean(), tilt = Math.tan(0.15 * lean);
    const pts = (b, i, pt) => this.attach(b, i, pt, t, g);
    // threads: one from each reindeer, two from the sleigh, straight up to the frame
    ctx.globalAlpha = alpha;
    ctx.strokeStyle = THREAD;
    ctx.lineWidth = 1;
    ctx.beginPath();
    const thread = (p) => { ctx.moveTo(p[0], p[1]); ctx.lineTo(p[0] + (p[1] - top) * tilt, top); };
    for (let i = 0; i < 3; i++) thread(pts(B[i], i, DEER.top));
    for (const p of SLEIGH.threads) thread(pts(B[3], 3, p));
    ctx.stroke();
    // the sleigh, then the reins, then the reindeer back to front
    this.drawBody(ctx, S.sleigh, B[3], 3, t, g, dir, SLEIGH.cy, null);
    ctx.strokeStyle = REIN_COL;
    ctx.lineWidth = 1.2;
    ctx.beginPath();
    for (let i = 1; i < 4; i++) {
      const a = pts(B[i], i, i === 3 ? SLEIGH.hand : DEER.front), b = pts(B[i - 1], i - 1, DEER.rump);
      const d = Math.hypot(B[i].x - B[i - 1].x, B[i].y - B[i - 1].y), sag = 3 + 0.6 * Math.max(0, REIN[i - 1] * k - d);
      ctx.moveTo(a[0], a[1]);
      ctx.quadraticCurveTo((a[0] + b[0]) / 2, (a[1] + b[1]) / 2 + sag, b[0], b[1]);
    }
    ctx.stroke();
    for (let i = 2; i >= 0; i--) this.drawBody(ctx, S.deer, B[i], i, t, g, dir, DEER.cy, DEER.shoulder);
    ctx.globalAlpha = 1;
  }
  drawBody(ctx, sp, b, i, t, g, dir, cy, shoulder) {
    const k = g.k;
    ctx.save();
    ctx.translate(b.x, b.y + this.bob(i, t, g));
    ctx.scale(dir, 1);
    ctx.rotate(this.pitch(b, g, dir));
    if (shoulder && !this.team.still) {
      // a paper puppet's gallop: 7 degrees either way about the shoulder, 2.2 Hz, 1.1 rad apart
      const a = (7 * Math.PI / 180) * Math.sin(2 * Math.PI * 2.2 * t - 1.1 * i);
      ctx.translate(shoulder[0] * k, shoulder[1] * k);
      ctx.rotate(a);
      ctx.translate(-shoulder[0] * k, -shoulder[1] * k);
    }
    SN.drawSheet(ctx, sp, -sp.ox, cy * k - sp.oy);
    ctx.restore();
  }
  /** In each village row (inside its translate): the gift falling into this row's chimney, its glitter and the sequins. */
  drawRow(ctx, row) {
    const f = this.fall;
    if (!(f && f.h.row === row) && !this.bits.length) return;
    const c0 = performance.now();
    if (this.bits.length) this.drawGlitter(ctx, this.bits, row);
    if (f && f.h.row === row && f.stage === 'fall') {
      const t = this.env.now(), sp = f.sprite;
      const a = f.fadeT0 == null ? 1 : 1 - clamp((t - f.fadeT0) / 0.4, 0, 1);
      if (a > 0) {
        ctx.save();
        ctx.beginPath();
        ctx.rect(f.x - 400, f.edge - 2000, 800, 2000);           // clipped at the chimney's top edge
        ctx.clip();
        ctx.globalAlpha = a;
        ctx.translate(f.x, f.y);
        ctx.rotate(f.ang);
        ctx.scale(f.sx, 1);
        SN.drawSheet(ctx, sp, -sp.ox, -sp.oy);
        ctx.restore();
      }
    }
    ctx.globalAlpha = 1;
    this.c0 += performance.now() - c0;
  }

  /** A still of the sleigh and three reindeer across a moon, for the info panel's 56 x 40 legend (w x h canvas px). */
  drawSample(ctx, w, h) {
    const g = { kind: 'desktop', k: 1 }, S = this.sprites(Object.assign(this.geo(), g));
    const q = 0.2 * (w / 56), dpr = 1;
    ctx.save();
    ctx.fillStyle = '#FCF5E1';
    ctx.beginPath(); ctx.arc(w * 0.52, h * 0.5, h * 0.3, 0, 7); ctx.fill();
    ctx.strokeStyle = 'rgba(190,170,120,0.45)'; ctx.lineWidth = 1 * dpr;
    ctx.stroke();
    const lead = w * 0.5 + 95 * q, y0 = h * 0.47;
    const place = (sp, x, y, cy) => { ctx.save(); ctx.translate(x, y); ctx.scale(q, q); SN.drawSheet(ctx, sp, -sp.ox, cy - sp.oy); ctx.restore(); };
    ctx.strokeStyle = THREAD; ctx.lineWidth = 0.8;
    ctx.beginPath();
    HOME.forEach((o, i) => { const x = lead - o * q, y = y0 + (i === 3 ? 4 : 0) * q * 4; ctx.moveTo(x, y - 6 * q); ctx.lineTo(x, 0); });
    ctx.stroke();
    place(S.sleigh, lead - HOME[3] * q, y0 + 16 * q, SLEIGH.cy);
    for (let i = 2; i >= 0; i--) place(S.deer, lead - HOME[i] * q, y0, DEER.cy);
    ctx.restore();
  }

  /* ------------------------------------------------------------------ */
  /* OUT                                                                 */
  /* ------------------------------------------------------------------ */
  emitInfo(phase, t, gift) {
    const tm = this.team, w = gift ? gift.w : tm && tm.winner;
    const g = this.geo();
    let x = null;
    if (tm && !tm.still && tm.bodies.length) x = tm.bodies[3].x + this.env.rowDx(DEPTH);
    else if (tm) x = g.MX + this.env.rowDx(DEPTH);
    const info = {
      phase, first: gift ? gift.first : !!(tm && tm.first), winner: !!w, forced: !!(w && w.forced),
      addr: w ? w.addr : null, label: w ? w.label : null, net: w ? Math.round(w.net * 100) / 100 : null, id: w ? w.id : null,
      x: x == null ? null : Math.round(x), houseX: w ? Math.round(w.h.wallet.x + this.env.rowDx(w.h.row.depth)) : null,
    };
    this.note(phase, info);
    this.emit(phase, info);
  }
  note(phase, info) {
    this.log.push(Object.assign({ t: +this.env.now().toFixed(2), phase }, info));
    if (this.log.length > 60) this.log.shift();
  }
  /** What he is doing, for window.__sn and the tests. */
  state() {
    const t = this.env.now(), tm = this.team;
    let giftN = 0;
    for (const g of this.gifts) if (g.fadeT0 == null) giftN++;
    return {
      phase: this.phase, nextIn: Number.isFinite(this.nextAt) ? +(this.nextAt - t).toFixed(2) : null, blocked: this.blocked(t), quiet: this.quiet(t),
      dir: tm ? tm.dir : null, winner: tm && tm.winner ? { addr: tm.winner.addr, net: +tm.winner.net.toFixed(2), id: tm.winner.id } : null,
      bodies: tm && !tm.still ? tm.bodies.map((b) => [+(b.x + this.env.rowDx(DEPTH)).toFixed(1), +b.y.toFixed(1)]) : null,
      fall: this.fall ? { stage: this.fall.stage, x: +(this.fall.x + this.env.rowDx(this.fall.h.row.depth)).toFixed(1), y: +this.fall.y.toFixed(1), fading: this.fall.fadeT0 != null } : null,
      gifts: giftN, giftsAll: this.gifts.length, glitter: this.trail.length + this.bits.length, tally: this.tally.size, passes: this.passN,
    };
  }
}
