/* ==========================================================================
   Silent Night: tokens, stage layout and placeholder data
   --------------------------------------------------------------------------
   The palette and the stage geometry are the design. The wallet data below is
   a realistic stand-in so the style frame can be judged; the real app replaces
   buildWorld() with live Quicknode data and keeps everything else.
   ========================================================================== */
(function (root) {
  'use strict';
  const SN = root.SN;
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
    W: 1920,
    H: 1080,
    PAD: 48,                                   // overscan per side for parallax
    FRAME: { l: 30, t: 30, r: 30, b: 84 },     // mat board; the bottom is the stage apron
    LAMP: { x: 985, y: 520 },                  // centre of the backlight
    MOON: { x: 1010, y: 262, r: 88 },
    TOWER: { x: 668 },                         // bell tower on the far hill
  };

  /* Ridge lines: the top edge of each snow hill, y as a function of x. */
  const bump = (x, c, w) => Math.exp(-Math.pow((x - c) / w, 2));
  const RIDGE = {
    farA: (x) => 498 + 20 * Math.sin(x / 310 + 1.2) + 9 * Math.sin(x / 97) - 14 * bump(x, 1380, 260),
    farB: (x) => 566 + 22 * Math.sin(x / 260 + 4.0) + 8 * Math.sin(x / 83 + 1) - 46 * bump(x, STAGE.TOWER.x, 170),
    back: (x) => 676 + 16 * Math.sin(x / 330 + 2.1) + 6 * Math.sin(x / 120) - 20 * bump(x, 900, 520),
    mid: (x) => 788 + 13 * Math.sin(x / 290 + 0.4) + 5 * Math.sin(x / 110 + 2),
    front: (x) => 904 + 11 * Math.sin(x / 350 + 3.3) + 5 * Math.sin(x / 140 + 1),
    bank: (x) => 972 + 9 * Math.sin(x / 240 + 1) + 4 * Math.sin(x / 70) - 26 * bump(x, 40, 220) - 30 * bump(x, 1890, 240),
  };

  /* Parallax: fraction of camera travel each layer moves (0 = pinned to the back
     of the box, 1 = pinned to the camera). */
  const DEPTH = {
    sky: 0.03, moon: 0.06, peaks: 0.09, farA: 0.14, farB: 0.2,
    back: 0.36, mid: 0.54, front: 0.76, fore: 1.0, frame: 0,
  };

  /* Village rows. Biggest positions stand in front. */
  const ROWS = [
    { id: 'front', n: 8, scale: [1.02, 0.86], ridge: 'front', sink: 5, hill: 'hillFront', depth: DEPTH.front },
    { id: 'mid', n: 11, scale: [0.8, 0.68], ridge: 'mid', sink: 4, hill: 'hillMid', depth: DEPTH.mid },
    { id: 'back', n: 13, scale: [0.6, 0.52], ridge: 'back', sink: 3, hill: 'hillBack', depth: DEPTH.back },
  ];

  /* ---------------------------------------------------------------------- */
  /* Risk bands                                                              */
  /* ---------------------------------------------------------------------- */
  function riskOf(distPct) {
    if (distPct == null) return 'dark';
    if (distPct < 3) return 'critical';
    if (distPct < 8) return 'danger';
    if (distPct < 15) return 'uneasy';
    return 'calm';
  }

  /* ---------------------------------------------------------------------- */
  /* Placeholder wallets                                                     */
  /* ---------------------------------------------------------------------- */
  const NAMES = [
    null, 'frostbyte.hl', null, null, 'wickhunter', null, 'tinsel.capital', null, null, 'northstar',
    null, null, 'basis.elf', null, 'longnight', null, null, 'snowblind', null, null,
    'coldwallet.hl', null, null, 'deltadeer', null, null, null, 'nutcracker', null, null, 'hearthfund', null,
  ];
  const COINS = ['BTC', 'ETH', 'HYPE', 'SOL', 'BTC', 'ETH', 'XRP', 'HYPE', 'SOL', 'DOGE', 'SUI', 'ENA', 'BTC', 'LINK', 'kPEPE', 'AVAX'];
  const PX = { BTC: 104250, ETH: 3912, HYPE: 31.4, SOL: 214.6, XRP: 2.41, DOGE: 0.402, SUI: 4.37, ENA: 1.08, LINK: 27.9, kPEPE: 0.0226, AVAX: 49.8 };

  function addr(r) {
    const hex = '0123456789abcdef';
    let s = '0x';
    for (let i = 0; i < 40; i++) s += hex[Math.floor(r() * 16)];
    return s;
  }
  const short = (a) => a.slice(0, 6) + '…' + a.slice(-4);

  function fmtUsd(v, digits) {
    const a = Math.abs(v);
    const sign = v < 0 ? '-' : '';
    if (a >= 1e9) return sign + '$' + (a / 1e9).toFixed(digits == null ? 2 : digits) + 'B';
    if (a >= 1e6) return sign + '$' + (a / 1e6).toFixed(digits == null ? 1 : digits) + 'M';
    if (a >= 1e3) return sign + '$' + (a / 1e3).toFixed(digits == null ? 1 : digits) + 'K';
    return sign + '$' + a.toFixed(0);
  }
  function fmtPx(v) {
    if (v >= 1000) return v.toLocaleString('en-US', { maximumFractionDigits: 0 });
    if (v >= 1) return v.toFixed(2);
    return v.toPrecision(3);
  }

  /**
   * scenario 'calm': the key frame. One house dark, one moving in, a few uneasy.
   * scenario 'dark': a bad hour. Six dark, one critical, one being liquidated now.
   */
  function buildWorld(scenario) {
    const r = rng(20261224);
    const total = ROWS.reduce((s, row) => s + row.n, 0);

    // index in size order (0 = largest position) -> forced state
    const script = scenario === 'dark'
      ? { 0: 'liquidating', 1: 'critical', 6: 'dark', 5: 'danger', 3: 'uneasy', 9: 'dark', 13: 'dark', 11: 'danger', 15: 'uneasy',
          16: 'danger', 22: 'dark', 27: 'dark', 20: 'uneasy', 24: 'danger', 29: 'uneasy', 31: 'dark', 18: 'uneasy', 10: 'new' }
      : { 12: 'dark', 4: 'uneasy', 14: 'new', 9: 'danger', 17: 'uneasy', 21: 'uneasy', 26: 'danger', 3: 'uneasy' };

    // Identity first, from one stream, so the village is the same in every scenario.
    const wallets = [];
    for (let i = 0; i < total; i++) {
      const a = addr(r);
      const coin = COINS[i % COINS.length];
      const side = r() < 0.62 ? 'long' : 'short';
      const lev = r.pick([3, 5, 5, 10, 10, 20, 20, 25, 40]);
      const ntl = Math.round((190e6 * Math.pow(0.9, i) + 5.2e6 + r.range(0, 1.5e6)) / 1e4) * 1e4;
      wallets.push({ id: i, address: a, name: NAMES[i] || null, label: NAMES[i] || short(a), coin, side, lev, ntl, seed: SN.hash(a) });
    }
    // Then tonight's state, from a stream of its own per wallet.
    wallets.forEach((w, i) => {
      const q = rng(5000 + i * 17 + (scenario === 'dark' ? 1 : 0));
      const { coin, side, lev, ntl } = w;
      const state = script[i] || 'calm';
      let dist;
      if (state === 'calm' || state === 'new') dist = q.range(16.5, 46);
      else if (state === 'uneasy') dist = q.range(8.4, 14.6);
      else if (state === 'danger') dist = q.range(3.3, 7.6);
      else if (state === 'critical') dist = q.range(1.6, 2.6);
      else if (state === 'liquidating') dist = 0;
      else dist = null;
      const acct = Math.round((ntl / lev) * q.range(1.05, 1.9));
      const pnlBias = state === 'calm' || state === 'new' ? 0.25 : state === 'uneasy' ? -0.1 : -0.55;
      const upnl = Math.round(acct * (pnlBias + q.jit(0.35)));
      const px = PX[coin];
      const entry = px * (1 + (side === 'long' ? -1 : 1) * (upnl / ntl));
      const liqPx = dist == null ? null : px * (1 + (side === 'long' ? -1 : 1) * (dist / 100));
      const positions = [{ coin, side, lev, ntl, entry, liqPx, upnl }];
      if (q() < 0.45) {
        const c2 = COINS[(i * 7 + 3) % COINS.length];
        if (c2 !== coin) {
          const s2 = q() < 0.5 ? 'long' : 'short';
          positions.push({
            coin: c2, side: s2, lev: q.pick([3, 5, 10]),
            ntl: Math.round((ntl * q.range(0.08, 0.3)) / 1e4) * 1e4, entry: PX[c2] * q.range(0.93, 1.07),
            liqPx: PX[c2] * (s2 === 'long' ? q.range(0.6, 0.8) : q.range(1.25, 1.5)), upnl: Math.round(acct * q.jit(0.06)),
          });
        }
      }
      Object.assign(w, {
        acct, dist, upnl, positions, state,
        hasStop: (state === 'calm' || state === 'uneasy' || state === 'new') && q() < 0.42,
        liqs2026: q() < 0.55 ? 0 : q.int(1, 6),
        // tonight's realised fills, shown as presents and coal on the doorstep
        presents: state === 'dark' ? 0 : q() < 0.5 ? q.int(1, 4) : 0,
        coal: state === 'calm' ? (q() < 0.25 ? q.int(1, 2) : 0) : q.int(0, 3),
        smoking: state !== 'dark' && state !== 'liquidating' && q() < 0.4,
      });
    });
    // the wallet the style frame hovers in the calm frame: give it the full story
    if (scenario !== 'dark') Object.assign(wallets[0], { hasStop: true, liqs2026: 2 });

    // seat wallets: size order fills front row first
    let k = 0;
    const houses = [];
    for (const row of ROWS) {
      const span = STAGE.W - STAGE.FRAME.l - STAGE.FRAME.r;
      const pitch = span / row.n;
      const order = [];
      for (let j = 0; j < row.n; j++) order.push(j);
      // the biggest of each row stand toward the middle of the stage
      order.sort((p, q) => Math.abs(p - (row.n - 1) / 2) - Math.abs(q - (row.n - 1) / 2));
      const rr = rng(900 + row.n);
      const slots = [];
      for (let j = 0; j < row.n; j++) {
        const offs = row.id === 'mid' ? 0.5 : row.id === 'back' ? 0.42 : 0.5;
        slots.push(STAGE.FRAME.l + (j + offs) * pitch + rr.jit(pitch * 0.12));
      }
      for (let j = 0; j < row.n; j++) {
        const w = wallets[k];
        const slot = order[j];
        const t = row.n === 1 ? 0 : j / (row.n - 1);
        w.row = row.id;
        w.slot = slot;
        w.x = slots[slot];
        w.scale = row.scale[0] + (row.scale[1] - row.scale[0]) * t;
        w.baseY = RIDGE[row.ridge](w.x) + row.sink;
        houses.push(w);
        k++;
      }
    }

    // far lights: every other tracked wallet, one pinhole each
    const fr = rng(4242);
    const far = [];
    const clusters = [];
    for (let i = 0; i < 22; i++) clusters.push({ x: fr.range(60, 1860), w: fr.range(60, 190), layer: fr() < 0.4 ? 'farA' : 'farB' });
    const FAR_N = 460;
    let guard = 0;
    while (far.length < FAR_N && guard++ < 20000) {
      const c = fr.pick(clusters);
      const loose = fr() < 0.4;
      const x = loose ? fr.range(40, 1880) : c.x + fr.gauss() * c.w;
      const layer = loose ? (fr() < 0.5 ? 'farA' : 'farB') : c.layer;
      if (x < 40 || x > 1880) continue;
      if (Math.abs(x - STAGE.TOWER.x) < 46 && layer === 'farB') continue; // keep the bell tower's knoll clear
      const top = RIDGE[layer](x) + 9;
      const bottom = layer === 'farA' ? RIDGE.farB(x) - 3 : RIDGE.back(x) - 26;
      if (bottom - top < 6) continue;
      const y = top + Math.pow(fr(), 1.1) * (bottom - top);
      const v = fr();
      const dist = fr() < 0.06 ? fr.range(1, 8) : fr.range(9, 60);
      far.push({
        x, y, layer, size: 0.7 + Math.pow(v, 3) * 0.9, phase: fr() * 6.28,
        state: riskOf(dist), dist,
      });
    }
    const farDark = scenario === 'dark' ? 52 : 9;
    for (let i = 0; i < farDark; i++) far[Math.floor(fr() * far.length)].state = 'dark';

    const lit = houses.filter((h) => h.state !== 'dark').length + far.filter((f) => f.state !== 'dark').length;
    const watched = houses.reduce((s, h) => s + (h.state === 'dark' ? 0 : h.ntl), 0) + far.length * 1.9e6;

    const stats = scenario === 'dark'
      ? { on: lit, dark: 61, watched, liq24: 214.6e6 }
      : { on: lit, dark: 12, watched, liq24: 18.4e6 };

    const closest = houses
      .filter((h) => h.dist != null && h.state !== 'liquidating')
      .sort((a, b) => a.dist - b.dist)
      .slice(0, 5);

    const liqd = houses.find((h) => h.state === 'liquidating');
    const by = (id) => houses.find((h) => h.id === id);
    const closed = (w) => `${w.label} closed ${w.coin} ${w.side}`;
    const ticker = scenario === 'dark'
      ? [
          { t: 'liq', text: `${liqd.label} liquidated`, amt: `${fmtUsd(liqd.ntl)} ${liqd.coin} ${liqd.side}`, note: 'light out', now: true },
          { t: 'gust', text: 'Market sell', amt: '$4.82M BTC', note: 'gale from the east' },
          { t: 'coal', text: closed(by(5)), amt: '-$212,480', note: 'coal' },
          { t: 'liq', text: `${short(addr(fr))} liquidated`, amt: '$1.14M ETH long', note: 'far light out' },
          { t: 'stop', text: `${by(8).label} set a stop`, amt: `${by(8).coin} ${fmtPx(PX[by(8).coin] * 0.962)}`, note: 'wreath up' },
          { t: 'gust', text: 'Market sell', amt: '$1.37M ETH', note: 'gust from the east' },
        ]
      : [
          { t: 'gift', text: closed(by(2)), amt: '+$184,220', note: 'present', now: true },
          { t: 'gust', text: 'Market buy', amt: '$1.26M HYPE', note: 'gust from the west' },
          { t: 'stop', text: `${by(7).label} set a stop`, amt: `${by(7).coin} ${fmtPx(PX[by(7).coin] * 0.957)}`, note: 'wreath up' },
          { t: 'coal', text: closed(by(9)), amt: '-$38,910', note: 'coal' },
          { t: 'new', text: `${by(14).label} moved in`, amt: `${fmtUsd(by(14).ntl)} ${by(14).coin} ${by(14).side}`, note: 'lights on' },
          { t: 'liq', text: `${short(addr(fr))} liquidated`, amt: '$412K DOGE long', note: 'far light out' },
        ];

    return { scenario, houses, far, stats, closest, ticker };
  }

  Object.assign(SN, { P, WALLS, ROOFS, DOORS, STAGE, RIDGE, DEPTH, ROWS, riskOf, buildWorld, fmtUsd, fmtPx, shortAddr: short });
})(window);
