/* ==========================================================================
   Silent Night: the toy train of the busiest markets (spec F5)
   --------------------------------------------------------------------------
   An engine and up to five wagons cross the snow at the very front, one train
   every 50 s, alternating sides. Each wagon carries a market's name and is as
   long as that market's share of the last 60 s of dollar volume. Cool paper
   only: no lamp, no lit window, no firebox, no glow.

   Integration surface (everything the Stage has to do):

     construct   new Train({ W, ground, reduced, phone, dpr })
                 W        stage width in units
                 ground   (x) => y of the front snow bank, RIDGE.bank; wheels run on ground(x) - 2
                 reduced  true: the train is parked at the left end of the bank
                 phone    true: no train at all (every method is then a no-op)
                 dpr      () => backing pixels per unit (SN.getDPR), for the cached sprites
     setMarkets  train.setMarkets([["BTC", 0.41], ["ETH", 0.22], ...])   up to five, share of the last 60 s.
                 Call it on every `stats` message with `top`. An empty list or null stops new trains.
     step        train.step(dt)                  fixed 1/60 s step
     draw        train.draw(ctx, dx)             dx = shift of the front bank, -cam * camRange * DEPTH.fore
     shed        train.shed(true|false)          true switches the steam discs off
     drawSample  train.drawSample(ctx, w, h)     legend picture: an engine and two wagons on the snow

   A market name comes from the relay, so it is clamped to letters, digits and
   a few symbols, at most 10 characters, before it is ever drawn.
   ========================================================================== */

const SPEED = 112, EVERY = 50, FIRST = 3;            // units/s, seconds between trains, first one this long after markets arrive
const ENGINE = { len: 64, h: 30, r: 6.5, axle: 17 };
const WAGON_H = 22, WAGON_R = 4.5, COUPLING = 6;
const COLOURS = ['#3B4F8F', '#4A5E8E', '#5E74A8', '#6F86B8', '#7F95C4'];
const ENGINE_COL = '#24356E', RIM = '#DCE6F7', WHEEL = '#0B1026', HUB = '#93A8CC', NAME_COL = '#F3EAD3', STEAM = '#AFC6E6';
const PAD = 5;
const FALLBACK_SANS = '"Jost", "Avenir Next", system-ui, sans-serif';
const clamp = (v, lo, hi) => (v < lo ? lo : v > hi ? hi : v);

/** Letters, digits and a few symbols (the prefix colon, an @ index, a dash, dot, slash, plus), at most 10. */
export function cleanName(name) {
  const s = String(name == null ? '' : name).replace(/[^A-Za-z0-9:@_.\-/+]/g, '').slice(0, 10);
  return s || '?';
}

function roundRect(g, x, y, w, h, r) {
  g.beginPath();
  g.moveTo(x + r, y);
  g.arcTo(x + w, y, x + w, y + h, r);
  g.arcTo(x + w, y + h, x, y + h, r);
  g.arcTo(x, y + h, x, y, r);
  g.arcTo(x, y, x + w, y, r);
  g.closePath();
}

export class Train {
  static cleanName = cleanName;

  constructor(o) {
    this.W = o.W;
    this.ground = o.ground;
    this.reduced = !!o.reduced;
    this.phone = !!o.phone;
    this.dpr = o.dpr ? o.dpr() : 1;
    this.t = 0;
    this.markets = [];
    this.run = null;                  // the train on stage
    this.parked = null;               // reduced motion: the train parked at the left end of the bank
    this.old = null;                  // the parked train that is fading out
    this.fade = 1;
    this.next = FIRST;
    this.side = 1;                    // +1 enters from the left, -1 from the right; alternates
    this.steam = true;
    this.remakeT = 0;
    this.wheelSprites = new Map();
    if (!this.phone) this.ensure();
  }

