/* ==========================================================================
   Silent Night: the live stage
   --------------------------------------------------------------------------
   Restructured from design/js/live.js. The style frame posed its houses; here
   every house, light, parcel and gust is driven by the relay protocol
   (PROTOCOL.md) through the methods under "DATA IN".

   All coordinates are stage units in CORE space (the village is anchored to the
   bottom; extra sky sits above y = 0). The simulation runs on a fixed 1/60 s
   step with an accumulator, at most 3 steps a frame.

   Drawing lives in draw.js, which adds methods to Stage.prototype.
   ========================================================================== */
import { createTimeline } from 'animejs';
import { SN } from './sn.js';
import './scene.js';
import { STEP, G_ROPE, makeRope, stepRope, shoveRope, stepPendulum, makeSlope, snowStats, ParcelWorld, SNOW_COL } from './physics.js';
import { Aurora } from './aurora.js';
import { Flakes } from './flakes.js';
import { Train } from './train.js';
import { Santa } from './santa.js';
const TRAIN_DROP = 16;   // units the toy train runs below the bank line, so its wagons clear the name stakes
/* F1, the strings shiver with price. The spec asks for one sideways kick to the middle third, 6 + 34 m units/s
   (m = 1 for a move of 0.15% in a second), and aims at a bulb moving about 1.5 units for a 0.02% tick and about
   6 for 0.15%. These strings are short and nearly taut: moving a bulb that far takes a sideways force several
   times gravity, which flings the string up over its pins and lets it whip back (18 units in a third of a
   second, measured), on every lit house once a second. The flash reading counted that as flicker around each
   house (two thirds of everything it found). So the string leans, it is not thrown: each tick tilts gravity
   for the whole string, a0 + a1 m units/s^2 at most (0.6 of gravity for a full tick, so a string always hangs),
   rising and falling smoothly over T seconds (a raised cosine). Ticks come a second apart, so two overlap. */
const SHIVER = { full: 0.0015, min: 0.00002, a0: 120, a1: 420, T: 1.4 };

const { rng, hash, lerp, clamp, STAGE, RIDGE, ROWS, DEPTH, P } = SN;

/* Tunables the brief asks to keep as constants. */
/* Roof snow that arrives without a visible flake, in px of depth per second per column. With the
   flakes that do land this fills a roof to its sliding point in roughly ten minutes, so somewhere
   in the village a roof lets go every several seconds, not every second. */
const ROOF_FILL = 0.009;
export const PUFF_MIN_USD = 0;           // any fill breathes a chimney puff
export const PUFF_GAP_S = 1.5;           // one puff per house in this long; fills in between add to the size of the next
export const PUFF_HOUSES_MAX = 12;       // no new house starts a puff while this many already have one in the air
export const PARCEL_BANK_USD = 150;      // realised PnL a house banks before one parcel drops for the whole sum. Calibrated on a live
                                         // session (22 Dec 2026): $100 gave 8.6 parcels a minute across the village, $150 gives 5.5
export const PARCEL_BANK_MIN = 25, PARCEL_BANK_MAX = 2_000;   // the bank tunes itself between these (see tuneBank)
export const PARCEL_GAP_S = 4;           // per house; the bank keeps growing while it waits, and sets the size
export const PARCEL_VILLAGE_GAP_S = 1;   // one parcel a second across the village
export const PARCEL_TUNE_S = 120;
export const GUST_MIN_USD = 250_000;     // a netted print under this is a breeze, from here it is a gust with a ticker line
export const STAR_MIN_USD = 10_000;      // a liquidation elsewhere on Hyperliquid this large brings a star down
export const PARCELS_PER_HOUSE = 14;     // cap per doorstep; the oldest sinks into the snow
export const MAX_AWAKE_BODIES = 120;
export const MAX_CHUNKS = 60;
export const SPARKS_MAX = 900;           // sparks and glass shards in the air at once, across the whole stage
const SPARK_GAP = [0.08, 0.14];          // seconds between the sparks one critical house sheds: about nine a second
const SPARK_BULB_REST = 1;               // seconds before the same bulb sheds another
export const WIND_CAP = 1100;
const DEG = Math.PI / 180;
const LIMIT = { star: 12 * DEG, letter: 4 * DEG, cloud: 6 * DEG, moon: 3 * DEG, storm: 6 * DEG };
const hash1 = (n) => { const s = Math.sin(n * 127.1) * 43758.5453; return s - Math.floor(s); };
const smooth = (x) => { x = clamp(x, 0, 1); return x * x * (3 - 2 * x); };
const OFF = { level: 0, ember: 0, hue: 'gold', bulbs: 0, hot: 0 };

/* ---------------------------------------------------------------------- */
/* LIGHT: risk band -> level and hue. A pure function of time and seed.    */
/* Large areas (windows, whole houses) never change faster than about      */
/* 2.5 times a second: photosensitivity limit of 3 flashes per second.     */
/* ---------------------------------------------------------------------- */
function beat(t, period, k, lo, hi, share) {
  // a value that steps between `hi` and `lo` on a slow clock. It drops in 60 ms and recovers in 240 ms,
  // which is what a brown-out looks like. The clock is unchanged: still one change per `period` at most.
  const u = t / period + k * 50, slot = Math.floor(u), f = (u - slot) * period;
  const at = (s) => (hash1(s + k * 9) < share ? hi : lo);
  let cur = at(slot), prev = at(slot - 1);
  if (cur === lo && prev === lo && at(slot - 2) === lo) cur = hi;       // never dark for three beats
  return lerp(prev, cur, smooth(f / (cur < prev ? 0.06 : 0.24)));
}
export function lightOf(h, t, reduced) {
  const k = (h.wallet.seed % 1000) / 1000;
  if (h.phase === 'liquidating') {
    const a = t - h.liqT0;
    return { level: lerp(0.7, 0.3, smooth(a / 0.25)), ember: 1, hue: 'red', bulbs: 1, hot: 0 };
  }
  if (h.state === 'dark' || h.state === 'empty') return OFF;
  if (h.state === 'asleep') {
    // Closed everything, but was not liquidated: one window stays on upstairs (`night`, see drawHouseLight)
    // and the string breathes slowly. Dark means liquidated, so asleep must never look dark.
    const f = 1 - smooth((t - h.sinceT) / 1.5);
    return { level: 0.9 * f, ember: 0, hue: 'gold', bulbs: lerp(0.55 + (reduced ? 0 : 0.1 * Math.sin(t * 1.05)), 0.9, f), hot: 0, night: 1 - f };
  }
  // windows come up over 2.5 s for an arrival, 0.9 s when the whole village lights at the start
  const up = h.arriveT == null ? 1 : smooth((t - h.arriveT) / (h.arriveDur || 2.5));
  switch (h.band) {
    case 'uneasy': {
      const dip = reduced ? 1 : beat(t, 0.2, k, 0.5, 1, 0.925);
      return { level: 0.9 * dip * up, ember: 0.18, hue: 'gold', bulbs: 1, hot: 0 };
    }
    case 'danger': {
      const dip = reduced ? 0.85 : beat(t, 0.4, k, 0.38, 1, 0.55);
      return { level: 0.66 * dip * up, ember: 0.8, hue: 'ember', bulbs: 1, hot: 0 };
    }
    case 'critical': {
      if (reduced) return { level: 0.45, ember: 0.9, hue: 'red', bulbs: 1, hot: 0 };
      const lv = beat(t, 0.42, k, 0.3, 1, 0.58);
      return { level: lv * up, ember: 0.7, hue: 'red', bulbs: 1, hot: lv > 0.9 ? 0.5 : 0 };
    }
    case 'calm':
    default:
      return { level: (0.95 + 0.05 * Math.sin(t * 1.1 + k * 40)) * up, ember: 0, hue: 'gold', bulbs: 1, hot: 0 };
  }
}

/* ---------------------------------------------------------------------- */
/* THE STAGE                                                               */
/* ---------------------------------------------------------------------- */
export class Stage {
  constructor(canvas, opt) {
    this.canvas = canvas;
    this.ctx = canvas.getContext('2d');
    this.opt = opt || {};
    this.reduced = !!this.opt.reduced;
    this.hooks = this.opt.hooks || {};
    this.t = 0;
    this.acc = 0;
    this.cam = 0;              // camera pan, -1.8..1.8 of the camera range
    this.camPtr = 0; this.camPtrTo = 0;
    this.camFocus = 0; this.camFocusTo = 0; this.camFocusUntil = 0;
    this.zoom = null;          // push-in on a big liquidation
    this.wind = 0;             // px/s^2, + blows to the right (buys), - to the left (sells)
    this.baseWind = 0;
    this.flow = 0;             // the part of the breeze that comes from who is lifting: buyers or sellers
    this.market = { rate: null, buy: null };   // trades a second and the taker buy share, from the relay's stats
    this.snowU = 0;            // 0 = the lightest fall .. 1 = the heaviest, eased toward trades a second
    this.lastGustT = -9; this.lastBreezeT = -9;
    this.tapeNet = null;
    this.parcelBank = PARCEL_BANK_USD; this.lastParcelT = -9; this.tuneT0 = 0; this.tuneN = 0;
    this.fallers = []; this.lastFallT = -9; this.lastFarRingT = -9;
    this.openT = -99;          // when the lights last came on (setVillage with `opening`)
    this.counts = {};          // how many of each event since the page opened (the log below keeps only the last 60)
    this.skyQueue = []; this.lastSkyT = -9;
    this.comet = null; this.storm = null;
    this.shocks = []; this.lastRingT = -9; this.liqTimes = [];
    this.bell = { ang: 0, vel: 0, strikeT: -9, arcs: [], tolls: 0, prev: 0, voice: 1 };
    this.sparks = []; this.balls = []; this.chunks = []; this.puffs = []; this.flashes = []; this.sinking = [];
    this.seqs = [];
    this.timers = [];
    this.data = { houses: [], far: [] };
    this.houses = []; this.far = []; this.rt = {};
    this.footX = []; this.footOn = [0, 0, 0, 0, 0];
    this.hovered = null; this.pinned = null; this.tether = null; this.marker = null;
    this.drag = null;
    this.lastBallT = -9;
    this.pop = null; this.popSprite = null;
    this.events = [];          // recent events, newest last (for window.__sn)
    this.stats = { steps: 0, frames: 0 };
    this.r = rng(77123);
    this.build();
    /* Santa (santa.js): from time to time he crosses the sky and leaves a silver gift at the house whose wallet
       closed the most profit since his last visit. He tells the page through hooks.santa(phase, info). */
    this.santa = new Santa({
      now: () => this.t, houses: () => this.houses, world: (h) => this.rt[h.plot.row] && this.rt[h.plot.row].world, rowDx: (d) => this.rowDx(d),
      top: () => this.TOPY, wind: () => this.wind, sky: () => !!(this.comet || this.storm), reduced: this.reduced,
      on: (phase, info) => { if (phase === 'land') this.log('santa', { addr: info.addr, net: info.net }); if (this.hooks.santa) this.hooks.santa(phase, info); },
    });
  }
  /** The next pass now (tests, and window.__sn). */
  santaPass() { this.santa.pass(); }

  log(type, o) {
    this.counts[type] = (this.counts[type] || 0) + 1;
    this.events.push(Object.assign({ t: +this.t.toFixed(2), type }, o));
    if (this.events.length > 60) this.events.shift();
  }
  after(delay, fn) { this.timers.push({ at: this.t + delay, fn }); }

  /* ------------------------------------------------------------------ */
  /* BUILD: static sheets and sprites. Runs at start and after a resize. */
  /* ------------------------------------------------------------------ */
  build() {
    SN.configureScene();
    const S = (this.sheets = {});
    this.TOPY = STAGE.FRAME.t - STAGE.YO;
    this.BOTY = STAGE.CH - STAGE.FRAME.b;
    this.sprites = {
      lights: SN.buildLights(), moon: SN.buildMoon(STAGE.MOON.r), flakes: SN.buildFlakes(),
      parcels: SN.buildParcels(), bell: SN.buildBell(),
      stars: [SN.buildStar(18, 1), SN.buildStar(13, 2), SN.buildStar(24, 3), SN.buildStar(10, 4)],
      clouds: [SN.buildCloud(170, 5), SN.buildCloud(120, 6), SN.buildCloud(210, 7)],
      storm: SN.buildCloud(250, 8, true),
      puff: this.buildPuff(), ring: this.buildUnknownRing(), vignette: this.buildVignette(),
    };
    S.sky = SN.buildSky();
    S.peaks = SN.buildPeaks();
    S.farA = SN.buildFar('farA');
    S.farB = SN.buildFar('farB');
    this.bellAt = S.farB.tower.bell;
    S.fore = SN.buildFore(null);
    S.frame = SN.buildFrame();
    S.rows = {};
    this.popSprite = null;
    this.plots = SN.plots();
    this.bands();
    this.buildMobile();
    this.buildTitle();
    this.buildSnow();
    this.seat();
    this.buildLife();
  }

