/* ==========================================================================
   Silent Night: the tissue-paper aurora (spec F4)
   --------------------------------------------------------------------------
   Up to three ribbons of hanging tissue strips behind the moon and the peaks.
   Their height follows how far Bitcoin moved over the last minute, their
   colour which way (green up, violet down, a cool blue when it is flat), and
   a small bump runs along them for every tick of 0.01% or more.

   Integration surface (everything the Stage has to do):

     construct   new Aurora({ W, moon: { x, y }, baseY, skyA, phone, reduced })
                 W      stage width in units (STAGE.W)
                 moon   centre of the moon (STAGE.MOON)
                 baseY  where the strips rise from, hidden behind the hills (470)
                 skyA   the sky alpha the app already uses (STAGE.SKYA)
     setSignal   aurora.setSignal({ r60, r2 })   Bitcoin's change over 60 s and 2 s, in percent.
                 Call it on every `stats` message. setSignal(null) goes back to neutral and half height.
     step        aurora.step(dt)                 fixed 1/60 s step
     draw        aurora.draw(ctx, dx)            dx = sky parallax shift, -cam * camRange * DEPTH.sky
     shed        aurora.shed(true|false)         true switches the ripples off
     drawSample  aurora.drawSample(ctx, w, h)    legend picture: a green and a violet ribbon behind a peak

   Cool paper colours only. Normal blending, never additive, no glow.
   ========================================================================== */

const NEUTRAL = [127, 182, 232];     // #7FB6E8
const UP = [95, 224, 176];           // #5FE0B0
const DOWN = [154, 123, 224];        // #9A7BE0
const STRIP_W = 38, PITCH = 40;      // 38 wide, 2 apart
const PEAK = [0.42, 0.30, 0.22];     // peak alpha of the three ribbons, times the sky alpha (the spec's 0.16, 0.11, 0.08 could not be seen)
const PHASE = [0.7, 2.9, 5.1];       // p of each ribbon
const SHIFT = [0, 13, 27];           // each ribbon is slid sideways a little so the strips do not line up
const MOON_NEAR = 260, MOON_SHOULDER = 70, MOON_DIM = 0.6;
const RIPPLE_MAX = 4, RIPPLE_SPEED = 5 * PITCH, RIPPLE_HALF = 3 * PITCH;   // 4 alive, 5 strips a second, 6 strips wide
const TAU_H = 6, TAU_C = 8;          // eased with these time constants, in seconds
const SPRITE_EVERY = 0.25;           // the fade sprite is redrawn 4 times a second

const clamp = (v, lo, hi) => (v < lo ? lo : v > hi ? hi : v);
const mixRgb = (a, b, k) => [a[0] + (b[0] - a[0]) * k, a[1] + (b[1] - a[1]) * k, a[2] + (b[2] - a[2]) * k];

/** A 1 x 256 vertical fade: alpha 0 at the top, 1 at 35% of the way down, 0 at the bottom. Strips stretch it. */
function fadeSprite(rgb, into) {
  const c = into || document.createElement('canvas');
  if (!into) { c.width = 1; c.height = 256; }
  const g = c.getContext('2d');
  const col = `${Math.round(rgb[0])},${Math.round(rgb[1])},${Math.round(rgb[2])}`;
  const grad = g.createLinearGradient(0, 0, 0, 256);
  grad.addColorStop(0, `rgba(${col},0)`);
  grad.addColorStop(0.35, `rgba(${col},1)`);
  grad.addColorStop(1, `rgba(${col},0)`);
  g.clearRect(0, 0, 1, 256);
  g.fillStyle = grad;
  g.fillRect(0, 0, 1, 256);
  return c;
}