  /** The text scratch canvas and the font: the app's own sans, as the --sans custom property says. */
  ensure() {
    if (this.scratch) return;
    this.scratch = document.createElement('canvas').getContext('2d');
    let fam = FALLBACK_SANS;
    try { fam = getComputedStyle(document.documentElement).getPropertyValue('--sans').trim() || FALLBACK_SANS; } catch (e) { /* no document style */ }
    this.font = `600 11px ${fam}`;
  }

  /** Up to five [name, share] pairs, biggest first. */
  setMarkets(list) {
    if (this.phone) return;
    const out = [];
    if (Array.isArray(list)) for (const e of list) {
      if (out.length >= 5 || !Array.isArray(e)) continue;
      const share = Number(e[1]);
      if (Number.isFinite(share) && share > 0) out.push([cleanName(e[0]), clamp(share, 0, 1)]);
    }
    this.markets = out;
    if (this.reduced && out.length && !this.parked) { this.parked = this.make(out, 1, true); this.fade = 1; this.remakeT = 60; }
    if (this.reduced && !out.length) this.parked = null;
  }

  shed(on) { this.steam = !on; }

  /* ---------------------------- sprites ----------------------------- */
  nameWidth(name) {
    const g = this.scratch;
    g.font = this.font;
    let w = 0;
    for (const ch of name) w += g.measureText(ch).width;
    return w + 0.88 * (name.length - 1);                // letter-spacing .08em of 11 px
  }

  sheet(w, h) {
    const c = document.createElement('canvas');
    c.width = Math.ceil(w * this.dpr); c.height = Math.ceil(h * this.dpr);
    const g = c.getContext('2d');
    g.scale(this.dpr, this.dpr);
    return [c, g];
  }

  /** The cut-paper shadow under every piece, set per sprite: the context's shadow is in pixels, not units. */
  shade(g, on) {
    g.shadowColor = on ? 'rgba(1,3,12,0.5)' : 'transparent';
    g.shadowBlur = on ? 3 * this.dpr : 0;
    g.shadowOffsetY = on ? 2 * this.dpr : 0;
  }

  engineSprite() {
    const w = ENGINE.len + PAD * 2, h = ENGINE.h + 2 + PAD * 2;
    const [c, g] = this.sheet(w, h);
    g.translate(w / 2, ENGINE.h + PAD);
    this.shade(g, true);
    g.fillStyle = ENGINE_COL;
    g.fillRect(-32, -25, 20, 27);                        // cab
    g.fillRect(-33, -28, 22, 3);                         // its roof
    roundRect(g, -12, -16, 44, 18, 6); g.fill();         // boiler
    g.beginPath(); g.moveTo(20, -16); g.lineTo(21.5, -24); g.lineTo(19, -28); g.lineTo(27, -28); g.lineTo(24.5, -24); g.lineTo(26, -16); g.closePath(); g.fill();   // funnel
    g.beginPath(); g.arc(4, -16, 4, Math.PI, 0); g.fill();   // dome
    this.shade(g, false);
    g.fillStyle = WHEEL;                                 // the cab window, unlit
    g.fillRect(-28, -20, 11, 9);
    g.strokeStyle = RIM; g.lineWidth = 1.2; g.lineCap = 'round'; g.lineJoin = 'round';
    g.beginPath();                                       // rim light on the top and left edges
    g.moveTo(-33, -27.4); g.lineTo(-11, -27.4);
    g.moveTo(-31.4, -25); g.lineTo(-31.4, 1);
    g.moveTo(-8, -15.4); g.lineTo(27, -15.4);
    g.moveTo(21.4, -17); g.lineTo(21.8, -23.4);
    g.moveTo(19.6, -27.4); g.lineTo(26.4, -27.4);
    g.stroke();
    g.fillStyle = '#0B1026';
    g.fillRect(-12, 0, 44, 2);                           // chassis
    return c;
  }

