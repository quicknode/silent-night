/* ==========================================================================
   Silent Night: drawing
   --------------------------------------------------------------------------
   Back-to-front compositing of the static sheets with everything that moves,
   restructured from design/js/live.js. Per frame this file only blits sprites
   and sheets, strokes ropes and fills small rects; flicker is globalAlpha on a
   sprite. The only gradient made per frame is the shock ring while one is live.
   ========================================================================== */
import { SN } from './sn.js';
import { Stage, lightOf } from './stage.js';
import { chars } from './protocol.js';

const { lerp, clamp, stamp, rgba, rng, STAGE, RIDGE, ROWS, DEPTH, P } = SN;
const DEAD = { calm: 0, uneasy: 0.06, danger: 0.3, critical: 0.18 };
const hash1 = (n) => { const s = Math.sin(n * 127.1) * 43758.5453; return s - Math.floor(s); };
const smooth = (x) => { x = clamp(x, 0, 1); return x * x * (3 - 2 * x); };

/** Blit the visible strip of one static sheet with its parallax offset. */
Stage.prototype.blit = function (sheet, depth, dy, band) {
  const dpr = SN.getDPR(), YO = STAGE.YO;
  const x = -STAGE.PAD - this.cam * STAGE.camRange * depth;
  const y0 = Math.max(-YO, Math.floor(band ? band[0] : -YO)), y1 = Math.min(STAGE.CH, Math.ceil(band ? band[1] : STAGE.CH));
  const sy = Math.round((y0 + YO) * dpr), sh = Math.min(sheet.height - sy, Math.round((y1 - y0) * dpr));
  if (sh <= 0) return;
  this.ctx.drawImage(sheet, 0, sy, sheet.width, sh, x, sy / dpr - YO + (dy || 0), sheet.lw, sh / dpr);
};

/** How far a layer is jolted right now by the shockwaves passing through the box. */
Stage.prototype.shiver = function (depth) {
  if (this.reduced || !this.shocks.length) return 0;
  let y = 0;
  for (const s of this.shocks) {
    const age = this.t - s.t0 - (1 - depth) * 0.16;
    if (age < 0 || age > 1.4) continue;
    y += Math.sin(age * 42) * Math.exp(-age * 5) * 3.2 * (0.4 + depth * 0.6) * s.amp;
  }
  return y;
};

Stage.prototype.draw = function () {
  const ctx = this.ctx, S = this.sheets, L = this.sprites.lights, t = this.t, B = this.BAND;
  const dpr = SN.getDPR(), YO = STAGE.YO, W = STAGE.W;
  this.stats.frames++;
  ctx.setTransform(dpr, 0, 0, dpr, 0, YO * dpr);
  ctx.globalAlpha = 1;
  ctx.globalCompositeOperation = 'source-over';

  // push-in: the camera leans toward a big house as its light goes out
  if (this.zoom) {
    const a = t - this.zoom.t0;
    const k = 1 + 0.015 * (a < 0.6 ? smooth(a / 0.6) : a < 1.2 ? 1 : 1 - smooth((a - 1.2) / 1.6));   // 1.5% in 600 ms
    const zx = this.zoom.x + this.rowDx(this.zoom.row.depth), zy = this.zoom.y;
    ctx.translate(zx, zy); ctx.scale(k, k); ctx.translate(-zx, -zy);
  }

  /* 1. sky */
  this.blit(S.sky, DEPTH.sky, 0, B.sky);
  this.drawTwinkle(DEPTH.sky);
  this.aurora.draw(ctx, -this.cam * STAGE.camRange * DEPTH.sky);      // behind the moon and everything that hangs

  /* 2. the mobile: moon, stars, clouds on their threads */
  ctx.globalCompositeOperation = 'screen';
  const moonX = STAGE.MOON.x - this.cam * STAGE.camRange * DEPTH.moon;
  stamp(ctx, L.moonHalo, moonX + Math.sin(this.moon.ang) * this.moon.len, STAGE.MOON.y, 1.02, 0.95 * (1 - 0.35 * (this.moonDim || 0)));
  ctx.globalCompositeOperation = 'source-over';
  ctx.globalAlpha = 1;
  this.drawMobile(0);
  this.drawComet();
  this.drawFallers();

  /* 3. mountains and far hills, with the far lights pricked into them */
  const sA = this.shiver(DEPTH.farA), sB = this.shiver(DEPTH.farB);
  this.blit(S.peaks, DEPTH.peaks, this.shiver(DEPTH.peaks) * 0.5, B.peaks);
  this.blit(S.farA, DEPTH.farA, sA, B.farA);
  this.drawFarLights('farA', DEPTH.farA, sA);
  this.blit(S.farB, DEPTH.farB, sB, B.farB);
  this.drawBell(DEPTH.farB, sB);
  this.drawFarLights('farB', DEPTH.farB, sB);
  this.drawFlakes(this.flakeGroups.far);

  /* 4. the village, back row to front row */
  for (let i = ROWS.length - 1; i >= 0; i--) {
    const row = ROWS[i], rt = this.rt[row.id], sh = S.rows[row.id];
    if (!rt || !sh) continue;
    const dy = this.shiver(row.depth), dx = this.rowDx(row.depth), mine = rt.houses;
    this.blit(sh.houses, row.depth, dy, B.rows[row.id].houses);
    ctx.save();
    ctx.translate(dx, dy);
    for (const h of mine) this.drawHouseLight(h);
    for (const h of mine) this.drawRoofSnow(h);
    for (const h of mine) this.drawString(h);
    this.drawPuffs(row);
    this.santa.drawRow(ctx, row);          // the falling gift, its trail and the sequins, in the winner's row
    for (const h of mine) this.drawPennant(h);
    ctx.restore();
    this.blit(sh.hill, row.depth, dy, B.rows[row.id].hill);
    ctx.save();
    ctx.translate(dx, dy);
    this.drawGround(rt);
    for (const h of mine) this.drawPool(h);
    this.drawParcels(rt);
    this.drawChunks(row);
    if (i === 0) for (const h of mine) this.drawStake(h);
    ctx.restore();
    this.drawFlakes(this.flakeGroups[row.id]);
  }

  /* 5. foreground */
  const sF = this.shiver(1);
  this.blit(S.fore, DEPTH.fore, sF, B.fore);
  this.drawPop(sF);
  this.drawEvents();
  this.drawNearFlakes();
  this.bigFlakes.draw(ctx, -this.cam * STAGE.camRange * DEPTH.fore);  // large trades: paper snowflakes in front of the houses
  this.train.draw(ctx, -this.cam * STAGE.camRange * DEPTH.fore);      // the five busiest markets, on the front bank
  this.drawFootlights();
  this.drawMarker();
  this.drawTether();

  /* 6. grade: the corners of the box fall away */
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.drawImage(this.sprites.vignette, 0, 0, W, STAGE.H);

  /* 7. the title hangs just behind the mat, in front of everything else */
  ctx.setTransform(dpr, 0, 0, dpr, 0, YO * dpr);
  this.drawMobile(1);

  /* 8. the mat board */
  SN.drawSheet(ctx, S.frame, 0, -YO);
};