  /* Visible strip of each sheet, in core y, and the snow depth band of each row. */
  bands() {
    const xs = [];
    for (let x = -STAGE.PAD; x <= STAGE.W + STAGE.PAD; x += 40) xs.push(x);
    const span = (fn) => { let lo = 1e9, hi = -1e9; for (const x of xs) { const y = fn(x); if (y < lo) lo = y; if (y > hi) hi = y; } return [lo, hi]; };
    const B = (this.BAND = { sky: [-STAGE.YO, 560], peaks: [320, 580], farA: [440, 660], farB: [250, 760], fore: [span(RIDGE.bank)[0] - 340 * STAGE.FORE, STAGE.CH], rows: {} });
    const n = ROWS.length;
    ROWS.forEach((row, i) => {
      const [lo, hi] = span(RIDGE[row.ridge]);
      const nearer = i > 0 ? span(RIDGE[ROWS[i - 1].ridge])[1] + 70 : STAGE.CH;
      B.rows[row.id] = { houses: [lo - 215 * row.scale[0] - 20, hi + 70], hill: [lo - 60, Math.min(STAGE.CH, nearer + 40)] };
      // flakes are split into depth bands; each row owns the band drawn just in front of it
      const j = n - 1 - i;                               // 0 = back row
      row.z0 = lerp(0.34, 1.01, j / n); row.z1 = lerp(0.34, 1.01, (j + 1) / n);
    });
  }

  buildPuff() {
    const sc = SN.sheetCanvas(26, 26);
    const c = sc.ctx;
    // the shadow the disc throws on what is behind it, so that it reads against snow as well as against sky
    c.fillStyle = 'rgba(8,14,40,0.34)';
    c.beginPath(); c.arc(13.5, 14.3, 11, 0, 7); c.fill();
    c.fillStyle = SN.rgba('#E9F0FB', 1);
    c.beginPath(); c.arc(13, 13, 11, 0, 7); c.fill();
    c.strokeStyle = SN.rgba('#FFFFFF', 0.95); c.lineWidth = 1.1;
    c.beginPath(); c.arc(13, 13, 10.4, Math.PI * 1.05, Math.PI * 1.75); c.stroke();
    sc.canvas.r = 13;
    return sc.canvas;
  }
  buildUnknownRing() {
    // hasStop === null: nobody can say. A blank paper ring where the wreath would hang.
    const sc = SN.sheetCanvas(26, 26);
    const c = sc.ctx;
    c.strokeStyle = SN.rgba(P.mist, 0.55); c.lineWidth = 2.2; c.setLineDash([3.2, 2.6]);
    c.beginPath(); c.arc(13, 13, 8, 0, 7); c.stroke();
    sc.canvas.r = 13;
    return sc.canvas;
  }
  buildVignette() {
    // the corners of the box fall away: painted once, small, stretched over the stage
    const w = 240, h = Math.round((240 * STAGE.H) / STAGE.W);
    const c = document.createElement('canvas');
    c.width = w; c.height = h;
    const g = c.getContext('2d');
    const v = g.createRadialGradient(w / 2, h * 0.52, h * 0.42, w / 2, h * 0.52, h * 1.02);
    v.addColorStop(0, 'rgba(3,5,16,0)');
    v.addColorStop(1, 'rgba(3,5,16,0.5)');
    g.fillStyle = v;
    g.fillRect(0, 0, w, h);
    return c;
  }

  /* ------------------------------------------------------------------ */
  /* SEAT: houses, strings, roofs and far lights from the relay's data.  */
  /* ------------------------------------------------------------------ */
  seat() {
    Object.values(this.rt).forEach((rt) => rt.world.clear());
    this.rt = {};
    const cols = Math.ceil((STAGE.W + STAGE.PAD * 2) / SNOW_COL);
    ROWS.forEach((row) => {
      const fn = RIDGE[row.ridge];
      const ground = new Float32Array(cols), groundY = new Float32Array(cols);
      for (let i = 0; i < cols; i++) groundY[i] = fn(-STAGE.PAD + (i + 0.5) * SNOW_COL) + row.sink + 2;
      const world = new ParcelWorld();
      // the row's snow: one slab every 48 px along the ridge
      const slabs = [];
      for (let x = -STAGE.PAD; x < STAGE.W + STAGE.PAD; x += 48) slabs.push(ParcelWorld.slab([x, fn(x) + 9 * row.scale[0]], [x + 48, fn(x + 48) + 9 * row.scale[0]], 30, { friction: 0.8 }));
      world.setStatics('ground', slabs);
      this.rt[row.id] = { row, ground, groundY, grid: new Int32Array(cols).fill(-1), cols: [], world, houses: [] };
    });
    this.chunks = []; this.puffs = []; this.sparks = []; this.sinking = []; this.seqs = [];
    this.houses = this.plots.map((plot) => this.makeHouse(plot, this.data.houses[plot.id] || null));
    ROWS.forEach((row) => {
      this.sheets.rows[row.id] = SN.buildRow(row, this.houses);
      this.regrid(row.id);
    });
    for (let k = 0; k < 90; k++) this.stepStrings(STEP, 0);       // the first frame already sags
    this.seatFar();
    this.hovered = this.pinned = null;
    this.tether = null;
  }

  syncHouse(h) {
    const d = h.d;
    h.addr = d ? d.addr : null;
    h.label = d && d.addr ? d.name || SN.shortAddr(d.addr) : '';
    h.dist = d && d.risk && d.risk.dist != null ? d.risk.dist * 100 : null;    // protocol sends a fraction
    h.band = h.dist == null ? 'calm' : SN.riskOf(h.dist);
  }

  makeHouse(plot, d) {
    const seed = d && d.addr ? hash(d.addr) : hash('vacant plot ' + plot.id);
    const h = SN.buildHouse(Object.assign({}, plot, { seed, hasStop: false }));
    Object.assign(h, {
      id: plot.id, plot, row: plot.rowRef, d, phase: 'idle', state: d && d.addr ? d.state : 'empty',
      sinceT: this.t - 99, arriveT: null, pennantUntil: -1, liqT0: -99, darkT: -99, lift: 0,
      light: OFF, parcels: [], net: null, stop: { v: undefined, sprite: null, ang: 0, vel: 0, t0: -9 },
      smoke: 0, smokeDue: false, puffT: -9, bank: 0, bankCoin: '', parcelT: -9, arriveDur: 2.5, waveT: null,
      stake: null, sweepT: -9,
    });
    this.syncHouse(h);
    this.stringHouse(h, false);
    // roof snow: one height field per slope steep enough to shed
    h.slopes = h.anchors.roofSlopes.map((sl, i) => makeSlope(sl[0], sl[1], h.sp.s, seed + i * 31));
    this.rt[plot.row].houses.push(h);
    this.houseStatics(h);
    this.setStop(h, d ? d.hasStop : undefined, true);
    return h;
  }

  /* Roof slabs and two kerbs for this house in its row's parcel world. */
  houseStatics(h) {
    const s = h.sp.s, rt = this.rt[h.plot.row];
    const list = h.anchors.roofSlopes.map((sl) => ParcelWorld.slab(sl[0][0] < sl[1][0] ? sl[0] : sl[1], sl[0][0] < sl[1][0] ? sl[1] : sl[0], 5, { friction: 0.35 }));
    const xs = h.anchors.roofSlopes.flat().map((p) => p[0]);
    const door = h.anchors.door[0];
    const left = Math.min(door - 42 * s, Math.min(...xs) - 9 * s), right = Math.max(door + 42 * s, Math.max(...xs) + 9 * s);
    const gy = (x) => RIDGE[h.row.ridge](x) + 9 * h.row.scale[0];
    [left, right].forEach((x) => list.push(ParcelWorld.slab([x - 3 * s, gy(x) - 7 * s], [x + 3 * s, gy(x) - 7 * s], 12 * s, { friction: 0.8 })));
    rt.world.setStatics('h' + h.id, list);
    h.kerb = [left, right];
  }

  /* Light string: ropes clip to clip, bulbs in order from one eave to the other. */
  stringHouse(h, restring) {
    const s = h.sp.s, clips = h.anchors.clips;
    h.ropes = [];
    for (let i = 0; i < clips.length - 1; i++) {
      h.ropes.push(makeRope(clips[i], clips[i + 1], { spacing: Math.max(7.5, 10.5 * s), slack: h.geom.gableFamily ? 1.035 : 1.1 }));
    }
    const rr = rng(h.wallet.seed ^ 0x1234);
    h.bulbs = [];
    h.ropes.forEach((rp) => rp.nodes.forEach((n, i) => {
      if (i === 0 || i === rp.nodes.length - 1) return;
      h.bulbs.push({ n, rp, q: rr(), phase: rr() * 6.28, popped: false, onAt: -1 });
    }));
    const last = h.ropes[h.ropes.length - 1];
    if (!last) return;
    if (h.state === 'dark') {
      // a dark house: one end has come away and the string hangs down the wall
      last.nodes[last.nodes.length - 1].pin = false;
      last.snapped = true;
      h.bulbs.forEach((b) => { b.popped = true; });
    } else if (restring) {
      // a new arrival throws the string back up: the loose end is carried to its clip over 600 ms
      const end = last.nodes[last.nodes.length - 1];
      const from = [last.a[0] + 4 * s, last.a[1] + last.span * 0.9];
      last.nodes.forEach((n, i) => { const u = i / (last.nodes.length - 1); n.x = n.px = lerp(last.a[0], from[0], u); n.y = n.py = lerp(last.a[1], from[1], u); });
      end.pin = true;
      last.carry = { from, to: [last.b[0], last.b[1]], t0: this.t, dur: 0.6 };
      h.bulbs.forEach((b, i) => { b.onAt = this.t + 0.6 + i * 0.06; });
    }
  }

  /* Which roof column is under each 8 px of the row: flakes look their landing up here. */
  regrid(rowId) {
    const rt = this.rt[rowId];
    rt.grid.fill(-1);
    rt.cols = [];
    for (const h of rt.houses) {
      for (const sl of h.slopes) {
        const dx = Math.cos(sl.ang), dy = Math.sin(sl.ang);
        for (let i = 0; i < sl.n; i++) {
          const x = sl.hi[0] + dx * (i + 0.5) * sl.step, y = sl.hi[1] + dy * (i + 0.5) * sl.step;
          const b = Math.floor((x + STAGE.PAD) / SNOW_COL);
          if (b < 0 || b >= rt.grid.length) continue;
          const at = rt.grid[b];
          if (at >= 0 && rt.cols[at].y < y) continue;         // the higher roof catches the flake
          rt.grid[b] = rt.cols.length;
          rt.cols.push({ h, sl, i, x, y });
        }
      }
    }
  }

  /* Far lights: one pinhole per relay slot (plus houses that have no plot on this layout). */
  seatFar() {
    const src = this.data.far || [];
    const extra = (this.data.houses || []).slice(this.plots.length);
    const n = Math.max(src.length + extra.length, (this.far && this.far.length) || 0, 40);
    const spots = SN.farSpots(n + 24);
    this.far = [];
    for (let i = 0; i < src.length; i++) this.far.push(this.farOf(spots[i], src[i], i));
    this.farSpotsPool = spots;
    this.farExtra = extra.map((d, k) => this.farOf(spots[src.length + k], { idx: -1, addr: d.addr, notional: d.notional, dist: d.risk ? d.risk.dist : null, coin: d.risk && d.risk.coin, side: d.risk && d.risk.side, state: d.state === 'lit' ? 'lit' : 'dark', houseId: d.id }, -1));
    this.farDirty = true;
    this.farPaintT = -9;
    this.farSheets = { farA: SN.stageSheet(), farB: SN.stageSheet() };
  }
  farOf(spot, d, idx) {
    spot = spot || { x: -999, y: -999, layer: 'farB', v: 0.5, phase: 0 };
    const f = { idx, x: spot.x, y: spot.y, layer: spot.layer, phase: spot.phase, v: spot.v, twinkle: 0, flashT: -9, onAt: -9 };
    this.syncFar(f, d);
    return f;
  }
  syncFar(f, d) {
    f.d = d;
    f.addr = d.addr || null;
    f.state = d.state === 'lit' && d.addr ? 'lit' : d.state === 'dark' ? 'dark' : 'off';
    f.dist = d.dist == null ? null : d.dist * 100;
    f.band = f.dist == null ? 'calm' : SN.riskOf(f.dist);
    f.hue = f.band === 'critical' ? 'red' : f.band === 'danger' ? 'ember' : 'gold';
    f.watched = !!d.watched;
    const k = clamp(Math.log10(Math.max(1, d.notional || 0) / 20_000) / 3.2, 0, 1);
    f.size = 0.7 + Math.pow(k, 1.6) * 0.95 + (f.watched ? 0.35 : 0);
  }