  wagonSprite(len, rank, name) {
    const w = len + PAD * 2, h = WAGON_H + 2 + PAD * 2;
    const [c, g] = this.sheet(w, h);
    g.translate(w / 2, WAGON_H + PAD);
    this.shade(g, true);
    g.fillStyle = COLOURS[clamp(rank, 0, 4)];
    roundRect(g, -len / 2, -20, len, 22, 3); g.fill();
    this.shade(g, false);
    g.strokeStyle = RIM; g.lineWidth = 1.2; g.lineCap = 'round';
    g.beginPath(); g.moveTo(-len / 2 + 3, -19.4); g.lineTo(len / 2 - 3, -19.4); g.moveTo(-len / 2 + 0.6, -17); g.lineTo(-len / 2 + 0.6, -1); g.stroke();
    g.fillStyle = '#0B1026';
    g.fillRect(-len / 2 + 2, 0, len - 4, 2);             // chassis
    if (name) {
      g.font = this.font;
      g.fillStyle = NAME_COL;
      g.textBaseline = 'alphabetic';
      let x = -this.nameWidth(name) / 2;
      for (const ch of name) { g.fillText(ch, x, -5.6); x += g.measureText(ch).width + 0.88; }
    }
    return c;
  }

  wheelSprite(r) {
    let c = this.wheelSprites.get(r);
    if (c) return c;
    const [cv, g] = this.sheet(r * 2 + 2, r * 2 + 2);
    g.translate(r + 1, r + 1);
    g.fillStyle = WHEEL;
    g.beginPath(); g.arc(0, 0, r, 0, 6.2832); g.fill();
    g.strokeStyle = HUB; g.lineWidth = 1.1; g.lineCap = 'round';
    g.beginPath(); g.moveTo(0, 0); g.lineTo(0, -r * 0.82); g.stroke();      // a spoke, so the turning shows
    g.fillStyle = HUB;
    g.beginPath(); g.arc(0, 0, r * 0.38, 0, 6.2832); g.fill();
    this.wheelSprites.set(r, cv);
    return cv;
  }

  /* ----------------------------- trains ----------------------------- */
  /** A train for these markets: the engine first, then one wagon a market in rank order. */
  make(markets, dir, named) {
    const cars = [{ kind: 'engine', len: ENGINE.len, r: ENGINE.r, a: ENGINE.axle, sprite: this.engineSprite(), bh: ENGINE.h, name: '' }];
    markets.forEach(([name, share], i) => {
      const len = Math.max(Math.round(44 + 96 * share), Math.ceil(this.nameWidth(name) + 10));    // never shorter than the name plus 10
      cars.push({ kind: 'wagon', len, r: WAGON_R, a: Math.max(10, len / 2 - 12), sprite: this.wagonSprite(len, i, named === false ? '' : name), bh: WAGON_H, name, share });
    });
    for (const c of cars) { c.x = 0; c.y = 0; c.th = 0; c.hop = 0; c.wa = 0; c.w = [{ x: 0, y: 0 }, { x: 0, y: 0 }]; }
    const L = cars.reduce((s, c) => s + c.len, 0) + COUPLING * (cars.length - 1);
    return { cars, dir, L, head: 0, dist: 0 };
  }

  spawn() {
    const tr = this.make(this.markets, this.side, true);
    tr.head = this.side > 0 ? -ENGINE.len / 2 - 8 : this.W + ENGINE.len / 2 + 8;
    this.layout(tr, 0);
    this.layout(tr, 0);
    this.run = tr;
    this.side = -this.side;
  }

