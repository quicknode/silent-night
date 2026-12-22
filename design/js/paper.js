/* ==========================================================================
   Silent Night: paper toolkit
   --------------------------------------------------------------------------
   Everything that makes a Canvas 2D shape read as a piece of hand-cut paper:
   seeded randomness, paper grain, scissor-wobble outlines, bevelled sheets
   with contact shadows, soft light sprites and blur.

   Nothing in here knows about houses or wallets. Lift it as is.
   ========================================================================== */
(function (root) {
  'use strict';
  const SN = (root.SN = root.SN || {});

  /* ---------------------------------------------------------------------- */
  /* Seeded randomness. Every sheet is cut from a seed, so the village is    */
  /* identical on every load and a wallet always gets the same house.        */
  /* ---------------------------------------------------------------------- */
  function rng(seed) {
    let a = (seed >>> 0) || 1;
    const r = function () {
      a = (a + 0x6d2b79f5) | 0;
      let t = Math.imul(a ^ (a >>> 15), 1 | a);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
    r.range = (lo, hi) => lo + (hi - lo) * r();
    r.int = (lo, hi) => Math.floor(r.range(lo, hi + 1));
    r.pick = (arr) => arr[Math.floor(r() * arr.length)];
    r.sign = () => (r() < 0.5 ? -1 : 1);
    r.chance = (p) => r() < p;
    r.jit = (amount) => (r() - 0.5) * 2 * amount;
    r.gauss = () => (r() + r() + r() + r() - 2) / 2; // roughly -1..1, bell shaped
    return r;
  }

  /** Stable 32 bit hash of a string (FNV-1a). Use it to seed a wallet's house. */
  function hash(str) {
    let h = 0x811c9dc5;
    for (let i = 0; i < str.length; i++) {
      h ^= str.charCodeAt(i);
      h = Math.imul(h, 0x01000193);
    }
    return h >>> 0;
  }

  /* ---------------------------------------------------------------------- */
  /* Canvas helpers                                                          */
  /* ---------------------------------------------------------------------- */
  let DPR = 1;
  function setDPR(v) { DPR = v; }
  function getDPR() { return DPR; }

  /** Offscreen canvas in design pixels. The context is pre-scaled by DPR. */
  function sheetCanvas(w, h) {
    const c = document.createElement('canvas');
    c.width = Math.max(1, Math.ceil(w * DPR));
    c.height = Math.max(1, Math.ceil(h * DPR));
    c.lw = w; // logical size, used by drawSheet()
    c.lh = h;
    const ctx = c.getContext('2d');
    ctx.scale(DPR, DPR);
    return { canvas: c, ctx };
  }

  /** Draw an offscreen sheet at logical coordinates. */
  function drawSheet(ctx, c, x, y, w, h) {
    ctx.drawImage(c, x, y, w || c.lw, h || c.lh);
  }

  const lerp = (a, b, t) => a + (b - a) * t;
  const clamp = (v, lo, hi) => (v < lo ? lo : v > hi ? hi : v);
  const smooth = (t) => t * t * (3 - 2 * t);

  /* ---------------------------------------------------------------------- */
  /* Colour helpers                                                          */
  /* ---------------------------------------------------------------------- */
  function hexToRgb(hex) {
    const h = hex.replace('#', '');
    const n = parseInt(h.length === 3 ? h.split('').map((c) => c + c).join('') : h, 16);
    return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
  }
  function rgba(hex, a) {
    const [r, g, b] = hexToRgb(hex);
    return `rgba(${r},${g},${b},${a})`;
  }
  /** Mix two hex colours. t = 0 gives a, t = 1 gives b. */
  function mix(a, b, t) {
    const A = hexToRgb(a), B = hexToRgb(b);
    const c = A.map((v, i) => Math.round(lerp(v, B[i], t)));
    return '#' + c.map((v) => v.toString(16).padStart(2, '0')).join('');
  }

  /* ---------------------------------------------------------------------- */
  /* Paper grain                                                             */
  /* A single 512px tile holding three scales of irregularity:               */
  /*   1. tooth    per-pixel speckle (the paper surface)                     */
  /*   2. mottle   soft cloudy blotches (uneven pulp and uneven light)       */
  /*   3. fibres   short pale and dark hairs                                 */
  /* It is stored as translucent black and white, so one tile works on any   */
  /* sheet colour. It is laid over a sheet inside a clip, never blended over */
  /* the whole frame.                                                        */
  /* ---------------------------------------------------------------------- */
  function buildGrainTile(size, seed, opt) {
    const o = Object.assign({ tooth: 0.11, mottle: 0.09, fibres: 260, fibreAlpha: 0.1 }, opt);
    const r = rng(seed);
    const c = document.createElement('canvas');
    c.width = c.height = size;
    const ctx = c.getContext('2d');

    // 2. mottle first (it sits under the tooth). Low-res noise, scaled up smooth,
    // drawn 3x3 so the tile wraps without a seam.
    const m = document.createElement('canvas');
    const ms = 20;
    m.width = m.height = ms;
    const mctx = m.getContext('2d');
    const mid = mctx.createImageData(ms, ms);
    for (let i = 0; i < ms * ms; i++) {
      const v = r() - 0.5;
      mid.data[i * 4] = mid.data[i * 4 + 1] = mid.data[i * 4 + 2] = v > 0 ? 255 : 0;
      mid.data[i * 4 + 3] = Math.abs(v) * 2 * o.mottle * 255;
    }
    mctx.putImageData(mid, 0, 0);
    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = 'high';
    for (let ix = -1; ix <= 1; ix++)
      for (let iy = -1; iy <= 1; iy++) ctx.drawImage(m, ix * size, iy * size, size, size);

    // 1. tooth
    const t = document.createElement('canvas');
    t.width = t.height = size;
    const tctx = t.getContext('2d');
    const id = tctx.createImageData(size, size);
    for (let i = 0; i < size * size; i++) {
      const v = r() - 0.5;
      id.data[i * 4] = id.data[i * 4 + 1] = id.data[i * 4 + 2] = v > 0 ? 255 : 0;
      id.data[i * 4 + 3] = Math.pow(Math.abs(v) * 2, 1.6) * o.tooth * 255;
    }
    tctx.putImageData(id, 0, 0);
    ctx.drawImage(t, 0, 0);

    // 3. fibres
    ctx.lineCap = 'round';
    for (let i = 0; i < o.fibres; i++) {
      const x = r() * size, y = r() * size;
      const len = r.range(5, 26), ang = r() * Math.PI * 2;
      const bend = r.jit(7);
      const light = r() < 0.6;
      ctx.strokeStyle = light
        ? `rgba(255,255,255,${r.range(0.3, 1) * o.fibreAlpha})`
        : `rgba(0,0,0,${r.range(0.3, 1) * o.fibreAlpha})`;
      ctx.lineWidth = r.range(0.4, 0.9);
      for (let ox = -size; ox <= size; ox += size)
        for (let oy = -size; oy <= size; oy += size) {
          if (x + ox < -30 || x + ox > size + 30 || y + oy < -30 || y + oy > size + 30) continue;
          ctx.beginPath();
          ctx.moveTo(x + ox, y + oy);
          ctx.quadraticCurveTo(
            x + ox + Math.cos(ang) * len * 0.5 + Math.cos(ang + 1.57) * bend,
            y + oy + Math.sin(ang) * len * 0.5 + Math.sin(ang + 1.57) * bend,
            x + ox + Math.cos(ang) * len,
            y + oy + Math.sin(ang) * len
          );
          ctx.stroke();
        }
    }
    return c;
  }

  let GRAIN = null; // CanvasPattern source tiles
  let GRAIN_SOFT = null;
  let GRAIN_FRAME = null;
  function initGrain() {
    GRAIN = buildGrainTile(512, 7001, {});                                                             // card stock
    GRAIN_SOFT = buildGrainTile(512, 7002, { tooth: 0.06, mottle: 0.13, fibres: 120, fibreAlpha: 0.07 });  // vellum, snow
    GRAIN_FRAME = buildGrainTile(512, 7003, { tooth: 0.1, mottle: 0.025, fibres: 420, fibreAlpha: 0.09 }); // mat board
  }
  /** grainTile() card stock, grainTile(true) vellum, grainTile('frame') mat board */
  function grainTile(kind) { return kind === 'frame' ? GRAIN_FRAME : kind ? GRAIN_SOFT : GRAIN; }

  /* ---------------------------------------------------------------------- */
  /* Hand-cut outlines                                                       */
  /* A polygon drawn with perfectly straight edges is clip art. Scissors and */
  /* scalpels wander: each long edge bows a little, picks up small facets,   */
  /* and the corners never land exactly where they were marked.              */
  /* ---------------------------------------------------------------------- */

  /**
   * Turn a clean polygon into a hand-cut one.
   * @param pts    [[x,y], ...]
   * @param r      seeded rng
   * @param o.amp     facet wander in px (0.5 small parts, 1.2 big sheets)
   * @param o.seg     distance between facets in px
   * @param o.bow     how far a whole edge may bow, in px
   * @param o.corner  how far a marked corner may drift, in px
   * @param o.closed  default true
   */
  function handCut(pts, r, o) {
    o = Object.assign({ amp: 0.8, seg: 15, bow: 1.2, corner: 0.8, closed: true }, o);
    const src = pts.map((p) => [p[0] + r.jit(o.corner), p[1] + r.jit(o.corner)]);
    const out = [];
    const n = src.length;
    const last = o.closed ? n : n - 1;
    for (let i = 0; i < last; i++) {
      const a = src[i], b = src[(i + 1) % n];
      const dx = b[0] - a[0], dy = b[1] - a[1];
      const len = Math.hypot(dx, dy) || 1;
      const nx = -dy / len, ny = dx / len;
      const steps = Math.max(1, Math.round(len / o.seg));
      const bow = r.jit(o.bow) * Math.min(1, len / 60);
      out.push(a);
      for (let s = 1; s < steps; s++) {
        const t = (s + r.jit(0.22)) / steps;
        const off = Math.sin(Math.PI * t) * bow + r.jit(o.amp);
        out.push([a[0] + dx * t + nx * off, a[1] + dy * t + ny * off]);
      }
    }
    if (!o.closed) out.push(src[n - 1]);
    return out;
  }

  /** Straight facets: the look of a blade. Use for buildings and frames. */
  function facetPath(pts, closed) {
    const p = new Path2D();
    p.moveTo(pts[0][0], pts[0][1]);
    for (let i = 1; i < pts.length; i++) p.lineTo(pts[i][0], pts[i][1]);
    if (closed !== false) p.closePath();
    return p;
  }

  /** Rounded through-the-midpoints curve: the look of scissors turning.
      Use for hills, clouds, snow caps, smoke. */
  function curvePath(pts, closed) {
    const p = new Path2D();
    const n = pts.length;
    if (closed !== false) {
      const m0 = [(pts[n - 1][0] + pts[0][0]) / 2, (pts[n - 1][1] + pts[0][1]) / 2];
      p.moveTo(m0[0], m0[1]);
      for (let i = 0; i < n; i++) {
        const a = pts[i], b = pts[(i + 1) % n];
        p.quadraticCurveTo(a[0], a[1], (a[0] + b[0]) / 2, (a[1] + b[1]) / 2);
      }
      p.closePath();
    } else {
      p.moveTo(pts[0][0], pts[0][1]);
      for (let i = 1; i < n - 1; i++) {
        const a = pts[i], b = pts[i + 1];
        p.quadraticCurveTo(a[0], a[1], (a[0] + b[0]) / 2, (a[1] + b[1]) / 2);
      }
      p.lineTo(pts[n - 1][0], pts[n - 1][1]);
    }
    return p;
  }

  /** Hand-cut rectangle, optionally leaning by a fraction of a degree. */
  function cutRect(x, y, w, h, r, o) {
    return handCut([[x, y], [x + w, y], [x + w, y + h], [x, y + h]], r, o);
  }

  /** Hand-cut disc: a many-sided polygon, never a perfect arc. */
  function cutDisc(cx, cy, rad, r, o) {
    o = Object.assign({ facets: Math.max(10, Math.round(rad * 0.9)), wobble: 0.025 }, o);
    const pts = [];
    const ph = r() * 6.28;
    for (let i = 0; i < o.facets; i++) {
      const a = ph + (i / o.facets) * Math.PI * 2 + r.jit(0.25 / o.facets);
      const rr = rad * (1 + r.jit(o.wobble));
      pts.push([cx + Math.cos(a) * rr, cy + Math.sin(a) * rr]);
    }
    return pts;
  }

  /** Points of a ridge line y = fn(x), sampled unevenly like a freehand cut. */
  function ridge(x0, x1, fn, r, o) {
    o = Object.assign({ step: 22, amp: 1.1 }, o);
    const pts = [];
    for (let x = x0; x <= x1 + 0.01; x += o.step * r.range(0.7, 1.3)) {
      pts.push([x, fn(x) + r.jit(o.amp)]);
    }
    pts.push([x1, fn(x1)]);
    return pts;
  }

  function translatePts(pts, dx, dy) { return pts.map((p) => [p[0] + dx, p[1] + dy]); }
  function rotatePts(pts, ang, cx, cy) {
    const c = Math.cos(ang), s = Math.sin(ang);
    return pts.map((p) => {
      const x = p[0] - cx, y = p[1] - cy;
      return [cx + x * c - y * s, cy + x * s + y * c];
    });
  }
  function bounds(pts) {
    let x0 = 1e9, y0 = 1e9, x1 = -1e9, y1 = -1e9;
    for (const p of pts) {
      if (p[0] < x0) x0 = p[0];
      if (p[0] > x1) x1 = p[0];
      if (p[1] < y0) y0 = p[1];
      if (p[1] > y1) y1 = p[1];
    }
    return { x: x0, y: y0, w: x1 - x0, h: y1 - y0 };
  }

  /* ---------------------------------------------------------------------- */
  /* cutSheet: one piece of paper                                            */
  /*                                                                         */
  /*   1. contact shadow   the piece floats a few mm above what is behind it */
  /*   2. flat stock       the paper colour                                  */
  /*   3. wash             optional light falling across it (callback)       */
  /*   4. grain            tooth, mottle, fibres, clipped to the piece       */
  /*   5. bevel            a lit lip on the edges facing the light and a     */
  /*                       shaded lip on the edges facing away               */
  /*                                                                         */
  /* Steps 3 to 5 run inside a clip, so pieces can be stacked in any order   */
  /* on one canvas with no temporary canvases.                               */
  /* ---------------------------------------------------------------------- */
  const BIG = 6000;
  function cutSheet(ctx, path, o) {
    o = o || {};
    const fill = o.fill || '#888';

    // 1 + 2
    ctx.save();
    if (o.shadow) {
      ctx.shadowColor = o.shadow.color || 'rgba(3,6,18,0.55)';
      ctx.shadowBlur = (o.shadow.blur == null ? 6 : o.shadow.blur) * DPR;
      ctx.shadowOffsetX = (o.shadow.x || 0) * DPR;
      ctx.shadowOffsetY = (o.shadow.y == null ? 2 : o.shadow.y) * DPR;
    }
    ctx.fillStyle = fill;
    ctx.fill(path);
    ctx.restore();

    ctx.save();
    ctx.clip(path);

    // 3
    if (o.wash) o.wash(ctx);

    // 4
    const g = o.grain == null ? 1 : o.grain;
    if (g > 0 && GRAIN) {
      const tile = o.softGrain ? GRAIN_SOFT : GRAIN;
      const pat = ctx.createPattern(tile, 'repeat');
      const s = (o.grainScale || 1) / DPR;
      if (pat.setTransform) {
        pat.setTransform(
          new DOMMatrix()
            .translate(o.grainX || 0, o.grainY || 0)
            .rotate(o.grainRot || 0)
            .scale(s, s)
        );
      }
      ctx.globalAlpha = Math.min(1, g);
      ctx.fillStyle = pat;
      ctx.fillRect(-BIG, -BIG, BIG * 2, BIG * 2);
      if (g > 1) { ctx.globalAlpha = g - 1; ctx.fillRect(-BIG, -BIG, BIG * 2, BIG * 2); }
      ctx.globalAlpha = 1;
    }

    // 5
    const rim = o.rim === undefined ? {} : o.rim;
    if (rim) {
      const w = rim.w || 1.5;
      const lx = rim.x == null ? 0.6 : rim.x; // direction the light lip is pushed
      const ly = rim.y == null ? 1.3 : rim.y;
      ctx.lineJoin = 'round';
      ctx.lineWidth = w;
      if (rim.dark !== null) {
        ctx.save();
        ctx.translate(-lx, -ly);
        ctx.strokeStyle = rim.dark || 'rgba(2,5,16,0.38)';
        ctx.stroke(path);
        ctx.restore();
      }
      if (rim.light !== null) {
        ctx.save();
        ctx.translate(lx, ly);
        ctx.strokeStyle = rim.light || 'rgba(214,232,255,0.30)';
        ctx.stroke(path);
        ctx.restore();
      }
    }
    ctx.restore();
  }

  /** Vertical or angled tone wash helper for cutSheet({wash}). */
  function washGradient(x0, y0, x1, y1, stops) {
    return function (ctx) {
      const g = ctx.createLinearGradient(x0, y0, x1, y1);
      for (const s of stops) g.addColorStop(s[0], s[1]);
      ctx.fillStyle = g;
      ctx.fillRect(-BIG, -BIG, BIG * 2, BIG * 2);
    };
  }

  /* ---------------------------------------------------------------------- */
  /* Light sprites                                                           */
  /* Glows are baked once into small canvases and stamped with               */
  /* globalCompositeOperation = 'lighter' or 'screen'. Never build a         */
  /* gradient per bulb per frame.                                            */
  /* ---------------------------------------------------------------------- */
  function glowSprite(radius, stops) {
    const { canvas, ctx } = sheetCanvas(radius * 2, radius * 2);
    const g = ctx.createRadialGradient(radius, radius, 0, radius, radius, radius);
    for (const s of stops) g.addColorStop(s[0], s[1]);
    ctx.fillStyle = g;
    ctx.fillRect(0, 0, radius * 2, radius * 2);
    canvas.r = radius;
    return canvas;
  }
  /** Stamp a glow sprite centred on x,y. scale stretches it, sy squashes it. */
  function stamp(ctx, sprite, x, y, scale, alpha, sy) {
    const r = sprite.r * (scale || 1);
    const ry = r * (sy == null ? 1 : sy);
    if (alpha != null) ctx.globalAlpha = alpha;
    ctx.drawImage(sprite, x - r, y - ry, r * 2, ry * 2);
  }

  /* ---------------------------------------------------------------------- */
  /* Blur. Used once, at build time, to pull the nearest and farthest sheets */
  /* slightly out of focus (a camera looking into a real box). Never per     */
  /* frame.                                                                  */
  /* ---------------------------------------------------------------------- */
  const HAS_FILTER = (function () {
    try {
      const c = document.createElement('canvas').getContext('2d');
      return typeof c.filter === 'string';
    } catch (e) { return false; }
  })();

  function blurred(src, px) {
    const w = src.lw || src.width / DPR, h = src.lh || src.height / DPR;
    const { canvas, ctx } = sheetCanvas(w, h);
    if (px <= 0) { ctx.drawImage(src, 0, 0, w, h); return canvas; }
    if (HAS_FILTER) {
      ctx.filter = `blur(${px * DPR}px)`;
      ctx.drawImage(src, 0, 0, w, h);
      ctx.filter = 'none';
    } else {
      // Fallback for engines without ctx.filter: bounce through a small canvas.
      const k = Math.max(2, Math.round(px * 1.6));
      const small = document.createElement('canvas');
      small.width = Math.max(1, Math.round(src.width / k));
      small.height = Math.max(1, Math.round(src.height / k));
      const sctx = small.getContext('2d');
      sctx.imageSmoothingQuality = 'high';
      sctx.drawImage(src, 0, 0, small.width, small.height);
      ctx.imageSmoothingQuality = 'high';
      ctx.drawImage(small, 0, 0, w, h);
    }
    return canvas;
  }

  Object.assign(SN, {
    rng, hash, setDPR, getDPR, sheetCanvas, drawSheet, lerp, clamp, smooth,
    hexToRgb, rgba, mix,
    buildGrainTile, initGrain, grainTile,
    handCut, facetPath, curvePath, cutRect, cutDisc, ridge, translatePts, rotatePts, bounds,
    cutSheet, washGradient, glowSprite, stamp, blurred, HAS_FILTER,
  });
})(window);