/* --------------------------- pieces of draw() -------------------------- */

Stage.prototype.drawTwinkle = function (depth) {
  const ctx = this.ctx, stars = this.sheets.sky.stars, t = this.t;
  const dx = -this.cam * STAGE.camRange * depth;
  ctx.globalCompositeOperation = 'lighter';
  for (let i = 0; i < stars.length; i += 3) {
    const s = stars[i];
    const a = 0.5 + 0.5 * Math.sin(t * (1.2 + (i % 7) * 0.3) + s.phase);
    if (a < 0.6) continue;
    ctx.fillStyle = rgba('#EAF4FF', (a - 0.6) * 1.6);
    const r = s.r * 1.6;
    ctx.fillRect(s.x + dx - r, s.y - r, r * 2, r * 2);
    if (s.big) {
      ctx.fillRect(s.x + dx - s.r * 5, s.y - 0.4, s.r * 10, 0.8);
      ctx.fillRect(s.x + dx - 0.4, s.y - s.r * 5, 0.8, s.r * 10);
    }
  }
  ctx.globalCompositeOperation = 'source-over';
};

Stage.prototype.drawMobile = function (band) {
  const ctx = this.ctx, R = STAGE.camRange, ay = this.TOPY - 6;
  for (const o of this.mobile) {
    if ((o.band || 0) !== (band || 0) || o.hidden) continue;
    const ax = o.x - this.cam * R * (o.band ? 0 : o.depth);
    const ex = ax + Math.sin(o.ang) * o.len, ey = ay + Math.cos(o.ang) * o.len;
    const sp = o.sprite, two = o.kind === 'cloud' || o.kind === 'storm';
    // a star that fell (a liquidation elsewhere): the thread hangs empty for 20 s, then a new star is lowered down it
    let hang = 1, alpha = 1;
    if (o.away) {
      const since = this.t - o.away.t0, back = this.t - o.away.back;
      if (this.reduced) alpha = back >= 0 ? clamp(back / 1.2, 0, 1) : clamp(1 - since / 0.5, 0, 1);    // no fall: it fades out and back in
      else if (back < 0) alpha = 0;
      else hang = smooth(back / 1.2);
    }
    ctx.strokeStyle = o.band ? 'rgba(236,240,250,0.5)' : 'rgba(226,238,255,0.34)';
    ctx.lineWidth = 0.9;
    ctx.beginPath();
    if (two) {
      const half = sp.w0 * 0.28;
      ctx.moveTo(ax - half, ay); ctx.lineTo(ex - half, ey + sp.h0 * 0.2);
      ctx.moveTo(ax + half, ay); ctx.lineTo(ex + half, ey + sp.h0 * 0.2);
    } else {
      ctx.moveTo(ax, ay); ctx.lineTo(ex, ey + (o.kind === 'letter' ? 3 : 0));
    }
    ctx.stroke();
    if (alpha <= 0) continue;
    ctx.save();
    ctx.globalAlpha = alpha;
    ctx.translate(ax + (ex - ax) * hang, ay + (ey - ay) * hang);
    ctx.rotate(-o.ang * (two ? 0.3 : 1) + (o.twist || 0));
    if (o.kind === 'moon') SN.drawSheet(ctx, sp, -sp.r - sp.m, -8 - sp.m);
    else if (o.kind === 'star') SN.drawSheet(ctx, sp, -sp.r - sp.m, -sp.m - 1);
    else SN.drawSheet(ctx, sp, -sp.w0 / 2 - sp.m, -sp.m);
    ctx.restore();
    // Santa's team: in front of the moon and the aurora, behind the clouds, the comet and the peaks
    if (o.kind === 'moon' && this.santa) this.santa.draw(ctx);
  }
};

/** Stars that have come off their threads: a liquidation somewhere else on Hyperliquid. Drawn behind the hills. */
Stage.prototype.drawFallers = function () {
  if (!this.fallers.length) return;
  const ctx = this.ctx, R = STAGE.camRange;
  for (const f of this.fallers) {
    const sp = f.sprite;
    ctx.save();
    ctx.translate(f.x - this.cam * R * f.depth, f.y);
    ctx.rotate(f.rot);
    SN.drawSheet(ctx, sp, -sp.r - sp.m, -sp.r - sp.m);
    ctx.restore();
  }
};