export class Aurora {
  constructor(o) {
    this.W = o.W;
    this.moon = o.moon;
    this.baseY = o.baseY == null ? 470 : o.baseY;
    this.skyA = o.skyA == null ? 1 : o.skyA;
    this.phone = !!o.phone;
    this.short = !this.phone && !!o.short;     // a phone on its side (G10): 2 ribbons of 36, its height held under the cut sky
    this.cut = this.short ? o.cut || 0 : 0;
    this.reduced = !!o.reduced;
    this.ribbons = this.phone || this.short ? 2 : 3;
    this.strips = this.phone ? 28 : this.short ? 36 : 48;
    this.x0 = (this.W - this.strips * PITCH) / 2 + (PITCH - STRIP_W) / 2;    // the ribbons are centred on the stage
    this.t = 0;
    this.signal = null;
    this.a = 0.5;                 // height share, eased
    this.m = 0;                   // signed colour mix, eased: + green, - violet
    this.ripples = [];
    this.shedding = false;
    this.sprite = fadeSprite(NEUTRAL);
    this.spriteT = 0;
    this.spriteKey = '';
    // reduced motion: still ribbons that are re-set by a 1 s cross-fade once every 10 s
    this.fade = { from: [0.5, 0], to: [0.5, 0], t: 99 };
    this.resetT = 0;
  }

  /** `{ r60, r2 }` in percent, or null for no signal (neutral, half height). Each r2 of 0.01% or more starts a ripple. */
  setSignal(s) {
    if (!s || !Number.isFinite(s.r60)) { this.signal = null; return; }
    this.signal = { r60: s.r60, r2: Number.isFinite(s.r2) ? s.r2 : 0 };
    if (this.reduced || this.shedding) return;
    const r2 = this.signal.r2;
    if (Math.abs(r2) < 0.01) return;
    if (this.ripples.length >= RIPPLE_MAX) this.ripples.shift();           // at most 4 alive: the oldest gives way
    const dir = r2 > 0 ? 1 : -1;
    this.ripples.push({ x: dir > 0 ? -RIPPLE_HALF : this.W + RIPPLE_HALF, dir });
  }

  /** What the signal asks for right now: [height share a, signed colour mix]. */
  target() {
    const s = this.signal;
    if (!s) return [0.5, 0];
    const mag = Math.abs(s.r60);
    return [clamp(mag / 0.30, 0, 1), (s.r60 < 0 ? -1 : 1) * clamp((mag - 0.02) / 0.10, 0, 1)];
  }

  /** Height of the tallest strip, in units: h = 150 + 170 a. */
  get height() {
    if (this.phone) return 120 + 140 * this.a;                        // G10: its top stays below the stat tags
    if (this.short) return Math.min(150 + 170 * this.a, 420 - this.cut);   // G4
    return 150 + 170 * this.a;
  }
  /** The colour now, [r, g, b]. */
  get colour() { return mixRgb(NEUTRAL, this.m >= 0 ? UP : DOWN, Math.abs(this.m)); }

  shed(on) { this.shedding = !!on; if (on) this.ripples.length = 0; }

  step(dt) {
    this.t += dt;
    const tg = this.target();
    if (this.reduced) {
      this.resetT -= dt;
      if (this.resetT <= 0) {                                              // every 10 s: re-set, with a 1 s cross-fade
        this.resetT = 10;
        this.fade = { from: [this.a, this.m], to: tg, t: 0 };
      }
      if (this.fade.t < 1) {
        this.fade.t = Math.min(1, this.fade.t + dt);
        const k = this.fade.t, f = this.fade;
        this.a = f.from[0] + (f.to[0] - f.from[0]) * k;
        this.m = f.from[1] + (f.to[1] - f.from[1]) * k;
      }
    } else {
      this.a += (tg[0] - this.a) * (1 - Math.exp(-dt / TAU_H));
      this.m += (tg[1] - this.m) * (1 - Math.exp(-dt / TAU_C));
      for (const r of this.ripples) r.x += r.dir * RIPPLE_SPEED * dt;
      if (this.ripples.length) this.ripples = this.ripples.filter((r) => r.x > -RIPPLE_HALF - 1 && r.x < this.W + RIPPLE_HALF + 1);
    }
    this.spriteT += dt;
    if (this.spriteT >= SPRITE_EVERY) {
      this.spriteT = 0;
      const c = this.colour, key = Math.round(c[0]) + ',' + Math.round(c[1]) + ',' + Math.round(c[2]);
      if (key !== this.spriteKey) { this.spriteKey = key; fadeSprite(c, this.sprite); }
    }
  }

  /** How much of a ripple sits over x: 0 to 1, a cosine bump 6 strips wide. */
  bump(x) {
    let w = 0;
    for (const r of this.ripples) {
      const d = Math.abs(x - r.x);
      if (d < RIPPLE_HALF) w += 0.5 * (1 + Math.cos((Math.PI * d) / RIPPLE_HALF));
    }
    return w > 1 ? 1 : w;
  }