  /* ------------------------------------------------------------------ */
  /* The mobile: moon, stars, clouds on threads. Each is a pendulum.     */
  /* ------------------------------------------------------------------ */
  buildMobile() {
    const m = (this.mobile = []);
    const kx = STAGE.W / 1920, top = this.TOPY;
    const add = (o) => { o.ang = 0; o.vel = 0; o.kicked = 0; m.push(o); return o; };
    this.moon = add({ kind: 'moon', x: STAGE.MOON.x, len: STAGE.MOON.y - STAGE.MOON.r - top + 8, sprite: this.sprites.moon, depth: DEPTH.moon, twist: 0, band: 0, mass: 6 });
    const stars = [
      [318, 196, 0, 0.2], [470, 300, 1, -0.3], [596, 150, 3, 0.1], [742, 232, 1, 0.25], [1248, 168, 0, -0.15],
      [1352, 318, 2, 0.12], [1492, 214, 3, 0.3], [1210, 392, 3, -0.2], [836, 118, 3, 0], [1160, 96, 1, 0.4],
    ];
    const lift = STAGE.kind === 'phone' ? 40 : 0;         // keep clear of the two title lines
    // a phone on its side whose sky was cut (G4): every thread keeps its place in proportion, len = (y - 30) q
    const cut = STAGE.cut || 0, q = STAGE.q || 1;
    const len = (y) => (cut > 0 ? (y - STAGE.FRAME.t) * q : y + lift - top);
    stars.forEach(([x, y, k, tw], i) => add({ kind: 'star', x: x * kx, len: len(y), sprite: this.sprites.stars[k], depth: 0.07 + (i % 3) * 0.03, twist: tw, band: 0, mass: 1 }));
    const clouds = [[430, 392, 0], [1500, 372, 1], [790, 336, 1], [1296, 262, 2]];
    clouds.forEach(([x, y, k], i) => add({ kind: 'cloud', x: x * kx, len: len(y), sprite: this.sprites.clouds[k], depth: 0.1 + i * 0.02, twist: 0, band: 0, mass: 3 }));
    // a market sell over $1M drags this one across the moon on its pulley
    this.stormCloud = add({ kind: 'storm', x: -400, len: STAGE.MOON.y + 4 - top, sprite: this.sprites.storm, depth: 0.08, twist: 0, band: 0, mass: 3.5, hidden: true });
  }

  /* SILENT NIGHT: cut letters, each on its own thread. */
  buildTitle() {
    const phone = STAGE.kind === 'phone';
    // a phone on its side with more than 120 units of sky cut: the title at 0.8, so it ends left of the bell tower (G4)
    const small = !phone && (STAGE.cut || 0) > 120 ? 0.8 : 1;
    const size = phone ? 118 : 76 * small;
    const font = `600 ${size}px "Fraunces", serif`;
    const lines = phone ? ['SILENT', 'NIGHT'] : ['SILENT NIGHT'];
    const r = rng(1818);
    this.title = [];
    let seedI = 0, x0 = 1e9, x1 = 0, base = 0;
    lines.forEach((text, li) => {
      const sprites = [...text].map((ch) => (ch === ' ' ? null : SN.buildLetter(ch, font, 1900 + seedI++)));
      const gap = size * 0.066, space = size * 0.4;
      const width = sprites.reduce((w, sp) => w + (sp ? sp.adv + gap : space), 0) - gap;
      let x = phone ? (STAGE.W - width) / 2 : 80;
      x0 = Math.min(x0, x);
      base = phone ? STAGE.FRAME.t + 26 + size * 0.74 + li * size * 1.06 : small < 1 ? Math.round(30 + 102 * small) : 132;
      sprites.forEach((sp) => {
        if (!sp) { x += space; return; }
        const drop = r.jit(4.5);
        const o = { kind: 'letter', sprite: sp, x: x + sp.w0 / 2, len: base - sp.asc + drop - (STAGE.FRAME.t - 6), depth: 1.15, twist: r.jit(0.035), band: 1, mass: 1.6, ang: 0, vel: 0, kicked: 0 };
        this.title.push(o);
        this.mobile.push(o);
        x += sp.adv + gap;
      });
      x1 = Math.max(x1, x);
    });
    // where the title ends, in stage units from the top-left of the stage (the HUD hangs the tagline off this)
    this.titleBox = { x0, x1, baseline: base, phone };
  }

  buildSnow() {
    const r = rng(1225);
    const n = STAGE.flakes;
    const W = STAGE.W, PAD = STAGE.PAD;
    this.flakes = [];
    for (let i = 0; i < n; i++) {
      const z = Math.pow(r(), 1.5);                    // 0 far .. 1 near: most flakes are far
      this.flakes.push({
        x: r.range(-PAD, W + PAD), y: r.range(this.TOPY, this.BOTY), z, size: lerp(1.3, 6.4, z) * r.range(0.8, 1.25),
        rot: r() * 6.28, spin: r.jit(2.4), flip: r() * 6.28, flipRate: r.range(1.5, 4.5), sway: r() * 6.28, sprite: r.int(0, 7),
        vx: 0, row: null,
        // which share of the fall this flake belongs to: it is in the air only while the snowfall is at least this heavy
        rank: (i + 0.5) / n, on: true,
      });
    }
    const frac0 = lerp(0.55, 1, this.snowU || 0);
    this.flakes.forEach((f) => { f.on = f.rank < frac0; });
    this.flakes.forEach((f) => this.bandFlake(f));
    // drawn in depth bands: the far ones behind the village, the rest just in front of their own row
    this.flakeGroups = { far: [] };
    ROWS.forEach((row) => { this.flakeGroups[row.id] = []; });
    this.flakes.forEach((f) => (f.row ? this.flakeGroups[f.row.id] : this.flakeGroups.far).push(f));
    this.nearFlakes = [];
    for (let i = 0; i < 16; i++) {
      this.nearFlakes.push({ x: r.range(0, W), y: r.range(this.TOPY, this.BOTY), size: r.range(9, 17), rot: r() * 6.28, spin: r.jit(1.6), flip: r() * 6.28, flipRate: r.range(1, 3), sway: r() * 6.28, sprite: r.int(0, 2), vx: 0 });
    }
    this.landed = 0;
  }
  bandFlake(f) {
    f.row = null;
    for (const row of ROWS) if (f.z >= row.z0 && f.z < row.z1) { f.row = row; break; }
  }

  /* ------------------------------------------------------------------ */
  /* DATA IN: one method per relay message                               */
  /* ------------------------------------------------------------------ */
  setVillage(m, opening) {
    this.data = { houses: m.houses || [], far: m.far || [] };
    this.seat();
    if (opening && !this.reduced) this.lightUp();
    this.log('village', { houses: this.data.houses.length, far: this.data.far.length });
  }
  /** Back to the empty stage the page opens with: no wallet, no far light, nothing in the air that a wallet
   *  caused. Snow, the mobile and the camera are the scene's own and stay. */
  clear() {
    this.data = { houses: [], far: [] };
    this.seat();
    this.shocks = []; this.liqTimes = []; this.flashes = []; this.fallers = []; this.balls = [];
    this.timers = []; this.skyQueue = []; this.tapeNet = null;
    this.zoom = null; this.comet = null; this.storm = null; this.moonDim = 0;
    if (this.stormCloud) this.stormCloud.hidden = true;
    for (const o of this.mobile) if (o.away) o.away = null;
    this.marker = null; this.drag = null; this.pop = null;
    this.market = { rate: null, buy: null };
    // the aurora and the train go back to their resting state, and the flakes of that market's trades are gone
    this.btc = null; this.top = null;
    this.aurora.setSignal(null); this.train.setMarkets(null);
    this.bigFlakes.list = []; this.bigFlakes.pending = null;
    if (this.santa) this.santa.reset('room');     // a flying team and a standing gift go with the village; the tally starts at 0
    this.parcelBank = PARCEL_BANK_USD; this.lastParcelT = -9; this.tuneT0 = this.t; this.tuneN = 0;
    this.openT = -99;
    this.log('cleared', {});
  }
  /* The first scene: the lights come on. Far lights sweep left to right in 1.6 s; houses light largest
     first, 55 ms apart, windows up over 0.9 s and bulbs 30 ms apart. No pennants and no ticker lines. */
  lightUp() {
    const t = (this.openT = this.t);
    const far = (f) => { f.onAt = t + 0.2 + 1.4 * clamp(f.x / STAGE.W, 0, 1); };
    this.far.forEach(far);
    (this.farExtra || []).forEach(far);
    for (const h of this.houses) {
      if (h.state !== 'lit') continue;
      h.arriveT = t + 0.4 + h.id * 0.055;
      h.arriveDur = 0.9;
      h.bulbs.forEach((b, i) => { b.onAt = h.arriveT + i * 0.03; });
    }
    this.farDirty = true;
  }
  /** While the lights are coming on: the share of them that are on so far. null when no opening is running. */
  openShare() {
    const t = this.t;
    if (t - this.openT > 2.4) return null;
    let on = 0, all = 0;
    for (const f of this.far) if (f.state === 'lit') { all++; if (t >= f.onAt) on++; }
    for (const h of this.houses) if (h.state === 'lit') { all++; if (h.arriveT == null || t >= h.arriveT) on++; }
    return all ? on / all : null;
  }
  /** The relay's market readings: trades a second sets the snowfall, the buy share sets the breeze. */
  setMarket(s) {
    const num = (x) => (typeof x === 'number' && Number.isFinite(x) ? x : null);
    this.market = { rate: num(s && s.tradeRate), buy: num(s && s.buyRatio) };
    // BTC's change over 60 s and 2 s colours and lifts the aurora; the five busiest markets are the train's wagons
    this.btc = (s && s.btc) || null; this.top = (s && s.top) || null;
    this.aurora.setSignal(this.btc); this.train.setMarkets(this.top);
  }
  /* The scene's own life, each in its own file: the aurora behind the moon (aurora.js), a large paper snowflake
     for each large trade (flakes.js) and the toy train on the front bank (train.js). Built again with the sheets. */
  buildLife() {
    const phone = STAGE.kind === 'phone', reduced = this.reduced;
    this.aurora = new Aurora({ W: STAGE.W, moon: STAGE.MOON, baseY: 470, skyA: STAGE.SKYA, phone, short: !!STAGE.short, cut: STAGE.cut || 0, reduced });
    this.bigFlakes = new Flakes({
      W: STAGE.W, top: this.TOPY, bottom: this.BOTY, ground: (x) => RIDGE.bank(x), wind: () => this.wind, reduced, flakeUsd: this.flakeUsd, dpr: SN.getDPR, sizeK: phone ? 1.1 : 1, maxAlive: phone || STAGE.short ? 6 : 0,
      onNudge: (deg) => this.mobile.forEach((o) => { if (o.kind === 'star' && !o.away) o.vel += deg * DEG * Math.sqrt((G_ROPE / Math.max(60, o.len)) * 1.2); }),
    });
    this.train = new Train({ W: STAGE.W, ground: (x) => RIDGE.bank(x) + TRAIN_DROP, reduced, phone: phone || !!STAGE.short, dpr: SN.getDPR });   // no train on a phone either way up (G10)
    this.aurora.setSignal(this.btc || null); this.train.setMarkets(this.top || null);
  }
  /** From the relay's hello: the smallest print that makes a snowflake, and the smallest that moves the air. */
  setTape(flakeUsd, tapeUsd) {
    const ok = (x) => typeof x === 'number' && Number.isFinite(x) && x > 0;
    this.flakeUsd = ok(flakeUsd) ? flakeUsd : 50_000;
    this.tapeUsd = ok(tapeUsd) ? tapeUsd : 100_000;
    if (this.bigFlakes) this.bigFlakes.flakeUsd = this.flakeUsd;
  }
  /** Search found this light: a silver star is lowered over it (drawMarker), and a house's bulbs answer in a wave. */
  mark(target) {
    this.marker = Object.assign({ t0: this.t, ang: 0, vel: this.reduced ? 0 : 0.7, len: 200 }, target);
    if (target.house && !this.reduced) target.house.waveT = this.t + 0.45;
  }