/* A market buy over $1M: a silver paper comet runs its wire across the sky, left to right, 1.4 s. */
Stage.prototype.drawComet = function () {
  const c = this.comet;
  if (!c) return;
  const ctx = this.ctx, L = this.sprites.lights, a = this.t - c.t0, u = clamp(a / c.dur, 0, 1);
  const x0 = STAGE.FRAME.l - 30, x1 = STAGE.W - STAGE.FRAME.r + 30;
  const at = (v) => [lerp(x0, x1, v), this.TOPY + lerp(c.y0, c.y1, v) + Math.sin(Math.PI * v) * 26];
  const wire = a < 0.2 ? a / 0.2 : a > c.dur ? Math.max(0, 1 - (a - c.dur) / 0.6) : 1;
  ctx.strokeStyle = rgba('#E2EEFF', 0.3 * wire);
  ctx.lineWidth = 0.8;
  ctx.beginPath();
  for (let i = 0; i <= 12; i++) { const p = at(i / 12); if (i) ctx.lineTo(p[0], p[1]); else ctx.moveTo(p[0], p[1]); }
  ctx.stroke();
  if (a > c.dur) return;
  const e = u * u * (3 - 2 * u) * 0.35 + u * 0.65;
  ctx.globalCompositeOperation = 'lighter';
  for (let i = 1; i <= 14; i++) {
    const p = at(Math.max(0, e - i * 0.012));
    stamp(ctx, L.spark, p[0], p[1], 2.6 - i * 0.14, (1 - i / 15) * 0.8);
  }
  ctx.globalCompositeOperation = 'source-over';
  ctx.globalAlpha = 1;
  const p = at(e), sp = this.sprites.stars[2];
  ctx.save();
  ctx.translate(p[0], p[1]);
  ctx.rotate(a * 5);
  SN.drawSheet(ctx, sp, -sp.r - sp.m, -sp.r - sp.m);
  ctx.restore();
};

Stage.prototype.drawFarLights = function (layer, depth, dy) {
  const ctx = this.ctx, L = this.sprites.lights, t = this.t;
  this.blit(this.farSheets[layer].canvas, depth, dy, this.BAND[layer]);
  ctx.globalCompositeOperation = 'lighter';
  const dx = this.rowDx(depth), far = this.far;
  // twinkle: a rotating subset gets one more stamp, and wallets that just traded flare
  for (let i = Math.floor(t * 3) % 5; i < far.length; i += 5) {
    const f = far[i];
    if (f.layer !== layer || f.state !== 'lit' || t < f.onAt) continue;
    stamp(ctx, L.far[f.hue], f.x + dx, f.y + dy, f.size * 0.8, (0.5 + 0.5 * Math.sin(t * 2.2 + f.phase)) * 0.5);
  }
  for (let i = 0; i < far.length; i++) {
    const f = far[i];
    if (f.layer !== layer) continue;
    // a far wallet that just traded flares to 2.2 times its size for 0.9 s
    if (f.state === 'lit' && t >= f.onAt && t - f.twinkle < 0.9) stamp(ctx, L.far[f.hue], f.x + dx, f.y + dy, f.size * 2.2, 1 - (t - f.twinkle) / 0.9);
    // liquidated: one white flash, 220 ms. With reduced motion there is no flash, only a soft swell over 0.6 s.
    const a = t - f.flashT;
    if (this.reduced) { if (a < 0.6) stamp(ctx, L.core.gold, f.x + dx, f.y + dy, 3, 0.5 * Math.sin((Math.PI * a) / 0.6)); }
    else if (a < 0.22) {
      // a glow that falls off from its centre, not a flat disc: the same reach (26 px), less light in all
      const k = a < 0.12 ? 1 : 1 - (a - 0.12) / 0.1;
      stamp(ctx, L.far.gold, f.x + dx, f.y + dy, 3.25, k);
      stamp(ctx, L.core.gold, f.x + dx, f.y + dy, 1.5, k);
    }
  }
  ctx.globalCompositeOperation = 'source-over';
  ctx.globalAlpha = 1;
};

Stage.prototype.drawBell = function (depth, dy) {
  const ctx = this.ctx, b = this.sprites.bell;
  const x = this.bellAt.x + this.rowDx(depth), y = this.bellAt.y + dy;
  ctx.save();
  ctx.translate(x, y - 6);
  ctx.rotate(this.bell.ang);
  ctx.scale(0.72, 0.72);
  SN.drawSheet(ctx, b, -b.px, -b.py);
  ctx.restore();
  // the toll, drawn the way a paper-cutter would draw sound: nested arcs that open and fade
  if (!this.bell.arcs.length) return;
  ctx.save();
  ctx.lineCap = 'round';
  for (const a of this.bell.arcs) {
    const u = clamp((this.t - a.t0) / 0.5, 0, 1);
    [28, 37, 45].forEach((r1, i) => {
      const rad = lerp(20, r1, u);
      [['rgba(10,22,60,0.55)', 3.4], [rgba('#F4F8FF', 0.95), 1.6]].forEach(([col, lw]) => {
        ctx.strokeStyle = col; ctx.lineWidth = lw; ctx.globalAlpha = (0.9 - i * 0.24) * (1 - u);
        ctx.beginPath(); ctx.arc(x, y + 8, rad, -0.6, 0.6); ctx.stroke();
        ctx.beginPath(); ctx.arc(x, y + 8, rad, Math.PI - 0.6, Math.PI + 0.6); ctx.stroke();
      });
    });
  }
  ctx.restore();
};