  /** Put every car where its two axles stand on the ground, tilt it to them, and keep the couplings 6 apart. */
  layout(tr, dist) {
    const cars = tr.cars, dir = tr.dir;
    for (let i = 0; i < cars.length; i++) {
      const c = cars[i], p = cars[i - 1];
      c.hop = this.reduced ? 0 : 1.5 * Math.sin(Math.PI * (((dist / 80 + i * 0.31) % 1 + 1) % 1));   // 1.5 units every 80 units of travel
      if (i === 0) c.x = tr.head;
      else {
        // the coupling is a distance limit of 6 between the rear hook of the car ahead and the front hook of this one
        const ry = p.y - dir * (p.len / 2) * Math.sin(p.th) - 3 - p.hop, fy = c.y + dir * (c.len / 2) * Math.sin(c.th) - 3 - c.hop;
        const dy = clamp(ry - fy, -5.9, 5.9);
        c.x = p.x - dir * ((p.len / 2) * Math.cos(p.th) + Math.sqrt(36 - dy * dy) + (c.len / 2) * Math.cos(c.th));
      }
      const x1 = c.x - c.a, x2 = c.x + c.a;
      const y1 = this.ground(x1) - 2 - c.r, y2 = this.ground(x2) - 2 - c.r;     // wheel centres: the wheel rests on ground - 2
      c.w[0].x = x1; c.w[0].y = y1; c.w[1].x = x2; c.w[1].y = y2;
      c.th = Math.atan2(y2 - y1, x2 - x1);
      c.y = (y1 + y2) / 2;
    }
  }

  step(dt) {
    if (this.phone) return;
    this.t += dt;
    if (this.reduced) {
      if (this.fade < 1) { this.fade = Math.min(1, this.fade + dt / 0.4); if (this.fade >= 1) this.old = null; }
      this.remakeT -= dt;
      if (this.remakeT <= 0) {                                                  // every 60 s the wagons are made again, with a 400 ms cross-fade
        this.remakeT = 60;
        if (this.parked && this.markets.length) { this.old = this.parked; this.parked = this.make(this.markets, 1, true); this.fade = 0; }
      }
      if (this.parked && !this.parked.laid) this.park(this.parked);
      return;
    }
    if (!this.run && this.markets.length && this.t >= this.next) { this.spawn(); this.next = Math.max(this.next + EVERY, this.t); }
    const tr = this.run;
    if (!tr) return;
    const d = SPEED * dt;
    tr.head += tr.dir * d;
    tr.dist += d;
    this.layout(tr, tr.dist);
    this.layout(tr, tr.dist);                                                  // a second pass settles the hooks
    for (const c of tr.cars) c.wa += (tr.dir * d) / c.r;
    const last = tr.cars[tr.cars.length - 1];
    if (tr.dir > 0 ? last.x - last.len / 2 > this.W + 40 : last.x + last.len / 2 < -40) this.run = null;
  }

  /** Reduced motion: stand the train at the right end of the bank, engine to the right. The left end holds the village sign. */
  park(tr) {
    tr.head = this.W - 44 - ENGINE.len / 2;
    this.layout(tr, 0); this.layout(tr, 0); this.layout(tr, 0);
    tr.laid = true;
  }

  /* ------------------------------ draw ------------------------------ */
  drawTrain(ctx, tr, dx, alpha) {
    ctx.globalAlpha = alpha;
    const cars = tr.cars;
    // couplings
    ctx.strokeStyle = WHEEL; ctx.lineWidth = 2; ctx.lineCap = 'butt';
    ctx.beginPath();
    for (let i = 1; i < cars.length; i++) {
      const p = cars[i - 1], c = cars[i];
      const rx = p.x - tr.dir * (p.len / 2) * Math.cos(p.th), ry = p.y - tr.dir * (p.len / 2) * Math.sin(p.th) - 3 - p.hop;
      const fx = c.x + tr.dir * (c.len / 2) * Math.cos(c.th), fy = c.y + tr.dir * (c.len / 2) * Math.sin(c.th) - 3 - c.hop;
      ctx.moveTo(rx + dx, ry); ctx.lineTo(fx + dx, fy);
    }
    ctx.stroke();
    for (let i = 0; i < cars.length; i++) {
      const c = cars[i], sp = c.sprite;
      ctx.save();
      ctx.translate(c.x + dx, c.y - c.hop);
      ctx.rotate(c.th);
      if (i === 0 && tr.dir < 0) ctx.scale(-1, 1);
      ctx.drawImage(sp, -c.len / 2 - PAD, -(c.bh + PAD), c.len + PAD * 2, c.bh + 2 + PAD * 2);
      if (i === 0 && this.steam && !this.reduced) this.drawSteam(ctx);
      ctx.restore();
      const ws = this.wheelSprite(c.r), k = c.r * 2 + 2;
      for (const w of c.w) {
        ctx.save();
        ctx.translate(w.x + dx, w.y);
        ctx.rotate(c.wa);
        ctx.drawImage(ws, -c.r - 1, -c.r - 1, k, k);
        ctx.restore();
      }
    }
    ctx.globalAlpha = 1;
  }