  applyRisk(m) {
    for (const [id, dist, uPnl, markPx] of m.houses || []) {
      const d = this.data.houses[id];
      if (!d) continue;
      if (d.risk) { d.risk.dist = dist; d.risk.markPx = markPx; }
      d.uPnl = uPnl;
      const h = this.houses[id];
      if (h && h.d === d) {
        // the mark price of this wallet's riskiest market, against the last one for the same market
        const coin = d.risk ? d.risk.coin : null;
        if (markPx > 0 && h.px0 > 0 && h.pxCoin === coin) this.stringShiver(h, (markPx - h.px0) / h.px0);
        h.px0 = markPx > 0 ? markPx : null; h.pxCoin = coin;
        this.syncHouse(h);
      } else if (!h) this.extraFar(d);
    }
    for (const [idx, dist] of m.far || []) {
      const f = this.far[idx];
      if (!f) continue;
      const band = f.band;
      f.d.dist = dist;
      this.syncFar(f, f.d);
      if (band !== f.band) this.farDirty = true;
    }
    for (const idx of m.active || []) { const f = this.far[idx]; if (f) f.twinkle = this.t; }
  }
  /* The price moved: each swag of the house's string leans (stepStrings applies the push), to the right when it
     rose and to the left when it fell. Bulbs move; nothing changes brightness or colour. Off under reduced
     motion, not for a string somebody is holding, and at most two pushes on a string at a time. */
  stringShiver(h, rel) {
    if (this.reduced || !(Math.abs(rel) >= SHIVER.min) || h.state !== 'lit' || h.phase !== 'idle') return;
    const m = Math.min(1, Math.abs(rel) / SHIVER.full), a = (SHIVER.a0 + SHIVER.a1 * m) * (rel > 0 ? 1 : -1), t = this.t;
    for (const rp of h.ropes) {
      if (rp.snapped || (this.drag && this.drag.rope === rp)) continue;
      const ps = rp.push || (rp.push = []);
      if (ps.length >= 2) continue;
      ps.push({ a, t0: t });
      rp.asleep = false; rp.still = 0;
    }
    this.shivers = (this.shivers || 0) + 1;
  }
  extraFar(d) {
    const f = (this.farExtra || []).find((x) => x.d.houseId === d.id);
    if (!f) return;
    const band = f.band, st = f.state;
    this.syncFar(f, Object.assign(f.d, { addr: d.addr, notional: d.notional, dist: d.risk ? d.risk.dist : null, state: d.state === 'lit' ? 'lit' : 'dark' }));
    if (band !== f.band || st !== f.state) this.farDirty = true;
  }

  applyHouse(d, reason, prev) {
    this.data.houses[d.id] = d;
    const h = this.houses[d.id];
    if (!h) return this.extraFar(d);
    if (reason === 'arrival' || h.addr !== d.addr) return this.moveIn(d, reason === 'arrival');
    const was = h.state;
    h.d = d;
    this.syncHouse(h);
    if (h.phase !== 'liquidating' && d.state !== was) {
      if (d.state === 'dark') this.liquidate(h, null);
      else {
        h.state = d.state;
        h.sinceT = this.t;
        if (d.state === 'lit' && was !== 'lit') { h.arriveT = this.t; h.arriveDur = 2.5; this.stringHouse(h, was === 'dark'); }
        this.log('state', { id: h.id, state: d.state, was });
      }
    }
    // a refresh is applied silently: no animation, no ticker line
    this.setStop(h, d.hasStop, reason === 'refresh');
    // the name stake repaints itself when its text changes (drawStake keys on it)
  }

  /* A new wallet takes the plot. The house is rebuilt from the new address. */
  moveIn(d, announce) {
    const old = this.houses[d.id];
    const rt = this.rt[old.plot.row];
    // The newcomer sweeps the step clean. sink() takes each parcel out of old.parcels, so walk a copy.
    for (const b of old.parcels.slice()) this.sink(rt, b, 1.2);
    // anything else of the old house still in the row's world (a wreath on its way down) goes with it
    for (const b of rt.world.bodies.slice()) if (b.plugin && b.plugin.house === old) rt.world.remove(b);
    old.parcels.length = 0;
    rt.houses.splice(rt.houses.indexOf(old), 1);
    if (this.hovered === old) this.hovered = null;
    if (this.pinned === old) this.pinned = null;
    if (this.marker && this.marker.house === old) this.marker = null;
    if (this.drag && this.drag.house === old) this.letGo();
    const h = this.makeHouse(old.plot, d);
    this.houses[d.id] = h;
    if (this.hooks.replaced) this.hooks.replaced(old, h);
    this.sheets.rows[h.plot.row] = SN.buildRow(h.row, this.houses, this.sheets.rows[h.plot.row]);
    this.regrid(h.plot.row);
    if (h.state === 'lit' && announce) {
      h.arriveT = this.t;
      h.pennantUntil = this.t + 60;
      this.stringHouse(h, true);
      this.after(1.2, () => this.puff(h));
      this.log('arrival', { id: h.id, addr: h.addr });
      if (this.hooks.arrival) this.hooks.arrival(h);
    }
    return h;
  }

  onStop(m) {
    const d = this.data.houses[m.id], h = this.houses[m.id];
    if (d) { d.hasStop = m.hasStop; d.stopPx = m.stopPx; }
    if (h) this.setStop(h, m.hasStop, false);
  }

  /* The stop-loss sign. true: a wreath on the door. false: a bare door. null: unknown, a blank ring. */
  setStop(h, v, silent) {
    if (v === undefined) v = null;
    const st = h.stop;
    if (st.v === v) return;
    const had = st.v === true;
    st.v = v;
    if (v === true) {
      if (!st.sprite) st.sprite = SN.paintWreath(h.sp.s, h.sp.seed);
      st.t0 = silent ? -9 : this.t;                     // hangs in 300 ms with a small swing
      st.ang = silent ? 0 : 0.5 * (h.wallet.seed % 2 ? 1 : -1);
      st.vel = 0;
      if (!silent) { this.log('wreath', { id: h.id, up: true }); if (this.hooks.wreath) this.hooks.wreath(h, true); }
    } else if (had && !silent && h.state === 'lit') {
      // cancelled or filled: the wreath falls off and tumbles down the step
      const p = h.anchors.doorTop, s = h.sp.s, r = this.r;
      const b = this.rt[h.plot.row].world.add('wreath', p[0], p[1], st.sprite.r * 0.62, r.jit(70), -90 - r() * 60, r.jit(7), { house: h, sprite: st.sprite, born: this.t, until: this.t + 4.5, s });
      b.plugin.fall = true;
      this.log('wreath', { id: h.id, up: false });
      if (this.hooks.wreath) this.hooks.wreath(h, false);
    }
  }

  onFar(m) {
    let f = this.far[m.idx];
    if (!f) {
      if (m.idx !== this.far.length) return;
      f = this.farOf(this.farSpotsPool[this.far.length + (this.farExtra ? this.farExtra.length : 0)] || this.farSpotsPool[this.far.length % this.farSpotsPool.length], m, m.idx);
      this.far.push(f);
    } else {
      const was = f.state;
      this.syncFar(f, m);
      if (was === 'lit' && f.state === 'dark' && this.t - f.flashT > 2) f.flashT = this.t;   // unless the liquidation itself just flashed it
    }
    this.data.far[m.idx] = m;
    this.farDirty = true;
  }

  /* A fill by a house wallet. Fills are netted over 300 ms per house, then paid out as smoke and parcels. */
  onFill(m) {
    const h = this.houses[m.id];
    if (!h || h.state !== 'lit' || h.phase === 'liquidating' || m.liq) return;
    if (!h.net) h.net = { pnl: 0, ntl: 0, at: this.t + 0.3, coin: m.coin };
    if (m.synthetic) h.net.syn = true;          // a debug command's fill (live relay with DEBUG=1): what it pays out says so
    h.net.pnl += m.closedPnl || 0;
    h.net.ntl += m.notional || 0;
  }
  flushFills() {
    const t = this.t;
    let smoking = null;                          // the houses with a puff in the air, counted only when one is due
    for (const h of this.houses) {
      const n = h.net;
      if (n && t >= n.at) {
        h.net = null;
        h.smoke += n.ntl; h.smokeDue = true;
        // every closed dollar goes into the house's bank: a wallet that closes $40 at a time still earns its parcel
        h.bank += n.pnl;
        if (n.coin) h.bankCoin = n.coin;
        if (n.syn) h.bankSyn = true;
      }
      if (h.state !== 'lit' || h.phase !== 'idle') continue;
      // any fill puffs, at most once per PUFF_GAP_S; what traded in between sets the size
      if (h.smokeDue && h.smoke >= PUFF_MIN_USD && t - h.puffT >= PUFF_GAP_S) {
        // ...and not while PUFF_HOUSES_MAX other chimneys are already smoking: it waits, and what trades
        // meanwhile adds to its size
        if (!smoking) { smoking = new Set(); for (const q of this.puffs) smoking.add(q.h); }
        if (smoking.size < PUFF_HOUSES_MAX || smoking.has(h)) {
          this.puff(h, h.smoke);
          smoking.add(h);
          h.smoke = 0; h.smokeDue = false; h.puffT = t;
        }
      }
      // one parcel for the whole bank once it is worth one
      if (Math.abs(h.bank) >= this.parcelBank && t - h.parcelT >= PARCEL_GAP_S && t - this.lastParcelT >= PARCEL_VILLAGE_GAP_S) {
        if (this.parcel(h, h.bank, h.bankCoin, !!h.bankSyn)) { this.log('parcel', { id: h.id, usd: Math.round(h.bank) }); h.bank = 0; h.bankSyn = false; h.parcelT = t; this.lastParcelT = t; this.tuneN++; }
      }
    }
    this.tuneBank();
  }
  /* The bank tunes itself so the scene holds its pace in any market: every two minutes, fewer than 6
     parcels across the village halves it, more than 24 doubles it. A parcel's size is set by the amount
     it stands for and never by this, so no amount is misstated. */
  tuneBank() {
    const t = this.t;
    if (!this.houses.some((h) => h.state === 'lit')) { this.tuneT0 = t; this.tuneN = 0; return; }
    if (t - this.tuneT0 < PARCEL_TUNE_S) return;
    const n = this.tuneN, was = this.parcelBank;
    if (n < 6) this.parcelBank = Math.max(PARCEL_BANK_MIN, was / 2);
    else if (n > 24) this.parcelBank = Math.min(PARCEL_BANK_MAX, was * 2);
    this.tuneT0 = t; this.tuneN = 0;
    this.log('bank', { usd: this.parcelBank, was, parcels: n });
  }

  /* A chimney puff: flat discs of tracing paper that rise and lean with the wind. The size says how much
     traded: under $10,000 three small discs, up to $100,000 five, from there seven large ones. A tower has
     no chimney: its puff leaves from the spire, a little smaller. With reduced motion nothing rises: the
     plume stands over the chimney and fades in place. */
  puff(h, usd) {
    if (this.puffs.length > 220) return;
    const [cx, cy] = h.anchors.chimney, s = h.sp.s;
    const [n, k0, rise] = usd == null ? [5, 1.1, 66] : usd < 10_000 ? [3, 0.9, 48] : usd < 100_000 ? [5, 1.1, 66] : [7, 1.45, 92];
    const k = h.sp.kind === 'tower' ? k0 * 0.8 : k0, rk = rise / 62;
    if (this.reduced) {
      for (let i = 0; i < n; i++) this.puffs.push({ h, x: cx + this.r.jit(3 * s), y: cy - (4 + i * 7.5) * s * rk, vx: 0, vy: 0, age: 0, life: 1.9, s, k, rk, still: 0.25 + (0.5 * i) / n });
      this.log('puff', { id: h.id, usd: usd == null ? null : Math.round(usd) });
      if (this.hooks.puff) this.hooks.puff(h, n, usd);
      return;
    }
    for (let i = 0; i < n; i++) this.puffs.push({ h, x: cx + this.r.jit(2 * s), y: cy, vx: this.r.jit(5), vy: -(30 + this.r() * 12) * s * rk, age: -i * 0.22, life: 1.9, s, k, rk });
    this.log('puff', { id: h.id, usd: usd == null ? null : Math.round(usd) });
    if (this.hooks.puff) this.hooks.puff(h, n, usd);
  }