/** The warm part of a house: one or two sprite draws plus bloom stamps. */
Stage.prototype.drawHouseLight = function (h) {
  const ctx = this.ctx, L = this.sprites.lights, t = this.t;
  const lt = (h.light = lightOf(h, t, this.reduced));
  const up = -3 * h.lift;
  if (h.lift > 0.02) SN.drawSheet(ctx, h.unlit, h.wallet.x - h.unlit.ox, h.wallet.baseY - h.unlit.oy + up);   // hover: the house lifts 3 px
  if (h.state === 'dark') {
    const veil = SN.ensureVeil(h);
    ctx.globalAlpha = 0.5 * smooth((t - h.darkT) / 1.5);
    SN.drawSheet(ctx, veil, h.wallet.x - veil.ox, h.wallet.baseY - veil.oy + up);
    ctx.globalAlpha = 1;
  }
  if (lt.night > 0.01) {
    // Asleep is not dark. The trader closed up and went to bed: every window is dark but the top one,
    // which stays on, dim and steady. No veil, no bloom, no pool on the snow.
    const wd = h.topWindow || (h.topWindow = h.anchors.windows.reduce((a, b) => (b.y < a.y ? b : a), h.anchors.windows[0]));
    if (wd) {
      ctx.save();
      ctx.beginPath();
      ctx.rect(wd.x - wd.w / 2 - 6, wd.y - wd.h / 2 - 6 + up, wd.w + 12, wd.h + 12);
      ctx.clip();
      ctx.globalAlpha = 0.55 * lt.night;
      SN.drawSheet(ctx, h.lit, h.wallet.x - h.lit.ox, h.wallet.baseY - h.lit.oy + up);
      ctx.restore();
    }
  }
  if (lt.level <= 0.01) return;
  const x = h.wallet.x - h.lit.ox, y = h.wallet.baseY - h.lit.oy + up;
  if (lt.ember > 0.01 && !h.ember) SN.ensureEmber(h);
  const e = h.ember ? lt.ember : 0;
  ctx.globalAlpha = lt.level * (1 - e * 0.85);
  SN.drawSheet(ctx, h.lit, x, y);
  if (e > 0.01) { ctx.globalAlpha = lt.level * e; SN.drawSheet(ctx, h.ember, x, y); }
  if (lt.hot) {
    ctx.globalCompositeOperation = 'lighter';
    ctx.globalAlpha = lt.hot * 0.55;
    SN.drawSheet(ctx, h.ember || h.lit, x, y);
  }
  // bloom: light leaving the paper and hanging in the cold air
  ctx.globalCompositeOperation = 'screen';
  const bloom = e > 0.5 ? L.bloom.ember : L.bloom.gold;
  for (const wd of h.anchors.windows) stamp(ctx, bloom, wd.x, wd.y + up, (Math.max(wd.w, wd.h) / 64) * 3, lt.level);
  stamp(ctx, e > 0.5 ? L.pool.ember : L.pool.gold, h.wallet.x, (h.wallet.baseY + h.anchors.top[1]) / 2 + up, (h.sp.w / 96) * 1.25, lt.level * 0.34, 1);
  ctx.globalCompositeOperation = 'source-over';
  ctx.globalAlpha = 1;
};

/** Snow that has piled on the roof since the page opened: a height field along each slope. */
Stage.prototype.drawRoofSnow = function (h) {
  if (h.state === 'empty') return;
  const ctx = this.ctx, up = -3 * h.lift;
  ctx.fillStyle = h.state === 'dark' ? '#C3D3EA' : '#E6EEF9';
  for (const sl of h.slopes) {
    const c = Math.cos(sl.ang), s = Math.sin(sl.ang);
    const half = sl.step / 2, w = Math.abs(c) * half + 0.7, rise = Math.abs(s) * half;
    // two upright slips per column, heights eased between neighbours, standing on the slope line
    for (let i = 0; i < sl.n; i++) {
      const hgt = sl.hgt[i];
      if (hgt < 0.6) continue;
      const next = i + 1 < sl.n ? sl.hgt[i + 1] : hgt * 0.4;
      for (let k = 0; k < 2; k++) {
        const d = (i + 0.25 + k * 0.5) * sl.step, hh = k ? (hgt + next) / 2 : hgt;
        const x = sl.hi[0] + c * d, y = sl.hi[1] + s * d + up;
        ctx.fillRect(x - w / 2, y - hh - rise / 2, w, hh + rise);
      }
    }
  }
};

/** The light string: rope, sockets, bulbs, halos, and what hangs on the door. */
Stage.prototype.drawString = function (h) {
  if (h.state === 'empty') return;
  const ctx = this.ctx, L = this.sprites.lights, s = h.sp.s, t = this.t;
  const lt = h.light, hue = lt.hue, up = -3 * h.lift;
  if (up) { ctx.save(); ctx.translate(0, up); }
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';
  ctx.strokeStyle = 'rgba(4,7,20,0.9)';
  ctx.lineWidth = Math.max(0.8, 1.15 * s);
  ctx.beginPath();
  for (const rp of h.ropes) {
    const ns = rp.nodes;
    ctx.moveTo(ns[0].x, ns[0].y);
    for (let i = 1; i < ns.length; i++) ctx.lineTo(ns[i].x, ns[i].y);
  }
  ctx.stroke();
  const k = 0.5 + 0.56 * s;
  const dead = DEAD[h.band] || 0, level = lt.bulbs;
  const lively = h.state === 'lit' || h.state === 'asleep' || h.phase === 'liquidating';
  const chop = h.band === 'critical' || h.band === 'danger';
  // halos first (additive), then cores on top
  ctx.globalCompositeOperation = 'lighter';
  const halo = L.halo[hue], hk = k * (h.band === 'critical' && h.phase === 'idle' ? 0.93 : 0.62);
  if (lively && level > 0.05) {
    const wv = h.waveT, nb = h.bulbs.length;
    if (wv != null && t - wv > 1.1 + nb * 0.05) h.waveT = null;
    for (let i = 0; i < nb; i++) {
      const b = h.bulbs[i];
      if (b.popped || b.q < dead || t < b.onAt) continue;
      const tw = this.reduced ? 0.9 : chop && h.phase === 'idle' ? (hash1(Math.floor(t / 0.34 + b.phase * 3) + b.phase) > 0.3 ? 1 : 0.3) : 0.92 + 0.08 * Math.sin(t * 2 + b.phase);
      // search found this house: its bulbs brighten in order, 50 ms apart and 120 ms each, twice, 0.9 s apart
      let wave = 0;
      if (wv != null) { const a = t - wv - i * 0.05; wave = a >= 0 && a < 0.12 ? Math.sin((Math.PI * a) / 0.12) : a >= 0.9 && a < 1.02 ? Math.sin((Math.PI * (a - 0.9)) / 0.12) : 0; }
      stamp(ctx, halo, b.n.x, b.n.y + 3 * s, hk * (1 + 0.7 * wave), Math.min(1, level * tw * 0.8 + wave * 0.5));
    }
  }
  ctx.globalCompositeOperation = 'source-over';
  ctx.fillStyle = 'rgba(4,7,20,0.95)';
  ctx.globalAlpha = 1;
  for (const b of h.bulbs) ctx.fillRect(b.n.x - 0.9 * s, b.n.y - 0.4, 1.8 * s, 2.2 * s);
  for (const b of h.bulbs) {
    const on = lively && !b.popped && b.q >= dead && t >= b.onAt && level > 0.2;
    stamp(ctx, on ? L.core[hue] : L.core.dead, b.n.x, b.n.y + 3.2 * s, on ? k * 0.72 : k * 0.6, on ? Math.min(1, 0.35 + level) : 0.9);
  }
  ctx.globalAlpha = 1;
  // the stop-loss sign on the door: a wreath (resting stop), nothing (no stop), a blank ring (unknown)
  const st = h.stop;
  if (h.state === 'lit' || h.state === 'asleep') {
    const p = h.anchors.doorTop;
    if (st.v === true && st.sprite) {
      const wr = st.sprite, grow = smooth((t - st.t0) / 0.3);
      ctx.save();
      ctx.translate(p[0], p[1] - wr.r);
      ctx.rotate(st.ang);
      ctx.scale(grow, grow);
      SN.drawSheet(ctx, wr, -wr.r - 5, -5);
      ctx.restore();
    } else if (st.v === null && h.state === 'lit') stamp(ctx, this.sprites.ring, p[0], p[1], 0.62 * s + 0.1, 0.9);
  }
  ctx.globalAlpha = 1;
  if (up) ctx.restore();
};