  /** Three fixed paper discs on a wire above the funnel, bobbing 2 units at 1.4 Hz. Not emitted, so not smoke. */
  drawSteam(ctx) {
    const fx = 23.5, fy = -28, t = this.t;
    ctx.strokeStyle = 'rgba(175,198,230,0.55)'; ctx.lineWidth = 1; ctx.lineCap = 'butt';
    ctx.beginPath(); ctx.moveTo(fx, fy); ctx.lineTo(fx, fy - 34); ctx.stroke();
    const spec = [[11, 3.6], [21, 3.1], [31, 2.6]];
    for (let k = 0; k < 3; k++) {
      const y = fy - spec[k][0] + 2 * Math.sin(2 * Math.PI * 1.4 * t + k * 1.7);
      ctx.fillStyle = 'rgba(1,3,12,0.3)';
      ctx.beginPath(); ctx.arc(fx, y + 1, spec[k][1], 0, 6.2832); ctx.fill();
      ctx.fillStyle = STEAM;
      ctx.beginPath(); ctx.arc(fx, y, spec[k][1], 0, 6.2832); ctx.fill();
    }
  }

  draw(ctx, dx) {
    if (this.phone) return;
    dx = dx || 0;
    ctx.globalCompositeOperation = 'source-over';
    if (this.reduced) {
      if (this.old) this.drawTrain(ctx, this.old, dx, 1 - this.fade);
      if (this.parked && this.parked.laid) this.drawTrain(ctx, this.parked, dx, this.old ? this.fade : 1);
      return;
    }
    if (this.run) this.drawTrain(ctx, this.run, dx, 1);
  }

  /** Legend picture: an engine and two wagons on a strip of snow, no names at this size. */
  drawSample(ctx, w, h) {
    this.ensure();
    const cars = this.sampleCars || (this.sampleCars = [
      { sp: this.wagonSprite(56, 2, ''), len: 56, bh: WAGON_H, r: WAGON_R, a: 16 },
      { sp: this.wagonSprite(70, 0, ''), len: 70, bh: WAGON_H, r: WAGON_R, a: 23 },
      { sp: this.engineSprite(), len: ENGINE.len, bh: ENGINE.h, r: ENGINE.r, a: ENGINE.axle },
    ]);
    const total = cars.reduce((n, c) => n + c.len, 0) + 2 * COUPLING + 2 * PAD, s = Math.min(w / total, (h - 6) / 44);
    ctx.save();
    ctx.globalCompositeOperation = 'source-over';
    const base = h - 6;
    ctx.fillStyle = 'rgba(147,168,204,0.45)';
    ctx.fillRect(0, base, w, h - base);
    let x = (w - (total - 2 * PAD) * s) / 2;
    for (const c of cars) {
      const ws = this.wheelSprite(c.r), k = c.r * 2 + 2;
      ctx.save();
      ctx.translate(x + (c.len / 2) * s, base - (c.r + 1) * s);
      ctx.scale(s, s);
      ctx.drawImage(c.sp, -c.len / 2 - PAD, -(c.bh + PAD), c.len + PAD * 2, c.bh + 2 + PAD * 2);
      for (const dxw of [-c.a, c.a]) { ctx.save(); ctx.translate(dxw, 0); ctx.rotate(dxw); ctx.drawImage(ws, -c.r - 1, -c.r - 1, k, k); ctx.restore(); }
      ctx.restore();
      x += (c.len + COUPLING) * s;
    }
    ctx.restore();
  }
}