  /* A present (profit) or a lump of coal (loss) pops from the chimney and tumbles down the roof. */
  parcel(h, pnl, coin, forced) {
    const rt = this.rt[h.plot.row], s = h.sp.s, r = this.r;
    let awake = 0;
    Object.values(this.rt).forEach((x) => { awake += x.world.counts().awake; });
    if (awake >= MAX_AWAKE_BODIES) return false;
    const [cx, cy] = h.anchors.chimney;
    // sized by the amount it stands for: under $1,000, to $10,000, to $100,000, to $1M, and over
    const a = Math.abs(pnl), tier = a < 1_000 ? 0 : a < 10_000 ? 1 : a < 100_000 ? 2 : a < 1_000_000 ? 3 : 4;
    const present = pnl > 0;
    let b;
    if (present) {
      const idx = r.int(0, 4), sp = this.sprites.parcels.presents[idx];
      const w = Math.max(9, [15, 18, 22, 27, 32][tier] * s), hh = w * (sp.h0 / sp.w0);
      b = rt.world.add('present', cx, cy - hh, { w, h: hh }, r.jit(40), -220, r.jit(6), { house: h, sprite: sp, w, h: hh, born: this.t, pnl });
    } else {
      const sp = this.sprites.parcels.coal[tier < 1 ? 0 : tier < 3 ? 1 : 2];
      const rad = Math.max(4, [6.5, 7.5, 9, 10.5, 12.5][tier] * s);
      b = rt.world.add('coal', cx, cy - rad, rad, r.jit(40), -220, r.jit(6), { house: h, sprite: sp, rad, born: this.t, pnl });
    }
    h.parcels.push(b);
    if (h.parcels.length > PARCELS_PER_HOUSE) this.sink(rt, h.parcels[0], 0.8);
    if (this.reduced) {
      // reduced motion: no tumble down the roof. The solver runs the fall out of sight (8 s of it at most),
      // and the parcel fades in where it came to rest. "At rest" is every parcel of the row asleep or slow for
      // a third of a second on end: one slow step alone is also the top of a bounce, and the newcomer can knock
      // a parcel that is already on show. Then they are put to rest where they are, so a box that was still
      // tipping over, or rolling down the bank when the 8 s ran out, does not go on moving in view.
      const parcels = () => rt.world.bodies.filter((x) => x.plugin && (x.plugin.kind === 'present' || x.plugin.kind === 'coal'));
      for (let i = 0, calm = 0; i < 480 && calm < 20; i++) { rt.world.step(); calm = parcels().some((x) => !x.isSleeping && x.speed >= 0.3) ? 0 : calm + 1; }
      for (const x of parcels()) rt.world.rest(x);
      b.plugin.still = this.t;
      b.plugin.landed = true;
      if (this.hooks.land) this.hooks.land(present ? 'present' : 'coal', b.position.x + this.rowDx(rt.row.depth), b.plugin.w || b.plugin.rad * 2);
    }
    this.log(present ? 'present' : 'coal', { id: h.id, pnl: Math.round(pnl) });
    if (this.hooks.parcel) this.hooks.parcel(h, pnl, coin, tier, !!forced);
    return true;
  }
  /* A parcel leaves the simulation and sinks into the snow (or is swept away). */
  sink(rt, b, dur) {
    const h = b.plugin.house;
    if (h) { const i = h.parcels.indexOf(b); if (i >= 0) h.parcels.splice(i, 1); }
    rt.world.remove(b);
    this.sinking.push({ row: rt.row, x: b.position.x, y: b.position.y, ang: b.angle, p: b.plugin, t0: this.t, dur });
  }

  /* A large taker order: a breeze, from $250,000 a gust, and above $1M something in the sky. */
  onTape(m) {
    this.bigFlakes.onTape(m);                   // a paper snowflake for the print (flakes.js), from flakeUsd up
    // the relay sends prints from flakeUsd; the air, the sky and the ticker begin at tapeUsd, as they always did
    if (!(m.notional >= (this.tapeUsd || 100_000))) return;
    const sgn = m.side === 'B' ? 1 : -1;        // buys blow left to right, "from the west"
    if (!this.tapeNet) this.tapeNet = { sum: 0, plain: 0, at: this.t + 0.25, mega: 0 };
    if (m.synthetic) this.tapeNet.syn = true;   // a debug command's print (live relay with DEBUG=1)
    this.tapeNet.sum += sgn * m.notional;
    // A liquidation is a forced order. It moves the air like any other print, but it is not somebody's
    // market order: it never puts a comet or a storm cloud in the sky and never writes a "Market buy" line.
    if (m.liq) return;
    this.tapeNet.plain += sgn * m.notional;
    if (m.mega) this.tapeNet.mega = sgn;
  }
  flushTape() {
    const n = this.tapeNet;
    if (n && this.t >= n.at) {
      this.tapeNet = null;
      const ntl = Math.abs(n.sum), sgn = n.sum >= 0 ? 1 : -1;
      if (ntl >= 1 && ntl < GUST_MIN_USD) {
        // a breeze: 40 at $100,000 up to 120 just under a gust, and no ticker line
        if (this.t - this.lastBreezeT >= 0.4) {
          const v = sgn * clamp(40 + (80 * (ntl - 100_000)) / 150_000, 15, 120);
          this.lastBreezeT = this.t;
          this.blow(v);
          this.log('breeze', { v: Math.round(v), usd: Math.round(ntl) });
        }
      } else if (ntl >= GUST_MIN_USD && this.t - this.lastGustT >= 0.4) {
        const v = sgn * clamp(120 + 380 * Math.log10(Math.max(1, ntl / 250_000)), 120, 900);
        this.gust(v);
        this.log('gust', { v: Math.round(v), usd: Math.round(ntl) });
        // the ticker line reports ordinary market orders only: what is left once liquidation prints are taken out
        if (this.hooks.gust && Math.abs(n.plain) >= GUST_MIN_USD) this.hooks.gust(n.plain >= 0 ? 1 : -1, Math.abs(n.plain), !!n.syn);
      }
      if (n.mega && this.skyQueue.length < 3) this.skyQueue.push(n.mega);
    }
    if (this.skyQueue.length && this.t - this.lastSkyT >= 3) {
      this.lastSkyT = this.t;
      const sgn = this.skyQueue.shift();
      if (sgn > 0) { const q = STAGE.q || 1; this.comet = { t0: this.t, dur: 1.4, y0: (150 + this.r() * 70) * q, y1: (110 + this.r() * 90) * q }; }
      else this.storm = { t0: this.t, in: 1.3, hold: 6, out: 1.6 };
      this.log(sgn > 0 ? 'comet' : 'storm', {});
      if (this.hooks.sky) this.hooks.sky(sgn);
    }
  }
  gust(v) {
    this.lastGustT = this.t;
    this.blow(v);
  }
  blow(v) {
    this.wind = clamp(this.wind + v, -WIND_CAP, WIND_CAP);
    this.wakeRopes();
    if (Math.abs(this.wind) > 600) this.houses.forEach((h) => { if (this.r() < 0.5) h.slopes.forEach((sl) => this.release(h, sl, Math.floor(sl.n * 0.4), 0.5)); });
  }
  wakeRopes() { for (const h of this.houses) for (const rp of h.ropes) { rp.asleep = false; rp.still = 0; } }

  /* A liquidation anywhere on Hyperliquid. */
  onLiq(m) {
    const amp = clamp(Math.log10(Math.max(1, m.notional) / 100_000) / 3, 0.3, 1.2);
    if (m.id != null && this.houses[m.id]) {
      const h = this.houses[m.id];
      if (m.fatal) return this.liquidate(h, m);
      // a partial liquidation: the house keeps its light, a few sparks fly and the bell answers softly
      this.sparkBurst(h.wallet.x, h.anchors.top[1] + 20 * h.sp.s, 10, h.row);
      this.strike(0.22, 0.6);
      this.log('liq', { id: h.id, partial: true, usd: Math.round(m.notional) });
      return;
    }
    if (m.farIdx != null && this.far[m.farIdx]) {
      const f = this.far[m.farIdx];
      f.flashT = this.t;                                   // white for 220 ms, then gone (drawFarLights)
      // a ring slow enough to be seen, and a few small sparks. One ring a second at most: in a cascade the
      // hill must not fill with crossing rings (each light still flashes and throws its sparks).
      if (this.t - this.lastFarRingT >= 1) {
        this.lastFarRingT = this.t;
        this.ring(f.x + this.rowDx(DEPTH[f.layer]), f.y, 0.8, 260, null, { speed: 320, crest: 1.6 });
      }
      if (!this.reduced) this.sparkBurst(f.x, f.y, 6, { depth: DEPTH[f.layer] }, 0.5);
      this.strike(0.22, 0.6);
      this.log('liq', { far: f.idx, usd: Math.round(m.notional) });
      if (this.hooks.farOut) this.hooks.farOut(f, m);
      return;
    }
    // somewhere else on Hyperliquid: the bell answers, louder for bigger ones, and a star comes down
    if (m.notional >= STAR_MIN_USD) {
      this.strike(0.08 + 0.14 * clamp(amp, 0, 1), 0.45);
      this.ring(this.bellAt.x + this.rowDx(DEPTH.farB), this.bellAt.y, 0.5 * amp, 220 * amp + 60);
      this.fallStar();
    } else if (this.t - this.bell.strikeT > 1.5) this.strike(0.05, 0);
    this.log('liq', { untracked: true, usd: Math.round(m.notional) });
  }

  /* A wallet with no light on screen was liquidated: one of the hanging silver stars comes off its thread
     and falls behind the far hills. Silver, not warm: warm light is always a wallet in the village. The
     thread hangs empty for 20 s, then a new star is lowered down it. At most one fall per 1.5 s. */
  fallStar() {
    if (this.t - this.lastFallT < 1.5) return false;
    const hung = this.mobile.filter((o) => o.kind === 'star' && !o.away);
    if (!hung.length) return false;
    const o = hung[this.r.int(0, hung.length - 1)];
    this.lastFallT = this.t;
    o.away = { t0: this.t, back: this.t + 20 };
    if (!this.reduced) {
      // it leaves from where it was hanging, with the swing it had
      this.fallers.push({
        sprite: o.sprite, depth: o.depth, x: o.x + Math.sin(o.ang) * o.len, y: this.TOPY - 6 + Math.cos(o.ang) * o.len + o.sprite.r,
        vx: o.vel * o.len * 0.4 + this.wind * 0.03, vy: 0, rot: -o.ang + (o.twist || 0), spin: 4 * (this.r() < 0.5 ? -1 : 1),
      });
    }
    this.log('star', {});
    if (this.hooks.star) this.hooks.star(o.x + this.rowDx(o.depth), o);
    return true;
  }