/** Chimney puffs: flat discs of tracing paper, not vapour. */
Stage.prototype.drawPuffs = function (row) {
  if (!this.puffs.length) return;
  const ctx = this.ctx, sp = this.sprites.puff;
  for (const p of this.puffs) {
    if (p.h.row !== row || p.age < 0) continue;
    const u = p.age / p.life;
    // reduced motion: a still plume, each disc at the size it would have had at that height, fading in place
    if (p.still != null) { stamp(ctx, sp, p.x, p.y, ((3.6 + p.still * 8.0) * p.s * p.k) / 11, Math.sin(Math.PI * u) * 0.72); continue; }
    stamp(ctx, sp, p.x, p.y, ((3.6 + u * 8.0) * p.s * p.k) / 11, Math.sin(Math.PI * Math.min(1, u * 1.15)) * 0.72);
  }
  ctx.globalAlpha = 1;
};

/** Warm light pooling on the snow in front of a lit house. */
Stage.prototype.drawPool = function (h) {
  const lt = h.light;
  if (!lt || lt.level <= 0.02) return;
  const ctx = this.ctx, L = this.sprites.lights, s = h.sp.s;
  ctx.globalCompositeOperation = 'screen';
  stamp(ctx, lt.ember > 0.5 ? L.pool.ember : L.pool.gold, h.wallet.x, RIDGE[h.row.ridge](h.wallet.x) + 10 * s, (h.sp.w / 96) * 1.15, lt.level, 0.34);
  ctx.globalCompositeOperation = 'source-over';
  ctx.globalAlpha = 1;
};

/** Snow that has drifted onto the crest of the row's hill. */
Stage.prototype.drawGround = function (rt) {
  const ctx = this.ctx, g = rt.ground, gy = rt.groundY, x0 = -STAGE.PAD;
  ctx.fillStyle = rt.row.snowTone || (rt.row.snowTone = SN.mix(P[rt.row.hill], '#DCEBFA', 0.5));
  for (let i = 0; i < g.length; i++) {
    if (g[i] < 0.5) continue;
    ctx.fillRect(x0 + i * 8, gy[i] - g[i], 8.4, g[i] + 2);
  }
};

/** Presents, coal and fallen wreaths: rigid bodies, drawn where the solver left them. */
Stage.prototype.drawParcels = function (rt) {
  const ctx = this.ctx, t = this.t;
  const one = (p, x, y, ang, alpha) => {
    ctx.save();
    ctx.translate(x, y);
    ctx.rotate(ang);
    ctx.globalAlpha = alpha;
    const sp = p.sprite;
    if (p.paint) p.paint(ctx, alpha);      // Santa's gift draws itself (santa.js)
    else if (p.kind === 'present') { const k = p.w / sp.w0; ctx.scale(k, k); SN.drawSheet(ctx, sp, -sp.w0 / 2 - 5, -sp.h0 / 2 - 7); }
    else if (p.kind === 'coal') { const k = p.rad / sp.r; ctx.scale(k, k); SN.drawSheet(ctx, sp, -sp.r - 4, -sp.r - 4); }
    else SN.drawSheet(ctx, sp, -sp.r - 5, -sp.r - 5);
    ctx.restore();
  };
  // reduced motion: a parcel fades in where it came to rest (stage.parcel)
  for (const b of rt.world.bodies) one(b.plugin, b.position.x, b.position.y, b.angle, b.plugin.still == null ? 1 : clamp((t - b.plugin.still) / 0.4, 0, 1));
  for (const s of this.sinking) {
    if (s.row !== rt.row) continue;
    const u = clamp((t - s.t0) / s.dur, 0, 1);
    one(s.p, s.x, s.y + u * 7, s.ang, 1 - u);
  }
  ctx.globalAlpha = 1;
};

/** Snow sliding off a roof: scraps of the same paper as the flakes. */
Stage.prototype.drawChunks = function (row) {
  if (!this.chunks.length) return;
  const ctx = this.ctx, flakes = this.sprites.flakes.sharp;
  for (const c of this.chunks) {
    if (c.row !== row) continue;
    const sp = flakes[c.sprite % flakes.length], k = c.size / sp.r;
    ctx.save();
    ctx.translate(c.x, c.y);
    ctx.rotate(c.rot);
    ctx.scale(k, k * 0.8);
    ctx.globalAlpha = clamp(c.fade, 0, 1);
    SN.drawSheet(ctx, sp, -sp.r, -sp.r);
    ctx.restore();
  }
  ctx.globalAlpha = 1;
};

/** Text no wider than `max`, cut on whole characters with an ellipsis. The font must be set on `c`. */
function fitText(c, s, max) {
  if (c.measureText(s).width <= max) return s;
  const g = chars(s);
  while (g.length > 1 && c.measureText(g.join('') + '\u2026').width > max) g.pop();
  return g.join('').trimEnd() + '\u2026';
}
const STAKE_TEXT_MAX = 132;     // stage px: a 40 character name must not make a board that covers the neighbours