  /** 0.6 within 260 units of the moon, easing back to 1 over the next 70. `top` is the strip's top edge. */
  moonFactor(x, top) {
    const my = this.moon.y;
    const dy = my < top ? top - my : my > this.baseY ? my - this.baseY : 0;   // nearest point of the strip's vertical run
    const d = Math.hypot(x - this.moon.x, dy);
    if (d <= MOON_NEAR) return MOON_DIM;
    if (d >= MOON_NEAR + MOON_SHOULDER) return 1;
    const u = (d - MOON_NEAR) / MOON_SHOULDER;
    return MOON_DIM + (1 - MOON_DIM) * u * u * (3 - 2 * u);
  }

  /** Alpha and height of one strip, for the tests as much as the painter. */
  strip(ribbon, i, x, out) {
    const p = PHASE[ribbon], tt = this.reduced ? 0 : this.t;
    const n = 0.5 * (Math.sin(0.21 * i + 0.11 * tt + p) + Math.sin(0.057 * i - 0.07 * tt + 2 * p));
    const w = this.ripples.length ? this.bump(x) : 0;
    const hs = this.height * (0.55 + 0.45 * n) * (1 + 0.22 * w);
    const top = this.baseY - hs;
    const alpha = (PEAK[ribbon] + 0.05 * w) * this.skyA * this.moonFactor(x, top);
    if (!out) return { hs, top, alpha, w };
    out.hs = hs; out.top = top; out.alpha = alpha; out.w = w;       // the painter passes one object in, so a frame allocates nothing
    return out;
  }

  draw(ctx, dx) {
    dx = dx || 0;
    ctx.globalCompositeOperation = 'source-over';
    const W = this.W, spr = this.sprite, s = this._o || (this._o = { hs: 0, top: 0, alpha: 0, w: 0 });
    for (let r = 0; r < this.ribbons; r++) {
      const base = this.x0 + SHIFT[r] + dx;
      for (let i = 0; i < this.strips; i++) {
        const x = base + i * PITCH;
        if (x > W + 4 || x + STRIP_W < -4) continue;
        this.strip(r, i, x + STRIP_W / 2, s);
        if (s.alpha < 0.003) continue;
        ctx.globalAlpha = s.alpha;
        ctx.drawImage(spr, 0, 0, 1, 256, x, s.top, STRIP_W, s.hs);
      }
    }
    ctx.globalAlpha = 1;
  }

  /** Legend picture: a green and a violet ribbon behind a peak. `w` x `h` is about 56 x 40. */
  drawSample(ctx, w, h) {
    const sp = this.sampleSprites || (this.sampleSprites = [fadeSprite(UP), fadeSprite(DOWN)]);
    const pitch = Math.max(3, Math.round(w / 11)), sw = pitch - 1, n = Math.ceil(w / pitch) + 1;
    ctx.save();
    ctx.globalCompositeOperation = 'source-over';
    const base = h * 0.78;
    for (let r = 0; r < 2; r++) {
      for (let i = 0; i < n; i++) {
        const k = 0.5 + 0.5 * Math.sin(0.9 * i + r * 2.1);
        const hs = h * (r ? 0.52 : 0.68) * (0.6 + 0.4 * k);
        ctx.globalAlpha = r ? 0.55 : 0.62;
        ctx.drawImage(sp[r], 0, 0, 1, 256, i * pitch + r * pitch * 0.5, base - hs, sw, hs);
      }
    }
    ctx.globalAlpha = 1;
    ctx.fillStyle = '#1D2A55';                      // the peak, cool paper
    ctx.beginPath();
    ctx.moveTo(w * 0.1, h);
    ctx.lineTo(w * 0.42, h * 0.5);
    ctx.lineTo(w * 0.56, h * 0.64);
    ctx.lineTo(w * 0.74, h * 0.44);
    ctx.lineTo(w, h);
    ctx.closePath();
    ctx.fill();
    ctx.strokeStyle = 'rgba(220,230,247,0.7)';       // rim light on the left edge
    ctx.lineWidth = 0.8;
    ctx.beginPath();
    ctx.moveTo(w * 0.1, h);
    ctx.lineTo(w * 0.42, h * 0.5);
    ctx.stroke();
    ctx.restore();
  }
}