  /* The house goes dark. Bulbs pop from one eave to the other every 70 ms; when the last
     pops the far clip lets go. The sequence is an anime.js timeline driven by the sim clock. */
  liquidate(h, m) {
    if (h.phase === 'liquidating' || h.state === 'dark' || h.state === 'empty') return;
    h.phase = 'liquidating';
    h.liqT0 = this.t;
    if (this.santa) this.santa.noteLiquidation(this.t);
    h.arriveT = null;
    SN.ensureEmber(h);
    const live = h.bulbs.filter((b) => !b.popped);
    const gap = Math.min(70, 1050 / Math.max(1, live.length));
    const tl = createTimeline({ autoplay: false });
    live.forEach((b, i) => tl.call(() => this.popBulb(h, b), Math.round(i * gap)));
    tl.call(() => this.lightsOut(h, m), Math.round(Math.max(300, live.length * gap + 80)));
    this.seqs.push({ tl, ms: 0 });
    if (h.id < 8 && !this.reduced) this.zoom = { t0: this.t, x: h.wallet.x, y: h.wallet.baseY - 50 * h.sp.s, row: h.row };
    this.log('liquidate', { id: h.id, addr: h.addr, usd: m ? Math.round(m.notional) : null, bulbs: live.length });
    if (this.hooks.liqStart) this.hooks.liqStart(h, m);
    // 0.35 s in, with about a third of the bulbs gone: the ring, the bell and the banner, so that one
    // frame holds the bursting bulb, the shockwave and the name of the wallet
    this.after(0.35, () => this.moment(h, m));
  }
  /* What was liquidated, in dollars: the liquidation itself when the relay sent it, else the house's own record. */
  liqUsd(h, m) {
    if (m) return m.notional;
    const d = h.d || {};
    return d.liquidated && d.liquidated.notional > 0 ? d.liquidated.notional : d.notional || 1e6;
  }
  moment(h, m) {
    if (this.houses[h.id] !== h) return;                 // the plot changed hands in the meantime
    const ntl = this.liqUsd(h, m);
    const amp = clamp(Math.log10(Math.max(1, ntl) / 100_000) / 3, 0.3, 1.2);
    this.ring(h.wallet.x + this.rowDx(h.row.depth), h.wallet.baseY - 40 * h.sp.s, amp, 1500, h);
    this.strike(0.5, 1, ntl);
    this.log('moment', { id: h.id });
    if (this.hooks.liqMoment) this.hooks.liqMoment(h, m, ntl);
  }
  popBulb(h, b) {
    if (b.popped) return;
    b.popped = true;
    const r = this.r, x = b.n.x, y = b.n.y + 3 * h.sp.s;
    this.sparks.push({ kind: 'pop', x, y, vx: 0, vy: 0, row: h.row, life: 0.07 });
    for (let i = 0; i < 6 && this.sparks.length < SPARKS_MAX; i++) {
      const a = r.range(-Math.PI, 0.3), v = r.range(60, 210);
      this.sparks.push({ kind: 'shard', shard: true, x, y, vx: Math.cos(a) * v, vy: Math.sin(a) * v, row: h.row, life: 0.7 });
    }
    b.rp.asleep = false;
    if (this.hooks.pop) this.hooks.pop(h, x + this.rowDx(h.row.depth));
  }
  lightsOut(h, m) {
    h.phase = 'idle';
    h.state = 'dark';
    h.darkT = this.t;
    h.sinceT = this.t;
    h.stake = null;
    h.bulbs.forEach((b) => { b.popped = true; });
    const last = h.ropes[h.ropes.length - 1];
    if (last && !last.snapped) { last.nodes[last.nodes.length - 1].pin = false; last.snapped = true; last.asleep = false; last.carry = null; }
    const ntl = this.liqUsd(h, m);
    // the ring, the bell and the banner went out at 0.35 s (moment): here the house itself goes dark
    h.slopes.forEach((sl) => this.release(h, sl, 0, 0.9));          // both slopes dump at once
    // the shock knocks half the presents downhill; the coal stays
    const rt = this.rt[h.plot.row];
    if (!this.reduced) h.parcels.forEach((b, i) => { if (b.plugin.kind === 'present' && i % 2 === 0) rt.world.wake(b, this.r.sign() * this.r.range(120, 240), -this.r.range(160, 260), this.r.jit(8)); });
    if (h.stop.v === true) this.setStop(h, false, false);
    this.log('dark', { id: h.id, addr: h.addr, snapped: true });
    if (this.hooks.lightOut) this.hooks.lightOut(h, m, ntl);
  }

  /* Shockwave. At most one full ring per 250 ms; three or more inside 2 s roll into a low shiver. */
  ring(x, y, amp, maxR, src, opt) {
    this.liqTimes = this.liqTimes.filter((t) => this.t - t < 2);
    this.liqTimes.push(this.t);
    const cascade = this.liqTimes.length >= 3;
    if (this.reduced) {
      // reduced motion: nothing travels and nothing is shoved. One still ring around the place, for 0.6 s,
      // and at most one a second.
      if (this.t - this.lastRingT < 1) return;
      this.lastRingT = this.t;
      this.shocks.push({ still: true, x, y, t0: this.t, amp: cascade ? Math.min(amp, 0.375) : amp, R: clamp((maxR || 1500) * 0.06, 26, 90) });
      if (this.shocks.length > 6) this.shocks.shift();
      return;
    }
    if (this.t - this.lastRingT < 0.25) return;
    this.lastRingT = this.t;
    this.shocks.push({ x, y, t0: this.t, speed: (opt && opt.speed) || 900, crest: (opt && opt.crest) || 1, amp: cascade ? Math.min(amp, 0.375) : amp, maxR: maxR || 1500, src, hit: new Set(), kicked: new Set() });
    if (this.shocks.length > 6) this.shocks.shift();
    this.wakeRopes();
  }

  /* The bell is a damped pendulum struck by an impulse. */
  strike(A, voice, ntl) {
    const b = this.bell;
    const soon = this.t - b.strikeT < 0.4;
    const amp = soon ? Math.min(0.7, Math.abs(b.ang) + A * 0.3 + 0.0001 + Math.abs(b.vel) / 5.2) : A;
    b.ang = Math.max(Math.abs(b.ang), amp) * (b.ang < 0 ? -1 : 1);
    b.vel = -0.55 * b.ang;
    b.strikeT = this.t;
    b.tolls = 0;
    b.voice = voice;
    b.ntl = ntl || 0;
    if (A >= 0.15) b.arcs.push({ t0: this.t });
    if (b.arcs.length > 4) b.arcs.shift();
    if (voice > 0 && this.hooks.bell) this.hooks.bell(voice, ntl || 0, 0);
  }

  sparkBurst(x, y, n, row, scale) {
    const q = scale || 1;
    // a cascade must not pile sparks up without end: past SPARKS_MAX in the air no new burst is thrown
    n = Math.min(n, SPARKS_MAX - this.sparks.length);
    for (let i = 0; i < n; i++) {
      const a = this.r.range(-Math.PI, 0), v = this.r.range(40, 170) * q;
      this.sparks.push({ kind: 'spark', x, y, vx: Math.cos(a) * v, vy: Math.sin(a) * v, row, life: 0.6, k: this.r.range(0.6, 1.2) * q });
    }
  }

  /* Roof snow lets go: everything from column `from` to the eave loses `frac` and becomes chunks. */
  release(h, sl, from, frac) {
    let vol = 0;
    for (let i = from; i < sl.n; i++) { const d = sl.hgt[i] * frac; sl.hgt[i] -= d; vol += d; }
    if (vol < 2) return 0;
    const n = clamp(Math.round(vol / 5), 4, 9), r = this.r;
    for (let k = 0; k < n && this.chunks.length < MAX_CHUNKS; k++) {
      this.chunks.push({ h, sl, row: h.row, mode: 'slide', s: lerp(from, sl.n, r()) * sl.step, v: r.range(10, 50), x: 0, y: 0, vx: 0, vy: 0, size: r.range(4, 9) * Math.min(1, h.sp.s + 0.25), rot: r() * 6.28, spin: r.jit(5), fade: 1, sprite: r.int(0, 7), lift: 1 + r() * 3 });
    }
    return n;
  }

  /* ------------------------------------------------------------------ */
  /* TOUCH                                                               */
  /* ------------------------------------------------------------------ */
  rowDx(depth) { return -this.cam * STAGE.camRange * depth; }

  /** Find the light-string node nearest a stage point, for dragging. */
  nodeNear(x, y, reach) {
    let best = null, bd = reach || 26;
    for (const h of this.houses) {
      if (h.state === 'empty') continue;
      const dx = this.rowDx(h.row.depth);
      for (const rp of h.ropes) for (let i = 1; i < rp.nodes.length - 1; i++) {
        const n = rp.nodes[i];
        const d = Math.hypot(n.x + dx - x, n.y - y);
        if (d < bd) { bd = d; best = { node: n, rope: rp, house: h }; }
      }
    }
    return best;
  }
  grab(x, y, reach) {
    const hit = this.nodeNear(x, y, reach || 26);
    if (!hit) return false;
    this.drag = hit;
    hit.node.pin = true;
    hit.rope.asleep = false;
    this.moveDrag(x, y);
    return true;
  }
  moveDrag(x, y) {
    const d = this.drag;
    if (!d) return;
    const dx = this.rowDx(d.house.row.depth);
    const lx = x - dx;
    // the string slips out of the fingers when it is pulled further than 1.6 spans from its clips
    const rp = d.rope, far = Math.max(Math.hypot(lx - rp.a[0], y - rp.a[1]), Math.hypot(lx - rp.b[0], y - rp.b[1]));
    if (far > Math.max(60, rp.span * 1.6)) return this.letGo();
    d.node.x = lx; d.node.y = y;
    d.rope.asleep = false; d.rope.still = 0;
  }
  letGo() {
    if (!this.drag) return;
    this.drag.node.pin = false;
    this.drag = null;
  }

  /** Throw a snowball from the front of the stage to a point. Cooldown 150 ms, six in flight. */
  throwSnowball(x, y) {
    if (this.t - this.lastBallT < 0.15 || this.balls.length >= 6) return false;
    this.lastBallT = this.t;
    const W = STAGE.W;
    const x0 = clamp(x + (x < W / 2 ? 160 : -160), 80, W - 80), y0 = this.BOTY - 4, T = 0.5, g = 1500;
    this.balls.push({ x: x0, y: y0, vx: (x - x0) / T, vy: (y - y0) / T - 0.5 * g * T, g, life: T, rot: 0 });
    this.log('snowball', { x: Math.round(x), y: Math.round(y) });
    if (this.hooks.throw) this.hooks.throw();
    return true;
  }
  impact(b) {
    const r = this.r;
    for (let i = 0; i < 12; i++) {
      const a = r.range(-Math.PI, 0), v = r.range(40, 190);
      this.sparks.push({ kind: 'snow', i, x: b.x, y: b.y, vx: Math.cos(a) * v + b.vx * 0.15, vy: Math.sin(a) * v, rot: r() * 6, k: r.range(0.3, 0.8), life: 1.4 });
    }
    // which house is under it? Front rows first.
    const h = this.pick(b.x, b.y, 14);
    for (const o of this.houses) {
      const dx = this.rowDx(o.row.depth);
      for (const rp of o.ropes) shoveRope(rp, b.x - dx, b.y, 90, 7, b.vx);
    }
    if (h) {
      const dx = this.rowDx(h.row.depth), lx = b.x - dx;
      // a roof: that slope's snow comes down
      let best = null, bd = 30;
      h.slopes.forEach((sl) => {
        const mx = (sl.hi[0] + sl.lo[0]) / 2, my = (sl.hi[1] + sl.lo[1]) / 2;
        const d = Math.hypot(lx - mx, b.y - my) - sl.len / 2;
        if (d < bd) { bd = d; best = sl; }
      });
      if (best) this.release(h, best, 0, 0.7);
      // a doorstep: parcels within 40 px wake and hop
      const rt = this.rt[h.plot.row];
      h.parcels.forEach((p) => {
        if (Math.hypot(p.position.x - lx, p.position.y - b.y) < 40) rt.world.wake(p, r.jit(90), -r.range(120, 220), r.jit(6));
      });
      if (h.stop.v === true) h.stop.vel += r.sign() * 3;
    }
    // the bell tower: a soft swing, never the liquidation toll
    const bx = this.bellAt.x + this.rowDx(DEPTH.farB);
    if (Math.abs(b.x - bx) < 26 && b.y > this.bellAt.y - 30 && b.y < this.bellAt.y + 60) {
      this.bell.vel += (b.vx > 0 ? 1 : -1) * 0.12 * 5.2;
      if (this.hooks.bellTap) this.hooks.bellTap();
    }
    if (this.hooks.thud) this.hooks.thud(b.x);
  }

  /** The house under a stage point, front rows first. */
  pick(x, y, pad) {
    pad = pad || 0;
    for (const row of ROWS) {
      const dx = this.rowDx(row.depth), lx = x - dx;
      for (const h of this.rt[row.id].houses) {
        if (Math.abs(lx - h.wallet.x) < h.sp.w / 2 + 4 + pad && y > h.anchors.top[1] - 6 - pad && y < h.wallet.baseY + 12 + pad) return h;
      }
    }
    return null;
  }
  /** The far light nearest a stage point. */
  pickFar(x, y, reach) {
    let best = null, bd = reach || 9;
    for (const f of this.far) {
      if (f.state !== 'lit') continue;
      const d = Math.hypot(f.x + this.rowDx(DEPTH[f.layer]) - x, f.y - y);
      if (d < bd) { bd = d; best = f; }
    }
    return best;
  }
  /** Where a house sits right now, in stage units from the top-left of the stage. */
  houseAnchor(h) {
    return [h.wallet.x + this.rowDx(h.row.depth), (h.wallet.baseY + h.anchors.top[1]) / 2 + STAGE.YO];
  }
  /** Ease the camera toward a stage x for a few seconds (search). */
  focusOn(x, secs) {
    this.camFocusTo = clamp((x - STAGE.W / 2) / (STAGE.W / 2), -1, 1) * 1.1;
    this.camFocusUntil = this.t + (secs || 6);
  }