/** Name stake in the snow in front of the largest houses. Painted once per label, then blitted. */
Stage.prototype.drawStake = function (h) {
  if (h.id >= STAGE.stakes || h.state === 'empty' || !h.d || STAGE.scale < 0.6) return;     // too small a stage to read a stake on
  const gone = h.state === 'dark';
  const r0 = h.d.risk;
  // The riskiest position's own value beside that position's coin (the pairing the board uses). The
  // wallet's total is never put next to one coin: with no position value it stands alone.
  const sub = gone ? 'gone dark' : h.state === 'asleep' ? 'asleep' : r0 && r0.notional > 0 ? `${SN.fmtUsd(r0.notional)} ${r0.coin} ${r0.side}` : SN.fmtUsd(h.d.notional);
  // on a small stage the stake is drawn larger, so its label stays at about 10 px on screen
  const q = clamp(0.88 / STAGE.scale, 1, 1.45);
  const key = h.label + '|' + sub + '|' + q.toFixed(3);
  if (!h.stake || h.stake.key !== key) {
    const probe = this.ctx;
    probe.font = '500 11.5px "Jost", sans-serif';
    const label = fitText(probe, h.label, STAKE_TEXT_MAX);
    const tw = Math.min(STAKE_TEXT_MAX, Math.max(probe.measureText(label).width, probe.measureText(sub).width)) + 18;
    const sc = SN.sheetCanvas((tw + 24) * q, 62 * q), c = sc.ctx;
    c.scale(q, q);
    c.translate(tw / 2 + 12, 40);
    c.fillStyle = '#081029';
    c.fillRect(-1.2, -2, 2.4, 16);
    const r = rng(h.wallet.seed ^ 0x99);
    SN.cutSheet(c, SN.facetPath(SN.handCut([[-tw / 2, -31], [tw / 2, -31], [tw / 2, -1], [-tw / 2, -1]], r, { amp: 0.3, seg: 18, corner: 0.6 })), {
      fill: gone ? '#101731' : '#15214B', shadow: { blur: 5, y: 2.5, color: 'rgba(0,2,10,0.7)' }, grain: 1, rim: { w: 1 },
    });
    c.textAlign = 'center';
    c.font = '500 11.5px "Jost", sans-serif';
    c.fillStyle = rgba(P.cream, gone ? 0.55 : 0.96);
    c.fillText(label, 0, -18.5);
    c.font = '400 10.5px "Jost", sans-serif';
    c.fillStyle = gone ? rgba(P.mist, 0.85) : rgba(P.foil, 0.96);
    c.fillText(sub, 0, -6.5, STAKE_TEXT_MAX);
    h.stake = { key, canvas: sc.canvas, ox: (tw / 2 + 12) * q, oy: 40 * q };
  }
  const ctx = this.ctx, w = h.wallet;
  const doorSide = h.anchors.door[0] < w.x ? 1 : -1;       // stand on the side away from the door
  const x = w.x + doorSide * h.sp.w * 0.16, y = RIDGE[h.row.ridge](x) + 47;
  ctx.save();
  ctx.translate(x, y);
  ctx.rotate(((w.seed % 9) - 4) * 0.008);
  SN.drawSheet(ctx, h.stake.canvas, -h.stake.ox, -h.stake.oy);
  ctx.restore();
};

/** A newcomer flies a pennant from the roof for its first minute. */
Stage.prototype.drawPennant = function (h) {
  if (this.t > h.pennantUntil || h.state !== 'lit') return;
  const ctx = this.ctx, s = h.sp.s, [x, y] = h.anchors.top;
  const flap = Math.sin(this.t * 6 + h.wallet.seed) * 1.5 + this.wind / 260;
  ctx.strokeStyle = 'rgba(8,14,36,0.95)';
  ctx.lineWidth = Math.max(1, 1.3 * s);
  ctx.beginPath(); ctx.moveTo(x, y + 8 * s); ctx.lineTo(x, y - 24 * s); ctx.stroke();
  ctx.globalCompositeOperation = 'lighter';
  stamp(ctx, this.sprites.lights.halo.gold, x + 10 * s, y - 19 * s, 0.7 * s + 0.2, 0.55);
  ctx.globalCompositeOperation = 'source-over';
  ctx.globalAlpha = 1;
  ctx.fillStyle = P.gold;
  ctx.beginPath();
  ctx.moveTo(x, y - 24 * s);
  ctx.quadraticCurveTo(x + 10 * s, y - 22 * s + flap, x + 21 * s, y - 18 * s + flap);
  ctx.quadraticCurveTo(x + 10 * s, y - 15 * s + flap * 0.5, x, y - 13 * s);
  ctx.closePath();
  ctx.fill();
};

