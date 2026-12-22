/* ==========================================================================
   Silent Night: large paper snowflakes for large trades (spec F3)
   --------------------------------------------------------------------------
   One six-armed cut-paper snowflake falls through the picture for each large
   trade the relay reports (a `tape` message), in front of the houses, lands on
   the snow at the front, rests 8 s and fades over 2 s. The x position means
   nothing. Cool white paper, not a light: no glow, no additive blending.

   Integration surface (everything the Stage has to do):

     construct   new Flakes({ W, top, bottom, ground, wind, reduced, flakeUsd, onNudge, dpr })
                 W         stage width in units
                 top       y of the top of the picture inside the mat (a flake starts 20 above it)
                 bottom    y of the lowest visible snow (the mat's top edge at the bottom)
                 ground    (x) => y of the front snow bank, RIDGE.bank
                 wind      () => the stage's wind in units/s^2 (stage.wind)
                 reduced   true: no flakes at all, no nudge
                 flakeUsd  smallest trade that makes a flake (default 50000; the relay's tapeUsd can set it)
                 onNudge   (degrees) => void, called for a print from $100,000 up to $250,000: +1.2 for a buy,
                           -1.2 for a sell. The stage pushes the hanging stars with it, for example
                           (deg) => this.mobile.forEach((o) => { if (o.kind === 'star') o.vel += deg * DEG * K; })
                 dpr       () => backing pixels per unit (SN.getDPR), for the cached sprites
     onTape      flakes.onTape({ notional, side })   side is 'B' (buy) or 'A' (sell), as in the `tape` message
     step        flakes.step(dt)                     fixed 1/60 s step
     draw        flakes.draw(ctx, dx)                dx = shift of the front bank, -cam * camRange * DEPTH.fore
     shed        flakes.shed(true|false)             true switches the spin off
     drawSample  flakes.drawSample(ctx, w, h)        legend picture: three flakes of different sizes
   ========================================================================== */

const MAX_ALIVE = 10, GAP = 1.2;
const REST = 8, FADE = 2;
const NUDGE_FROM = 100_000, NUDGE_TO = 250_000, NUDGE_DEG = 1.2;
const PAPER = '#E9F0FB';
const SHADOW = 'rgba(8,14,40,0.34)';
const SPRITE = 40, ARM = 18;           // logical size of a sprite, and the radius of its arms
const clamp = (v, lo, hi) => (v < lo ? lo : v > hi ? hi : v);

/** Diameter in units: 14 at $50,000, about 16 at $100,000, 24 at $1 million, 32 at $10 million. */
export const flakeSize = (notional) => clamp(20 + 11 * Math.log10(notional / 50_000), 20, 46);   // 20 at $50,000, 34 at $1 million, 45 at $10 million