  /* ------------------------------------------------------------------ */
  /* STEP                                                                */
  /* ------------------------------------------------------------------ */
  /** Advance by real seconds. Returns the number of fixed steps taken. */
  advance(seconds) {
    this.acc = Math.min(this.acc + seconds, STEP * 3);
    let n = 0;
    while (this.acc >= STEP) { this.step(STEP); this.acc -= STEP; n++; }
    this.stats.steps += n;
    return n;
  }

  step(dt) {
    this.t += dt;
    const t = this.t;
    // choreography on the sim clock
    for (const s of this.seqs) { s.ms += dt * 1000; s.tl.seek(Math.min(s.ms, s.tl.duration)); }
    this.seqs = this.seqs.filter((s) => s.ms < s.tl.duration);
    if (this.timers.length) {
      const due = this.timers.filter((x) => t >= x.at);
      this.timers = this.timers.filter((x) => t < x.at);
      due.forEach((x) => x.fn());
    }
    // Wind: the tape sets the breeze. Buyers lifting blows the snow to the right, sellers to the left; with
    // no reading yet the air is still. Gusts and breezes decay back to this.
    const buy = this.market.buy;
    this.flow += ((buy == null ? 0 : clamp((buy - 0.5) * 520, -260, 260)) - this.flow) * Math.min(1, dt * 0.5);
    this.baseWind = this.flow + 20 * Math.sin(t * 0.07);
    this.wind += (this.baseWind - this.wind) * Math.min(1, dt * 0.9);
    // Snowfall: trades a second set how hard it snows (200 a second is the heaviest), eased over about 4 s.
    // With no reading it stays at the floor: 55% of the flakes at 0.85 of the speed. It never stops.
    const rate = this.market.rate;
    this.snowU += ((rate == null ? 0 : clamp(rate / 200, 0, 1)) - this.snowU) * Math.min(1, dt * 0.75);
    this.flushTape();
    this.flushFills();

    // camera: a slow breath, a little of the pointer, and wherever search is looking
    const breath = this.reduced || STAGE.kind === 'phone' ? 0 : Math.sin(t * 0.11) * 0.75;
    this.camPtr += (this.camPtrTo - this.camPtr) * Math.min(1, dt * 2.2);
    if (t > this.camFocusUntil) this.camFocusTo = 0;
    this.camFocus += (this.camFocusTo - this.camFocus) * Math.min(1, dt * 1.6);
    this.cam = clamp(breath + this.camPtr + this.camFocus, -1.8, 1.8);

    this.stepLoose(dt);
    this.stepStrings(dt, this.wind);
    this.stepSnow(dt);
    this.stepRoofs(dt);
    this.stepMobile(dt);
    this.stepBodies(dt);
    this.aurora.step(dt); this.bigFlakes.step(dt); this.train.step(dt);
    this.stepShocks(dt);
    this.santa.step(dt);
    for (let i = 0; i < 5; i++) this.footOn[i] *= Math.exp(-dt / 0.16);
    for (const h of this.houses) {
      const want = h === this.hovered || h === this.pinned ? 1 : 0;
      h.lift += (want - h.lift) * Math.min(1, dt * 12);
    }
    const m = this.marker;
    if (m) {
      // the search star: a pendulum of mass 1 on its thread; over a house it is drawn back up after 4.5 s
      const a = t - m.t0;
      if (!this.reduced && a > 0.3) stepPendulum(m, dt, (G_ROPE / Math.max(60, m.len)) * 1.2, (this.wind / 900) * 0.6, 0.5, LIMIT.star);
      if (m.house && a > 4.9) this.marker = null;
    }
    const opening = t - this.openT < 1.9;
    if (opening) this.farDirty = true;                    // the far lights are still sweeping on
    if (this.farDirty && t - this.farPaintT > (opening ? 0.03 : 0.25)) this.paintFar();
  }

  /* loose bits: ballistic, no collisions */
  stepLoose(dt) {
    for (const p of this.sparks) {
      p.vy += 520 * dt; p.x += p.vx * dt; p.y += p.vy * dt;
      if (p.rot != null) p.rot += dt * 4;
      p.life -= dt;
    }
    this.sparks = this.sparks.filter((p) => p.life > 0 && p.y < STAGE.CH);
    for (const b of this.balls) {
      b.vy += b.g * dt; b.x += b.vx * dt; b.y += b.vy * dt; b.rot += dt * 9; b.life -= dt;
      if (b.life <= 0) { this.impact(b); b.dead = true; }
    }
    this.balls = this.balls.filter((b) => !b.dead);
    // chimney puffs rise, slow, and lean with the wind
    for (const p of this.puffs) {
      p.age += dt;
      if (p.age < 0 || p.still != null) continue;
      p.vx += (this.wind * 0.11 - p.vx * 0.8) * dt;
      p.vy += (-18 * p.s * p.rk - p.vy) * 1.2 * dt;
      p.x += (p.vx + Math.sin(p.age * 5 + p.y) * 4 * p.s) * dt;
      p.y += p.vy * dt;
    }
    this.puffs = this.puffs.filter((p) => p.age < p.life);
    // falling stars: gravity 600, spin 4 rad/s, drawn behind the hills so they are gone once they pass the ridge
    if (this.fallers.length) {
      for (const f of this.fallers) { f.vy += 600 * dt; f.x += f.vx * dt; f.y += f.vy * dt; f.rot += f.spin * dt; }
      this.fallers = this.fallers.filter((f) => f.y < RIDGE.farB(f.x) + 160);
    }
    this.sinking = this.sinking.filter((s) => this.t - s.t0 < s.dur);
    // Critical houses shed sparks: about nine a second from a house, and no bulb twice inside a second.
    // A spark passing a spot is a small flash there, so the pace is what keeps any one spot under three
    // a second (at thirty a second from a house, spots under the eaves were crossed six times a second).
    if (!this.reduced) {
      for (const h of this.houses) {
        if (h.state !== 'lit' || h.band !== 'critical' || h.phase !== 'idle') continue;
        if (this.t < (h.sparkDue || 0) || this.sparks.length >= 220) continue;
        h.sparkDue = this.t + SPARK_GAP[0] + this.r() * (SPARK_GAP[1] - SPARK_GAP[0]);
        for (let tries = 0; tries < 3; tries++) {
          const b = h.bulbs[this.r.int(0, h.bulbs.length - 1)];
          if (!b || b.popped || this.t - (b.sparkT == null ? -9 : b.sparkT) < SPARK_BULB_REST) continue;
          b.sparkT = this.t;
          this.sparks.push({ kind: 'spark', x: b.n.x, y: b.n.y + 3, vx: this.r.jit(40), vy: -this.r() * 40, row: h.row, life: 0.6, k: 0.8 });
          break;
        }
      }
    }
    // comet and storm cloud
    if (this.comet && this.t - this.comet.t0 > this.comet.dur + 0.6) this.comet = null;
    const st = this.storm, sc = this.stormCloud;
    if (st) {
      const a = this.t - st.t0, park = STAGE.MOON.x - 96, off = STAGE.W + 420;
      sc.hidden = false;
      if (a < st.in) sc.x = lerp(off, park, smooth(a / st.in));
      else if (a < st.in + st.hold) sc.x = park;
      else if (a < st.in + st.hold + st.out) sc.x = lerp(park, -420, smooth((a - st.in - st.hold) / st.out));
      else { this.storm = null; sc.hidden = true; }
      this.moonDim = a < st.in ? smooth(a / st.in) : a < st.in + st.hold ? 1 : 1 - smooth((a - st.in - st.hold) / st.out);
    } else this.moonDim = 0;
  }

  stepStrings(dt, wind) {
    const t = this.t;
    for (const h of this.houses) {
      if (h.state === 'empty') continue;
      for (let ri = 0; ri < h.ropes.length; ri++) {
        const rp = h.ropes[ri];
        if (rp.carry) {
          // re-stringing: the loose end rides up to its clip on an arc
          const c = rp.carry, u = clamp((t - c.t0) / c.dur, 0, 1), e = smooth(u), end = rp.nodes[rp.nodes.length - 1];
          end.px = end.x; end.py = end.y;
          end.x = lerp(c.from[0], c.to[0], e);
          end.y = lerp(c.from[1], c.to[1], e) - Math.sin(Math.PI * u) * rp.span * 0.35;
          if (u >= 1) { rp.carry = null; end.x = c.to[0]; end.y = c.to[1]; }
          rp.asleep = false;
        }
        if (rp.asleep) {
          if (Math.abs(wind - rp.sleptAt) > 28) { rp.asleep = false; rp.still = 0; } else continue;
        }
        // the price's lean (stringShiver): each push rises and falls over SHIVER.T, with no jump at either end
        let push = 0;
        const ps = rp.push;
        if (ps && ps.length) {
          if (rp.snapped) ps.length = 0;
          for (let k = ps.length - 1; k >= 0; k--) { const u = (t - ps[k].t0) / SHIVER.T; if (u >= 1) ps.splice(k, 1); else push += ps[k].a * 0.5 * (1 - Math.cos(6.2832 * u)); }
        }
        const leaning = !!(ps && ps.length);
        const moved = stepRope(rp, dt, (n, i) => wind * (0.7 + 0.3 * Math.sin(i * 1.7 + ri + t * 5)) + push, G_ROPE, 0.985);
        // strings sleep when still, and wake when the wind changes
        if (moved < 0.03 && !leaning && !rp.carry && !(this.drag && this.drag.rope === rp)) { if (++rp.still > 45) { rp.asleep = true; rp.sleptAt = wind; } } else rp.still = 0;
      }
    }
  }

  stepSnow(dt) {
    const wind = this.wind, W = STAGE.W, PAD = STAGE.PAD, top = this.TOPY, bot = this.BOTY;
    const camPx = this.cam * STAGE.camRange;
    const r = this.r;
    const speed = lerp(0.85, 1.5, this.snowU), frac = lerp(0.55, 1, this.snowU);
    this.snowFrac = frac;
    for (const f of this.flakes) {
      if (!f.on) {
        // the fall got heavier: this flake joins it from above the box, never out of thin air
        if (f.rank >= frac) continue;
        f.on = true; f.y = top - 10 - r() * 260; f.x = r.range(-PAD, W + PAD);
      }
      // tumbling scraps: the wind carries near ones further and spins them up
      const drift = lerp(0.05, 0.16, f.z);
      f.vx += (wind * drift - f.vx) * Math.min(1, dt * 2.5);
      f.sway += dt * 1.3;
      const py = f.y;
      f.x += (Math.sin(f.sway) * 9 + f.vx) * dt;
      f.y += lerp(16, 58, f.z) * speed * dt;
      f.rot += (f.spin + f.vx * 0.012) * dt;
      f.flip += f.flipRate * (1 + Math.abs(f.vx) * 0.004) * dt;
      if (f.x < -PAD - 20) f.x += W + PAD * 2 + 40;
      if (f.x > W + PAD + 20) f.x -= W + PAD * 2 + 40;
      const row = f.row;
      if (row) {
        // does it land? Roof first, then the ground of its own row.
        const rt = this.rt[row.id];
        const lx = f.x - camPx * lerp(0.2, 1, f.z) + camPx * row.depth;
        const b = Math.floor((lx + PAD) / SNOW_COL);
        if (b >= 0 && b < rt.grid.length) {
          const ci = rt.grid[b];
          if (ci >= 0) {
            const c = rt.cols[ci], sy = c.y - c.sl.hgt[c.i];
            if (py < sy && f.y >= sy && c.h.state !== 'empty' && r() < 0.35) {
              c.sl.hgt[c.i] = Math.min(c.sl.cap, c.sl.hgt[c.i] + 0.6);
              this.landed++;
              f.y = top - 10; f.x = r.range(-PAD, W + PAD);
              if (f.rank >= frac) f.on = false;            // the fall got lighter: it does not come round again
              continue;
            }
          }
          const gy = rt.groundY[b] - rt.ground[b];
          if (py < gy && f.y >= gy && r() < 0.35) {
            rt.ground[b] = Math.min(7 * row.scale[0], rt.ground[b] + 0.5);
            this.landed++;
            f.y = top - 10; f.x = r.range(-PAD, W + PAD);
            if (f.rank >= frac) f.on = false;
            continue;
          }
        }
      }
      if (f.y > bot + 10) { f.y = top - 10; if (f.rank >= frac) f.on = false; }
    }
    for (const f of this.nearFlakes) {
      f.vx += (wind * 0.24 - f.vx) * Math.min(1, dt * 2.5);
      f.sway += dt * 1.3;
      f.x += (Math.sin(f.sway) * 9 + f.vx) * dt;
      f.y += 96 * speed * dt;
      f.rot += f.spin * dt; f.flip += f.flipRate * dt;
      if (f.y > bot + 10) f.y = top - 20;
      if (f.x < -PAD - 20) f.x += W + PAD * 2 + 40;
      if (f.x > W + PAD + 20) f.x -= W + PAD * 2 + 40;
    }
  }