Stage.prototype.drawFlakes = function (list) {
  if (!list) return;
  const ctx = this.ctx, sprites = this.sprites.flakes.sharp, t = this.t;
  const shock = this.shocks.length ? this.shocks[this.shocks.length - 1] : null;
  const camPx = this.cam * STAGE.camRange;
  const gale = clamp((Math.abs(this.wind) - 200) / 400, 0, 1);
  const m = ctx.getTransform();
  for (let i = 0; i < list.length; i++) {
    const f = list[i];
    if (!f.on) continue;                                   // a light snowfall: this flake is not in the air
    let x = f.x - camPx * lerp(0.2, 1, f.z), y = f.y;
    if (shock) {
      // the ring shoves flakes outward as it passes
      const dx = x - shock.x, dy = y - shock.y, d = Math.hypot(dx, dy) || 1;
      const R = (t - shock.t0) * shock.speed;
      if (Math.abs(d - R) < 120 && R < shock.maxR) { const k = Math.exp(-Math.pow((d - R) / 46, 2)) * 26 * shock.amp; x += (dx / d) * k; y += (dy / d) * k; }
    }
    const sp = sprites[f.sprite], sc = f.size / sp.r;
    const a = lerp(0.5, 0.96, f.z) * (0.7 + 0.3 * Math.abs(Math.sin(f.flip)));
    let c, s, kx, ky;
    if (gale > 0.25) {
      // in a gale each scrap smears along its path: cheap motion blur
      const ang = Math.atan2(lerp(16, 58, f.z), f.vx);
      c = Math.cos(ang); s = Math.sin(ang); kx = sc * (1 + gale * 2.6); ky = sc * 0.55;
    } else {
      c = Math.cos(f.rot); s = Math.sin(f.rot); kx = sc; ky = sc * (0.3 + 0.7 * Math.abs(Math.cos(f.flip)));
    }
    ctx.globalAlpha = a;
    // base transform times this scrap's own: one setTransform, no save/restore for hundreds of scraps
    const la = c * kx, lb = s * kx, lc = -s * ky, ld = c * ky;
    ctx.setTransform(m.a * la + m.c * lb, m.b * la + m.d * lb, m.a * lc + m.c * ld, m.b * lc + m.d * ld, m.a * x + m.c * y + m.e, m.b * x + m.d * y + m.f);
    ctx.drawImage(sp, -sp.r, -sp.r, sp.lw, sp.lh);
  }
  ctx.setTransform(m);
  ctx.globalAlpha = 1;
};

Stage.prototype.drawNearFlakes = function () {
  const ctx = this.ctx, sprites = this.sprites.flakes.soft;
  for (const f of this.nearFlakes) {
    const sp = sprites[f.sprite], sc = f.size / sp.r;
    ctx.save();
    ctx.translate(f.x - this.cam * STAGE.camRange * 1.4, f.y);
    ctx.rotate(f.rot);
    ctx.scale(sc, sc * (0.4 + 0.6 * Math.abs(Math.cos(f.flip))));
    ctx.globalAlpha = 0.62;
    SN.drawSheet(ctx, sp, -sp.r, -sp.r);
    ctx.restore();
  }
  ctx.globalAlpha = 1;
};

/** "pop. N lights" on the village sign: its own small sprite, repainted when the number changes. */
Stage.prototype.drawPop = function (dy) {
  const sign = this.sheets.fore.sign;
  if (!sign || this.pop == null) return;
  if (!this.popSprite || this.popSprite.n !== this.pop) {
    const sc = SN.sheetCanvas(130, 16), c = sc.ctx;
    c.textAlign = 'center';
    c.font = 'italic 500 11px "Fraunces", serif';
    c.fillStyle = rgba(P.silver, 0.7);
    c.fillText('pop. ' + this.pop.toLocaleString('en-US') + ' lights', 65, 11.5);
    sc.canvas.n = this.pop;
    this.popSprite = sc.canvas;
  }
  const ctx = this.ctx;
  ctx.save();
  ctx.translate(sign.x + this.rowDx(DEPTH.fore), sign.y + dy);
  ctx.rotate(sign.rot);
  SN.drawSheet(ctx, this.popSprite, -65, -1);
  ctx.restore();
};

/** Footlights: when a Quicknode feed delivers, its shell throws a breath of green up the snow bank. */
Stage.prototype.drawFootlights = function () {
  const ctx = this.ctx, L = this.sprites.lights;
  ctx.globalCompositeOperation = 'screen';
  for (let i = 0; i < this.footX.length; i++) if (this.footOn[i] > 0.02) stamp(ctx, L.pulse, this.footX[i], this.BOTY - 2, 3.4, Math.min(1, this.footOn[i]) * 0.5, 0.5);
  ctx.globalCompositeOperation = 'source-over';
  ctx.globalAlpha = 1;
};

/** Search result: a silver paper star is lowered over the light that was found, on a thread from the top of the box. */
Stage.prototype.drawMarker = function () {
  const m = this.marker;
  if (!m) return;
  const ctx = this.ctx, a = this.t - m.t0, sp = this.sprites.stars[2];
  let x, bottom;
  if (m.far) {
    if (m.far.state === 'off') { this.marker = null; return; }
    x = m.far.x + this.rowDx(DEPTH[m.far.layer]);
    bottom = m.far.y - 18;                                 // it stops 18 px above the pinhole, and stays while the card is pinned
  } else {
    const h = m.house;
    x = h.wallet.x + this.rowDx(h.row.depth);
    bottom = h.anchors.top[1] - 26 - 3 * h.lift;           // 26 px above the roof
  }
  // the star hangs from its top point; its lower points are 1.81 radii below that
  const ay = this.TOPY - 6, full = Math.max(24, bottom - sp.r * 1.81 - ay);
  let len = full, alpha = 1;
  if (this.reduced) alpha = clamp(a / 0.3, 0, 1) * (m.house ? clamp((4.9 - a) / 0.4, 0, 1) : 1);      // no drop and no swing: it fades in and out
  else if (a < 0.5) { const u = a / 0.5 - 1; len = full * (1 + 2.70158 * u * u * u + 1.70158 * u * u); }   // drops in 500 ms, 10% past and back
  else if (m.house && a > 4.5) len = full * (1 - smooth((a - 4.5) / 0.4));                             // drawn back up in 400 ms
  m.len = len;
  const ex = x + Math.sin(m.ang) * len, ey = ay + Math.cos(m.ang) * len;
  ctx.globalAlpha = alpha;
  ctx.strokeStyle = 'rgba(236,240,250,0.5)';
  ctx.lineWidth = 1;
  ctx.beginPath(); ctx.moveTo(x, ay); ctx.lineTo(ex, ey); ctx.stroke();
  ctx.save();
  ctx.translate(ex, ey);
  ctx.rotate(-m.ang);
  SN.drawSheet(ctx, sp, -sp.r - sp.m, -sp.m - 1);
  ctx.restore();
  ctx.globalAlpha = 1;
};

