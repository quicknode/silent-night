/* ==========================================================================
   Silent Night: the live layer
   --------------------------------------------------------------------------
   Per-frame work only. Static sheets come from scene.js; this file owns
   everything that moves and the order it is all stacked in.

     light      a wallet's light level and hue from its risk band
     ropes      verlet light strings that sag, swing and snap
     mobile     moon, stars, clouds and the title letters hanging on threads
     snow       tumbling paper confetti in three depth bands
     compose    back-to-front stacking with parallax

   The physics here is deliberately small and readable. It is the reference
   for feel, not the final engine: see DESIGN.md section 8 for the full spec.
   ========================================================================== */
(function (root) {
  'use strict';
  const SN = root.SN;
  const { rng, lerp, clamp, rgba, mix, P, STAGE, RIDGE, DEPTH, ROWS, stamp } = SN;
  const { W, H, PAD, FRAME } = STAGE;

  /* ---------------------------------------------------------------------- */
  /* LIGHT: risk band -> level (0..1) and hue                                */
  /* Pure function of time and the wallet's seed, so it needs no state and   */
  /* two machines render the same flicker.                                   */
  /* ---------------------------------------------------------------------- */
  function hash1(n) { const s = Math.sin(n * 127.1) * 43758.5453; return s - Math.floor(s); }

  /**
   * @returns {{level:number, ember:number, hue:'gold'|'ember'|'red'}}
   *   level  overall brightness of the house
   *   ember  0 = gold sprite, 1 = ember sprite (cross-fade)
   */
  function lightOf(wallet, t) {
    const k = (wallet.seed % 1000) / 1000;
    switch (wallet.state) {
      case 'dark': return { level: 0, ember: 0, hue: 'gold' };
      case 'calm': return { level: 0.95 + 0.05 * Math.sin(t * 1.1 + k * 40), ember: 0, hue: 'gold' };
      case 'new': return { level: clamp((t % 9) / 2.5, 0, 1), ember: 0, hue: 'gold' };
      case 'uneasy': {
        // steady, with a short dip every few seconds
        const slot = Math.floor(t / 0.16 + k * 50);
        const dip = hash1(slot + k * 9) > 0.93 ? 0.5 : 1;
        return { level: 0.9 * dip, ember: 0.18, hue: 'gold' };
      }
      case 'danger': {
        // brown-out: low, orange, stuttering
        const slot = Math.floor(t / 0.09 + k * 50);
        const h = hash1(slot + k * 9);
        const dip = h > 0.72 ? 0.35 : h > 0.5 ? 0.75 : 1;
        return { level: 0.66 * dip, ember: 0.8, hue: 'ember' };
      }
      case 'critical': {
        // strobe: mostly on, slammed off at 9 to 14 Hz
        const slot = Math.floor(t / 0.045 + k * 50);
        const on = hash1(slot + k * 9) > 0.42;
        return { level: on ? 1 : 0.1, ember: 0.7, hue: 'red', hot: on ? 1 : 0 };
      }
      case 'liquidating': return { level: 0.5, ember: 1, hue: 'red' };
    }
    return { level: 1, ember: 0, hue: 'gold' };
  }

  /* ---------------------------------------------------------------------- */
  /* ROPES: position-based verlet                                            */
  /* ---------------------------------------------------------------------- */
  function makeRope(a, b, o) {
    o = Object.assign({ spacing: 10, slack: 1.09 }, o);
    const dist = Math.hypot(b[0] - a[0], b[1] - a[1]);
    const n = Math.max(3, Math.round((dist * o.slack) / o.spacing));
    const nodes = [];
    for (let i = 0; i <= n; i++) {
      const x = lerp(a[0], b[0], i / n), y = lerp(a[1], b[1], i / n);
      nodes.push({ x, y, px: x, py: y, pin: i === 0 || i === n });
    }
    return { nodes, rest: (dist * o.slack) / n, snapped: false };
  }

  /** One fixed step. ax, ay are accelerations in px/s^2 (gravity plus wind). */
  function stepRope(rope, dt, ax, ay, damp) {
    const ns = rope.nodes;
    const d2 = dt * dt;
    for (let i = 0; i < ns.length; i++) {
      const n = ns[i];
      if (n.pin) continue;
      const vx = (n.x - n.px) * damp, vy = (n.y - n.py) * damp;
      n.px = n.x; n.py = n.y;
      n.x += vx + (typeof ax === 'function' ? ax(n, i) : ax) * d2;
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
  }

  /* ---------------------------------------------------------------------- */
  /* THE STAGE                                                               */
  /* ---------------------------------------------------------------------- */
  function Stage(canvas, world, opt) {
    this.canvas = canvas;
    this.ctx = canvas.getContext('2d');
    this.world = world;
    this.opt = opt || {};
    this.t = 0;
    this.cam = 0;            // camera pan in px, -1..1 * CAM_RANGE
    this.wind = 0;           // px/s^2, + blows to the right (buys), - to the left (sells)
    this.baseWind = 0;       // the steady breeze; gusts decay back to it
    this.shock = null;       // {x, y, t0, speed}
    this.bell = null;        // {t0}: the bell swings from this moment
    this.sparks = [];        // sparks, glass shards, snow chunks, the bursting bulb
    this.balls = [];         // snowballs in flight
    this.build();
  }
  const CAM_RANGE = 26;

  Stage.prototype.build = function () {
    const world = this.world;
    const S = (this.sheets = {});
    this.sprites = {
      lights: SN.buildLights(), moon: SN.buildMoon(STAGE.MOON.r), flakes: SN.buildFlakes(),
      parcels: SN.buildParcels(), bell: SN.buildBell(),
      stars: [SN.buildStar(18, 1), SN.buildStar(13, 2), SN.buildStar(24, 3), SN.buildStar(10, 4)],
      clouds: [SN.buildCloud(170, 5), SN.buildCloud(120, 6), SN.buildCloud(210, 7)],
    };
    this.houses = world.houses.map((w) => SN.buildHouse(w));
    this.houses.forEach((h) => { if (['danger', 'critical', 'liquidating', 'uneasy'].includes(h.wallet.state)) SN.ensureEmber(h); });

    S.sky = SN.buildSky();
    S.peaks = SN.buildPeaks();
    S.farA = SN.buildFar('farA');
    S.farB = SN.buildFar('farB');
    this.bellAt = S.farB.tower.bell;
    S.rows = {};
    ROWS.forEach((row) => { S.rows[row.id] = SN.buildRow(row, this.houses); });
    S.fore = SN.buildFore(world.stats.on);
    S.frame = SN.buildFrame();

    this.buildStrings();
    this.buildMobile();
    this.buildTitle();
    this.buildSnow();
    this.buildFarLights();
    this.buildDoorsteps();
  };

  /* ----------------------------- light strings --------------------------- */
  Stage.prototype.buildStrings = function () {
    this.houses.forEach((h) => {
      const s = h.sp.s;
      const clips = h.anchors.clips;
      h.ropes = [];
      for (let i = 0; i < clips.length - 1; i++) {
        h.ropes.push(makeRope(clips[i], clips[i + 1], { spacing: Math.max(7.5, 10.5 * s), slack: h.geom.gableFamily ? 1.035 : 1.1 }));
      }
      const st = h.wallet.state;
      // a dark house: one end has come away and the string hangs down the wall
      if (st === 'dark') {
        const rp = h.ropes[h.ropes.length - 1];
        rp.nodes[rp.nodes.length - 1].pin = false;
        rp.snapped = true;
      }
      // bulbs: which are alive
      const rr = rng(h.wallet.seed ^ 0x1234);
      const count = h.ropes.reduce((n, rp) => n + rp.nodes.length - 2, 0);
      let seen = 0;
      h.ropes.forEach((rp) => {
        rp.bulbs = rp.nodes.map((n, i) => {
          if (i === 0 || i === rp.nodes.length - 1) return null;
          let alive = true;
          seen++;
          if (st === 'new') alive = seen / count < 0.6;     // a newcomer's string lights bulb by bulb
          if (st === 'dark') alive = false;
          else if (st === 'danger') alive = rr() > 0.3;
          else if (st === 'critical') alive = rr() > 0.18;
          else if (st === 'uneasy') alive = rr() > 0.06;
          return { alive, phase: rr() * 6.28 };
        });
      });
    });
    // settle under gravity so the first frame already sags
    for (let k = 0; k < 90; k++) this.stepStrings(1 / 60, 0);
  };

  Stage.prototype.stepStrings = function (dt, wind) {
    this.houses.forEach((h) => {
      h.ropes.forEach((rp, ri) => {
        const ax = (n, i) => wind * (0.7 + 0.3 * Math.sin(i * 1.7 + ri + this.t * 5));
        stepRope(rp, dt, ax, 900, 0.985);
      });
    });
  };

  /* ----------------------------- the mobile ------------------------------ */
  /* Everything in the sky hangs from the top of the box on a thread. Each is */
  /* a damped pendulum driven by wind.                                        */
  Stage.prototype.buildMobile = function () {
    const m = (this.mobile = []);
    const add = (o) => { o.ang = o.rest || 0; o.vel = 0; m.push(o); return o; };
    add({ kind: 'moon', x: STAGE.MOON.x, len: STAGE.MOON.y - STAGE.MOON.r - FRAME.t + 8, sprite: this.sprites.moon, depth: DEPTH.moon, twist: 0, band: 0, mass: 6 });
    const stars = [
      [318, 196, 0, 0.2], [470, 300, 1, -0.3], [596, 150, 3, 0.1], [742, 232, 1, 0.25], [1248, 168, 0, -0.15],
      [1352, 318, 2, 0.12], [1492, 214, 3, 0.3], [1210, 392, 3, -0.2], [836, 118, 3, 0], [1160, 96, 1, 0.4],
    ];
    stars.forEach(([x, y, k, tw], i) => add({ kind: 'star', x, len: y - FRAME.t, sprite: this.sprites.stars[k], depth: 0.07 + (i % 3) * 0.03, twist: tw, band: 0, mass: 1 }));
    const clouds = [[430, 392, 0], [1500, 372, 1], [790, 336, 1], [1296, 262, 2]];
    clouds.forEach(([x, y, k], i) => add({ kind: 'cloud', x, len: y - FRAME.t, sprite: this.sprites.clouds[k], depth: 0.1 + i * 0.02, twist: 0, band: 0, mass: 3 }));
    // a market sell over $1M drags a storm cloud across the moon
    if (this.world.scenario === 'dark') add({ kind: 'cloud', x: STAGE.MOON.x - 96, len: STAGE.MOON.y + 4 - FRAME.t, sprite: SN.buildCloud(250, 8, true), depth: 0.08, twist: 0, band: 0, mass: 3.5 });
  };

  /* ----------------------------- the title ------------------------------- */
  /* SILENT NIGHT: twelve cut letters, each on its own thread, each a pendulum. */
  Stage.prototype.buildTitle = function () {
    const text = this.opt.title || 'SILENT NIGHT';
    const font = this.opt.titleFont || '600 76px "Fraunces", serif';
    const r = rng(1818);
    let x = 80;
    const baseline = 132;
    this.title = [];
    [...text].forEach((ch, i) => {
      if (ch === ' ') { x += 30; return; }
      const sprite = SN.buildLetter(ch, font, 1900 + i);
      const drop = r.jit(4.5);
      const o = {
        kind: 'letter', sprite, x: x + sprite.w0 / 2, len: baseline - sprite.asc + drop - (FRAME.t - 6),
        depth: 1.15, twist: r.jit(0.035), band: 1, mass: 1.6, ang: 0, vel: 0, rest: 0,
      };
      this.title.push(o);
      this.mobile.push(o);
      x += sprite.adv + 5;
    });
    this.titleEnd = x;
  };

  /* ----------------------------- snow ------------------------------------ */
  Stage.prototype.buildSnow = function () {
    const r = rng(1225);
    const n = this.opt.flakes || 520;
    this.flakes = [];
    for (let i = 0; i < n; i++) {
      const z = Math.pow(r(), 1.5);                    // 0 far .. 1 near: most flakes are far
      this.flakes.push({
        x: r.range(-PAD, W + PAD), y: r.range(FRAME.t, H - FRAME.b),
        z, size: lerp(1.3, 6.4, z) * r.range(0.8, 1.25),
        rot: r() * 6.28, spin: r.jit(2.4), flip: r() * 6.28, flipRate: r.range(1.5, 4.5),
        sway: r() * 6.28, sprite: r.int(0, 7),
      });
    }
    // a handful right up against the glass, out of focus
    this.nearFlakes = [];
    for (let i = 0; i < 16; i++) {
      this.nearFlakes.push({ x: r.range(0, W), y: r.range(FRAME.t, H - FRAME.b), size: r.range(9, 17), rot: r() * 6.28, spin: r.jit(1.6), flip: r() * 6.28, flipRate: r.range(1, 3), sway: r() * 6.28, sprite: r.int(0, 2) });
    }
  };

  Stage.prototype.stepSnow = function (dt) {
    const wind = this.wind;
    const fall = (f, speed, drift) => {
      f.sway += dt * 1.3;
      f.x += (Math.sin(f.sway) * 9 + wind * drift) * dt;
      f.y += speed * dt;
      f.rot += f.spin * dt;
      f.flip += f.flipRate * dt;
      if (f.y > H - FRAME.b + 10) { f.y = FRAME.t - 10; }
      if (f.x < -PAD - 20) f.x += W + PAD * 2 + 40;
      if (f.x > W + PAD + 20) f.x -= W + PAD * 2 + 40;
    };
    this.flakes.forEach((f) => fall(f, lerp(16, 58, f.z), lerp(0.05, 0.16, f.z)));
    this.nearFlakes.forEach((f) => fall(f, 96, 0.24));
  };

  /* ----------------------------- far lights ------------------------------ */
  /* 300 to 600 pinholes. They are painted into one sheet per far hill and    */
  /* that sheet is only repainted when a far wallet changes state. Twinkle is */
  /* a few dozen extra stamps per frame on top.                               */
  Stage.prototype.buildFarLights = function () {
    const L = this.sprites.lights;
    this.farSheets = {};
    ['farA', 'farB'].forEach((layer) => {
      const sc = SN.stageSheet();
      const ctx = sc.ctx;
      this.world.far.forEach((f) => {
        if (f.layer !== layer || f.state === 'dark') return;
        const hue = f.state === 'critical' ? 'red' : f.state === 'danger' ? 'ember' : 'gold';
        const k = (layer === 'farA' ? 0.7 : 0.95) * f.size;
        stamp(ctx, L.far[hue], f.x, f.y, k, f.state === 'danger' ? 0.8 : 1);
      });
      this.farSheets[layer] = sc.canvas;
    });
  };

  /* ----------------------------- doorsteps ------------------------------- */
  /* Presents and coal are rigid bodies in the real app. Here they are placed */
  /* in the resting pile the physics would leave.                             */
  Stage.prototype.buildDoorsteps = function () {
    this.houses.forEach((h) => {
      const r = rng(h.wallet.seed ^ 0x6f1);
      const s = h.sp.s;
      const items = [];
      const dx = h.anchors.door[0], dy = RIDGE[ROWS.find((q) => q.id === h.wallet.row).ridge](dx) + 7 * s + 3;
      const side = r.sign();
      let col = 0, lvl = 0;
      const place = (kind, idx) => {
        const x = dx + side * (16 + col * 13) * s + r.jit(2), y = dy - lvl * 10 * s + r.jit(1) + col * 1.5;
        items.push({ kind, idx, x, y, rot: r.jit(kind === 'coal' ? 3 : 0.22), s: s * 0.95 });
        col++;
        if (col > 2 - lvl) { col = 0; lvl++; }
      };
      for (let i = 0; i < h.wallet.presents; i++) place('present', r.int(0, 4));
      col = 0; lvl = 0;
      const side2 = -side;
      for (let i = 0; i < h.wallet.coal; i++) {
        items.push({ kind: 'coal', idx: r.int(0, 2), x: dx + side2 * (15 + i * 9) * s + r.jit(2), y: dy + r.jit(1.5) + 1, rot: r.jit(3), s: s * 0.9 });
      }
      h.doorstep = items;
    });
  };

  /* ---------------------------------------------------------------------- */
  /* STEP                                                                    */
  /* ---------------------------------------------------------------------- */
  Stage.prototype.step = function (dt) {
    this.t += dt;
    // gusts decay back to the steady breeze
    this.wind += (this.baseWind - this.wind) * Math.min(1, dt * 0.9);
    // loose bits: ballistic, no collisions
    for (const p of this.sparks) { p.vy += 520 * dt; p.x += p.vx * dt; p.y += p.vy * dt; if (p.rot != null) p.rot += dt * 4; if (p.kind === 'pop') p.dead = true; }
    this.sparks = this.sparks.filter((p) => !p.dead && p.y < H);
    this.stepBalls(dt);
    // camera: a slow breath left and right, so the layers slide past each other
    if (!this.opt.fixedCam) this.cam = Math.sin(this.t * 0.11) * 0.75;
    this.stepStrings(dt, this.wind);
    this.stepSnow(dt);
    // mobile: pendulums
    this.mobile.forEach((o, i) => {
      const g = 900 / Math.max(60, o.len);
      const push = (this.wind / 900) * (0.5 / o.mass) * (1 + 0.4 * Math.sin(this.t * 0.9 + i));
      const idle = 0.0016 * Math.sin(this.t * (0.5 + (i % 5) * 0.07) + i * 1.9);
      o.vel += (-g * Math.sin(o.ang) * 0.02 + push * 0.02 + idle) * dt * 60;
      o.vel *= 0.992;
      o.ang += o.vel * dt * 6;
    });
  };

  /* ---------------------------------------------------------------------- */
  /* TOUCH: the two direct interactions                                      */
  /* ---------------------------------------------------------------------- */

  /** A gust. Positive v blows to the right. Market buys push right, sells push left. */
  Stage.prototype.gust = function (v) { this.wind += v; };

  /** Find the light-string node nearest a stage point, for dragging. */
  Stage.prototype.nodeNear = function (x, y, reach) {
    let best = null, bd = reach || 26;
    this.houses.forEach((h) => {
      const row = ROWS.find((q) => q.id === h.wallet.row);
      const dx = this.px(row.depth) + PAD;
      h.ropes.forEach((rp) => rp.nodes.forEach((n, i) => {
        if (i === 0 || i === rp.nodes.length - 1) return;
        const d = Math.hypot(n.x + dx - x, n.y - y);
        if (d < bd) { bd = d; best = { node: n, dx, house: h }; }
      }));
    });
    return best;
  };

  /** Throw a snowball from the front of the stage to a point. */
  Stage.prototype.throwSnowball = function (x, y) {
    const x0 = clamp(x + (x < W / 2 ? 160 : -160), 80, W - 80), y0 = H - FRAME.b - 4, T = 0.5, g = 1500;
    this.balls.push({ x: x0, y: y0, vx: (x - x0) / T, vy: (y - y0) / T - 0.5 * g * T, g, life: T, rot: 0 });
  };

  Stage.prototype.stepBalls = function (dt) {
    const r = rng((this.t * 1000) | 0);
    this.balls.forEach((b) => {
      b.vy += b.g * dt; b.x += b.vx * dt; b.y += b.vy * dt; b.rot += dt * 9; b.life -= dt;
      if (b.life > 0) return;
      // impact: a puff of snow, and every string within reach gets a shove
      for (let i = 0; i < 12; i++) {
        const a = r.range(-Math.PI, 0), v = r.range(40, 190);
        this.sparks.push({ kind: 'snow', i, x: b.x, y: b.y, vx: Math.cos(a) * v + b.vx * 0.15, vy: Math.sin(a) * v, rot: r() * 6, k: r.range(0.3, 0.8) });
      }
      this.houses.forEach((h) => h.ropes.forEach((rp) => rp.nodes.forEach((n) => {
        if (n.pin) return;
        const dx = n.x - b.x, dy = n.y - b.y, d = Math.hypot(dx, dy);
        if (d < 90) { const k = (1 - d / 90) * 7; n.px -= (dx / (d || 1)) * k + b.vx * 0.004 * k; n.py -= (dy / (d || 1)) * k; }
      })));
      b.dead = true;
    });
    this.balls = this.balls.filter((b) => !b.dead);
  };

  /* ---------------------------------------------------------------------- */
  /* DRAW                                                                    */
  /* ---------------------------------------------------------------------- */
  Stage.prototype.px = function (depth) { return -PAD - this.cam * CAM_RANGE * depth; };

  /**
   * Blit one static sheet with its parallax offset.
   * `band` = [y0, y1] is the only horizontal strip of the sheet that can ever be seen
   * (the rest is hidden behind nearer sheets or the mat). Blitting just that strip cuts
   * the overdraw of the nine-sheet stack by more than half.
   */
  Stage.prototype.drawSheet = function (sheet, depth, dy, band) {
    const x = this.px(depth);
    if (!band) return SN.drawSheet(this.ctx, sheet, x, dy || 0);
    const dpr = SN.getDPR(), y0 = band[0], h = band[1] - band[0];
    this.ctx.drawImage(sheet, 0, y0 * dpr, sheet.width, h * dpr, x, y0 + (dy || 0), sheet.lw, h);
  };

  /* Visible strip of each sheet, in stage y. Derived from the ridge lines plus a margin for shiver. */
  const BAND = {
    sky: [0, 560], peaks: [320, 570], farA: [440, 650], farB: [250, 730],
    back: { houses: [490, 730], hill: [630, 840] },
    mid: { houses: [570, 840], hill: [750, 950] },
    front: { houses: [640, 960], hill: [870, 1010] },
    fore: [650, 1010],
  };

  Stage.prototype.draw = function () {
    const ctx = this.ctx, S = this.sheets, L = this.sprites.lights, t = this.t;
    const dpr = SN.getDPR();
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.globalAlpha = 1;
    ctx.globalCompositeOperation = 'source-over';

    // layers shiver as a shockwave passes through them (far layers later, and less)
    const shiver = (depth) => {
      if (!this.shock) return 0;
      const age = t - this.shock.t0 - (1 - depth) * 0.16;
      if (age < 0) return 0;
      return Math.sin(age * 42) * Math.exp(-age * 5) * 3.2 * (0.4 + depth * 0.6);
    };

    /* 1. sky */
    this.drawSheet(S.sky, DEPTH.sky, 0, BAND.sky);
    this.drawTwinkle(DEPTH.sky);

    /* 2. the mobile: moon, stars, clouds on their threads */
    ctx.save();
    ctx.globalCompositeOperation = 'screen';
    const moonX = STAGE.MOON.x - this.cam * CAM_RANGE * DEPTH.moon;
    stamp(ctx, L.moonHalo, moonX + Math.sin(this.mobile[0].ang) * this.mobile[0].len, STAGE.MOON.y, 1.02, 0.95);
    ctx.restore();
    this.drawMobile(0);

    /* 3. mountains and far hills, with the far lights pricked into them */
    this.drawSheet(S.peaks, DEPTH.peaks, shiver(DEPTH.peaks) * 0.5, BAND.peaks);
    this.drawSheet(S.farA, DEPTH.farA, shiver(DEPTH.farA), BAND.farA);
    this.drawFarLights('farA', DEPTH.farA, shiver(DEPTH.farA));
    this.drawSheet(S.farB, DEPTH.farB, shiver(DEPTH.farB), BAND.farB);
    this.drawBell(DEPTH.farB, shiver(DEPTH.farB));
    this.drawFarLights('farB', DEPTH.farB, shiver(DEPTH.farB));
    this.drawFlakes(0, 0.34);

    /* 4. the village, back row to front row */
    for (let i = ROWS.length - 1; i >= 0; i--) {
      const row = ROWS[i];
      const sh = S.rows[row.id];
      const dy = shiver(row.depth);
      const dx = this.px(row.depth) + PAD;
      this.drawSheet(sh.houses, row.depth, dy, BAND[row.id].houses);
      const mine = this.houses.filter((h) => h.wallet.row === row.id);
      ctx.save();
      ctx.translate(dx, dy);
      mine.forEach((h) => this.drawHouseLight(h));
      mine.forEach((h) => this.drawString(h));
      mine.forEach((h) => this.drawSmoke(h));
      mine.forEach((h) => this.drawPennant(h));
      ctx.restore();
      this.drawSheet(sh.hill, row.depth, dy, BAND[row.id].hill);
      ctx.save();
      ctx.translate(dx, dy);
      mine.forEach((h) => this.drawPool(h));
      mine.forEach((h) => this.drawDoorstep(h));
      if (row.id === 'front') mine.forEach((h) => this.drawStake(h));
      ctx.restore();
      if (row.id === 'back') this.drawFlakes(0.34, 0.6);
      if (row.id === 'mid') this.drawFlakes(0.6, 0.82);
    }

    /* 5. foreground */
    this.drawSheet(S.fore, DEPTH.fore, shiver(1), BAND.fore);
    this.drawFlakes(0.82, 1.01);
    this.drawEvents();
    this.drawNearFlakes();

    this.drawFootlights();
    this.drawTether();

    /* 6. grade: the corners of the box fall away */
    const v = ctx.createRadialGradient(W / 2, H * 0.52, H * 0.42, W / 2, H * 0.52, H * 1.02);
    v.addColorStop(0, 'rgba(3,5,16,0)');
    v.addColorStop(1, 'rgba(3,5,16,0.5)');
    ctx.fillStyle = v;
    ctx.fillRect(0, 0, W, H);

    /* 7. the title hangs just behind the mat, in front of everything else */
    this.drawMobile(1);

    /* 8. the mat board */
    SN.drawSheet(ctx, S.frame, 0, 0);
  };

  /* --------------------------- pieces of draw() -------------------------- */

  Stage.prototype.drawTwinkle = function (depth) {
    const ctx = this.ctx, stars = this.sheets.sky.stars, t = this.t;
    const dx = this.px(depth) + PAD;
    ctx.save();
    ctx.globalCompositeOperation = 'lighter';
    for (let i = 0; i < stars.length; i += 3) {
      const s = stars[i];
      const a = 0.5 + 0.5 * Math.sin(t * (1.2 + (i % 7) * 0.3) + s.phase);
      if (a < 0.6) continue;
      ctx.fillStyle = rgba('#EAF4FF', (a - 0.6) * 1.6);
      ctx.beginPath();
      ctx.arc(s.x + dx, s.y, s.r * 1.6, 0, 7);
      ctx.fill();
      if (s.big) {
        ctx.fillRect(s.x + dx - s.r * 5, s.y - 0.4, s.r * 10, 0.8);
        ctx.fillRect(s.x + dx - 0.4, s.y - s.r * 5, 0.8, s.r * 10);
      }
    }
    ctx.restore();
  };

  Stage.prototype.drawMobile = function (band) {
    const ctx = this.ctx;
    this.mobile.forEach((o) => {
      if ((o.band || 0) !== (band || 0)) return;
      const ax = o.x - this.cam * CAM_RANGE * (o.band ? 0 : o.depth), ay = FRAME.t - 6;
      const ex = ax + Math.sin(o.ang) * o.len, ey = ay + Math.cos(o.ang) * o.len;
      const sp = o.sprite;
      // thread
      ctx.strokeStyle = o.band ? 'rgba(236,240,250,0.5)' : 'rgba(226,238,255,0.34)';
      ctx.lineWidth = 0.9;
      ctx.beginPath();
      if (o.kind === 'cloud') {
        const half = sp.w0 * 0.28;
        ctx.moveTo(ax - half, ay); ctx.lineTo(ex - half, ey + sp.h0 * 0.2);
        ctx.moveTo(ax + half, ay); ctx.lineTo(ex + half, ey + sp.h0 * 0.2);
      } else {
        ctx.moveTo(ax, ay); ctx.lineTo(ex, ey + (o.kind === 'letter' ? 3 : 0));
      }
      ctx.stroke();
      ctx.save();
      ctx.translate(ex, ey);
      ctx.rotate(-o.ang * (o.kind === 'cloud' ? 0.3 : 1) + (o.twist || 0));
      if (o.kind === 'moon') SN.drawSheet(ctx, sp, -sp.r - sp.m, -8 - sp.m);
      else if (o.kind === 'star') SN.drawSheet(ctx, sp, -sp.r - sp.m, -sp.m - 1);
      else if (o.kind === 'letter') SN.drawSheet(ctx, sp, -sp.w0 / 2 - sp.m, -sp.m);
      else SN.drawSheet(ctx, sp, -sp.w0 / 2 - sp.m, -sp.m);
      ctx.restore();
    });
  };

  Stage.prototype.drawFarLights = function (layer, depth, dy) {
    const ctx = this.ctx, L = this.sprites.lights, t = this.t;
    this.drawSheet(this.farSheets[layer], depth, dy, BAND[layer]);
    // twinkle: a rotating subset gets one more stamp
    ctx.save();
    ctx.globalCompositeOperation = 'lighter';
    const dx = this.px(depth) + PAD;
    const far = this.world.far;
    for (let i = Math.floor(t * 3) % 5; i < far.length; i += 5) {
      const f = far[i];
      if (f.layer !== layer || f.state === 'dark') continue;
      const a = 0.5 + 0.5 * Math.sin(t * 2.2 + f.phase);
      stamp(ctx, L.far[f.state === 'critical' ? 'red' : f.state === 'danger' ? 'ember' : 'gold'], f.x + dx, f.y + dy, f.size * 0.8, a * 0.5);
    }
    ctx.restore();
    ctx.globalAlpha = 1;
  };

  Stage.prototype.drawBell = function (depth, dy) {
    const ctx = this.ctx, b = this.sprites.bell;
    const x = this.bellAt.x + this.px(depth) + PAD, y = this.bellAt.y + dy;
    const age = this.bell ? this.t - this.bell.t0 : -1;
    const ang = age >= 0 ? 0.5 * Math.cos(age * 5.2) * Math.exp(-age * 0.55) : 0;   // strike, then ring down
    ctx.save();
    ctx.translate(x, y - 6);
    ctx.rotate(ang);
    ctx.scale(0.72, 0.72);
    SN.drawSheet(ctx, b, -b.px, -b.py);
    ctx.restore();
    if (Math.abs(ang) > 0.15) {
      // the toll, drawn the way a paper-cutter would draw sound: nested arcs
      ctx.save();
      ctx.lineCap = 'round';
      [22, 33, 45].forEach((rad, i) => {
        [['rgba(10,22,60,0.55)', 3.4], [rgba('#F4F8FF', 0.95), 1.6]].forEach(([col, lw]) => {
          ctx.strokeStyle = col;
          ctx.lineWidth = lw;
          ctx.globalAlpha = 0.9 - i * 0.24;
          ctx.beginPath(); ctx.arc(x, y + 8, rad, -0.6, 0.6); ctx.stroke();
          ctx.beginPath(); ctx.arc(x, y + 8, rad, Math.PI - 0.6, Math.PI + 0.6); ctx.stroke();
        });
      });
      ctx.restore();
    }
  };

  /** The warm part of a house: one or two sprite draws plus bloom stamps. */
  Stage.prototype.drawHouseLight = function (h) {
    const ctx = this.ctx, L = this.sprites.lights;
    const lt = (h.light = lightOf(h.wallet, this.t));
    if (h.override) Object.assign(lt, h.override);
    if (h.wallet.state === 'dark') {
      const veil = SN.ensureVeil(h);
      ctx.globalAlpha = 0.5;
      SN.drawSheet(ctx, veil, h.wallet.x - veil.ox, h.wallet.baseY - veil.oy);
      ctx.globalAlpha = 1;
    }
    if (lt.level <= 0.01) return;
    const x = h.wallet.x - h.lit.ox, y = h.wallet.baseY - h.lit.oy;
    const e = h.ember ? lt.ember : 0;
    ctx.globalAlpha = lt.level * (1 - e * 0.85);
    SN.drawSheet(ctx, h.lit, x, y);
    if (e > 0.01) { ctx.globalAlpha = lt.level * e; SN.drawSheet(ctx, h.ember, x, y); }
    if (lt.hot) {
      // a strobe on its bright beat overexposes: the same sprite again, added
      ctx.globalCompositeOperation = 'lighter';
      ctx.globalAlpha = lt.hot * 0.55;
      SN.drawSheet(ctx, h.ember || h.lit, x, y);
      ctx.globalCompositeOperation = 'source-over';
    }
    // bloom: light leaving the paper and hanging in the cold air
    ctx.save();
    ctx.globalCompositeOperation = 'screen';
    const bloom = e > 0.5 ? L.bloom.ember : L.bloom.gold;
    h.anchors.windows.forEach((wd) => {
      stamp(ctx, bloom, wd.x, wd.y, (Math.max(wd.w, wd.h) / 64) * 3, lt.level);
    });
    // and one wide, faint aura for the whole house
    stamp(ctx, e > 0.5 ? L.pool.ember : L.pool.gold, h.wallet.x, (h.wallet.baseY + h.anchors.top[1]) / 2, (h.sp.w / 96) * 1.25, lt.level * 0.34, 1);
    ctx.restore();
    ctx.globalAlpha = 1;
  };

  /** The light string: rope, sockets, bulbs, halos. */
  Stage.prototype.drawString = function (h) {
    const ctx = this.ctx, L = this.sprites.lights, s = h.sp.s, t = this.t;
    const lt = h.light || lightOf(h.wallet, t);
    const hue = lt.hue;
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    h.ropes.forEach((rp) => {
      const ns = rp.nodes;
      ctx.strokeStyle = 'rgba(4,7,20,0.9)';
      ctx.lineWidth = Math.max(0.8, 1.15 * s);
      ctx.beginPath();
      ctx.moveTo(ns[0].x, ns[0].y);
      for (let i = 1; i < ns.length; i++) ctx.lineTo(ns[i].x, ns[i].y);
      ctx.stroke();
    });
    const k = 0.5 + 0.56 * s;
    // halos first (additive), then cores on top
    ctx.save();
    ctx.globalCompositeOperation = 'lighter';
    h.ropes.forEach((rp) => rp.nodes.forEach((n, i) => {
      const b = rp.bulbs[i];
      if (!b || !b.alive || b.popped) return;
      const tw = h.wallet.state === 'critical' || h.wallet.state === 'danger' ? (Math.sin(t * 31 + b.phase * 7) > -0.2 ? 1 : 0.25) : 0.92 + 0.08 * Math.sin(t * 2 + b.phase);
      stamp(ctx, L.halo[hue], n.x, n.y + 3 * s, k * (lt.hot ? 0.95 : 0.62), lt.level * tw * 0.8);
    }));
    ctx.restore();
    h.ropes.forEach((rp) => rp.nodes.forEach((n, i) => {
      const b = rp.bulbs[i];
      if (!b) return;
      const on = b.alive && !b.popped && lt.level > 0.2;
      ctx.fillStyle = 'rgba(4,7,20,0.95)';
      ctx.fillRect(n.x - 0.9 * s, n.y - 0.4, 1.8 * s, 2.2 * s);
      stamp(ctx, on ? L.core[hue] : L.core.dead, n.x, n.y + 3.2 * s, on ? k * 0.72 : k * 0.6, on ? Math.min(1, 0.35 + lt.level) : 0.9);
    }));
    ctx.globalAlpha = 1;
    // the stop-loss wreath hangs on the door
    if (h.wreath) {
      const p = h.anchors.doorTop;
      SN.drawSheet(ctx, h.wreath, p[0] - h.wreath.r - 5, p[1] - h.wreath.r - 5);
    }
  };

  /** Chimney puffs: any fill breathes one out. Flat discs of tracing paper, not vapour. */
  Stage.prototype.drawSmoke = function (h) {
    if (!h.wallet.smoking || h.sp.kind === 'tower') return;
    const ctx = this.ctx, t = this.t, s = h.sp.s;
    const [cx, cy] = h.anchors.chimney;
    const lean = this.wind / 900;
    for (let i = 0; i < 4; i++) {
      const age = ((t * 0.16 + i / 4 + (h.wallet.seed % 97) / 97) % 1);
      const y = cy - age * 62 * s;
      const x = cx + Math.sin(age * 5 + i * 2.1) * 4 * s + lean * age * age * 120 * s + age * 7 * s;
      const rad = (2.6 + age * 6.5) * s;
      const a = Math.sin(Math.PI * Math.min(1, age * 1.15)) * 0.3;
      ctx.fillStyle = rgba('#AFC6E6', a);
      ctx.beginPath();
      ctx.arc(x, y, rad, 0, 7);
      ctx.fill();
      ctx.strokeStyle = rgba('#E6F0FC', a * 0.8);
      ctx.lineWidth = 0.8;
      ctx.beginPath();
      ctx.arc(x, y, rad - 0.4, Math.PI * 1.05, Math.PI * 1.75);
      ctx.stroke();
    }
  };

  /** Warm light pooling on the snow in front of a lit house. */
  Stage.prototype.drawPool = function (h) {
    const lt = h.light;
    if (!lt || lt.level <= 0.02) return;
    const ctx = this.ctx, L = this.sprites.lights, s = h.sp.s;
    const row = ROWS.find((q) => q.id === h.wallet.row);
    ctx.save();
    ctx.globalCompositeOperation = 'screen';
    stamp(ctx, lt.ember > 0.5 ? L.pool.ember : L.pool.gold, h.wallet.x, RIDGE[row.ridge](h.wallet.x) + 10 * s, (h.sp.w / 96) * 1.15, lt.level, 0.34);
    ctx.restore();
    ctx.globalAlpha = 1;
  };

  Stage.prototype.drawDoorstep = function (h) {
    const ctx = this.ctx, PR = this.sprites.parcels;
    h.doorstep.forEach((it) => {
      const sp = it.kind === 'present' ? PR.presents[it.idx] : PR.coal[it.idx];
      ctx.save();
      ctx.translate(it.x, it.y);
      ctx.rotate(it.rot);
      ctx.scale(it.s, it.s);
      if (it.kind === 'present') SN.drawSheet(ctx, sp, -sp.w0 / 2 - 5, -sp.h0 - 7);
      else SN.drawSheet(ctx, sp, -sp.r - 4, -sp.r * 1.6 - 4);
      ctx.restore();
    });
  };

  /** Name stake in the snow in front of the five largest houses. */
  Stage.prototype.drawStake = function (h) {
    if (h.wallet.id > 4) return;
    const ctx = this.ctx, w = h.wallet;
    const doorSide = h.anchors.door[0] < w.x ? 1 : -1;       // stand on the side away from the door
    const x = w.x + doorSide * h.sp.w * 0.16;
    const y = RIDGE.front(x) + 47;
    const gone = w.state === 'dark' || w.state === 'liquidating';
    ctx.save();
    ctx.translate(x, y);
    ctx.rotate(((w.seed % 9) - 4) * 0.008);
    ctx.fillStyle = '#081029';
    ctx.fillRect(-1.2, -2, 2.4, 16);
    ctx.font = '500 11.5px "Jost", sans-serif';
    const label = w.label;
    const sub = gone ? 'gone dark' : `${SN.fmtUsd(w.ntl)} ${w.coin} ${w.side}`;
    const tw = Math.max(ctx.measureText(label).width, ctx.measureText(sub).width) + 18;
    const r = rng(w.seed ^ 0x99);
    SN.cutSheet(ctx, SN.facetPath(SN.handCut([[-tw / 2, -31], [tw / 2, -31], [tw / 2, -1], [-tw / 2, -1]], r, { amp: 0.3, seg: 18, corner: 0.6 })), {
      fill: gone ? '#101731' : '#15214B', shadow: { blur: 5, y: 2.5, color: 'rgba(0,2,10,0.7)' }, grain: 1, rim: { w: 1 },
    });
    ctx.textAlign = 'center';
    ctx.fillStyle = rgba(P.cream, gone ? 0.55 : 0.96);
    ctx.fillText(label, 0, -18.5);
    ctx.font = '400 10.5px "Jost", sans-serif';
    ctx.fillStyle = gone ? rgba(P.mist, 0.85) : rgba(P.foil, 0.96);
    ctx.fillText(sub, 0, -6.5);
    ctx.restore();
  };

  /** A newcomer flies a pennant from the roof for its first minute. */
  Stage.prototype.drawPennant = function (h) {
    if (h.wallet.state !== 'new') return;
    const ctx = this.ctx, s = h.sp.s, [x, y] = h.anchors.top;
    const flap = Math.sin(this.t * 6 + h.wallet.seed) * 1.5 + this.wind / 260;
    ctx.save();
    ctx.strokeStyle = 'rgba(8,14,36,0.95)';
    ctx.lineWidth = Math.max(1, 1.3 * s);
    ctx.beginPath(); ctx.moveTo(x, y + 8 * s); ctx.lineTo(x, y - 24 * s); ctx.stroke();
    ctx.fillStyle = P.gold;
    ctx.shadowColor = 'rgba(255,190,90,0.7)';
    ctx.shadowBlur = 8 * SN.getDPR();
    ctx.beginPath();
    ctx.moveTo(x, y - 24 * s);
    ctx.quadraticCurveTo(x + 10 * s, y - 22 * s + flap, x + 21 * s, y - 18 * s + flap);
    ctx.quadraticCurveTo(x + 10 * s, y - 15 * s + flap * 0.5, x, y - 13 * s);
    ctx.closePath();
    ctx.fill();
    ctx.restore();
  };

  Stage.prototype.drawFlakes = function (z0, z1) {
    const ctx = this.ctx, sprites = this.sprites.flakes.sharp;
    const shock = this.shock, t = this.t;
    const gale = clamp((Math.abs(this.wind) - 200) / 400, 0, 1);
    for (let i = 0; i < this.flakes.length; i++) {
      const f = this.flakes[i];
      if (f.z < z0 || f.z >= z1) continue;
      let x = f.x - this.cam * CAM_RANGE * lerp(0.2, 1, f.z), y = f.y;
      if (shock) {
        // the ring shoves flakes outward as it passes
        const dx = x - shock.x, dy = y - shock.y, d = Math.hypot(dx, dy) || 1;
        const R = (t - shock.t0) * shock.speed;
        const k = Math.exp(-Math.pow((d - R) / 46, 2)) * 26;
        x += (dx / d) * k; y += (dy / d) * k;
      }
      const sp = sprites[f.sprite];
      const sc = f.size / sp.r;
      ctx.save();
      ctx.translate(x, y);
      if (gale > 0.25) {
        // in a gale each scrap smears along its path: cheap motion blur
        ctx.rotate(Math.atan2(lerp(16, 58, f.z), this.wind * lerp(0.05, 0.16, f.z)));
        ctx.scale(sc * (1 + gale * 2.6), sc * 0.55);
      } else {
        ctx.rotate(f.rot);
        ctx.scale(sc, sc * (0.3 + 0.7 * Math.abs(Math.cos(f.flip))));
      }
      ctx.globalAlpha = lerp(0.5, 0.96, f.z) * (0.7 + 0.3 * Math.abs(Math.sin(f.flip)));
      SN.drawSheet(ctx, sp, -sp.r, -sp.r);
      ctx.restore();
    }
    ctx.globalAlpha = 1;
  };

  Stage.prototype.drawNearFlakes = function () {
    const ctx = this.ctx, sprites = this.sprites.flakes.soft;
    this.nearFlakes.forEach((f) => {
      const sp = sprites[f.sprite];
      const sc = f.size / sp.r;
      ctx.save();
      ctx.translate(f.x - this.cam * CAM_RANGE * 1.4, f.y);
      ctx.rotate(f.rot);
      ctx.scale(sc, sc * (0.4 + 0.6 * Math.abs(Math.cos(f.flip))));
      ctx.globalAlpha = 0.62;
      SN.drawSheet(ctx, sp, -sp.r, -sp.r);
      ctx.restore();
    });
    ctx.globalAlpha = 1;
  };

  /** Footlights: when a Quicknode feed delivers, its shell throws a breath of green up the snow bank. */
  Stage.prototype.drawFootlights = function () {
    if (!this.footlights) return;
    const ctx = this.ctx, L = this.sprites.lights;
    ctx.save();
    ctx.globalCompositeOperation = 'screen';
    this.footlights.forEach((f) => { if (f.on > 0.02) stamp(ctx, L.pulse, f.x, H - FRAME.b - 2, 3.4, f.on * 0.5, 0.5); });
    ctx.restore();
    ctx.globalAlpha = 1;
  };

  /** The thread that ties the hover card to its house. */
  Stage.prototype.drawTether = function () {
    if (!this.tether) return;
    const ctx = this.ctx, { from, to } = this.tether;
    const h = this.hovered;
    const row = ROWS.find((q) => q.id === h.wallet.row);
    const tx = to[0] + this.px(row.depth) + PAD, ty = to[1];
    const mx = (from[0] + tx) / 2, my = Math.max(from[1], ty) + 34 + Math.abs(tx - from[0]) * 0.05;
    ctx.save();
    ctx.strokeStyle = 'rgba(243,234,211,0.62)';
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(from[0], from[1]);
    ctx.quadraticCurveTo(mx, my, tx, ty);
    ctx.stroke();
    // the knot
    ctx.fillStyle = P.cream;
    ctx.beginPath(); ctx.arc(tx, ty, 2.6, 0, 7); ctx.fill();
    ctx.strokeStyle = 'rgba(243,234,211,0.5)';
    ctx.beginPath(); ctx.arc(tx, ty, 6, 0, 7); ctx.stroke();
    ctx.restore();
  };

  /** Shockwave ring, sparks and shards. */
  Stage.prototype.drawEvents = function () {
    const ctx = this.ctx, L = this.sprites.lights, t = this.t;
    this.balls.forEach((b) => {
      const sp = this.sprites.flakes.sharp[2];
      ctx.save();
      ctx.translate(b.x, b.y);
      ctx.rotate(b.rot);
      ctx.scale(1.5, 1.5);
      SN.drawSheet(ctx, sp, -sp.r, -sp.r);
      ctx.restore();
    });
    if (this.shock) {
      const R = (t - this.shock.t0) * this.shock.speed;
      const fade = clamp(1 - R / 1500, 0, 1);
      if (R > 4 && fade > 0) {
        ctx.save();
        ctx.globalCompositeOperation = 'screen';
        const g = ctx.createRadialGradient(this.shock.x, this.shock.y, Math.max(0, R - 90), this.shock.x, this.shock.y, R + 6);
        g.addColorStop(0, 'rgba(210,230,255,0)');
        g.addColorStop(0.72, `rgba(210,230,255,${0.16 * fade})`);
        g.addColorStop(0.95, `rgba(240,247,255,${0.62 * fade})`);
        g.addColorStop(1, 'rgba(210,230,255,0)');
        ctx.fillStyle = g;
        ctx.fillRect(0, 0, W, H);
        ctx.restore();
        // the crest of the wave, and its first echo
        ctx.strokeStyle = `rgba(244,249,255,${0.5 * fade})`;
        ctx.lineWidth = 1.6;
        ctx.beginPath(); ctx.arc(this.shock.x, this.shock.y, R, 0, 7); ctx.stroke();
        ctx.strokeStyle = `rgba(236,244,255,${0.3 * fade})`;
        ctx.lineWidth = 1.2;
        ctx.beginPath(); ctx.arc(this.shock.x, this.shock.y, R * 0.6, 0, 7); ctx.stroke();
      }
    }
    if (this.sparks.length) {
      const flakes = this.sprites.flakes.sharp;
      // snow knocked off a roof: chunks of the same paper
      this.sparks.forEach((s) => {
        if (s.kind !== 'snow') return;
        const sp = flakes[s.i % flakes.length];
        ctx.save();
        ctx.translate(s.x, s.y);
        ctx.rotate(s.rot || 0);
        ctx.scale(s.k, s.k * 0.8);
        SN.drawSheet(ctx, sp, -sp.r, -sp.r);
        ctx.restore();
      });
      ctx.save();
      ctx.globalCompositeOperation = 'lighter';
      this.sparks.forEach((s) => {
        if (s.kind === 'snow') return;
        if (s.kind === 'pop') {
          // the bulb that is bursting right now
          stamp(ctx, L.halo.gold, s.x, s.y, 2.1, 1);
          stamp(ctx, L.core.gold, s.x, s.y, 2.4, 1);
          ctx.strokeStyle = 'rgba(255,240,200,0.95)';
          ctx.lineWidth = 1.3;
          for (let i = 0; i < 9; i++) {
            const a = i * 0.698 + 0.3, r0 = 9 + (i % 3) * 3, r1 = r0 + 9 + (i % 2) * 7;
            ctx.beginPath(); ctx.moveTo(s.x + Math.cos(a) * r0, s.y + Math.sin(a) * r0); ctx.lineTo(s.x + Math.cos(a) * r1, s.y + Math.sin(a) * r1); ctx.stroke();
          }
          ctx.globalAlpha = 1;
          return;
        }
        ctx.strokeStyle = s.shard ? 'rgba(214,228,255,0.85)' : 'rgba(255,206,120,0.95)';
        ctx.lineWidth = s.shard ? 1.2 : 1.5;
        ctx.beginPath();
        ctx.moveTo(s.x, s.y);
        ctx.lineTo(s.x - s.vx * 0.04, s.y - s.vy * 0.04);
        ctx.stroke();
        if (!s.shard) stamp(ctx, L.spark, s.x, s.y, (s.k || 1) * 1.3, 1);
      });
      ctx.restore();
      ctx.globalAlpha = 1;
    }
  };

  Object.assign(SN, { Stage, lightOf, makeRope, stepRope, CAM_RANGE });
})(window);