  /* Roof snow: slow settling from the snowfall, slides when a column is overloaded, and the chunks that come off. */
  stepRoofs(dt) {
    const r = this.r;
    this.roofTick = (this.roofTick || 0) + 1;
    if (this.roofTick % 6 === 0) {
      const k = dt * 6;
      for (const h of this.houses) {
        if (h.state === 'empty') continue;
        for (const sl of h.slopes) {
          let let_go = -1;
          for (let i = 0; i < sl.n; i++) {
            sl.hgt[i] = Math.min(sl.cap, sl.hgt[i] + ROOF_FILL * k * (0.5 + r()));  // the fall you cannot see flake by flake
            if (i > 0) { const d = (sl.hgt[i - 1] - sl.hgt[i]) * 0.02; sl.hgt[i - 1] -= d; sl.hgt[i] += d; }   // it creeps toward the eave
            if (let_go < 0 && sl.hgt[i] > sl.limit) let_go = i;
          }
          if (let_go >= 0) { this.release(h, sl, let_go, 0.7); this.log('slide', { id: h.id }); }
        }
      }
      // ground drifts flatten a little
      for (const row of ROWS) {
        const g = this.rt[row.id].ground;
        for (let i = 1; i < g.length; i++) { const d = (g[i - 1] - g[i]) * 0.04; g[i - 1] -= d; g[i] += d; }
      }
    }
    for (const c of this.chunks) {
      const sl = c.sl;
      c.rot += c.spin * dt;
      if (c.mode === 'slide') {
        // a = g (sin - 0.25 cos): slides if the roof is steep enough, creeps if it is not
        const a = Math.max(40, G_ROPE * (Math.sin(sl.tilt) - 0.25 * Math.cos(sl.tilt)));
        c.v += a * dt; c.s += c.v * dt;
        const dx = Math.cos(sl.ang), dy = Math.sin(sl.ang);
        c.x = sl.hi[0] + dx * c.s; c.y = sl.hi[1] + dy * c.s - c.lift;
        if (c.s >= sl.len) { c.mode = 'air'; c.vx = dx * c.v; c.vy = dy * c.v; }
      } else if (c.mode === 'air') {
        c.vy += G_ROPE * dt; c.x += c.vx * dt; c.y += c.vy * dt;
        const gy = RIDGE[c.row.ridge](c.x) + c.row.sink + 3;
        if (c.y >= gy) {
          c.y = gy; c.mode = 'rest'; c.t0 = this.t; c.spin = 0;
          const rt = this.rt[c.row.id], b = Math.floor((c.x + STAGE.PAD) / SNOW_COL);
          if (b >= 0 && b < rt.ground.length) rt.ground[b] = Math.min(9 * c.row.scale[0], rt.ground[b] + 1.6);
        }
      } else c.fade = 1 - (this.t - c.t0) / 2;            // lands on the ridge and fades in 2 s
    }
    this.chunks = this.chunks.filter((c) => c.fade > 0 && c.y < STAGE.CH + 40);
  }

  stepMobile(dt) {
    const t = this.t;
    this.mobile.forEach((o, i) => {
      if (o.hidden) return;
      if (o.away && t >= o.away.back + 1.2) o.away = null;          // the new star has been lowered into place
      const stiff = (G_ROPE / Math.max(60, o.len)) * 1.2;
      const push = (this.wind / 900) * (0.6 / o.mass) * (1 + 0.4 * Math.sin(t * 0.9 + i)) + 0.02 * Math.sin(t * (0.5 + (i % 5) * 0.07) + i * 1.9);
      stepPendulum(o, dt, stiff, push, 0.5, LIMIT[o.kind]);
    });
    // the bell: angle'' = -(w^2 + c^2) angle - 2 c angle', which rings down as cos(5.2 t) e^(-0.55 t)
    const b = this.bell;
    b.prev = b.ang;
    b.vel += (-(5.2 * 5.2 + 0.55 * 0.55) * b.ang - 2 * 0.55 * b.vel) * dt;
    b.ang += b.vel * dt;
    if (b.prev * b.ang < 0 && Math.abs(b.vel) > 0.5 && b.tolls < 2 && b.voice > 0) {
      // sound fires at each zero crossing, at most three per toll (the strike is the first)
      b.tolls++;
      if (this.hooks.bell) this.hooks.bell(b.voice * Math.pow(0.55, b.tolls), b.ntl, b.tolls);
    }
    b.arcs = b.arcs.filter((a) => t - a.t0 < 0.5);
    // wreaths swing on their nail
    for (const h of this.houses) {
      const st = h.stop;
      if (st.v !== true) continue;
      stepPendulum(st, dt, 60, this.wind / 2600, 1.6, 0.9);
    }
  }

  stepBodies(dt) {
    for (const id in this.rt) {
      const rt = this.rt[id];
      rt.world.step();
      for (const b of rt.world.bodies.slice()) {
        const p = b.plugin;
        if (b.position.y > STAGE.CH + 80 || b.position.x < -STAGE.PAD - 80 || b.position.x > STAGE.W + STAGE.PAD + 80) { this.sink(rt, b, 0.01); continue; }
        if (p.fall && this.t > p.until) { this.sink(rt, b, 0.8); continue; }
        if (!p.landed && b.speed < 0.6 && this.t - p.born > 0.4) {
          p.landed = true;
          if (this.hooks.land && p.kind !== 'wreath') this.hooks.land(p.kind, b.position.x + this.rowDx(rt.row.depth), p.w || p.rad * 2);
          else if (this.hooks.rustle && p.kind === 'wreath') this.hooks.rustle();
        }
      }
    }
  }

  stepShocks(dt) {
    const t = this.t;
    for (const s of this.shocks) {
      if (s.still) continue;
      const R = (t - s.t0) * s.speed;
      // the mobile is kicked by 1 / mass when the ring reaches it
      this.mobile.forEach((o, i) => {
        if (s.kicked.has(i) || o.hidden) return;
        const ox = o.x, oy = this.TOPY + o.len;
        const d = Math.hypot(ox - s.x, oy - s.y);
        if (R >= d && d < s.maxR) { s.kicked.add(i); o.vel += (ox >= s.x ? 1 : -1) * (0.5 / o.mass) * s.amp; }
      });
      // houses: strings are shoved outward, and nearby roofs let go
      for (const h of this.houses) {
        if (s.hit.has(h.id) || h === s.src) continue;
        const dx = this.rowDx(h.row.depth), hx = h.wallet.x + dx, hy = h.wallet.baseY - 40 * h.sp.s;
        const d = Math.hypot(hx - s.x, hy - s.y);
        if (R < d || d > s.maxR) continue;
        s.hit.add(h.id);
        const k = s.amp * Math.max(0, 1 - d / s.maxR);
        for (const rp of h.ropes) shoveRope(rp, s.x - dx, s.y, d + h.sp.w, 5 * k, 0);
        if (d < 520 * s.amp && this.r() < 0.7) h.slopes.forEach((sl) => this.release(h, sl, Math.floor(sl.n * 0.3), 0.6));
        if (h.stop.v === true) h.stop.vel += (hx > s.x ? 1 : -1) * 4 * k;
      }
    }
    this.shocks = this.shocks.filter((s) => (s.still ? t - s.t0 < 0.6 : (t - s.t0) * s.speed < s.maxR + 200));
    if (this.zoom && t - this.zoom.t0 > 3.2) this.zoom = null;
  }

  /* Far lights live in one sheet per hill, repainted only when one changes state. */
  paintFar() {
    this.farDirty = false;
    this.farPaintT = this.t;
    const L = this.sprites.lights, YO = STAGE.YO;
    ['farA', 'farB'].forEach((layer) => {
      const sc = this.farSheets[layer], ctx = sc.ctx;
      ctx.save();
      ctx.setTransform(1, 0, 0, 1, 0, 0);
      ctx.clearRect(0, 0, sc.canvas.width, sc.canvas.height);
      ctx.restore();
      const paint = (f) => {
        if (f.layer !== layer || f.state !== 'lit' || this.t < f.onAt) return;
        const k = (layer === 'farA' ? 0.7 : 0.95) * f.size;
        SN.stamp(ctx, L.far[f.hue], f.x, f.y, k, f.band === 'danger' ? 0.8 : 1);
        if (f.watched) {
          // a wallet a visitor asked for: ringed so it can be found again
          ctx.globalAlpha = 0.9; ctx.strokeStyle = SN.rgba(P.cream, 0.85); ctx.lineWidth = 1;
          ctx.beginPath(); ctx.arc(f.x, f.y, 5.5, 0, 7); ctx.stroke();
        }
      };
      this.far.forEach(paint);
      (this.farExtra || []).forEach(paint);
      ctx.globalAlpha = 1;
    });
    void YO;
  }

  /* ------------------------------------------------------------------ */
  /* What the scene is doing, for window.__sn.state()                    */
  /* ------------------------------------------------------------------ */
  summary() {
    const by = { lit: 0, dark: 0, asleep: 0, empty: 0, liquidating: 0 };
    const bands = { calm: 0, uneasy: 0, danger: 0, critical: 0 };
    let nodes = 0, ropes = 0, ropesAsleep = 0, snapped = 0, bulbs = 0, bulbsPopped = 0, wreaths = 0;
    const slopes = [];
    for (const h of this.houses) {
      by[h.phase === 'liquidating' ? 'liquidating' : h.state]++;
      if (h.state === 'lit') bands[h.band]++;
      if (h.stop.v === true) wreaths++;
      for (const rp of h.ropes) { nodes += rp.nodes.length; ropes++; if (rp.asleep) ropesAsleep++; if (rp.snapped) snapped++; }
      for (const b of h.bulbs) { bulbs++; if (b.popped) bulbsPopped++; }
      slopes.push(...h.slopes);
    }
    let awake = 0, asleep = 0;
    Object.values(this.rt).forEach((rt) => { const c = rt.world.counts(); awake += c.awake; asleep += c.asleep; });
    const roof = snowStats(slopes);
    let ground = 0, gmax = 0, gn = 0;
    Object.values(this.rt).forEach((rt) => { for (const v of rt.ground) { ground += v; gn++; if (v > gmax) gmax = v; } });
    const farBy = { lit: 0, dark: 0, off: 0 };
    this.far.forEach((f) => farBy[f.state]++);
    return {
      t: +this.t.toFixed(2), layout: STAGE.kind, stage: [STAGE.W, STAGE.H], housesByState: by, bands,
      far: Object.assign(farBy, { watched: this.far.filter((f) => f.watched).length }),
      strings: { ropes, nodes, asleep: ropesAsleep, snapped, bulbs, bulbsPopped },
      flakes: this.flakes.length + this.nearFlakes.length, flakesFalling: this.flakes.filter((f) => f.on).length + this.nearFlakes.length,
      snow01: +this.snowU.toFixed(3), market: this.market, parcelBank: this.parcelBank, counts: Object.assign({}, this.counts),
      starsAway: this.mobile.filter((o) => o.away).length,
      bodies: { awake, asleep, sinking: this.sinking.length },
      snow: { roofMean: +roof.mean.toFixed(2), roofMax: +roof.max.toFixed(2), roofColumns: roof.cols, groundMean: +(gn ? ground / gn : 0).toFixed(3), groundMax: +gmax.toFixed(2), chunks: this.chunks.length, landed: this.landed },
      wind: Math.round(this.wind), bell: +this.bell.ang.toFixed(3), shocks: this.shocks.length, sparks: this.sparks.length, puffs: this.puffs.length, balls: this.balls.length,
      wreaths, cam: +this.cam.toFixed(2),
      mobile: { moon: +(this.moon.ang / DEG).toFixed(2), maxLetter: +(Math.max(...this.title.map((o) => Math.abs(o.ang))) / DEG).toFixed(2) },
    };
  }
}