/** The thread that ties the hover card to its house. */
Stage.prototype.drawTether = function () {
  const h = this.pinned || this.hovered;
  if (!this.tether || !h) return;
  const ctx = this.ctx, from = this.tether;
  const fx = from[0], fy = from[1] - STAGE.YO;
  const tx = h.wallet.x + this.rowDx(h.row.depth), ty = (h.wallet.baseY + h.anchors.top[1]) / 2 - 3 * h.lift;
  const mx = (fx + tx) / 2, my = Math.max(fy, ty) + 34 + Math.abs(tx - fx) * 0.05;
  ctx.strokeStyle = 'rgba(243,234,211,0.62)';
  ctx.lineWidth = 1;
  ctx.beginPath();
  ctx.moveTo(fx, fy);
  ctx.quadraticCurveTo(mx, my, tx, ty);
  ctx.stroke();
  ctx.fillStyle = P.cream;
  ctx.fillRect(tx - 2.2, ty - 2.2, 4.4, 4.4);           // the knot
  ctx.strokeStyle = 'rgba(243,234,211,0.5)';
  ctx.beginPath(); ctx.arc(tx, ty, 6, 0, 7); ctx.stroke();
};

/** Snowballs, shockwave rings, sparks and shards. */
Stage.prototype.drawEvents = function () {
  const ctx = this.ctx, L = this.sprites.lights, t = this.t, W = STAGE.W;
  for (const b of this.balls) {
    const sp = this.sprites.flakes.sharp[2];
    ctx.save();
    ctx.translate(b.x, b.y);
    ctx.rotate(b.rot);
    ctx.scale(1.5, 1.5);
    SN.drawSheet(ctx, sp, -sp.r, -sp.r);
    ctx.restore();
  }
  for (const s of this.shocks) {
    if (s.still) {
      // reduced motion: one still ring that swells in brightness and fades, nothing travels
      const a = Math.sin(Math.PI * clamp((t - s.t0) / 0.6, 0, 1)) * clamp(0.45 + s.amp * 0.55, 0.4, 1);
      ctx.strokeStyle = `rgba(244,249,255,${0.55 * a})`;
      ctx.lineWidth = 1.6;
      ctx.beginPath(); ctx.arc(s.x, s.y, s.R, 0, 7); ctx.stroke();
      continue;
    }
    const R = (t - s.t0) * s.speed;
    const fade = clamp(1 - R / s.maxR, 0, 1) * clamp(0.45 + s.amp * 0.55, 0.4, 1);
    if (R <= 4 || fade <= 0) continue;
    ctx.globalCompositeOperation = 'screen';
    const g = ctx.createRadialGradient(s.x, s.y, Math.max(0, R - 90), s.x, s.y, R + 6);
    g.addColorStop(0, 'rgba(210,230,255,0)');
    g.addColorStop(0.72, `rgba(210,230,255,${0.16 * fade})`);
    g.addColorStop(0.95, `rgba(240,247,255,${0.62 * fade})`);
    g.addColorStop(1, 'rgba(210,230,255,0)');
    ctx.fillStyle = g;
    ctx.fillRect(Math.max(-STAGE.PAD, s.x - R - 8), Math.max(-STAGE.YO, s.y - R - 8), Math.min(W + STAGE.PAD * 2, R * 2 + 16), Math.min(STAGE.H, R * 2 + 16));
    ctx.globalCompositeOperation = 'source-over';
    // the crest of the wave, and its first echo
    ctx.strokeStyle = `rgba(244,249,255,${Math.min(1, 0.5 * fade * (s.crest || 1))})`;
    ctx.lineWidth = 1.6;
    ctx.beginPath(); ctx.arc(s.x, s.y, R, 0, 7); ctx.stroke();
    ctx.strokeStyle = `rgba(236,244,255,${0.3 * fade})`;
    ctx.lineWidth = 1.2;
    ctx.beginPath(); ctx.arc(s.x, s.y, R * 0.6, 0, 7); ctx.stroke();
  }
  if (!this.sparks.length) return;
  const flakes = this.sprites.flakes.sharp;
  for (const s of this.sparks) {
    if (s.kind !== 'snow') continue;
    const sp = flakes[s.i % flakes.length];
    ctx.save();
    ctx.translate(s.x, s.y);
    ctx.rotate(s.rot || 0);
    ctx.scale(s.k, s.k * 0.8);
    ctx.globalAlpha = clamp(s.life / 0.4, 0, 1);
    SN.drawSheet(ctx, sp, -sp.r, -sp.r);
    ctx.restore();
  }
  ctx.globalAlpha = 1;
  ctx.globalCompositeOperation = 'lighter';
  for (const s of this.sparks) {
    if (s.kind === 'snow') continue;
    const x = s.x + (s.row ? this.rowDx(s.row.depth) : 0), y = s.y;
    if (s.kind === 'pop') {
      // the bulb that is bursting right now: a white burst with nine rays
      stamp(ctx, L.halo.gold, x, y, 2.1, 1);
      stamp(ctx, L.core.gold, x, y, 2.4, 1);
      ctx.strokeStyle = 'rgba(255,240,200,0.95)';
      ctx.lineWidth = 1.3;
      ctx.beginPath();
      for (let i = 0; i < 9; i++) {
        const a = i * 0.698 + 0.3, r0 = 9 + (i % 3) * 3, r1 = r0 + 9 + (i % 2) * 7;
        ctx.moveTo(x + Math.cos(a) * r0, y + Math.sin(a) * r0); ctx.lineTo(x + Math.cos(a) * r1, y + Math.sin(a) * r1);
      }
      ctx.stroke();
      continue;
    }
    ctx.globalAlpha = clamp(s.life / 0.25, 0, 1);
    ctx.strokeStyle = s.shard ? 'rgba(214,228,255,0.85)' : 'rgba(255,206,120,0.95)';
    ctx.lineWidth = s.shard ? 1.2 : 1.5;
    ctx.beginPath();
    ctx.moveTo(x, y);
    ctx.lineTo(x - s.vx * 0.04, y - s.vy * 0.04);
    ctx.stroke();
    if (!s.shard) stamp(ctx, L.spark, x, y, (s.k || 1) * 1.3, clamp(s.life / 0.25, 0, 1));
  }
  ctx.globalCompositeOperation = 'source-over';
  ctx.globalAlpha = 1;
};