function mulberry(a) {
  return () => { a |= 0; a = (a + 0x6D2B79F5) | 0; let t = Math.imul(a ^ (a >>> 15), 1 | a); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
}

/** Three cut-paper variants, each as a flake sprite and a matching shadow sprite. */
function buildSprites(dpr) {
  const make = () => {
    const c = document.createElement('canvas');
    c.width = c.height = Math.ceil(SPRITE * dpr);
    const g = c.getContext('2d');
    g.scale(dpr, dpr);
    g.translate(SPRITE / 2, SPRITE / 2);
    return [c, g];
  };
  const arms = (g, fn) => { for (let k = 0; k < 6; k++) { g.save(); g.rotate((k * Math.PI) / 3); fn(g); g.restore(); } };
  const diamond = (g, y, s) => { g.beginPath(); g.moveTo(0, y - s); g.lineTo(s * 0.7, y); g.lineTo(0, y + s); g.lineTo(-s * 0.7, y); g.closePath(); g.fill(); };
  const hexagon = (g, r) => { g.beginPath(); for (let k = 0; k < 6; k++) { const a = (k * Math.PI) / 3 - Math.PI / 6; g[k ? 'lineTo' : 'moveTo'](Math.cos(a) * r, Math.sin(a) * r); } g.closePath(); };
  const out = [];
  const paint = [
    // 0: a fern, a bar with two pairs of side branches
    (g) => {
      g.fillStyle = g.strokeStyle = PAPER;
      g.lineCap = 'butt'; g.lineJoin = 'miter';
      arms(g, (a) => {
        a.fillRect(-1.3, -ARM, 2.6, ARM);
        a.lineWidth = 2.2;
        for (const [y, dx, dy] of [[-7, 5.5, -5.5], [-12, 4, -4]]) {
          a.beginPath(); a.moveTo(0, y); a.lineTo(dx, y + dy); a.moveTo(0, y); a.lineTo(-dx, y + dy); a.stroke();
        }
      });
      hexagon(g, 4.2); g.fill();
      g.globalCompositeOperation = 'destination-out';
      arms(g, (a) => diamond(a, -9.5, 1.5));
      g.globalCompositeOperation = 'source-over';
    },
    // 1: a plate, a twelve-point star with a hexagonal hole and diamond cuts
    (g) => {
      g.fillStyle = PAPER;
      g.beginPath();
      for (let k = 0; k < 12; k++) { const r = k % 2 ? 8.5 : ARM, a = (k * Math.PI) / 6 - Math.PI / 2; g[k ? 'lineTo' : 'moveTo'](Math.cos(a) * r, Math.sin(a) * r); }
      g.closePath(); g.fill();
      g.globalCompositeOperation = 'destination-out';
      hexagon(g, 3.2); g.fill();
      arms(g, (a) => { diamond(a, -10.5, 2.2); });
      g.globalCompositeOperation = 'source-over';
    },
    // 2: forked tips, short side branches and a ring of cuts between the arms
    (g) => {
      g.fillStyle = g.strokeStyle = PAPER;
      g.lineCap = 'butt'; g.lineJoin = 'miter';
      arms(g, (a) => {
        a.fillRect(-1.5, -13, 3, 13);
        a.lineWidth = 2.4;
        a.beginPath(); a.moveTo(0, -13); a.lineTo(4.6, -18); a.moveTo(0, -13); a.lineTo(-4.6, -18);
        a.moveTo(0, -6); a.lineTo(4, -9.5); a.moveTo(0, -6); a.lineTo(-4, -9.5); a.stroke();
      });
      hexagon(g, 5.5); g.fill();
      g.globalCompositeOperation = 'destination-out';
      g.save(); g.rotate(Math.PI / 6); arms(g, (a) => diamond(a, -4.2, 1.5)); g.restore();
      g.globalCompositeOperation = 'source-over';
    },
  ];
  for (const p of paint) {
    const [c, g] = make();
    p(g);
    const [s, sg] = make();                       // the shadow: the same cut, filled flat
    sg.setTransform(1, 0, 0, 1, 0, 0);
    sg.drawImage(c, 0, 0);
    sg.globalCompositeOperation = 'source-in';
    sg.fillStyle = SHADOW;
    sg.fillRect(0, 0, s.width, s.height);
    out.push({ flake: c, shadow: s });
  }
  return out;
}

export class Flakes {
  constructor(o) {
    this.W = o.W;
    this.top = o.top;
    this.bottom = o.bottom;
    this.ground = o.ground;
    this.wind = o.wind || (() => 0);
    this.reduced = !!o.reduced;
    this.flakeUsd = o.flakeUsd == null ? 50_000 : o.flakeUsd;
    this.onNudge = o.onNudge || null;
    this.dpr = o.dpr ? o.dpr() : 1;
    this.sizeK = o.sizeK || 1;                    // a phone held upright: x 1.1, so a flake measures 8 to 18 CSS px there (G10)
    this.maxAlive = o.maxAlive || MAX_ALIVE;      // a phone: 6 (G10)
    this.t = 0;
    this.list = [];
    this.lastT = -99;
    this.pending = null;          // the largest print that came inside the 1.2 s gap, waiting its turn
    this.spin = true;
    this.r = mulberry(4242);
    this.sprites = this.reduced ? null : buildSprites(this.dpr);
  }

  get alive() { return this.list.length; }

  shed(on) { this.spin = !on; }

  /** One large trade from the relay's `tape` message. */
  onTape(m) {
    if (this.reduced || !m) return;
    const n = Number(m.notional);
    if (!(n > 0)) return;
    if (this.onNudge && n >= NUDGE_FROM && n < NUDGE_TO) this.onNudge(m.side === 'B' ? NUDGE_DEG : -NUDGE_DEG);
    if (n < this.flakeUsd) return;
    if (this.list.length >= this.maxAlive) return;
    if (this.t - this.lastT >= GAP - 1e-9) return this.spawn(n);
    // inside the gap: keep the larger print and let it go when the gap is over
    if (!this.pending || n > this.pending.n) this.pending = { n, at: this.t };
  }

  spawn(n) {
    const r = this.r, d = flakeSize(n) * this.sizeK;
    const x = r() * this.W;
    const gy = this.ground(x);
    const room = Math.max(8, Math.min(60, this.bottom - gy - 24));
    this.lastT = this.t;
    this.list.push({
      x, y: this.top - 20, d, n, v: 0, vx: 0, phase: r() * 6.283, sprite: Math.floor(r() * 3),
      rot: r() * 6.283, spin: (r() < 0.5 ? -1 : 1) * 0.6, age: 0,
      landY: gy + 6 + r() * room, landed: -1, flat: 0,
    });
  }

  step(dt) {
    if (this.reduced) return;
    this.t += dt;
    if (this.pending && this.list.length < this.maxAlive && this.t - this.lastT >= GAP - 1e-9) { const n = this.pending.n; this.pending = null; this.spawn(n); }
    else if (this.pending && this.t - this.pending.at > GAP + 0.5) this.pending = null;
    if (!this.list.length) return;
    const wind = this.wind();
    for (const f of this.list) {
      f.age += dt;
      if (f.landed < 0) {
        f.vx += (wind * 0.09 - f.vx * 0.8) * dt;
        f.x += f.vx * dt;
        f.y += (55 + f.d) * dt;
        f.px = 18 * Math.sin(1.3 * f.age + f.phase);              // the sway, kept apart so it does not drift
        if (this.spin) f.rot += f.spin * dt;
        if (f.y >= f.landY) { f.y = f.landY; f.landed = this.t; }
      } else f.flat = Math.min(1, f.flat + dt / 0.4);
    }
    this.list = this.list.filter((f) => f.landed < 0 || this.t - f.landed < REST + FADE);
  }

  /** Where a flake is drawn: x with its sway. A landed flake has stopped swaying. */
  xOf(f) { return f.x + (f.landed < 0 ? f.px || 0 : 0); }
  alphaOf(f) { return f.landed < 0 ? 1 : this.t - f.landed < REST ? 1 : clamp(1 - (this.t - f.landed - REST) / FADE, 0, 1); }

  draw(ctx, dx) {
    if (!this.list.length) return;
    dx = dx || 0;
    ctx.globalCompositeOperation = 'source-over';
    for (const f of this.list) {
      const sp = this.sprites[f.sprite], s = f.d / (ARM * 2), a = this.alphaOf(f);
      const sy = 1 - 0.45 * f.flat;                               // it settles flat on the snow
      const x = this.xOf(f) + dx, k = SPRITE * s;
      ctx.save();
      ctx.translate(x, f.y + 1);                                   // the shadow falls 1 unit straight down
      ctx.rotate(f.rot);
      ctx.scale(1, sy);
      ctx.globalAlpha = a;
      ctx.drawImage(sp.shadow, -k / 2, -k / 2, k, k);
      ctx.restore();
      ctx.save();
      ctx.translate(x, f.y);
      ctx.rotate(f.rot);
      ctx.scale(1, sy);
      ctx.globalAlpha = 0.9 * a;
      ctx.drawImage(sp.flake, -k / 2, -k / 2, k, k);
      ctx.restore();
    }
    ctx.globalAlpha = 1;
  }

  /** Legend picture: three flakes of different sizes. */
  drawSample(ctx, w, h) {
    const sprites = this.sprites || (this.sampleSprites ||= buildSprites(this.dpr || 1));
    ctx.save();
    ctx.globalCompositeOperation = 'source-over';
    const at = [[0.24, 0.62, 14], [0.58, 0.3, 24], [0.8, 0.72, 32 * Math.min(1, h / 40) * 0.62]];
    at.forEach(([fx, fy, d], i) => {
      const s = d / (ARM * 2);
      ctx.save();
      ctx.translate(w * fx, h * fy);
      ctx.rotate(i * 0.5);
      ctx.globalAlpha = 1;
      ctx.drawImage(sprites[i].shadow, (-SPRITE * s) / 2, (-SPRITE * s) / 2 + 1, SPRITE * s, SPRITE * s);
      ctx.globalAlpha = 0.9;
      ctx.drawImage(sprites[i].flake, (-SPRITE * s) / 2, (-SPRITE * s) / 2, SPRITE * s, SPRITE * s);
      ctx.restore();
    });
    ctx.restore();
  }
}
