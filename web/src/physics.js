/* ==========================================================================
   Silent Night: physics
   --------------------------------------------------------------------------
   Everything here is stepped on the stage's fixed 1/60 s clock. Nothing is a
   canned tween.

     ropes      position-based verlet: the light strings
     pendulum   one damped pendulum step, with an angle limit (mobile, bell,
                wreath)
     Roof snow  a height field per roof slope, in columns along the slope
     Parcels    presents and coal: Matter.js rigid bodies with sleeping, one
                small world per village row so rows never touch each other
   ========================================================================== */
import Matter from 'matter-js';
import { SN } from './sn.js';
import './paper.js';

const { lerp, clamp } = SN;
const { Engine, Bodies, Body, Composite, Sleeping } = Matter;

export const STEP = 1 / 60;
export const G_ROPE = 900;       // px/s^2: strings and anything that hangs
export const G_BODY = 1400;      // px/s^2: parcels

/* ------------------------------ ropes ----------------------------------- */
export function makeRope(a, b, o) {
  o = Object.assign({ spacing: 10, slack: 1.09 }, o);
  const dist = Math.hypot(b[0] - a[0], b[1] - a[1]);
  const n = Math.max(3, Math.round((dist * o.slack) / o.spacing));
  const nodes = [];
  for (let i = 0; i <= n; i++) {
    const x = lerp(a[0], b[0], i / n), y = lerp(a[1], b[1], i / n);
    nodes.push({ x, y, px: x, py: y, pin: i === 0 || i === n });
  }
  return { nodes, rest: (dist * o.slack) / n, span: dist, a, b, snapped: false, asleep: false, still: 0 };
}

/** One fixed step. ax(node, i) and ay are accelerations in px/s^2. Returns the largest move. */
export function stepRope(rope, dt, ax, ay, damp) {
  const ns = rope.nodes;
  const d2 = dt * dt;
  let moved = 0;
  for (let i = 0; i < ns.length; i++) {
    const n = ns[i];
    if (n.pin) continue;
    const vx = (n.x - n.px) * damp, vy = (n.y - n.py) * damp;
    n.px = n.x; n.py = n.y;
    n.x += vx + ax(n, i) * d2;
    n.y += vy + ay * d2;
  }
  for (let it = 0; it < 6; it++) {
    for (let i = 0; i < ns.length - 1; i++) {
      const a = ns[i], b = ns[i + 1];
      const dx = b.x - a.x, dy = b.y - a.y;
      const d = Math.hypot(dx, dy) || 0.0001;
      const diff = (d - rope.rest) / d;
      const wa = a.pin ? 0 : b.pin ? 1 : 0.5, wb = b.pin ? 0 : a.pin ? 1 : 0.5;
      a.x += dx * diff * wa; a.y += dy * diff * wa;
      b.x -= dx * diff * wb; b.y -= dy * diff * wb;
    }
  }
  for (let i = 0; i < ns.length; i++) {
    const n = ns[i];
    const m = Math.abs(n.x - n.px) + Math.abs(n.y - n.py);
    if (m > moved) moved = m;
  }
  return moved;
}

/** An impulse written into the previous position of every free node within reach. */
export function shoveRope(rope, x, y, reach, power, vx) {
  let hit = false;
  for (const n of rope.nodes) {
    if (n.pin) continue;
    const dx = n.x - x, dy = n.y - y, d = Math.hypot(dx, dy);
    if (d < reach) {
      const k = (1 - d / reach) * power;
      n.px -= (dx / (d || 1)) * k + (vx || 0) * 0.004 * k;
      n.py -= (dy / (d || 1)) * k;
      hit = true;
    }
  }
  if (hit) { rope.asleep = false; rope.still = 0; }
  return hit;
}

/* ------------------------------ pendulum -------------------------------- */
/**
 * angle'' = -(g / L) sin(angle) + push - damping, clamped to +-limit.
 * o: {ang, vel}. `stiff` = g / L in 1/s^2, `push` in rad/s^2.
 */
export function stepPendulum(o, dt, stiff, push, damp, limit) {
  o.vel += (-stiff * Math.sin(o.ang) + push) * dt;
  o.vel *= Math.exp(-damp * dt);
  o.ang += o.vel * dt;
  if (limit != null) {
    if (o.ang > limit) { o.ang = limit; if (o.vel > 0) o.vel *= -0.25; }
    else if (o.ang < -limit) { o.ang = -limit; if (o.vel < 0) o.vel *= -0.25; }
  }
}

/* ------------------------------ roof snow ------------------------------- */
export const SNOW_COL = 8;        // column width along the slope, px

