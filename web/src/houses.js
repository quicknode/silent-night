/* ==========================================================================
   Silent Night: houses
   --------------------------------------------------------------------------
   One wallet, one house. A house is built once from the wallet's seed into
   three small sprites:

     unlit   the complete paper house with nobody home (goes in the static row)
     lit     ONLY what warm light adds: glowing panes, colour revealed on the
             wall around them, the lit door. Drawn over `unlit` every frame
             with globalAlpha = that wallet's light level. Flicker is one
             drawImage, not a repaint.
     ember   the same as `lit` in brown-out colours, cross-faded in as the
             wallet nears liquidation.

   The geometry also hands back anchors the live layer needs: window centres,
   the clips the light string hangs from, the chimney mouth, the doorstep and
   the roof slopes that snow and presents slide down.
   ========================================================================== */
import { SN } from './sn.js';
import './paper.js';
import './world.js';
  const { rng, handCut, facetPath, curvePath, cutSheet, cutRect, cutDisc, mix, rgba, sheetCanvas, lerp, P, WALLS, ROOFS, DOORS } = SN;

  const KINDS = ['gable', 'gable', 'side', 'side', 'tall', 'tall', 'chalet', 'gambrel', 'tower'];

  /* ---------------------------------------------------------------------- */
  /* Spec: every choice that makes this wallet's house its own               */
  /* ---------------------------------------------------------------------- */
  function houseSpec(seed, s, forceKind) {
    const r = rng(seed);
    const kind = forceKind || r.pick(KINDS);
    const sp = {
      seed, s, kind,
      wall: r.pick(WALLS), roof: r.pick(ROOFS), door: r.pick(DOORS),
      lean: r.jit(0.012),                 // radians: nothing stands quite straight
      chimneySide: r.sign(),
      wing: null, dormers: 0, shutters: r.chance(0.3), siding: r.chance(0.55),
      arch: r.chance(0.35), round: r.chance(0.5),
    };
    const S = (v) => v * s;
    switch (kind) {
      case 'gable':   sp.w = S(r.range(108, 138)); sp.hw = S(r.range(60, 80));   sp.rise = S(r.range(44, 62)); sp.ov = S(9);  break;
      case 'tall':    sp.w = S(r.range(78, 96));   sp.hw = S(r.range(112, 142)); sp.rise = S(r.range(40, 54)); sp.ov = S(7);  break;
      case 'chalet':  sp.w = S(r.range(146, 172)); sp.hw = S(r.range(42, 52));   sp.rise = S(r.range(76, 92)); sp.ov = S(15); break;
      case 'gambrel': sp.w = S(r.range(112, 134)); sp.hw = S(r.range(58, 70));   sp.rise = S(r.range(62, 76)); sp.ov = S(7);  break;
      case 'side':    sp.w = S(r.range(124, 160)); sp.hw = S(r.range(62, 80));   sp.rise = S(r.range(46, 60)); sp.ov = S(8);
                      sp.inset = S(r.range(14, 30)); sp.dormers = r.pick([0, 1, 1, 2]); break;
      case 'tower':   sp.w = S(r.range(62, 76));   sp.hw = S(r.range(118, 150)); sp.rise = S(r.range(62, 84)); sp.ov = S(6);
                      sp.inset = sp.w / 2 + sp.ov - S(2); break;
    }
    if ((kind === 'gable' || kind === 'side' || kind === 'gambrel') && r.chance(0.38)) {
      sp.wing = { side: r.sign(), w: S(r.range(44, 60)), hw: S(r.range(36, 48)), rise: S(r.range(24, 32)) };
    }
    return sp;
  }

  /* ---------------------------------------------------------------------- */
  /* Geometry (local coords: origin at the middle of the base, y up is       */
  /* negative). All cutting happens here, once, so the three sprites share   */
  /* exactly the same wobbly outlines.                                       */
  /* ---------------------------------------------------------------------- */
  function houseGeometry(sp) {
    const r = rng(sp.seed ^ 0x9e3779b9);
    const s = sp.s, S = (v) => v * s;
    const { w, hw, rise, ov } = sp;
    const gableFamily = sp.kind !== 'side' && sp.kind !== 'tower';
    const g = { sp, windows: [], pieces: {}, roofSlopes: [], clips: [], gableFamily };
    const cut = { amp: Math.max(0.35, 0.7 * s), seg: Math.max(7, 13 * s), bow: 1.1 * s, corner: 0.9 * s };

    // the line of the roof, eave to eave
    let roofLine;
    if (sp.kind === 'gambrel') {
      roofLine = [[-w / 2 - ov, -hw + ov * 1.6], [-w * 0.33, -hw - rise * 0.62], [0, -hw - rise], [w * 0.33, -hw - rise * 0.62], [w / 2 + ov, -hw + ov * 1.6]];
    } else if (gableFamily) {
      const k = rise / (w / 2);
      roofLine = [[-w / 2 - ov, -hw + ov * k], [0, -hw - rise], [w / 2 + ov, -hw + ov * k]];
    }
    const roofYAt = (x) => {
      if (!gableFamily) return -hw - rise;
      for (let i = 0; i < roofLine.length - 1; i++) {
        const a = roofLine[i], b = roofLine[i + 1];
        if (x >= a[0] && x <= b[0]) return lerp(a[1], b[1], (x - a[0]) / (b[0] - a[0]));
      }
      return -hw;
    };
    g.roofYAt = roofYAt;

    // wall
    let wall;
    if (sp.kind === 'gambrel') {
      wall = [[-w / 2, 0], [-w / 2, -hw], [-w * 0.33, -hw - rise * 0.62], [0, -hw - rise], [w * 0.33, -hw - rise * 0.62], [w / 2, -hw], [w / 2, 0]];
    } else if (gableFamily) {
      wall = [[-w / 2, 0], [-w / 2, -hw], [0, -hw - rise], [w / 2, -hw], [w / 2, 0]];
    } else {
      wall = [[-w / 2, 0], [-w / 2, -hw - S(2)], [w / 2, -hw - S(2)], [w / 2, 0]];
    }
    g.pieces.wall = handCut(wall, r, cut);

    // roof
    const tv = S(sp.kind === 'chalet' ? 11 : 9); // vertical thickness of the roof band
    if (gableFamily) {
      const up = roofLine.map((p, i) => [p[0], p[1] - tv * (i === 0 || i === roofLine.length - 1 ? 0.9 : 1.12)]);
      g.pieces.roof = handCut(roofLine.concat(up.slice().reverse()), r, cut);
      g.roofTop = up;
      for (let i = 0; i < up.length - 1; i++) g.roofSlopes.push([up[i], up[i + 1]]);
      // light string clips: under the rakes
      g.clips = roofLine.map((p, i) => {
        const end = i === 0 || i === roofLine.length - 1;
        return [p[0] + (i === 0 ? S(3) : i === roofLine.length - 1 ? -S(3) : 0), p[1] + (end ? S(3) : S(8))];
      });
    } else {
      const inset = sp.inset;
      const roof = [[-w / 2 - ov, -hw], [w / 2 + ov, -hw], [w / 2 + ov - inset, -hw - rise], [-w / 2 - ov + inset, -hw - rise]];
      g.pieces.roof = handCut(roof, r, cut);
      g.roofQuad = roof;
      g.roofTop = [roof[3], roof[2]];
      g.roofSlopes.push([roof[0], roof[3]], [roof[3], roof[2]], [roof[2], roof[1]]);
      const n = sp.kind === 'tower' ? 2 : w > S(140) ? 4 : 3;
      for (let i = 0; i < n; i++) g.clips.push([lerp(-w / 2 - ov + S(2), w / 2 + ov - S(2), i / (n - 1)), -hw + S(3)]);
    }

    // snow on the roof: a lumpy cap with drips, never a clean band
    g.pieces.snow = roofSnow(g, r, s);

    // chimney
    if (sp.kind !== 'tower') {
      const cx = sp.chimneySide * w * r.range(0.2, 0.3);
      const top = roofYAt(cx) - S(gableFamily ? 20 : 15);
      const cw = S(13);
      g.chimney = { x: cx, top, w: cw };
      g.pieces.chimney = handCut([[cx - cw / 2, top], [cx + cw / 2, top], [cx + cw / 2, roofYAt(cx) + S(10)], [cx - cw / 2, roofYAt(cx) + S(10)]], r, cut);
      g.pieces.chimneyCap = handCut([[cx - cw / 2 - S(2), top - S(3)], [cx + cw / 2 + S(2), top - S(3)], [cx + cw / 2 + S(2), top + S(1.5)], [cx - cw / 2 - S(2), top + S(1.5)]], r, cut);
      g.pieces.chimneySnow = blob(cx, top - S(4.5), cw / 2 + S(2.5), S(3.6), r);
    } else {
      g.chimney = { x: 0, top: -hw - rise, w: S(8) };
    }

    // door and windows
    const dw = S(17), dh = S(30);
    const slots = sp.kind === 'tall' || sp.kind === 'tower' ? (sp.kind === 'tower' ? [0] : [-0.21, 0.21]) : w > S(132) ? [-0.33, -0.11, 0.11, 0.33] : [-0.28, 0, 0.28];
    const doorSlot = sp.kind === 'tower' ? 0 : r.int(0, slots.length - 1);
    const ww = S(sp.kind === 'tower' ? 15 : 16), wh = S(22);
    g.door = { x: slots[doorSlot] * w, w: dw, h: dh };
    const rowY = -S(13) - wh / 2 - S(4);
    slots.forEach((sx, i) => {
      if (i === doorSlot) return;
      g.windows.push({ x: sx * w, y: Math.max(rowY, -hw + wh / 2 + S(6)), w: ww, h: wh, arch: sp.arch });
    });
    if (sp.kind === 'tall' || sp.kind === 'tower') {
      const floors = Math.max(1, Math.floor((hw - S(46)) / S(38)));
      for (let f = 1; f <= floors; f++) {
        const y = -S(26) - f * ((hw - S(30)) / (floors + 0.35));
        slots.forEach((sx) => g.windows.push({ x: sx * w, y, w: ww, h: wh * 0.92, arch: sp.arch }));
      }
    }
    if (sp.kind === 'chalet') {
      g.windows.push({ x: 0, y: -hw - rise * 0.3, w: S(30), h: S(26), arch: false, wide: true });
    } else if (sp.kind === 'gambrel') {
      g.windows.push({ x: -w * 0.15, y: -hw - rise * 0.26, w: ww * 0.9, h: wh * 0.9, arch: sp.arch });
      g.windows.push({ x: w * 0.15, y: -hw - rise * 0.26, w: ww * 0.9, h: wh * 0.9, arch: sp.arch });
    } else if (gableFamily) {
      g.windows.push({ x: 0, y: -hw - rise * 0.36, w: S(15), h: S(15), round: sp.round, arch: !sp.round });
    }
    if (sp.dormers) {
      const xs = sp.dormers === 1 ? [0] : [-0.24, 0.24];
      g.dormers = xs.map((dx) => ({ x: dx * w, y: -hw - rise * 0.2, w: S(22), h: S(20) }));
      g.dormers.forEach((d) => g.windows.push({ x: d.x, y: d.y - d.h * 0.46, w: S(11), h: S(12), dormer: true }));
    }

    // side wing
    if (sp.wing) {
      const wg = sp.wing, x0 = wg.side * (w / 2 + wg.w / 2 - S(3));
      g.wing = {
        x: x0,
        wall: handCut([[x0 - wg.w / 2, 0], [x0 - wg.w / 2, -wg.hw], [x0 + wg.w / 2, -wg.hw], [x0 + wg.w / 2, 0]], r, cut),
        roof: handCut([[x0 - wg.w / 2 - S(5), -wg.hw], [x0 + wg.w / 2 + S(5), -wg.hw], [x0 + wg.w / 2 - S(7) * (wg.side > 0 ? 1 : 0), -wg.hw - wg.rise], [x0 - wg.w / 2 + S(7) * (wg.side < 0 ? 1 : 0), -wg.hw - wg.rise]], r, cut),
        snowTop: -wg.hw - wg.rise, w: wg.w, hw: wg.hw, rise: wg.rise,
      };
      g.windows.push({ x: x0, y: -wg.hw * 0.52, w: S(14), h: S(18), arch: sp.arch, wing: true });
    }

    // extents, for the sprite canvas
    const xs = [], ys = [];
    const eat = (pts) => pts.forEach((p) => { xs.push(p[0]); ys.push(p[1]); });
    Object.values(g.pieces).forEach(eat);
    if (g.wing) { eat(g.wing.wall); eat(g.wing.roof); }
    g.ext = { x0: Math.min(...xs), x1: Math.max(...xs), y0: Math.min(...ys), y1: 0 };
    return g;
  }

  /** A soft lump of snow: flat-ish bottom, rounded irregular top. */
  function blob(cx, cy, rx, ry, r) {
    const pts = [];
    const n = 9;
    for (let i = 0; i <= n; i++) {
      const a = Math.PI + (i / n) * Math.PI;
      pts.push([cx + Math.cos(a) * rx * (1 + r.jit(0.08)), cy + Math.sin(a) * ry * (1 + r.jit(0.22))]);
    }
    pts.push([cx + rx * 0.9, cy + ry * 0.75], [cx - rx * 0.9, cy + ry * 0.75]);
    return pts;
  }

  /** Snow cap following the roof: lumpy on top, dripping over the lower edge. */
  function roofSnow(g, r, s) {
    const S = (v) => v * s;
    const sp = g.sp;
    const lower = [], upper = [];
    if (g.gableFamily) {
      const line = g.roofTop;
      // walk the roof line
      let total = 0;
      const segs = [];
      for (let i = 0; i < line.length - 1; i++) {
        const L = Math.hypot(line[i + 1][0] - line[i][0], line[i + 1][1] - line[i][1]);
        segs.push(L); total += L;
      }
      const n = Math.max(8, Math.round(total / S(8.5)));
      for (let i = 0; i <= n; i++) {
        const u = i / n;
        let d = u * total, k = 0;
        while (k < segs.length - 1 && d > segs[k]) { d -= segs[k]; k++; }
        const t = segs[k] ? d / segs[k] : 0;
        const x = lerp(line[k][0], line[k + 1][0], t), y = lerp(line[k][1], line[k + 1][1], t);
        const edge = Math.sin(Math.PI * u);                  // 0 at the eaves, 1 at the ridge
        const drip = r.chance(0.2) ? S(r.range(1.5, 4)) : S(r.range(0, 1.2));
        lower.push([x, y + S(2.2) + drip * (0.4 + 0.6 * (1 - edge))]);
        const lump = S(4.5 + 5.5 * Math.pow(edge, 0.6)) * (1 + r.jit(0.2));
        upper.push([x + (u < 0.04 ? -S(2.5) : u > 0.96 ? S(2.5) : 0), y - lump]);
      }
    } else {
      const q = g.roofQuad; // bl, br, tr, tl
      const cover = sp.kind === 'tower' ? 0.5 : r.range(0.56, 0.72);
      const n = Math.max(8, Math.round((q[1][0] - q[0][0]) / S(9)));
      for (let i = 0; i <= n; i++) {
        const u = i / n;
        const top = [lerp(q[3][0], q[2][0], u), q[3][1]];
        const bot = [lerp(q[0][0], q[1][0], u), q[0][1]];
        const wav = cover + 0.09 * Math.sin(u * 9 + sp.seed % 7) + r.jit(0.05);
        const drip = r.chance(0.16) ? 0.1 : 0;
        lower.push([lerp(top[0], bot[0], wav + drip), lerp(top[1], bot[1], wav + drip)]);
        const edge = Math.sin(Math.PI * u);
        upper.push([top[0] + (u < 0.05 ? -S(2) : u > 0.95 ? S(2) : 0), top[1] - S(3 + 4.5 * edge) * (1 + r.jit(0.2))]);
      }
    }
    return lower.concat(upper.reverse());
  }

  /* ---------------------------------------------------------------------- */
  /* Painting                                                                */
  /* ---------------------------------------------------------------------- */
  const MX = 44, MT = 44, MB = 20; // sprite margins: room for shadows, snow lumps and bloom

  function spriteFor(g) {
    const w = g.ext.x1 - g.ext.x0 + MX * 2, h = -g.ext.y0 + MT + MB;
    const sc = sheetCanvas(w, h);
    sc.ox = -g.ext.x0 + MX;   // local origin inside the sprite
    sc.oy = -g.ext.y0 + MT;
    sc.ctx.translate(sc.ox, sc.oy);
    sc.ctx.rotate(g.sp.lean);
    return sc;
  }

  function windowPath(wd, r, s, grow) {
    const gw = grow || 0;
    const x = wd.x - wd.w / 2 - gw, y = wd.y - wd.h / 2 - gw, w = wd.w + gw * 2, h = wd.h + gw * 2;
    const o = { amp: 0.3 * s, seg: 9, bow: 0.4 * s, corner: 0.45 * s };
    if (wd.round) return facetPath(cutDisc(wd.x, wd.y, wd.w / 2 + gw, r, { facets: 14, wobble: 0.03 }));
    if (wd.arch) {
      const pts = [[x, y + h], [x, y + w * 0.5]];
      for (let i = 1; i < 6; i++) {
        const a = Math.PI + (i / 6) * Math.PI;
        pts.push([x + w / 2 + Math.cos(a) * (w / 2), y + w * 0.5 + Math.sin(a) * (w * 0.5)]);
      }
      pts.push([x + w, y + w * 0.5], [x + w, y + h]);
      return facetPath(handCut(pts, r, { amp: 0.2 * s, seg: 30, bow: 0.2, corner: 0.35 * s }));
    }
    return facetPath(cutRect(x, y, w, h, r, o));
  }

  function mullions(ctx, wd, s, color) {
    ctx.fillStyle = color;
    const t = Math.max(1, 1.5 * s);
    if (wd.round) {
      ctx.fillRect(wd.x - t / 2, wd.y - wd.h / 2, t, wd.h);
      ctx.fillRect(wd.x - wd.w / 2, wd.y - t / 2, wd.w, t);
      return;
    }
    ctx.fillRect(wd.x - t / 2, wd.y - wd.h / 2, t, wd.h);
    if (wd.wide) {
      ctx.fillRect(wd.x - wd.w / 4 - t / 2, wd.y - wd.h / 2, t, wd.h);
      ctx.fillRect(wd.x + wd.w / 4 - t / 2, wd.y - wd.h / 2, t, wd.h);
    }
    ctx.fillRect(wd.x - wd.w / 2, wd.y - wd.h * 0.12 - t / 2, wd.w, t);
  }

  /** The house with nobody home. */
  function paintUnlit(g) {
    const sp = g.sp, s = sp.s, S = (v) => v * s;
    const r = rng(sp.seed ^ 0x51ed);
    const sc = spriteFor(g);
    const ctx = sc.ctx;
    const wallCol = sp.wall.base;
    const trim = mix(wallCol, P.snowShade, 0.26);
    const gx = r.range(0, 500), gy = r.range(0, 500);
    const sh = (b, y) => ({ blur: b * Math.max(0.6, s), y: y * Math.max(0.6, s), color: 'rgba(2,4,14,0.6)' });

    // wing, behind the main block
    if (g.wing) {
      cutSheet(ctx, facetPath(g.wing.wall), { fill: mix(wallCol, '#05070f', 0.18), shadow: sh(5, 1.5), grainX: gx + 90, grainY: gy });
      cutSheet(ctx, facetPath(g.wing.roof), { fill: sp.roof, shadow: sh(4, 2.5), grainX: gx, grainY: gy + 40 });
      const wb = SN.bounds(g.wing.roof);
      const cap = [];
      const n = 7;
      for (let i = 0; i <= n; i++) cap.push([lerp(wb.x + S(3), wb.x + wb.w - S(3), i / n), wb.y + wb.h * (0.55 + 0.12 * Math.sin(i * 2.1 + sp.seed % 5))]);
      for (let i = n; i >= 0; i--) cap.push([lerp(wb.x + S(4), wb.x + wb.w - S(4), i / n), wb.y - S(3.5 + 2 * Math.sin((i / n) * Math.PI)) + r.jit(S(0.8))]);
      cutSheet(ctx, curvePath(cap), { fill: P.snow, shadow: sh(3, 1.5), grain: 0.7, softGrain: true, rim: { light: 'rgba(255,255,255,0.7)', dark: rgba(P.snowShade, 0.9), w: 1.6 } });
    }

    // chimney
    if (g.pieces.chimney) {
      cutSheet(ctx, facetPath(g.pieces.chimney), { fill: mix(wallCol, '#3a1f24', 0.45), shadow: sh(4, 1.5), grainX: gx + 200 });
      cutSheet(ctx, facetPath(g.pieces.chimneyCap), { fill: mix(sp.roof, '#000', 0.2), shadow: sh(2, 1), grain: 0.6 });
      cutSheet(ctx, curvePath(g.pieces.chimneySnow), { fill: P.snow, shadow: sh(2, 1), grain: 0.6, softGrain: true, rim: { light: 'rgba(255,255,255,0.7)', dark: rgba(P.snowShade, 0.9), w: 1.3 } });
    }

    // wall
    const wallPath = facetPath(g.pieces.wall);
    cutSheet(ctx, wallPath, {
      fill: wallCol, shadow: sh(7, 2), grain: 1.15, grainX: gx, grainY: gy,
      wash(c) {
        // moonlight grazes the top of the wall, the snow bounces a little back at the foot
        const gr = c.createLinearGradient(0, -sp.hw - sp.rise, 0, 0);
        gr.addColorStop(0, 'rgba(120,160,220,0.13)');
        gr.addColorStop(0.5, 'rgba(120,160,220,0.02)');
        gr.addColorStop(1, 'rgba(3,6,18,0.26)');
        c.fillStyle = gr;
        c.fillRect(-999, -999, 1998, 1998);
        if (sp.siding) {
          // siding: scored lines, each one a hair off level
          c.strokeStyle = 'rgba(3,6,18,0.2)';
          c.lineWidth = Math.max(0.6, 0.8 * s);
          const step = S(7.5);
          for (let y = -step; y > -sp.hw - sp.rise; y -= step) {
            c.beginPath();
            c.moveTo(-sp.w, y + r.jit(0.5));
            c.lineTo(sp.w, y + r.jit(0.5));
            c.stroke();
          }
        }
      },
    });

    // dormers
    if (g.dormers) {
      g.dormers.forEach((d) => {
        const body = handCut([[d.x - d.w / 2, d.y], [d.x - d.w / 2, d.y - d.h * 0.72], [d.x, d.y - d.h * 1.12], [d.x + d.w / 2, d.y - d.h * 0.72], [d.x + d.w / 2, d.y]], r, { amp: 0.3, seg: 12, corner: 0.5 });
        d.body = body;
      });
    }

    // windows: trim frame, dark pane, bars, a lip of snow on the sill
    const drawWindow = (wd) => {
      if (sp.shutters && !wd.round && !wd.dormer && !wd.wide) {
        const sw = wd.w * 0.36;
        [-1, 1].forEach((d) => {
          const x = wd.x + d * (wd.w / 2 + S(2.6) + sw / 2) - sw / 2;
          cutSheet(ctx, facetPath(cutRect(x, wd.y - wd.h / 2 - S(1), sw, wd.h + S(2), r, { amp: 0.25, seg: 10, corner: 0.4 })), {
            fill: mix(sp.door, '#05070f', 0.6), shadow: sh(1.5, 0.8), grain: 0.8, rim: { w: 1 },
          });
        });
      }
      cutSheet(ctx, windowPath(wd, r, s, S(2.3)), { fill: trim, shadow: sh(2, 1), grain: 0.8, rim: { w: 1 } });
      cutSheet(ctx, windowPath(wd, r, s, 0), {
        fill: P.cold, grain: 0.5, rim: { light: null, dark: 'rgba(0,0,0,0.6)', w: 2 },
        wash(c) {
          // a cold reflection of the sky, so a dark pane still reads as glass
          const gr = c.createLinearGradient(wd.x - wd.w / 2, wd.y - wd.h / 2, wd.x + wd.w / 2, wd.y + wd.h / 2);
          gr.addColorStop(0, 'rgba(96,136,200,0.34)');
          gr.addColorStop(0.45, 'rgba(96,136,200,0.05)');
          gr.addColorStop(1, 'rgba(96,136,200,0)');
          c.fillStyle = gr;
          c.fillRect(wd.x - wd.w, wd.y - wd.h, wd.w * 2, wd.h * 2);
        },
      });
      mullions(ctx, wd, s, trim);
      if (!wd.round && !wd.dormer) {
        const sy = wd.y + wd.h / 2 + S(2.2);
        cutSheet(ctx, curvePath(blob(wd.x, sy, wd.w / 2 + S(3), S(2.4), r)), { fill: P.snow, shadow: sh(1.5, 0.8), grain: 0.5, softGrain: true, rim: null });
      }
    };

    // dormer windows sit on the roof, so they are painted after it (below)
    g.windows.filter((wd) => !wd.dormer).forEach(drawWindow);

    // door
    const d = g.door;
    cutSheet(ctx, facetPath(cutRect(d.x - d.w / 2 - S(2.2), -d.h - S(2.2), d.w + S(4.4), d.h + S(2.2), r, { amp: 0.3, seg: 12, corner: 0.5 })), { fill: trim, shadow: sh(2, 1), grain: 0.8, rim: { w: 1 } });
    cutSheet(ctx, facetPath(cutRect(d.x - d.w / 2, -d.h, d.w, d.h, r, { amp: 0.3, seg: 12, corner: 0.4 })), {
      fill: mix(sp.door, '#060918', 0.5), grain: 0.9, rim: { w: 1 },
      wash(c) {
        c.fillStyle = 'rgba(0,0,0,0.22)';
        c.fillRect(d.x - d.w / 2 + S(2.6), -d.h + S(11), d.w - S(5.2), d.h - S(15)); // a recessed panel
      },
    });

    // roof, then snow, then icicles
    const lowRoof = g.gableFamily ? null : g.roofQuad;
    cutSheet(ctx, facetPath(g.pieces.roof), {
      fill: sp.roof, shadow: { blur: 6 * Math.max(0.6, s), y: 3.5 * Math.max(0.6, s), color: 'rgba(1,3,10,0.7)' }, grainX: gx + 31, grainY: gy + 77,
      wash(c) {
        if (!lowRoof) return;
        // shingle courses on the bare strip of roof under the snow
        c.strokeStyle = 'rgba(160,190,235,0.13)';
        c.lineWidth = Math.max(0.6, 0.9 * s);
        for (let y = -sp.hw - S(6); y > -sp.hw - sp.rise; y -= S(6.5)) {
          c.beginPath();
          for (let x = -sp.w; x < sp.w; x += S(7)) {
            c.moveTo(x, y);
            c.quadraticCurveTo(x + S(3.5), y + S(3.4), x + S(7), y);
          }
          c.stroke();
        }
      },
    });
    if (g.dormers) {
      g.dormers.forEach((dm) => {
        cutSheet(ctx, facetPath(dm.body), { fill: mix(wallCol, '#05070f', 0.1), shadow: sh(3, 1.5), grain: 1 });
      });
      g.windows.filter((wd) => wd.dormer).forEach(drawWindow);
      g.dormers.forEach((dm) => {
        const cap = [[dm.x - dm.w / 2 - S(3), dm.y - dm.h * 0.66], [dm.x, dm.y - dm.h * 1.2], [dm.x + dm.w / 2 + S(3), dm.y - dm.h * 0.66],
          [dm.x + dm.w / 2 + S(3), dm.y - dm.h * 0.9], [dm.x, dm.y - dm.h * 1.5], [dm.x - dm.w / 2 - S(3), dm.y - dm.h * 0.9]];
        cutSheet(ctx, curvePath(handCut(cap, r, { amp: 0.4, seg: 8, corner: 0.6 })), { fill: P.snow, shadow: sh(2.5, 1.5), grain: 0.6, softGrain: true, rim: { light: 'rgba(255,255,255,0.7)', dark: rgba(P.snowShade, 0.9), w: 1.3 } });
      });
    }
    cutSheet(ctx, curvePath(g.pieces.snow), {
      fill: P.snow, shadow: { blur: 5 * Math.max(0.6, s), y: 2.5 * Math.max(0.6, s), color: 'rgba(2,5,16,0.6)' }, grain: 0.75, softGrain: true, grainX: gx, grainY: gy,
      rim: { light: 'rgba(255,255,255,0.85)', dark: rgba(P.snowShade, 1), w: 2.2 * Math.max(0.7, s), x: 0.4, y: 1.5 },
      wash(c) {
        // snow is thick: its underside falls into blue shade
        const gr = c.createLinearGradient(0, g.ext.y0, 0, -sp.hw + S(10));
        gr.addColorStop(0, 'rgba(180,202,232,0)');
        gr.addColorStop(1, 'rgba(150,178,220,0.55)');
        c.fillStyle = gr;
        c.fillRect(-999, -999, 1998, 1998);
      },
    });
    if (sp.kind === 'tower') {
      // a silver finial on the spire
      const ty = -sp.hw - sp.rise - S(8);
      ctx.strokeStyle = rgba(P.silver, 0.8); ctx.lineWidth = Math.max(0.8, s);
      ctx.beginPath(); ctx.moveTo(0, ty + S(8)); ctx.lineTo(0, ty - S(6)); ctx.stroke();
      cutSheet(ctx, facetPath(cutDisc(0, ty - S(7), S(2.6), r, { facets: 7 })), { fill: P.silver, grain: 0.4, rim: null });
    }
    // icicles: slivers hanging off the snow's lower lip
    const low = g.pieces.snow.slice(0, Math.floor(g.pieces.snow.length / 2));
    ctx.fillStyle = rgba(P.snow, 0.82);
    for (let i = 1; i < low.length - 1; i++) {
      if (!r.chance(0.3)) continue;
      const p = low[i], len = S(r.range(3, 8)), hw2 = S(r.range(0.8, 1.4));
      ctx.beginPath();
      ctx.moveTo(p[0] - hw2, p[1] - 1);
      ctx.lineTo(p[0] + hw2, p[1] - 1);
      ctx.lineTo(p[0] + r.jit(0.5), p[1] + len);
      ctx.closePath();
      ctx.fill();
    }
    sc.canvas.ox = sc.ox;
    sc.canvas.oy = sc.oy;
    return sc.canvas;
  }

  /**
   * What light adds. `hue` is 'gold' or 'ember'.
   * This sprite is transparent everywhere light does not reach.
   */
  function paintLit(g, hue) {
    const sp = g.sp, s = sp.s, S = (v) => v * s;
    const r2 = rng(sp.seed ^ 0x77aa);
    const sc = spriteFor(g);
    const ctx = sc.ctx;
    const ember = hue === 'ember';
    const hot = ember ? '#FFC98A' : '#FFF3CC';
    const mid = ember ? '#F08A3C' : '#FFD27A';
    const edge = ember ? '#B8401A' : '#F79A32';
    const wallLit = ember ? mix(sp.wall.lit, '#7a2a12', 0.45) : sp.wall.lit;
    const bars = mix(sp.wall.base, '#2a1206', 0.55);

    // 1. colour revealed on the wall around every pane and under the eaves
    ctx.save();
    ctx.clip(facetPath(g.pieces.wall));
    g.windows.filter((wd) => !wd.dormer && !wd.wing).forEach((wd) => {
      const rad = Math.max(wd.w, wd.h) * 2.5;
      const gr = ctx.createRadialGradient(wd.x, wd.y + wd.h * 0.2, wd.w * 0.3, wd.x, wd.y + wd.h * 0.2, rad);
      gr.addColorStop(0, rgba(wallLit, ember ? 0.62 : 0.8));
      gr.addColorStop(0.45, rgba(wallLit, ember ? 0.24 : 0.36));
      gr.addColorStop(1, rgba(wallLit, 0));
      ctx.fillStyle = gr;
      ctx.fillRect(wd.x - rad, wd.y - rad, rad * 2, rad * 2);
    });
    // the light string washes the top of the wall
    const top = ctx.createLinearGradient(0, -sp.hw - (g.gableFamily ? sp.rise : 0), 0, -sp.hw + S(30));
    top.addColorStop(0, rgba(wallLit, 0.42));
    top.addColorStop(1, rgba(wallLit, 0));
    ctx.fillStyle = top;
    ctx.fillRect(-999, -999, 1998, 1998);
    // keep the paper tooth on top of the light
    const pat = ctx.createPattern(SN.grainTile(false), 'repeat');
    ctx.fillStyle = pat;
    ctx.globalAlpha = 0.9;
    ctx.fillRect(-999, -999, 1998, 1998);
    ctx.globalAlpha = 1;
    ctx.restore();

    // panes are cut a hair larger than the dark ones beneath, so no cold edge shows
    const pr = rng(sp.seed ^ 0xabc1);
    const pane = (wd) => {
      const path = windowPath(wd, pr, s, 0.6);
      ctx.save();
      ctx.clip(path);
      // vellum lit by a lamp somewhere inside: hot spot off centre, cooling to the edges
      const hx = wd.x + r2.jit(wd.w * 0.22), hy = wd.y + r2.range(-0.05, 0.3) * wd.h;
      const gr = ctx.createRadialGradient(hx, hy, 0, hx, hy, Math.max(wd.w, wd.h) * 0.95);
      gr.addColorStop(0, hot);
      gr.addColorStop(0.45, mid);
      gr.addColorStop(1, edge);
      ctx.fillStyle = gr;
      ctx.fillRect(wd.x - wd.w, wd.y - wd.h, wd.w * 2, wd.h * 2);
      // curtains, or something on the sill
      const what = wd.round || wd.dormer ? 'none' : r2.pick(['curtain', 'curtain', 'tree', 'none', 'none', 'half']);
      ctx.fillStyle = ember ? 'rgba(96,30,8,0.4)' : 'rgba(176,84,18,0.36)';
      if (what === 'curtain') {
        ctx.beginPath();
        ctx.moveTo(wd.x - wd.w / 2, wd.y - wd.h / 2);
        ctx.quadraticCurveTo(wd.x - wd.w * 0.12, wd.y - wd.h * 0.1, wd.x - wd.w / 2, wd.y + wd.h / 2);
        ctx.fill();
        ctx.beginPath();
        ctx.moveTo(wd.x + wd.w / 2, wd.y - wd.h / 2);
        ctx.quadraticCurveTo(wd.x + wd.w * 0.12, wd.y - wd.h * 0.1, wd.x + wd.w / 2, wd.y + wd.h / 2);
        ctx.fill();
      } else if (what === 'half') {
        ctx.fillRect(wd.x - wd.w / 2, wd.y - wd.h / 2, wd.w, wd.h * 0.36);
      } else if (what === 'tree' && s > 0.6) {
        ctx.fillStyle = ember ? 'rgba(70,24,8,0.55)' : 'rgba(120,58,12,0.5)';
        ctx.beginPath();
        ctx.moveTo(wd.x + wd.w * 0.12, wd.y - wd.h * 0.22);
        ctx.lineTo(wd.x + wd.w * 0.44, wd.y + wd.h / 2);
        ctx.lineTo(wd.x - wd.w * 0.2, wd.y + wd.h / 2);
        ctx.closePath();
        ctx.fill();
      }
      ctx.fillStyle = ctx.createPattern(SN.grainTile(true), 'repeat');
      ctx.globalAlpha = 0.8;
      ctx.fillRect(wd.x - wd.w, wd.y - wd.h, wd.w * 2, wd.h * 2);
      ctx.globalAlpha = 1;
      ctx.restore();
      mullions(ctx, wd, s, bars);
      // the cut edge of the frame catches the light
      ctx.strokeStyle = ember ? 'rgba(255,170,100,0.5)' : 'rgba(255,226,160,0.7)';
      ctx.lineWidth = Math.max(0.7, 0.9 * s);
      ctx.stroke(path);
    };
    g.windows.forEach(pane);

    // 2. the door: a lit transom and warm paint
    const d = g.door;
    ctx.save();
    ctx.beginPath();
    ctx.rect(d.x - d.w / 2, -d.h, d.w, d.h);
    ctx.clip();
    ctx.fillStyle = rgba(mix(sp.door, ember ? '#7a2a12' : '#ffb060', 0.25), ember ? 0.4 : 0.62);
    ctx.fillRect(d.x - d.w / 2, -d.h, d.w, d.h);
    ctx.restore();
    ctx.fillStyle = mid;
    ctx.fillRect(d.x - d.w / 2 + S(3), -d.h + S(3), d.w - S(6), S(5.5));
    ctx.fillStyle = bars;
    ctx.fillRect(d.x - Math.max(0.5, 0.6 * s), -d.h + S(3), Math.max(1, 1.2 * s), S(5.5));
    ctx.fillStyle = rgba(P.goldHot, 0.9);
    ctx.fillRect(d.x + d.w * 0.26, -d.h * 0.46, Math.max(1.2, 1.8 * s), Math.max(1.2, 1.8 * s)); // the handle

    sc.canvas.ox = sc.ox;
    sc.canvas.oy = sc.oy;
    return sc.canvas;
  }

  /**
   * What liquidation takes away. A flat, cold shade over the walls and roof (not the snow),
   * faded in over the house when it goes dark, so a dead house sits visibly below its
   * neighbours in value even before you notice the missing light.
   */
  function paintVeil(g) {
    const sc = spriteFor(g);
    const ctx = sc.ctx;
    ctx.fillStyle = 'rgb(3,6,20)';
    const fill = (pts) => ctx.fill(facetPath(pts));
    if (g.wing) { fill(g.wing.wall); fill(g.wing.roof); }
    if (g.pieces.chimney) fill(g.pieces.chimney);
    fill(g.pieces.wall);
    fill(g.pieces.roof);
    ctx.globalCompositeOperation = 'destination-out';
    ctx.fill(curvePath(g.pieces.snow));
    sc.canvas.ox = sc.ox;
    sc.canvas.oy = sc.oy;
    return sc.canvas;
  }

  /** The stop-loss wreath: its own tiny sprite, so it can be hung, swung and dropped. */
  function paintWreath(s, seed) {
    const r = rng(seed ^ 0xbeef);
    const R = Math.max(4.5, 7.2 * s);
    const sc = sheetCanvas(R * 2 + 10, R * 2 + 12);
    const ctx = sc.ctx;
    ctx.translate(R + 5, R + 5);
    // ring of overlapping leaves
    const n = 13;
    for (let i = 0; i < n; i++) {
      const a = (i / n) * Math.PI * 2;
      const x = Math.cos(a) * R * 0.74, y = Math.sin(a) * R * 0.74;
      cutSheet(ctx, facetPath(cutDisc(x, y, R * 0.36, r, { facets: 6, wobble: 0.12 })), {
        fill: i % 2 ? '#2F7A5C' : '#1F5A4B', shadow: { blur: 1.5, y: 0.6, color: 'rgba(0,0,0,0.5)' }, grain: 0.7, rim: null,
      });
    }
    // berries and a bow
    ctx.fillStyle = '#D8454C';
    [[0.2, -0.7], [-0.62, 0.3], [0.66, 0.36]].forEach((b) => { ctx.beginPath(); ctx.arc(b[0] * R, b[1] * R, Math.max(0.9, R * 0.14), 0, 7); ctx.fill(); });
    ctx.fillStyle = '#C6363F';
    ctx.beginPath();
    ctx.moveTo(0, R * 0.7); ctx.lineTo(-R * 0.42, R * 1.2); ctx.lineTo(-R * 0.05, R * 1.02); ctx.lineTo(0, R * 1.3); ctx.lineTo(R * 0.05, R * 1.02); ctx.lineTo(R * 0.42, R * 1.2);
    ctx.closePath();
    ctx.fill();
    sc.canvas.r = R;
    return sc.canvas;
  }

  /**
   * Build everything a wallet's house needs.
   * @returns {{geom, unlit, lit, ember, wreath, anchors}}
   */
  function buildHouse(wallet, forceKind) {
    const sp = houseSpec(wallet.seed, wallet.scale, forceKind);
    const geom = houseGeometry(sp);
    const lean = sp.lean, c = Math.cos(lean), sn = Math.sin(lean);
    const toStage = (p) => [wallet.x + p[0] * c - p[1] * sn, wallet.baseY + p[0] * sn + p[1] * c];
    const house = {
      wallet, sp, geom,
      unlit: paintUnlit(geom),
      lit: paintLit(geom, 'gold'),
      ember: null, // built on demand: see ensureEmber()
      wreath: wallet.hasStop ? paintWreath(sp.s, sp.seed) : null,
      anchors: {
        windows: geom.windows.map((wd) => { const p = toStage([wd.x, wd.y]); return { x: p[0], y: p[1], w: wd.w, h: wd.h }; }),
        clips: geom.clips.map(toStage),
        chimney: toStage([geom.chimney.x, geom.chimney.top - 6 * sp.s]),
        door: toStage([geom.door.x, 0]),
        doorTop: toStage([geom.door.x, -geom.door.h * 0.66]),
        roofSlopes: geom.roofSlopes.map((sl) => sl.map(toStage)),
        top: toStage([0, geom.ext.y0]),
        width: sp.w,
      },
    };
    return house;
  }
  function ensureEmber(house) {
    if (!house.ember) house.ember = paintLit(house.geom, 'ember');
    return house.ember;
  }
  function ensureVeil(house) {
    if (!house.veil) house.veil = paintVeil(house.geom);
    return house.veil;
  }

  Object.assign(SN, { buildHouse, ensureEmber, ensureVeil, houseSpec, houseGeometry, paintWreath, snowBlob: blob });
