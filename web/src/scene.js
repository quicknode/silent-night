/* ==========================================================================
   Silent Night: static sheets
   --------------------------------------------------------------------------
   Everything in this file is painted ONCE into offscreen canvases when the
   stage is built (and again only on resize). The live layer then composites
   these sheets back to front with a parallax offset each frame.

   Sheets, back to front:
     sky      lamp + four cloud-edged sky sheets + pinhole stars   (opaque)
     peaks    mountain range, slightly out of focus
     farA     first far hill   (far lights sit on it)
     farB     second far hill + the bell tower
     back     village row 3: hill + 13 unlit houses + pines
     mid      village row 2: hill + 11 unlit houses + pines
     front    village row 1: hill +  8 unlit houses + pines
     fore     snow bank, framing pines (out of focus), the village sign
     frame    the mat board and stage apron (does not move)
   ========================================================================== */
import { SN } from './sn.js';
import './paper.js';
import './world.js';
import './houses.js';
  const { rng, handCut, facetPath, curvePath, cutSheet, cutRect, cutDisc, ridge, mix, rgba, sheetCanvas, lerp, clamp, P, STAGE, RIDGE } = SN;
  /* Stage metrics are read again whenever the layout changes (resize, phone).
     H is the CORE height: every y in this file is in core coordinates, with the
     village anchored to the bottom. YO is the extra sky above the core. */
  let W, H, PAD, FRAME, YO, X0, X1;
  function configureScene() {
    W = STAGE.W; H = STAGE.CH; PAD = STAGE.PAD; FRAME = STAGE.FRAME; YO = STAGE.H - STAGE.CH;
    X0 = -PAD; X1 = W + PAD;
  }
  configureScene();

  /** A full-stage sheet. Its context is shifted so you draw in stage coordinates. */
  function stageSheet() {
    const sc = sheetCanvas(W + PAD * 2, H + YO);
    sc.ctx.translate(PAD, YO);
    return sc;
  }
  /** The same, painted over an old sheet of the right size when there is one (a row is repainted on every arrival). */
  function stageSheetOver(old) {
    const dpr = SN.getDPR();
    const w = Math.max(1, Math.ceil((W + PAD * 2) * dpr)), h = Math.max(1, Math.ceil((H + YO) * dpr));
    if (!old || old.width !== w || old.height !== h) return stageSheet();
    old.width = w;                                     // assigning the width clears the canvas and resets its context
    const ctx = old.getContext('2d');
    ctx.scale(dpr, dpr);
    ctx.translate(PAD, YO);
    return { canvas: old, ctx };
  }

  /* ---------------------------------------------------------------------- */
  /* SKY                                                                     */
  /* A lamp at the back of the box, then four sheets of blue paper, each     */
  /* with a larger cloud-edged opening than the one behind. Tone steps down  */
  /* toward the viewer, so the corners are darkest and the eye is pulled to  */
  /* the middle. Stars are pinholes pricked through the sheets.              */
  /* ---------------------------------------------------------------------- */
  const SKY_SHEETS = [
    { a: 455, b: 372, fill: P.sky1, lobes: 15, depth: 0.05 },
    { a: 655, b: 520, fill: P.sky2, lobes: 17, depth: 0.045 },
    { a: 880, b: 690, fill: P.sky3, lobes: 19, depth: 0.04 },
    { a: 1120, b: 880, fill: P.sky4, lobes: 21, depth: 0.035 },
  ];

  /** Cloud-edged opening: an ellipse whose rim is a run of soft scallops. */
  function cloudOpening(cx, cy, a, b, lobes, depth, r) {
    const pts = [];
    // only the upper arc is ever seen; run from the left horizon, over the top, to the right
    const widths = [];
    let sum = 0;
    for (let i = 0; i < lobes; i++) { const v = r.range(0.55, 1.5); widths.push(v); sum += v; }
    let ang = Math.PI * 0.94; // start a little below the horizon on the left
    const sweep = Math.PI * 1.12;
    for (let i = 0; i < lobes; i++) {
      const span = (widths[i] / sum) * sweep;
      const d = depth * r.range(0.6, 1.5) * (0.6 + widths[i] * 0.5);
      const steps = Math.max(4, Math.round(span * 22));
      for (let k = 0; k < steps; k++) {
        const u = k / steps;
        const th = ang + span * u;
        const puff = 1 - d * Math.sin(Math.PI * u);
        pts.push([cx + Math.cos(th) * a * puff + r.jit(1), cy + Math.sin(th) * b * puff + r.jit(1)]);
      }
      ang += span;
    }
    // close below the stage
    pts.push([cx + a * 1.02, H + 80], [cx - a * 1.02, H + 80]);
    return pts;
  }

  function buildSky() {
    const sc = stageSheet();
    const ctx = sc.ctx;
    const r = rng(11);
    const { x: cx, y: cy } = STAGE.LAMP;

    // the lamp: hottest low behind the mountains, cooling outward
    let g = ctx.createRadialGradient(cx, cy + 10, 30, cx, cy, 700);
    g.addColorStop(0, P.lamp);
    g.addColorStop(0.3, '#CDE8EE');
    g.addColorStop(0.62, P.lampMid);
    g.addColorStop(1, P.lampEdge);
    ctx.fillStyle = g;
    ctx.fillRect(X0, -YO, X1 - X0, H + YO);
    // tracing paper over the lamp: mostly tooth, a little cloudiness
    ctx.fillStyle = ctx.createPattern(SN.grainTile('frame'), 'repeat');
    ctx.globalAlpha = 0.85;
    ctx.fillRect(X0, -YO, X1 - X0, H + YO);
    ctx.fillStyle = ctx.createPattern(SN.grainTile(true), 'repeat');
    ctx.globalAlpha = 0.35;
    ctx.fillRect(X0, -YO, X1 - X0, H + YO);
    ctx.globalAlpha = 1;

    const openings = [];
    SKY_SHEETS.forEach((sh, i) => {
      const open = cloudOpening(cx + r.jit(14), cy + 6, sh.a * STAGE.SKYA, sh.b, sh.lobes, sh.depth, r);
      openings.push(open);
      const path = new Path2D();
      path.rect(X0 - 20, -YO - 20, X1 - X0 + 40, H + YO + 140);
      const hole = curvePath(open);
      path.addPath(hole);
      ctx.save();
      // each sheet throws a wide soft shadow on the one behind and glows where the lamp spills past its edge
      ctx.shadowColor = 'rgba(4,10,34,0.5)';
      ctx.shadowBlur = 38 * SN.getDPR();
      ctx.shadowOffsetY = 6 * SN.getDPR();
      ctx.fillStyle = sh.fill;
      ctx.fill(path, 'evenodd');
      ctx.restore();

      ctx.save();
      ctx.clip(path, 'evenodd');
      // lamp light creeping across the sheet from its cut edge
      const spill = ctx.createRadialGradient(cx, cy, sh.b * 0.82, cx, cy, sh.a * 1.5);
      spill.addColorStop(0, rgba(i === 0 ? '#9CCBEA' : mix(sh.fill, '#A7D3F0', 0.42), i === 0 ? 0.62 : 0.5));
      spill.addColorStop(0.42, rgba(mix(sh.fill, '#A7D3F0', 0.3), 0.14));
      spill.addColorStop(1, rgba(sh.fill, 0));
      ctx.fillStyle = spill;
      ctx.fillRect(X0, -YO, X1 - X0, H + YO);
      // grain
      const gp = ctx.createPattern(SN.grainTile(false), 'repeat');
      if (gp.setTransform) gp.setTransform(new DOMMatrix().translate(i * 131, i * 57).rotate(i * 31));
      ctx.fillStyle = gp;
      ctx.fillRect(X0, -YO, X1 - X0, H + YO);
      // the cut edge: a bright lip where the paper's thickness faces the lamp
      ctx.lineJoin = 'round';
      ctx.strokeStyle = rgba('#DDF1FA', i === 0 ? 0.75 : 0.5 - i * 0.07);
      ctx.lineWidth = 2.6;
      ctx.stroke(hole);
      ctx.strokeStyle = rgba('#DDF1FA', 0.13);
      ctx.lineWidth = 9;
      ctx.stroke(hole);
      ctx.restore();
    });

    // pinhole stars: only where there is paper to prick
    const inside = (pt, poly) => {
      let c = false;
      for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
        const xi = poly[i][0], yi = poly[i][1], xj = poly[j][0], yj = poly[j][1];
        if (yi > pt[1] !== yj > pt[1] && pt[0] < ((xj - xi) * (pt[1] - yi)) / (yj - yi) + xi) c = !c;
      }
      return c;
    };
    const stars = [];
    const sr = rng(77);
    let tries = 0;
    while (stars.length < STAGE.STARS && tries++ < 6000) {
      const x = sr.range(FRAME.l + 6, W - FRAME.r - 6), y = sr.range(FRAME.t + 6 - YO, 520);
      if (inside([x, y], openings[0])) continue;           // the bright middle has no paper
      const nearEdge = openings.some((o, i) => i > 0 && Math.abs((inside([x, y], o) ? 1 : 0) - (inside([x, y + 9], o) ? 1 : 0)) > 0);
      if (nearEdge) continue;
      const big = sr.chance(0.1);
      stars.push({ x, y, r: big ? sr.range(1.3, 2) : sr.range(0.5, 1.15), phase: sr() * 6.28, big });
    }
    stars.forEach((s) => {
      ctx.fillStyle = rgba('#CFE6FF', 0.16);
      ctx.beginPath(); ctx.arc(s.x, s.y, s.r * 3.4, 0, 7); ctx.fill();
      ctx.fillStyle = rgba('#F4FAFF', s.big ? 0.98 : 0.85);
      ctx.beginPath(); ctx.arc(s.x, s.y, s.r, 0, 7); ctx.fill();
    });
    sc.canvas.stars = stars;
    return sc.canvas;
  }

  /* ---------------------------------------------------------------------- */
  /* MOUNTAINS                                                               */
  /* ---------------------------------------------------------------------- */
  function buildPeaks() {
    const sc = stageSheet();
    const ctx = sc.ctx;
    const r = rng(23);
    // a range: alternate peaks and saddles
    const pts = [[X0 - 10, 520]];
    const peaks = [];
    let x = X0 - 40;
    while (x < X1 + 60) {
      const px = x + r.range(70, 150);
      const tall = r.range(0, 1);
      const py = 478 - 26 - tall * 78 + 34 * Math.abs((px - STAGE.LAMP.x) / STAGE.LAMP.x); // lower toward the lamp so it stays visible
      pts.push([px - r.range(34, 60), py + r.range(34, 60)]);
      pts.push([px, py]);
      peaks.push([px, py, tall]);
      pts.push([px + r.range(30, 54), py + r.range(28, 52)]);
      x = px + r.range(40, 90);
    }
    pts.push([X1 + 10, 520], [X1 + 10, 700], [X0 - 10, 700]);
    const range = handCut(pts, r, { amp: 1.4, seg: 20, bow: 2.5, corner: 2 });
    cutSheet(ctx, facetPath(range), {
      fill: P.peak, shadow: { blur: 22, y: -4, color: 'rgba(20,50,110,0.55)' }, grain: 1, softGrain: false,
      rim: { light: 'rgba(240,250,255,0.75)', dark: null, w: 2.2, x: 0.3, y: 1.6 },
      wash: SN.washGradient(0, 380, 0, 600, [[0, 'rgba(225,242,250,0.42)'], [0.5, 'rgba(160,200,235,0.08)'], [1, 'rgba(60,100,170,0.25)']]),
    });
    // snow caps: a second, paler sheet glued on the summits
    peaks.forEach(([px, py, tall]) => {
      if (tall < 0.25) return;
      const hgt = 16 + tall * 24, wd = hgt * 0.95;
      const cap = [[px, py - 1], [px + wd * 0.62, py + hgt * 0.78], [px + wd * 0.3, py + hgt * 0.6], [px + wd * 0.12, py + hgt * 0.98],
        [px - wd * 0.14, py + hgt * 0.62], [px - wd * 0.36, py + hgt * 0.9], [px - wd * 0.6, py + hgt * 0.72]];
      cutSheet(ctx, facetPath(handCut(cap, r, { amp: 0.6, seg: 14, corner: 1.4 })), {
        fill: '#E3F0FA', shadow: { blur: 4, y: 1.5, color: 'rgba(30,60,120,0.4)' }, grain: 0.6, softGrain: true, rim: { light: 'rgba(255,255,255,0.8)', dark: null, w: 1.5 },
      });
    });
    return SN.blurred(sc.canvas, 0.9); // far end of the box: just out of focus
  }

  /* ---------------------------------------------------------------------- */
  /* HILLS                                                                   */
  /* ---------------------------------------------------------------------- */
  function hillPath(fn, r, o) {
    const top = ridge(X0 - 20, X1 + 20, fn, r, o);
    top.push([X1 + 20, H + 60], [X0 - 20, H + 60]);
    return { path: curvePath(top), pts: top };
  }

  /** One snow hill sheet. `lift` is how much moonlight sits on its crest. */
  function paintHill(ctx, fn, color, seed, o) {
    o = Object.assign({ lift: 0.3, shadowBlur: 20, crest: 70 }, o);
    const r = rng(seed);
    const { path, pts } = hillPath(fn, r, { step: o.step || 26, amp: o.amp || 1.2 });
    const crestLine = curvePath(pts.slice(0, pts.length - 2), false);
    const yTop = fn(960);
    cutSheet(ctx, path, {
      fill: color,
      shadow: { blur: o.shadowBlur, y: -3, color: o.shadowColor || 'rgba(4,9,28,0.6)' },
      grain: 1.1, grainX: seed * 13, grainY: seed * 29, grainRot: seed % 40,
      rim: { light: rgba('#E9F4FF', o.rimAlpha == null ? 0.55 : o.rimAlpha), dark: null, w: 2.4, x: 0.2, y: 1.7 },
      wash(c) {
        // the body of the hill falls into shade toward the viewer
        const g = c.createLinearGradient(0, yTop - 30, 0, yTop + 220);
        g.addColorStop(0, 'rgba(4,10,30,0)');
        g.addColorStop(1, 'rgba(4,10,30,0.42)');
        c.fillStyle = g;
        c.fillRect(X0 - 30, 0, X1 - X0 + 60, H + 80);
        // snow on the crest catches the lamp. Stacked soft strokes follow the ridge,
        // which a straight gradient cannot.
        c.lineJoin = 'round';
        c.lineCap = 'round';
        c.strokeStyle = rgba(mix(color, '#DCEBFA', 0.8), o.lift * 0.17);
        [o.crest * 2.1, o.crest * 1.5, o.crest, o.crest * 0.62, o.crest * 0.34, o.crest * 0.16].forEach((w) => {
          c.lineWidth = w;
          c.stroke(crestLine);
        });
      },
    });
  }

  /* ---------------------------------------------------------------------- */
  /* PINES                                                                   */
  /* Three or four skirts of dark paper, each with a snipped hem, each with  */
  /* a sliver of white glued along the windward edge.                        */
  /* ---------------------------------------------------------------------- */
  function paintPine(ctx, x, y, h, seed, tone, o) {
    o = o || {};
    const r = rng(seed);
    const tiers = h > 70 ? 4 : 3;
    const bw = h * r.range(0.4, 0.5);
    const snowSide = o.snowSide || -1;
    // trunk
    ctx.fillStyle = mix(tone, '#000', 0.4);
    ctx.fillRect(x - h * 0.025, y - h * 0.12, h * 0.05, h * 0.14);
    for (let i = 0; i < tiers; i++) {
      const t = i / tiers;
      const ty = y - h * 0.08 - t * h * 0.66;           // hem of this skirt
      const th = h * (0.44 - t * 0.05);
      const tw = bw * (1 - t * 0.62);
      const apex = [x + r.jit(h * 0.012), ty - th];
      const hem = [];
      const notches = 4 + (tiers - i);
      for (let k = 0; k <= notches; k++) {
        const u = k / notches;
        hem.push([x + tw * (0.5 - u), ty + (k % 2 ? -h * 0.035 : 0) + r.jit(h * 0.008)]);
      }
      const pts = [apex].concat(hem);
      cutSheet(ctx, facetPath(handCut(pts, r, { amp: 0.4, seg: 18, bow: 0.8, corner: 0.6 })), {
        fill: mix(tone, '#000', 0.08 * (tiers - i - 1)), shadow: { blur: 4, y: 2.5, color: 'rgba(1,4,12,0.6)' }, grain: 1, rim: { w: 1.1 },
      });
      // snow sliver down the windward slope, plus a dab on the tip
      const a = apex, b = [x + snowSide * tw * 0.5, ty];
      const sliver = [[a[0], a[1] - 1], [lerp(a[0], b[0], 0.86) + snowSide * 1.2, lerp(a[1], b[1], 0.86)], [lerp(a[0], b[0], 0.7) - snowSide * h * 0.035, lerp(a[1], b[1], 0.74)],
        [lerp(a[0], b[0], 0.42) - snowSide * h * 0.02, lerp(a[1], b[1], 0.5)], [a[0] - snowSide * h * 0.05, a[1] + th * 0.3]];
      cutSheet(ctx, curvePath(handCut(sliver, r, { amp: 0.4, seg: 12, corner: 0.6 })), {
        fill: o.snow || P.snow, shadow: { blur: 2, y: 1, color: 'rgba(1,4,12,0.45)' }, grain: 0.6, softGrain: true, rim: null,
      });
    }
  }

  /* ---------------------------------------------------------------------- */
  /* BELL TOWER (static part; the bell itself swings in the live layer)      */
  /* ---------------------------------------------------------------------- */
  function paintTower(ctx, x, y) {
    const r = rng(404);
    const stone = '#1F3566', stoneDk = '#162650', roof = '#101B3E';
    const sh = { blur: 7, y: 2, color: 'rgba(2,6,22,0.6)' };
    const cut = { amp: 0.5, seg: 14, bow: 0.8, corner: 0.7 };
    // hall beside the tower
    cutSheet(ctx, facetPath(handCut([[x + 10, y], [x + 10, y - 46], [x + 92, y - 46], [x + 92, y]], r, cut)), { fill: stoneDk, shadow: sh });
    cutSheet(ctx, facetPath(handCut([[x + 4, y - 44], [x + 98, y - 44], [x + 84, y - 78], [x + 16, y - 78]], r, cut)), { fill: roof, shadow: sh });
    const cap = [];
    for (let i = 0; i <= 9; i++) cap.push([lerp(x + 9, x + 93, i / 9), y - 56 + 5 * Math.sin(i * 1.9) + r.jit(1)]);
    for (let i = 9; i >= 0; i--) cap.push([lerp(x + 15, x + 85, i / 9), y - 82 - 3 * Math.sin((i / 9) * Math.PI) + r.jit(0.8)]);
    cutSheet(ctx, curvePath(cap), { fill: '#DDEAF8', shadow: { blur: 3, y: 1.5, color: 'rgba(2,6,22,0.5)' }, grain: 0.6, softGrain: true, rim: { light: 'rgba(255,255,255,0.8)', dark: rgba(P.snowShade, 0.9), w: 1.6 } });
    // tall lancet windows: unlit. Only wallets are warm.
    [34, 54, 74].forEach((dx) => {
      const p = new Path2D();
      p.moveTo(x + dx - 4, y - 8); p.lineTo(x + dx - 4, y - 28); p.quadraticCurveTo(x + dx, y - 37, x + dx + 4, y - 28); p.lineTo(x + dx + 4, y - 8); p.closePath();
      cutSheet(ctx, p, { fill: '#0B1535', grain: 0.4, rim: { light: 'rgba(150,190,240,0.35)', dark: 'rgba(0,0,0,0.5)', w: 1.2 }, wash: SN.washGradient(x + dx - 4, y - 36, x + dx + 4, y - 8, [[0, 'rgba(120,165,225,0.45)'], [0.6, 'rgba(120,165,225,0)']]) });
    });
    // tower shaft
    cutSheet(ctx, facetPath(handCut([[x - 21, y], [x - 19, y - 118], [x + 19, y - 118], [x + 21, y]], r, cut)), {
      fill: stone, shadow: sh, wash: SN.washGradient(x - 21, 0, x + 21, 0, [[0, 'rgba(150,190,240,0.16)'], [0.5, 'rgba(0,0,0,0)'], [1, 'rgba(0,0,0,0.25)']]),
    });
    // string courses
    [y - 62, y - 118].forEach((yy) => cutSheet(ctx, facetPath(handCut([[x - 23, yy - 3], [x + 23, yy - 3], [x + 23, yy + 2], [x - 23, yy + 2]], r, { amp: 0.3, seg: 12, corner: 0.4 })), { fill: mix(stone, '#9FC0EA', 0.2), shadow: { blur: 2, y: 1.5, color: 'rgba(2,6,22,0.6)' }, rim: { w: 1 } }));
    // clock face (silver, not lit)
    cutSheet(ctx, facetPath(cutDisc(x, y - 88, 9.5, r, { facets: 16 })), { fill: '#C9D8EE', shadow: { blur: 2.5, y: 1, color: 'rgba(2,6,22,0.7)' }, grain: 0.6, softGrain: true, rim: { w: 1 } });
    ctx.strokeStyle = '#1B2B58'; ctx.lineWidth = 1.3; ctx.lineCap = 'round';
    ctx.beginPath(); ctx.moveTo(x, y - 88); ctx.lineTo(x - 0.4, y - 94.5); ctx.moveTo(x, y - 88); ctx.lineTo(x + 4.6, y - 85.6); ctx.stroke();
    // belfry: an open storey. The opening shows the dark inside of the box.
    cutSheet(ctx, facetPath(handCut([[x - 19, y - 118], [x - 19, y - 160], [x + 19, y - 160], [x + 19, y - 118]], r, cut)), { fill: stone, shadow: sh });
    const arch = new Path2D();
    arch.moveTo(x - 11, y - 122); arch.lineTo(x - 11, y - 143); arch.quadraticCurveTo(x - 10, y - 155, x, y - 156); arch.quadraticCurveTo(x + 10, y - 155, x + 11, y - 143); arch.lineTo(x + 11, y - 122); arch.closePath();
    cutSheet(ctx, arch, { fill: '#07102B', grain: 0.4, rim: { light: 'rgba(150,190,240,0.4)', dark: 'rgba(0,0,0,0.6)', w: 1.6 } });
    cutSheet(ctx, facetPath(handCut([[x - 23, y - 163], [x + 23, y - 163], [x + 23, y - 158], [x - 23, y - 158]], r, { amp: 0.3, seg: 12, corner: 0.4 })), { fill: mix(stone, '#9FC0EA', 0.2), shadow: { blur: 2, y: 1.5, color: 'rgba(2,6,22,0.6)' }, rim: { w: 1 } });
    // spire with snow on its windward face
    cutSheet(ctx, facetPath(handCut([[x - 24, y - 161], [x + 24, y - 161], [x + 1, y - 232], [x - 1, y - 232]], r, cut)), { fill: roof, shadow: sh });
    cutSheet(ctx, curvePath(handCut([[x - 1, y - 233], [x + 1, y - 233], [x + 6, y - 214], [x + 2, y - 206], [x - 3, y - 196], [x - 10, y - 186], [x - 14, y - 172], [x - 23, y - 163], [x - 25, y - 160]], r, { amp: 0.5, seg: 9, corner: 0.6 })), {
      fill: '#DDEAF8', shadow: { blur: 3, y: 1.5, color: 'rgba(2,6,22,0.5)' }, grain: 0.6, softGrain: true, rim: { light: 'rgba(255,255,255,0.8)', dark: null, w: 1.4 },
    });
    // silver star finial
    ctx.strokeStyle = rgba(P.silver, 0.9); ctx.lineWidth = 1.2;
    ctx.beginPath(); ctx.moveTo(x, y - 231); ctx.lineTo(x, y - 244); ctx.stroke();
    cutSheet(ctx, starPath(x, y - 249, 6.5, 2.8, 5, r), { fill: P.silver, grain: 0.4, rim: null, shadow: { blur: 2, y: 0.5, color: 'rgba(2,6,22,0.5)' } });
    return { bell: { x, y: y - 151 } };
  }

  function starPath(cx, cy, R, rr, n, r, rot) {
    const pts = [];
    const a0 = (rot || 0) - Math.PI / 2;
    for (let i = 0; i < n * 2; i++) {
      const rad = (i % 2 ? rr : R) * (1 + (r ? r.jit(0.05) : 0));
      const a = a0 + (i / (n * 2)) * Math.PI * 2;
      pts.push([cx + Math.cos(a) * rad, cy + Math.sin(a) * rad]);
    }
    return facetPath(pts);
  }

  /* ---------------------------------------------------------------------- */
  /* FAR HILLS                                                               */
  /* ---------------------------------------------------------------------- */
  function buildFar(which) {
    const sc = stageSheet();
    const ctx = sc.ctx;
    let extra = null;
    if (which === 'farA') {
      paintHill(ctx, RIDGE.farA, P.hillFarA, 31, { lift: 0.55, shadowBlur: 26, shadowColor: 'rgba(16,40,100,0.5)', step: 34, rimAlpha: 0.7 });
      const r = rng(311);
      for (let i = 0; i < 46; i++) {
        const x = r.range(X0, X1);
        paintPine(ctx, x, RIDGE.farA(x) + r.range(2, 6), r.range(13, 24), 3100 + i, '#35588F', { snow: '#CFE0F4' });
      }
      return SN.blurred(sc.canvas, 0.6);
    }
    paintHill(ctx, RIDGE.farB, P.hillFarB, 37, { lift: 0.5, shadowBlur: 24, shadowColor: 'rgba(10,28,80,0.55)', step: 30, rimAlpha: 0.62 });
    const r = rng(371);
    for (let i = 0; i < 40; i++) {
      const x = r.range(X0, X1);
      if (Math.abs(x - STAGE.TOWER.x - 30) < 100) continue;
      paintPine(ctx, x, RIDGE.farB(x) + r.range(2, 7), r.range(18, 34), 3700 + i, '#213F74', { snow: '#D5E4F6' });
    }
    extra = paintTower(ctx, STAGE.TOWER.x, RIDGE.farB(STAGE.TOWER.x) + 5);
    sc.canvas.tower = extra;
    return sc.canvas;
  }

  /* ---------------------------------------------------------------------- */
  /* VILLAGE ROWS                                                            */
  /* ---------------------------------------------------------------------- */
  const HAZE = { back: 0.2, mid: 0.09, front: 0 };   // air between the viewer and the row

  /**
   * A row is two sheets, so that warm light can be drawn between them:
   *   houses  pines + unlit houses
   *   hill    the snow hill that hides their feet + low pines
   */
  function buildRow(row, houses, prev) {
    // On an arrival only the sheet with the houses is repainted, over the old one. The hill is kept as it is.
    const back = stageSheetOver(prev && prev.houses);
    const front = prev ? null : stageSheet();
    const r = rng(500 + row.n);
    const fn = RIDGE[row.ridge];
    const tone = mix(P.pine, P[row.hill], row.id === 'back' ? 0.45 : row.id === 'mid' ? 0.25 : 0.1);

    // pines behind the houses
    let ctx = back.ctx;
    const mine = houses.filter((h) => h.wallet.row === row.id).sort((a, b) => a.wallet.x - b.wallet.x);
    const gaps = [];
    for (let i = 0; i < mine.length - 1; i++) gaps.push((mine[i].wallet.x + mine[i + 1].wallet.x) / 2);
    gaps.push(mine[0].wallet.x - 80 * row.scale[0], mine[mine.length - 1].wallet.x + 80 * row.scale[0]);
    gaps.forEach((gx, i) => {
      if (r.chance(0.22)) return;
      const n = r.int(1, 2);
      for (let k = 0; k < n; k++) {
        const x = gx + r.jit(16) + k * r.range(12, 22) * row.scale[0];
        paintPine(ctx, x, fn(x) + row.sink + 3, r.range(64, 118) * row.scale[0], 9000 + row.n * 100 + i * 3 + k, tone);
      }
    });

    // the houses, unlit, standing just behind the crest of their hill
    mine.forEach((h) => {
      const c = h.unlit;
      SN.drawSheet(ctx, c, h.wallet.x - c.ox, h.wallet.baseY - c.oy);
    });

    const haze = row.haze != null ? row.haze : HAZE[row.id];
    const air = (sc) => {
      if (!haze) return;
      sc.ctx.save();
      sc.ctx.setTransform(1, 0, 0, 1, 0, 0);
      sc.ctx.globalCompositeOperation = 'source-atop';
      sc.ctx.fillStyle = rgba('#5F8FCC', haze);
      sc.ctx.fillRect(0, 0, sc.canvas.width, sc.canvas.height);
      sc.ctx.restore();
    };
    // a wallet moved in or out: only the sheet with the houses is repainted
    if (prev) { air(back); return { houses: back.canvas, hill: prev.hill }; }

    // the hill sheet in front of them
    ctx = front.ctx;
    paintHill(ctx, fn, P[row.hill], 600 + row.n, {
      lift: row.id === 'front' ? 0.34 : 0.4, shadowBlur: 16, shadowColor: 'rgba(2,6,20,0.72)', crest: 30,
      rimAlpha: row.id === 'front' ? 0.5 : 0.58, step: 30,
    });

    // drifts: long shallow slips of paler paper lying on the hill face
    const dr = rng(700 + row.n);
    const nd = row.id === 'front' ? 6 : 7;
    for (let i = 0; i < nd; i++) {
      const cx = X0 + ((i + dr.range(0.15, 0.85)) / nd) * (X1 - X0);
      const len = dr.range(150, 330), thick = dr.range(7, 13);
      const y0 = fn(cx) + dr.range(26, 52) * (row.id === 'front' ? 0.8 : 1);
      const pts = [];
      const steps = 12;
      for (let k = 0; k <= steps; k++) {
        const u = k / steps, x = cx - len / 2 + u * len;
        pts.push([x, y0 + (fn(x) - fn(cx)) * 0.8 - Math.sin(Math.PI * u) * thick + dr.jit(0.8)]);
      }
      for (let k = steps; k >= 0; k--) {
        const u = k / steps, x = cx - len / 2 + u * len;
        pts.push([x, y0 + (fn(x) - fn(cx)) * 0.8 + Math.sin(Math.PI * u) * thick * 0.35 + dr.jit(0.6)]);
      }
      cutSheet(ctx, curvePath(pts), {
        fill: mix(P[row.hill], '#DCEBFA', 0.13), shadow: { blur: 5, y: 2.5, color: 'rgba(2,6,20,0.42)' }, grain: 1, grainX: i * 91, grainRot: i * 13,
        rim: { light: rgba('#E9F4FF', 0.36), dark: null, w: 1.6, x: 0.2, y: 1.4 },
      });
    }

    // a snowman or two: three cut discs, a hat, a scarf. Unlit: nothing here is a wallet.
    if (row.id !== 'back') {
      const spots = row.id === 'front' ? [gaps[2], gaps[5]] : [gaps[Math.min(7, gaps.length - 3)]];
      spots.forEach((gx, i) => {
        if (gx == null) return;
        const k = row.scale[0] * 0.95, x = gx + dr.jit(8) - 26 * k, y = fn(x) + row.sink + 17 * k;
        const sh = { blur: 3, y: 1.5, color: 'rgba(2,6,20,0.55)' };
        const snowRim = { light: 'rgba(255,255,255,0.8)', dark: rgba(P.snowShade, 0.95), w: 1.6 };
        cutSheet(ctx, facetPath(cutDisc(x, y - 9 * k, 10.5 * k, dr, { facets: 16 })), { fill: '#DCE8F7', shadow: sh, grain: 0.6, softGrain: true, rim: snowRim });
        cutSheet(ctx, facetPath(cutDisc(x + 0.6 * k, y - 23 * k, 7.6 * k, dr, { facets: 14 })), { fill: '#E4EEFA', shadow: sh, grain: 0.6, softGrain: true, rim: snowRim });
        cutSheet(ctx, facetPath(cutDisc(x + 0.2 * k, y - 34 * k, 5.6 * k, dr, { facets: 12 })), { fill: P.snow, shadow: sh, grain: 0.6, softGrain: true, rim: snowRim });
        cutSheet(ctx, facetPath(handCut([[x - 6.5 * k, y - 29.5 * k], [x + 7 * k, y - 30.5 * k], [x + 9 * k, y - 26 * k], [x + 4 * k, y - 27 * k], [x + 5.5 * k, y - 19 * k], [x + 1.5 * k, y - 19.5 * k], [x + 1 * k, y - 27 * k], [x - 6 * k, y - 26.5 * k]], dr, { amp: 0.2, seg: 20, corner: 0.3 })),
          { fill: i ? '#1E6A55' : P.cranberry, shadow: { blur: 1.5, y: 0.8, color: 'rgba(2,6,20,0.5)' }, grain: 0.8, rim: null });
        cutSheet(ctx, facetPath(handCut([[x - 5 * k, y - 38.5 * k], [x + 5.4 * k, y - 39.5 * k], [x + 4.4 * k, y - 48 * k], [x - 4 * k, y - 47 * k]], dr, { amp: 0.2, seg: 20, corner: 0.4 })),
          { fill: '#0B1330', shadow: { blur: 1.5, y: 0.8, color: 'rgba(2,6,20,0.5)' }, grain: 0.8, rim: { w: 1 } });
        ctx.fillStyle = '#0B1330';
        ctx.fillRect(x - 7.6 * k, y - 39.6 * k, 15.4 * k, 1.9 * k);
        [[-1.9, -35.4], [2.1, -35.6], [0.4, -25], [0.5, -20.6]].forEach(([ex, ey]) => { ctx.beginPath(); ctx.arc(x + ex * k, y + ey * k, 0.95 * k, 0, 7); ctx.fill(); });
        ctx.fillStyle = '#E88A3C';
        ctx.beginPath(); ctx.moveTo(x + 0.2 * k, y - 34 * k); ctx.lineTo(x + 6.4 * k, y - 32.6 * k); ctx.lineTo(x + 0.2 * k, y - 31.8 * k); ctx.closePath(); ctx.fill();
      });
    }

    // small pines in front of the crest, low enough not to hide windows
    for (let i = 0; i < row.n; i++) {
      if (!r.chance(0.5)) continue;
      const x = r.pick(gaps) + r.jit(34);
      paintPine(ctx, x, fn(x) + row.sink + 20 * row.scale[0], r.range(30, 48) * row.scale[0], 9500 + row.n * 100 + i, mix(tone, '#000', 0.12));
    }

    // air: a veil of the lamp's colour, strongest on the row furthest away
    air(back); air(front);
    return { houses: back.canvas, hill: front.canvas };
  }

  /* ---------------------------------------------------------------------- */
  /* FOREGROUND                                                              */
  /* ---------------------------------------------------------------------- */
  function buildFore(pop) {
    // near pines on their own sheet so they can be thrown out of focus
    const near = stageSheet();
    const nr = rng(81);
    [[-6, 1040, 330, 1], [74, 1052, 250, -1], [1936, 1040, 350, -1], [1846, 1058, 250, 1], [150, 1040, 150, 1], [1770, 1044, 160, -1]].forEach((t, i) => {
      if (W < 1500 && i > 3) return;
      paintPine(near.ctx, t[0] > 960 ? W - (1920 - t[0]) : t[0], t[1] + (H - 1080), t[2] * STAGE.FORE, 8100 + i, '#0A1730', { snowSide: t[3], snow: '#C7D8EF' });
    });
    const nearSoft = SN.blurred(near.canvas, 2.2);

    const sc = stageSheet();
    const ctx = sc.ctx;
    SN.drawSheet(ctx, nearSoft, -PAD, -YO);
    paintHill(ctx, RIDGE.bank, P.bank, 71, { lift: 0.3, shadowBlur: 18, shadowColor: 'rgba(1,4,14,0.75)', crest: 30, rimAlpha: 0.42, step: 34 });

    // the village sign, staked in the bank
    const sx = 214, sy = RIDGE.bank(214) + 6;
    const r = rng(82);
    ctx.fillStyle = '#0B142E';
    ctx.fillRect(sx - 54, sy - 36, 3.4, 44);
    ctx.fillRect(sx + 50, sy - 36, 3.4, 44);
    ctx.save();
    ctx.translate(sx, sy - 40);
    ctx.rotate(-0.018);
    cutSheet(ctx, facetPath(handCut([[-66, -17], [60, -17], [68, 0], [60, 17], [-66, 17], [-72, 0]], r, { amp: 0.5, seg: 16, corner: 0.8 })), {
      fill: '#1A2B58', shadow: { blur: 6, y: 3, color: 'rgba(0,2,10,0.7)' }, grain: 1.1,
    });
    ctx.fillStyle = rgba(P.silver, 0.92);
    ctx.textAlign = 'center';
    ctx.font = '600 10.5px "Jost", sans-serif';
    if ('letterSpacing' in ctx) ctx.letterSpacing = '2.4px';
    ctx.fillText('HYPERLIQUID', 1, -3);
    ctx.font = 'italic 500 11px "Fraunces", serif';
    if ('letterSpacing' in ctx) ctx.letterSpacing = '0.2px';
    ctx.fillStyle = rgba(P.silver, 0.7);
    if (pop != null) ctx.fillText('pop. ' + pop + ' lights', 0, 10.5);
    if ('letterSpacing' in ctx) ctx.letterSpacing = '0px';
    ctx.restore();
    // snow sitting on the sign
    cutSheet(ctx, curvePath(SN.snowBlob(sx - 2, sy - 59, 62, 4.5, r)), { fill: P.snow, shadow: { blur: 2, y: 1, color: 'rgba(0,2,10,0.5)' }, grain: 0.6, softGrain: true, rim: null });
    sc.canvas.sign = { x: sx, y: sy - 40, rot: -0.018 };   // the population line is drawn live
    return sc.canvas;
  }

  /* ---------------------------------------------------------------------- */
  /* FRAME: the mat board. The scene sits about a thumb's depth behind it,   */
  /* so the mat throws a deep soft shadow inward and shows its cream core on */
  /* the bevel of the cut.                                                   */
  /* ---------------------------------------------------------------------- */
  function buildFrame() {
    const H = STAGE.H;   // the mat covers the full stage
    const sc = sheetCanvas(W, H);
    const ctx = sc.ctx;
    const r = rng(5);
    const ox = FRAME.l, oy = FRAME.t, ow = W - FRAME.l - FRAME.r, oh = H - FRAME.t - FRAME.b;
    const open = handCut([[ox, oy], [ox + ow, oy], [ox + ow, oy + oh], [ox, oy + oh]], r, { amp: 0.35, seg: 60, bow: 0.8, corner: 0.4 });

    // 1. the shadow the mat throws into the box (drawn first, the mat covers its own footprint)
    ctx.save();
    const ring = new Path2D();
    ring.rect(-80, -80, W + 160, H + 160);
    ring.addPath(facetPath(open));
    ctx.shadowColor = 'rgba(1,3,12,0.9)';
    ctx.shadowBlur = 46 * SN.getDPR();
    ctx.shadowOffsetY = 10 * SN.getDPR();
    ctx.fillStyle = P.ink;
    ctx.fill(ring, 'evenodd');
    ctx.shadowBlur = 14 * SN.getDPR();
    ctx.shadowOffsetY = 4 * SN.getDPR();
    ctx.fill(ring, 'evenodd');
    ctx.restore();

    // 2. the board
    ctx.save();
    ctx.clip(ring, 'evenodd');
    ctx.fillStyle = P.ink;
    ctx.fillRect(0, 0, W, H);
    const g = ctx.createLinearGradient(0, 0, 0, H);
    g.addColorStop(0, 'rgba(40,58,120,0.16)');
    g.addColorStop(0.2, 'rgba(40,58,120,0)');
    g.addColorStop(1, 'rgba(40,58,120,0.1)');
    ctx.fillStyle = g;
    ctx.fillRect(0, 0, W, H);
    ctx.fillStyle = ctx.createPattern(SN.grainTile('frame'), 'repeat');
    ctx.globalAlpha = 1;
    ctx.fillRect(0, 0, W, H);
    ctx.restore();

    // 3. the bevel: cream core. Bright where it faces the lamp-side, dull on the others.
    const pathOf = facetPath(open);
    ctx.save();
    ctx.lineJoin = 'miter';
    ctx.strokeStyle = rgba(P.bevel, 0.5);
    ctx.lineWidth = 3.2;
    ctx.stroke(pathOf);
    ctx.restore();
    // bottom bevel faces up toward the lamp: brightest
    ctx.save();
    ctx.beginPath(); ctx.rect(0, oy + oh - 6, W, 12); ctx.clip();
    ctx.strokeStyle = rgba(P.bevel, 0.95); ctx.lineWidth = 3.2; ctx.stroke(pathOf);
    ctx.restore();
    // top bevel is in its own shade
    ctx.save();
    ctx.beginPath(); ctx.rect(0, oy - 6, W, 12); ctx.clip();
    ctx.strokeStyle = 'rgba(6,9,24,0.55)'; ctx.lineWidth = 3.4; ctx.stroke(pathOf);
    ctx.restore();
    // a hair of foil ruled around the opening, as on a good mount
    ctx.strokeStyle = rgba(P.foil, 0.32);
    ctx.lineWidth = 1;
    ctx.strokeRect(ox - 9.5, oy - 9.5, ow + 19, oh + 19);

    sc.canvas.opening = { x: ox, y: oy, w: ow, h: oh };
    return sc.canvas;
  }

  /* ---------------------------------------------------------------------- */
  /* SMALL SPRITES                                                           */
  /* ---------------------------------------------------------------------- */
  function buildMoon(rad) {
    const m = 16;
    const sc = sheetCanvas(rad * 2 + m * 2, rad * 2 + m * 2);
    const ctx = sc.ctx;
    const r = rng(1969);
    ctx.translate(rad + m, rad + m);
    cutSheet(ctx, facetPath(cutDisc(0, 0, rad, r, { facets: 64, wobble: 0.006 })), {
      fill: P.moon, shadow: { blur: 12, y: 4, color: 'rgba(20,50,110,0.5)' }, grain: 1, softGrain: true,
      rim: { light: 'rgba(255,255,255,0.9)', dark: 'rgba(190,170,120,0.4)', w: 2.2 },
      wash(c) {
        const g = c.createRadialGradient(-rad * 0.3, -rad * 0.35, rad * 0.1, 0, 0, rad * 1.1);
        g.addColorStop(0, 'rgba(255,255,255,0.55)');
        g.addColorStop(0.6, 'rgba(255,255,255,0)');
        g.addColorStop(1, 'rgba(206,196,160,0.35)');
        c.fillStyle = g;
        c.fillRect(-rad, -rad, rad * 2, rad * 2);
      },
    });
    // seas: a second sheet of slightly greyer paper, glued on
    [[-0.3, -0.26, 0.26], [0.22, -0.4, 0.16], [0.36, 0.14, 0.24], [-0.14, 0.38, 0.2], [-0.52, 0.2, 0.11], [0.02, 0.02, 0.1]].forEach(([x, y, k]) => {
      cutSheet(ctx, curvePath(cutDisc(x * rad, y * rad, k * rad, r, { facets: 9, wobble: 0.16 })), {
        fill: '#E9E0C6', shadow: { blur: 2.5, y: 1, color: 'rgba(120,100,50,0.35)' }, grain: 0.8, softGrain: true, rim: { light: 'rgba(255,255,255,0.6)', dark: 'rgba(150,130,80,0.3)', w: 1.2 },
      });
    });
    sc.canvas.r = rad;
    sc.canvas.m = m;
    return sc.canvas;
  }

  /** Folded paper star: each point is two facets, one in light, one in shade. */
  function buildStar(R, seed) {
    const m = 8;
    const sc = sheetCanvas(R * 2 + m * 2, R * 2 + m * 2);
    const ctx = sc.ctx;
    const r = rng(seed);
    ctx.translate(R + m, R + m);
    const n = 5, rr = R * 0.42;
    const path = starPath(0, 0, R, rr, n, r);
    cutSheet(ctx, path, { fill: P.silver, shadow: { blur: 5, y: 2, color: 'rgba(4,10,34,0.55)' }, grain: 0.7, softGrain: true, rim: null });
    ctx.save();
    ctx.clip(path);
    for (let i = 0; i < n; i++) {
      const a = -Math.PI / 2 + (i / n) * Math.PI * 2;
      const a2 = a + Math.PI / n;
      ctx.fillStyle = 'rgba(96,128,186,0.5)';
      ctx.beginPath();
      ctx.moveTo(0, 0);
      ctx.lineTo(Math.cos(a) * R * 1.1, Math.sin(a) * R * 1.1);
      ctx.lineTo(Math.cos(a2) * rr * 1.1, Math.sin(a2) * rr * 1.1);
      ctx.closePath();
      ctx.fill();
    }
    ctx.restore();
    sc.canvas.r = R;
    sc.canvas.m = m;
    return sc.canvas;
  }

  /** Paper cloud: two scalloped sheets, the front one paler. */
  function buildCloud(w, seed, storm) {
    const h = w * 0.42, m = 14;
    const sc = sheetCanvas(w + m * 2, h + m * 2);
    const ctx = sc.ctx;
    const r = rng(seed);
    ctx.translate(m, m);
    const make = (x0, y0, ww, hh, lobes) => {
      const pts = [];
      for (let i = 0; i <= lobes; i++) {
        const u = i / lobes;
        const bx = x0 + u * ww;
        const env = Math.sin(Math.PI * clamp(u, 0.04, 0.96));
        const steps = 5;
        if (i < lobes) for (let k = 0; k < steps; k++) {
          const v = k / steps;
          const uu = (i + v) / lobes;
          const e2 = Math.sin(Math.PI * clamp(uu, 0.03, 0.97));
          pts.push([x0 + uu * ww, y0 + hh - hh * (0.25 + 0.75 * e2) * (0.72 + 0.28 * Math.sin(Math.PI * v)) + r.jit(0.6)]);
        }
      }
      pts.push([x0 + ww, y0 + hh], [x0, y0 + hh]);
      return curvePath(pts);
    };
    cutSheet(ctx, make(w * 0.12, 0, w * 0.74, h * 0.86, 4), { fill: storm ? '#2B477F' : '#7E9FCF', shadow: { blur: 7, y: 3, color: 'rgba(4,10,34,0.5)' }, grain: 0.9, rim: { light: 'rgba(235,245,255,0.6)', dark: null, w: 1.6 } });
    cutSheet(ctx, make(0, h * 0.3, w, h * 0.7, 5), { fill: storm ? '#3F60A0' : '#B4CAE8', shadow: { blur: 5, y: -2, color: 'rgba(4,10,34,0.45)' }, grain: 0.9, softGrain: true, rim: { light: 'rgba(255,255,255,0.7)', dark: null, w: 1.6 } });
    sc.canvas.m = m;
    sc.canvas.w0 = w;
    sc.canvas.h0 = h;
    return sc.canvas;
  }

  /**
   * One letter of the title, cut from cream card. It hangs on its own thread.
   * Rendered once; the live layer only rotates it.
   */
  function buildLetter(ch, font, seed) {
    const probe = document.createElement('canvas').getContext('2d');
    probe.font = font;
    const m = probe.measureText(ch);
    const left = Math.ceil(m.actualBoundingBoxLeft), w = Math.ceil(m.actualBoundingBoxLeft + m.actualBoundingBoxRight);
    const asc = Math.ceil(m.actualBoundingBoxAscent), desc = Math.ceil(m.actualBoundingBoxDescent);
    const M = 16;
    const sc = sheetCanvas(w + M * 2, asc + desc + M * 2);
    const ctx = sc.ctx;
    const r = rng(seed);
    ctx.font = font;
    ctx.textBaseline = 'alphabetic';
    const x = M + left, y = M + asc;
    // the lit lip (whole glyph), with its contact shadow
    ctx.save();
    ctx.shadowColor = 'rgba(2,5,20,0.7)';
    ctx.shadowBlur = 9 * SN.getDPR();
    ctx.shadowOffsetY = 4 * SN.getDPR();
    ctx.shadowOffsetX = 1 * SN.getDPR();
    ctx.fillStyle = '#FFFFFF';
    ctx.fillText(ch, x, y);
    ctx.restore();
    // the face of the card, nudged down-right so a sliver of lip shows up-left
    ctx.globalCompositeOperation = 'source-atop';
    ctx.fillStyle = P.cream;
    ctx.fillText(ch, x + 0.7, y + 1.3);
    // tone: cooler toward the foot, as if lit from above by the moon
    const g = ctx.createLinearGradient(0, M, 0, M + asc + desc);
    g.addColorStop(0, 'rgba(255,255,255,0.18)');
    g.addColorStop(0.55, 'rgba(180,200,235,0)');
    g.addColorStop(1, 'rgba(120,150,205,0.42)');
    ctx.fillStyle = g;
    ctx.fillRect(0, 0, w + M * 2, asc + desc + M * 2);
    const pat = ctx.createPattern(SN.grainTile(false), 'repeat');
    if (pat.setTransform) pat.setTransform(new DOMMatrix().translate(r.range(0, 300), r.range(0, 300)));
    ctx.fillStyle = pat;
    ctx.globalAlpha = 0.62;
    ctx.fillRect(0, 0, w + M * 2, asc + desc + M * 2);
    ctx.globalAlpha = 1;
    ctx.globalCompositeOperation = 'source-over';
    Object.assign(sc.canvas, { m: M, w0: w, asc, desc, adv: m.width });
    return sc.canvas;
  }

  /** Snowflakes are confetti: scraps of white paper, no two the same. */
  function buildFlakes() {
    const r = rng(303);
    const out = [];
    for (let i = 0; i < 8; i++) {
      const R = 8;
      const sc = sheetCanvas(R * 2 + 4, R * 2 + 4);
      const ctx = sc.ctx;
      ctx.translate(R + 2, R + 2);
      const n = r.int(4, 6);
      const pts = [];
      for (let k = 0; k < n; k++) {
        const a = (k / n) * 6.283 + r.jit(0.3);
        const rad = R * r.range(0.55, 1);
        pts.push([Math.cos(a) * rad, Math.sin(a) * rad * r.range(0.6, 1)]);
      }
      cutSheet(ctx, facetPath(pts), { fill: '#F5F9FF', grain: 0.5, softGrain: true, rim: { light: null, dark: 'rgba(120,150,200,0.55)', w: 2.4 } });
      sc.canvas.r = R + 2;
      out.push(sc.canvas);
    }
    // three out-of-focus ones for flakes close to the glass
    const soft = out.slice(0, 3).map((c) => { const b = SN.blurred(c, 1.6); b.r = c.r; return b; });
    return { sharp: out, soft };
  }

  /** A present: a little box with a ribbon. A lump of coal: a dark facetted nugget. */
  function buildParcels() {
    const r = rng(2512);
    const wraps = [['#B5323B', '#F2E3B6'], ['#1E6A55', '#E3BA6A'], ['#6B3F6E', '#F2E3B6'], ['#2C4C86', '#E3BA6A'], ['#C99A3F', '#7C1F2B']];
    const presents = wraps.map(([paper, ribbon], i) => {
      const w = 13 + (i % 3) * 2, h = 10 + ((i * 2) % 4);
      const sc = sheetCanvas(w + 10, h + 12);
      const ctx = sc.ctx;
      ctx.translate(5, 7);
      cutSheet(ctx, facetPath(cutRect(0, 0, w, h, r, { amp: 0.25, seg: 9, corner: 0.5 })), { fill: paper, shadow: { blur: 3, y: 1.5, color: 'rgba(0,2,10,0.6)' }, grain: 0.9, rim: { w: 1 } });
      ctx.fillStyle = ribbon;
      ctx.fillRect(w * 0.42, 0, w * 0.16, h);
      ctx.fillRect(0, h * 0.4, w, h * 0.18);
      ctx.beginPath(); ctx.ellipse(w * 0.42, -1.6, 2.6, 1.7, -0.5, 0, 7); ctx.ellipse(w * 0.6, -1.6, 2.6, 1.7, 0.5, 0, 7); ctx.fill();
      sc.canvas.w0 = w; sc.canvas.h0 = h;
      return sc.canvas;
    });
    const coal = [0, 1, 2].map((i) => {
      const R = 5 + i;
      const sc = sheetCanvas(R * 2 + 8, R * 2 + 8);
      const ctx = sc.ctx;
      ctx.translate(R + 4, R + 4);
      const pts = cutDisc(0, 0, R, r, { facets: 7, wobble: 0.2 });
      cutSheet(ctx, facetPath(pts), { fill: '#090C16', shadow: { blur: 3, y: 1.5, color: 'rgba(0,2,10,0.6)' }, grain: 1, rim: { light: 'rgba(150,170,210,0.4)', dark: null, w: 1.2 } });
      ctx.fillStyle = 'rgba(130,150,200,0.22)';
      ctx.beginPath(); ctx.moveTo(pts[0][0], pts[0][1]); ctx.lineTo(pts[2][0] * 0.3, pts[2][1] * 0.3); ctx.lineTo(pts[5][0], pts[5][1]); ctx.closePath(); ctx.fill();
      sc.canvas.r = R;
      return sc.canvas;
    });
    return { presents, coal };
  }

  /** The bell: gold foil paper, with its clapper. Pivot is the top centre. */
  function buildBell() {
    const sc = sheetCanvas(40, 40);
    const ctx = sc.ctx;
    const r = rng(1224);
    ctx.translate(20, 6);
    const p = new Path2D();
    p.moveTo(-3, 0); p.quadraticCurveTo(-8, 3, -8.5, 13); p.quadraticCurveTo(-9, 19, -12.5, 22); p.lineTo(12.5, 22); p.quadraticCurveTo(9, 19, 8.5, 13); p.quadraticCurveTo(8, 3, 3, 0); p.closePath();
    cutSheet(ctx, p, { fill: '#D9B15E', shadow: { blur: 3, y: 1, color: 'rgba(0,2,10,0.7)' }, grain: 0.8, rim: { light: 'rgba(255,244,200,0.8)', dark: 'rgba(90,60,10,0.5)', w: 1.4 },
      wash: SN.washGradient(-12, 0, 12, 0, [[0, 'rgba(255,240,190,0.5)'], [0.4, 'rgba(255,240,190,0)'], [1, 'rgba(80,50,10,0.4)']]) });
    ctx.fillStyle = '#B88E3E';
    ctx.beginPath(); ctx.arc(0, 25, 2.6, 0, 7); ctx.fill();
    sc.canvas.px = 20; sc.canvas.py = 6;
    return sc.canvas;
  }

  /** Light sprites: every glow in the scene is one of these, stamped. */
  function buildLights() {
    const G = SN.glowSprite;
    return {
      // bulb cores and halos, by hue
      core: {
        gold: G(5, [[0, 'rgba(255,250,232,1)'], [0.45, 'rgba(255,224,150,1)'], [0.8, 'rgba(255,186,84,0.75)'], [1, 'rgba(255,170,60,0)']]),
        ember: G(5, [[0, 'rgba(255,226,180,1)'], [0.45, 'rgba(255,150,72,1)'], [0.8, 'rgba(226,92,34,0.75)'], [1, 'rgba(210,70,20,0)']]),
        red: G(5, [[0, 'rgba(255,214,190,1)'], [0.4, 'rgba(244,92,62,1)'], [0.8, 'rgba(200,44,30,0.75)'], [1, 'rgba(190,30,20,0)']]),
        dead: G(4, [[0, 'rgba(52,62,92,1)'], [0.7, 'rgba(30,38,64,1)'], [1, 'rgba(20,26,48,0)']]),
      },
      halo: {
        gold: G(32, [[0, 'rgba(255,196,96,0.62)'], [0.25, 'rgba(255,170,70,0.26)'], [0.6, 'rgba(255,150,50,0.07)'], [1, 'rgba(255,140,40,0)']]),
        ember: G(32, [[0, 'rgba(244,116,48,0.6)'], [0.25, 'rgba(226,90,36,0.24)'], [0.6, 'rgba(200,70,24,0.06)'], [1, 'rgba(200,60,20,0)']]),
        red: G(32, [[0, 'rgba(240,70,48,0.64)'], [0.25, 'rgba(214,50,36,0.26)'], [0.6, 'rgba(190,36,24,0.07)'], [1, 'rgba(180,30,20,0)']]),
      },
      // the breath of light around a lit window, and the pool it throws on the snow
      bloom: {
        gold: G(64, [[0, 'rgba(255,190,96,0.5)'], [0.3, 'rgba(255,160,70,0.2)'], [0.65, 'rgba(255,140,50,0.055)'], [1, 'rgba(255,130,40,0)']]),
        ember: G(64, [[0, 'rgba(236,110,48,0.44)'], [0.3, 'rgba(214,84,34,0.17)'], [0.65, 'rgba(190,64,24,0.045)'], [1, 'rgba(180,54,20,0)']]),
      },
      pool: {
        gold: G(96, [[0, 'rgba(255,186,98,0.66)'], [0.4, 'rgba(255,160,76,0.24)'], [1, 'rgba(255,140,60,0)']]),
        ember: G(96, [[0, 'rgba(232,108,52,0.36)'], [0.4, 'rgba(206,84,38,0.13)'], [1, 'rgba(190,64,28,0)']]),
      },
      far: {
        gold: G(8, [[0, 'rgba(255,240,196,1)'], [0.14, 'rgba(255,208,120,1)'], [0.26, 'rgba(255,170,66,0.5)'], [0.6, 'rgba(255,150,50,0.1)'], [1, 'rgba(255,140,40,0)']]),
        ember: G(8, [[0, 'rgba(255,206,160,1)'], [0.14, 'rgba(240,124,56,1)'], [0.26, 'rgba(220,90,36,0.5)'], [0.6, 'rgba(200,70,24,0.1)'], [1, 'rgba(200,60,20,0)']]),
        red: G(8, [[0, 'rgba(255,196,176,1)'], [0.14, 'rgba(234,76,54,1)'], [0.26, 'rgba(204,46,32,0.5)'], [0.6, 'rgba(190,34,22,0.1)'], [1, 'rgba(190,30,20,0)']]),
      },
      moonHalo: G(300, [[0, 'rgba(226,240,250,0.5)'], [0.3, 'rgba(206,230,246,0.3)'], [0.62, 'rgba(190,220,244,0.1)'], [1, 'rgba(180,214,240,0)']]),
      spark: G(3, [[0, 'rgba(255,250,220,1)'], [0.5, 'rgba(255,200,110,0.9)'], [1, 'rgba(255,150,60,0)']]),
      pulse: G(20, [[0, 'rgba(108,255,117,0.9)'], [0.3, 'rgba(108,255,117,0.3)'], [1, 'rgba(108,255,117,0)']]),
    };
  }

  Object.assign(SN, {
    configureScene, stageSheet, buildSky, buildPeaks, buildFar, buildRow, buildFore, buildFrame,
    buildMoon, buildStar, buildCloud, buildLetter, buildFlakes, buildParcels, buildBell, buildLights,
    paintPine, starPath,
  });
