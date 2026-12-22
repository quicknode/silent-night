/* ==========================================================================
   Silent Night: tokens and stage layout
   --------------------------------------------------------------------------
   The palette and the desktop stage geometry are the design (lifted from
   design/js/world.js). The placeholder wallets of the style frame are gone:
   the village is seated from live relay data in model.js.

   The stage is laid out in stage units and anchored to the BOTTOM of the
   viewport. Three numbers describe it:
     W    stage width (1920 on a desktop, 1080 on a phone held upright)
     CH   core height: the part the scene is composed in (y = 0 .. CH)
     H    full height. H - CH is extra sky above the core.
   ========================================================================== */
import { SN } from './sn.js';
import './paper.js';

  const { rng } = SN;
  /* ---------------------------------------------------------------------- */
  /* Palette                                                                 */
  /* Cool paper, warm light. Warm colour is reserved for wallets.            */
  /* ---------------------------------------------------------------------- */
  const P = {
    // the box
    ink: '#060918',        // shadowbox mat, the deepest tone on screen
    inkCard: '#0B1026',    // HUD card stock
    inkLift: '#141B3A',    // HUD card stock, raised parts
    bevel: '#E9DDC2',      // cream core of the mat board, seen on the cut

    // the lamp and the sky sheets, back to front
    lamp: '#E9F6F4',       // backlight at its hottest
    lampMid: '#B4DAE8',
    lampEdge: '#79B2D6',
    sky1: '#4478B8',
    sky2: '#2A5194',
    sky3: '#18346F',
    sky4: '#0C1B47',

    // snow hills, back to front
    peak: '#86ACD8',
    hillFarA: '#5580BD',
    hillFarB: '#3C61A0',
    hillBack: '#2A4884',
    hillMid: '#1E366B',
    hillFront: '#162855',
    bank: '#0D1A3C',

    // snow, moon, silver
    snow: '#EEF4FC',
    snowShade: '#B4CAE8',
    moon: '#FCF5E1',
    silver: '#DCE6F5',

    // wallet light: the only warm things in the scene
    gold: '#FFD480',       // calm
    goldHot: '#FFF1C9',    // bulb core
    amber: '#FFAA42',      // uneasy edge, window edge
    ember: '#EC6A2C',      // danger, brown-out
    red: '#D63A2C',        // critical
    cold: '#080E22',       // a window with nobody home

    // small accents
    cranberry: '#B5323B',
    spruce: '#1E5A4B',
    pine: '#102B3C',
    foil: '#E3BA6A',       // HUD gold foil
    cream: '#F3EAD3',
    mist: '#93A8CC',       // HUD secondary text
    up: '#8ED6A6',         // profit
    down: '#F0846C',       // loss
    qn: '#6CFF75',         // Quicknode green: the data heartbeat only
  };

  /* Coloured stock for houses. Dark and muted: at night you only see the hue
     where a window or a bulb lights it. `lit` is the same paper in warm light. */
  const WALLS = [
    { name: 'indigo',   base: '#1D2A55', lit: '#5A5F9A' },
    { name: 'slate',    base: '#20364F', lit: '#5D7C8E' },
    { name: 'plum',     base: '#30264A', lit: '#8A5F86' },
    { name: 'oxblood',  base: '#44222F', lit: '#B5524A' },
    { name: 'ochre',    base: '#43342A', lit: '#C28E4E' },
    { name: 'teal',     base: '#163B47', lit: '#4F8E8A' },
    { name: 'graphite', base: '#22273A', lit: '#77779A' },
    { name: 'moss',     base: '#22382F', lit: '#7C9B5E' },
  ];
  const ROOFS = ['#121A38', '#1A1631', '#27171F', '#0F242D', '#191C2A'];
  const DOORS = ['#8E2B33', '#1F5A4B', '#B98A3E', '#2C4C86', '#D9C9A6'];

  /* ---------------------------------------------------------------------- */
  /* Stage                                                                   */
  /* ---------------------------------------------------------------------- */
  const STAGE = {
    W: 1920, H: 1080, CH: 1080,
    PAD: 48,                                   // overscan per side for parallax
    FRAME: { l: 30, t: 30, r: 30, b: 84 },     // mat board; the bottom is the stage apron
    LAMP: { x: 985, y: 520 },                  // centre of the backlight
    MOON: { x: 1010, y: 262, r: 88 },
    TOWER: { x: 668 },                         // bell tower on the far hill
    SKYA: 1, STARS: 230, FORE: 1,
    kind: 'desktop', scale: 1, flakes: 520, stakes: 5, camRange: 26,
  };

  /* Parallax: fraction of camera travel each layer moves (0 = pinned to the back
     of the box, 1 = pinned to the camera). */
  const DEPTH = {
    sky: 0.03, moon: 0.06, peaks: 0.09, farA: 0.14, farB: 0.2,
    back: 0.36, mid: 0.54, front: 0.76, fore: 1.0, frame: 0,
  };

  /* Ridge lines: the top edge of each snow hill, y as a function of x. The
     functions are replaced when the layout changes; the object stays. */
  const bump = (x, c, w) => Math.exp(-Math.pow((x - c) / w, 2));
  const RIDGE = {};
  /* Village rows, front to back. Biggest positions stand in front. */
  const ROWS = [];

  function desktopLayout() {
    Object.assign(STAGE, {
      W: 1920, CH: 1080, FRAME: { l: 30, t: 30, r: 30, b: 84 },
      LAMP: { x: 985, y: 520 }, MOON: { x: 1010, y: 262, r: 88 }, TOWER: { x: 668 },
      SKYA: 1, FORE: 1, kind: 'desktop', camRange: 26,
    });
    Object.assign(RIDGE, {
      farA: (x) => 498 + 20 * Math.sin(x / 310 + 1.2) + 9 * Math.sin(x / 97) - 14 * bump(x, 1380, 260),
      farB: (x) => 566 + 22 * Math.sin(x / 260 + 4.0) + 8 * Math.sin(x / 83 + 1) - 46 * bump(x, STAGE.TOWER.x, 170),
      back: (x) => 676 + 16 * Math.sin(x / 330 + 2.1) + 6 * Math.sin(x / 120) - 20 * bump(x, 900, 520),
      mid: (x) => 788 + 13 * Math.sin(x / 290 + 0.4) + 5 * Math.sin(x / 110 + 2),
      front: (x) => 904 + 11 * Math.sin(x / 350 + 3.3) + 5 * Math.sin(x / 140 + 1),
      bank: (x) => 972 + 9 * Math.sin(x / 240 + 1) + 4 * Math.sin(x / 70) - 26 * bump(x, 40, 220) - 30 * bump(x, 1890, 240),
    });
    ROWS.length = 0;
    ROWS.push(
      { id: 'front', n: 8, scale: [1.02, 0.86], ridge: 'front', sink: 5, hill: 'hillFront', depth: DEPTH.front, offs: 0.5 },
      { id: 'mid', n: 11, scale: [0.8, 0.68], ridge: 'mid', sink: 4, hill: 'hillMid', depth: DEPTH.mid, offs: 0.5 },
      { id: 'back', n: 13, scale: [0.6, 0.52], ridge: 'back', sink: 3, hill: 'hillBack', depth: DEPTH.back, offs: 0.42 },
    );
  }

  /* Phone, portrait: recomposed, not scaled. 1080 units wide, five terraces of
     4, 5, 6, 6, 7 houses. `p` is the pitch between terraces; it stretches with
     the height of the screen before any extra goes to the sky. */
  function phoneLayout(fullH, scale, ins) {
    const sat = (ins && ins.t) || 0, sab = (ins && ins.b) || 0;
    // G2, G9: the bottom safe-area inset goes into the apron, the top one into the mat. Left and right stay 39.
    const apron = 177 + Math.round(sab / scale), mat = 39, matT = 39 + Math.round(sat / scale);
    // The collapsed bottom sheet and the ticker sit on the lowest `lift` units of the scene, so the village
    // stands that much higher and only the snow bank is behind them (G2): 72 CSS px, never under 150 units,
    // and never so much that the terraces would go under their minimum pitch.
    const liftMax = Math.floor(0.6 * fullH) - 1145;
    const lift = Math.max(150, Math.min(Math.round(72 / scale), liftMax));
    // The far hills keep their place at about 40% of the height; the rows take what is left.
    const p = Math.max(150, Math.min(214, (0.6 * fullH - 545 - lift) / 4));
    const y0 = 742;                                        // back terrace
    const bankY = y0 + 4 * p + 96;
    Object.assign(STAGE, {
      W: 1080, CH: Math.round(bankY + 26 + apron + lift), FRAME: { l: mat, t: matT, r: mat, b: apron },
      LAMP: { x: 540, y: 520 }, MOON: { x: 548, y: 300, r: 88 }, TOWER: { x: 268 },
      SKYA: 0.62, FORE: 0.7, kind: 'phone', camRange: 16,
      lift, liftAtMax: lift >= liftMax && liftMax > 150,
    });
    const names = ['front', 'r2', 'mid', 'r4', 'back'];
    const ns = [4, 5, 6, 6, 7];
    const scales = [[1.46, 1.36], [1.3, 1.2], [1.16, 1.06], [1.02, 0.94], [0.9, 0.82]];
    const hills = ['#162855', '#1A2F60', '#1E366B', '#243F78', '#2A4884'];
    const haze = [0, 0.04, 0.09, 0.14, 0.2];
    const depth = [0.76, 0.65, 0.54, 0.45, 0.36];
    Object.keys(RIDGE).forEach((k) => delete RIDGE[k]);
    Object.assign(RIDGE, {
      farA: (x) => 498 + 20 * Math.sin(x / 230 + 1.2) + 9 * Math.sin(x / 77) - 14 * bump(x, 790, 200),
      farB: (x) => 566 + 22 * Math.sin(x / 200 + 4.0) + 8 * Math.sin(x / 63 + 1) - 46 * bump(x, STAGE.TOWER.x, 150),
      bank: (x) => bankY + 9 * Math.sin(x / 200 + 1) + 4 * Math.sin(x / 60) - 30 * bump(x, 30, 170) - 34 * bump(x, 1050, 180),
    });
    ROWS.length = 0;
    names.forEach((id, i) => {
      const base = y0 + (4 - i) * p;
      RIDGE[id] = (x) => base + 13 * Math.sin(x / (210 + i * 23) + i * 1.7) + 5 * Math.sin(x / (80 + i * 9) + i);
      P['hill_' + id] = hills[i];
      ROWS.push({ id, n: ns[i], scale: scales[i], ridge: id, sink: 4 + (i === 0 ? 1 : 0), hill: 'hill_' + id, depth: depth[i], haze: haze[i], offs: i % 2 ? 0.44 : 0.5 });
    });
  }

  /**
   * Fit the stage to a viewport (CSS px). Bottom anchored, fitted by width;
   * extra height is sky. Wider than 16:9 fits by height and the mat fills the rest.
   * Anything taller than 6:5 gets the portrait composition, at most vh / 2.05 wide
   * and centred in the mat: a tablet shows the phone scene, not a strip of sky.
   * @returns STAGE, with scale (CSS px per stage unit) and offsetX (CSS px)
   */
  /* G4: a phone on its side fills the width and pays for it with sky. The scale is limited by the height
     that 776 units of picture (996 of core less 220 of sky) and the 44 CSS px apron row need. The fallback
     caps the cut at 120 units: set SKY_KEEP to 876. */
  const SKY_KEEP = 776;
  function setLayout(vw, vh, ins) {
    ins = ins || { t: 0, r: 0, b: 0, l: 0 };
    const portrait = vh / vw >= 1.2;
    const short = !portrait && vh < 560;
    STAGE.short = short;
    STAGE.cut = 0; STAGE.q = 1;
    if (portrait) {
      const cssW = Math.min(vw, Math.round(vh / 2.05));
      const scale = cssW / 1080;
      const fullH = vh / scale;
      phoneLayout(fullH, scale, ins);
      Object.assign(STAGE, { scale, H: Math.max(STAGE.CH, Math.round(fullH)), offsetX: Math.round((vw - cssW) / 2), flakes: 280, stakes: 0, STARS: 300 });
    } else if (short) {
      desktopLayout();
      const sab = ins.b || 0;
      const scale = Math.min(vw / 1920, (vh - 44 - sab) / SKY_KEEP);
      const apron = Math.max(84, Math.round((44 + sab) / scale));       // never under 44 CSS px, plus the home indicator
      const CH = 996 + apron, H = vh / scale;
      const cut = Math.max(0, Math.min(220, CH - H));
      const q = (468 - cut) / 468;                                         // the sky is squeezed, not sliced
      STAGE.FRAME.b = apron;
      Object.assign(STAGE, {
        CH, scale, H, offsetX: Math.round((vw - 1920 * scale) / 2), cut, q,
        flakes: 360, stakes: 0, STARS: Math.round(230 * (1 + (Math.max(H, CH) - 1080) / 700)),
      });
      STAGE.MOON.y = Math.round(STAGE.FRAME.t + cut + 232 * q);            // TOPY + 232 q
    } else {
      desktopLayout();
      const scale = Math.min(vw / 1920, vh / 1080);
      const H = Math.round(Math.min(vh / scale, 1080 * 2.4));
      Object.assign(STAGE, {
        scale, H, offsetX: Math.round((vw - 1920 * scale) / 2),
        flakes: Math.round(520 * Math.min(1.6, H / 1080)), stakes: vw < 1600 ? 3 : 5, STARS: Math.round(230 * (1 + (H - 1080) / 700)),
      });
    }
    STAGE.YO = STAGE.H - STAGE.CH;
    return STAGE;
  }
  desktopLayout();
  STAGE.YO = 0;

  /* Seat the village: slot ids are in size order when the village is built
     (0 = largest), so they fill the front row first and the biggest of each
     row stand toward the middle. A slot keeps its plot for the whole session. */
  function plots() {
    const out = [];
    for (const row of ROWS) {
      const span = STAGE.W - STAGE.FRAME.l - STAGE.FRAME.r;
      const pitch = span / row.n;
      const order = [];
      for (let j = 0; j < row.n; j++) order.push(j);
      order.sort((p, q) => Math.abs(p - (row.n - 1) / 2) - Math.abs(q - (row.n - 1) / 2));
      const rr = rng(900 + row.n);
      const slots = [];
      for (let j = 0; j < row.n; j++) slots.push(STAGE.FRAME.l + (j + row.offs) * pitch + rr.jit(pitch * 0.12));
      for (let j = 0; j < row.n; j++) {
        const t = row.n === 1 ? 0 : j / (row.n - 1);
        const x = slots[order[j]];
        out.push({ id: out.length, row: row.id, rowRef: row, slot: order[j], x, scale: row.scale[0] + (row.scale[1] - row.scale[0]) * t, baseY: RIDGE[row.ridge](x) + row.sink });
      }
    }
    return out;
  }

  /* Far lights: one pinhole per slot on the two far hills. Positions depend
     only on the slot index, so a reconnect puts every light back where it was. */
  function farSpots(n) {
    const fr = rng(4242);
    const W = STAGE.W;
    const clusters = [];
    for (let i = 0; i < 22; i++) clusters.push({ x: fr.range(60, W - 60), w: fr.range(60, 190) * (W / 1920 + 0.2), layer: fr() < 0.4 ? 'farA' : 'farB' });
    const backRidge = RIDGE[ROWS[ROWS.length - 1].ridge];
    const out = [];
    let guard = 0;
    while (out.length < n && guard++ < 40000) {
      const c = fr.pick(clusters);
      const loose = fr() < 0.4;
      const x = loose ? fr.range(40, W - 40) : c.x + fr.gauss() * c.w;
      const layer = loose ? (fr() < 0.5 ? 'farA' : 'farB') : c.layer;
      if (x < 40 || x > W - 40) continue;
      if (Math.abs(x - STAGE.TOWER.x) < 46 && layer === 'farB') continue; // keep the bell tower's knoll clear
      const top = RIDGE[layer](x) + 9;
      const bottom = layer === 'farA' ? RIDGE.farB(x) - 3 : backRidge(x) - 26;
      if (bottom - top < 6) continue;
      out.push({ x, y: top + Math.pow(fr(), 1.1) * (bottom - top), layer, v: fr(), phase: fr() * 6.28 });
    }
    return out;
  }

  /* ---------------------------------------------------------------------- */
  /* Risk bands (distance to liquidation, in percent)                        */
  /* ---------------------------------------------------------------------- */
  function riskOf(distPct) {
    if (distPct == null) return 'dark';
    if (distPct < 3) return 'critical';
    if (distPct < 8) return 'danger';
    if (distPct < 15) return 'uneasy';
    return 'calm';
  }

  const short = (a) => (a ? a.slice(0, 6) + '\u2026' + a.slice(-4) : '');
  /* Money and prices for display. Both take a number and return digits, separators and a unit, nothing else:
     anything that is not a finite number comes out as '$0' or ''. */
  const USD_UNITS = [[1e3, 'K', 1], [1e6, 'M', 1], [1e9, 'B', 2], [1e12, 'T', 2]];
  function fmtUsd(v, digits) {
    if (typeof v !== 'number' || !isFinite(v)) return '$0';
    const a = Math.abs(v);
    let i = a >= 1e12 ? 3 : a >= 1e9 ? 2 : a >= 1e6 ? 1 : a >= 1e3 ? 0 : -1;
    if (i < 0) {
      const whole = a.toFixed(0);
      if (whole !== '1000') return (v < 0 && whole !== '0' ? '-' : '') + '$' + whole;
      i = 0;                                                 // 999.6 is $1.0K, not $1000
    }
    const show = (k) => (a / USD_UNITS[k][0]).toFixed(digits == null ? USD_UNITS[k][2] : digits);
    if (i < 3 && Number(show(i)) >= 1000) i++;               // 999,960 is $1.0M, not $1000.0K
    return (v < 0 ? '-' : '') + '$' + show(i) + USD_UNITS[i][1];
  }
  function fmtPx(v) {
    if (typeof v !== 'number' || !isFinite(v)) return '';
    if (v >= 1000) return v.toLocaleString('en-US', { maximumFractionDigits: 0 });
    if (v >= 1) return v.toFixed(2);
    return v.toPrecision(3);
  }

  Object.assign(SN, { SKY_KEEP, P, WALLS, ROOFS, DOORS, STAGE, RIDGE, DEPTH, ROWS, riskOf, setLayout, plots, farSpots, fmtUsd, fmtPx, shortAddr: short });