/** A height field on one roof slope. p0 is the high end, p1 the eave. */
export function makeSlope(a, b, scale, seed) {
  const hi = a[1] <= b[1] ? a : b, lo = hi === a ? b : a;
  const len = Math.hypot(lo[0] - hi[0], lo[1] - hi[1]);
  const n = Math.max(2, Math.round(len / SNOW_COL));
  const hgt = new Float32Array(n);
  let s = seed >>> 0;
  const ang = Math.atan2(lo[1] - hi[1], lo[0] - hi[0]);          // direction of travel downhill
  const tilt = Math.abs(Math.atan2(lo[1] - hi[1], Math.abs(lo[0] - hi[0])));  // 0 flat .. pi/2 wall
  const limit = Math.max(3, (14 - 9 * Math.sin(tilt)) * scale);  // a column lets go above this
  // Each roof starts somewhere between a dusting and nearly full, so the village does not
  // shed its snow all at once: slides are spread over the first ten minutes and stay spread.
  s = (s * 1664525 + 1013904223) >>> 0;
  const fill = 0.15 + (s / 4294967296) * 0.7;
  for (let i = 0; i < n; i++) { s = (s * 1664525 + 1013904223) >>> 0; hgt[i] = limit * fill * (0.75 + (s / 4294967296) * 0.25); }
  return { hi, lo, len, n, hgt, ang, tilt, step: len / n, scale, cap: 14 * scale, limit };
}

/** Deepest and mean depth of a set of slopes. */
export function snowStats(slopes) {
  let sum = 0, n = 0, max = 0;
  for (const sl of slopes) for (let i = 0; i < sl.n; i++) { sum += sl.hgt[i]; n++; if (sl.hgt[i] > max) max = sl.hgt[i]; }
  return { mean: n ? sum / n : 0, max, cols: n };
}

/* ------------------------------ parcels --------------------------------- */
/* Matter works in px and ms. Gravity 1400 px/s^2 = 0.0014 px/ms^2. Velocities
   handed to Matter are px per 1/60 s step. */
export class ParcelWorld {
  constructor() {
    this.engine = Engine.create({ enableSleeping: true, gravity: { x: 0, y: 1, scale: G_BODY / 1e6 } });
    this.engine.positionIterations = 6;
    this.engine.velocityIterations = 4;
    this.bodies = [];           // dynamic bodies, oldest first
    this.statics = new Map();   // key -> static bodies
  }
  setStatics(key, list) {
    const old = this.statics.get(key);
    if (old) Composite.remove(this.engine.world, old);
    if (list && list.length) { Composite.add(this.engine.world, list); this.statics.set(key, list); }
    else this.statics.delete(key);
  }
  static slab(a, b, thick, opt) {
    const len = Math.hypot(b[0] - a[0], b[1] - a[1]);
    const ang = Math.atan2(b[1] - a[1], b[0] - a[0]);
    // the top face of the slab lies on the segment a-b
    const nx = -Math.sin(ang), ny = Math.cos(ang);
    return Bodies.rectangle((a[0] + b[0]) / 2 + nx * thick / 2, (a[1] + b[1]) / 2 + ny * thick / 2, len + 2, thick, Object.assign({ isStatic: true, angle: ang, friction: 0.6 }, opt));
  }
  add(kind, x, y, size, vx, vy, spin, meta) {
    const opt = kind === 'coal'
      ? { restitution: 0.12, friction: 0.7, frictionAir: 0.012, density: 0.004, sleepThreshold: 40 }
      : { restitution: 0.25, friction: 0.5, frictionAir: 0.01, density: 0.002, sleepThreshold: 40 };
    const b = kind === 'coal' || kind === 'wreath'
      ? Bodies.circle(x, y, size, opt)
      : Bodies.rectangle(x, y, size.w, size.h, Object.assign(opt, { chamfer: { radius: 1.2 } }));
    Body.setVelocity(b, { x: vx / 60, y: vy / 60 });
    Body.setAngularVelocity(b, spin / 60);
    b.plugin = Object.assign({ kind, born: 0, fade: 1 }, meta);
    Composite.add(this.engine.world, b);
    this.bodies.push(b);
    return b;
  }
  remove(b) {
    Composite.remove(this.engine.world, b);
    const i = this.bodies.indexOf(b);
    if (i >= 0) this.bodies.splice(i, 1);
  }
  wake(b, vx, vy, spin) {
    Sleeping.set(b, false);
    if (vx != null) Body.setVelocity(b, { x: vx / 60, y: vy / 60 });
    if (spin != null) Body.setAngularVelocity(b, spin / 60);
  }
  /** Put a body to rest where it is (reduced motion: a parcel is shown at rest and stays there). */
  rest(b) { Sleeping.set(b, true); }
  step() {
    if (!this.bodies.length) return;
    let awake = false;
    for (const b of this.bodies) if (!b.isSleeping) { awake = true; break; }
    if (awake) Engine.update(this.engine, 1000 / 60);
  }
  counts() {
    let awake = 0, asleep = 0;
    for (const b of this.bodies) (b.isSleeping ? asleep++ : awake++);
    return { awake, asleep };
  }
  clear() {
    Composite.clear(this.engine.world, false);
    this.bodies = [];
    this.statics.clear();
  }
}

export { clamp, lerp };
