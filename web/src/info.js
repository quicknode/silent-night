/* ==========================================================================
   Silent Night: the "i" seal and the panel that explains the scene
   --------------------------------------------------------------------------
   One module, one call:

     const info = mountInfo({ hud, stageCanvas, getStage, getState, features, samples });
     info.open({ section }) / close() / isOpen() / setFeatures(f) / destroy()

     hud          the #hud element; the seal, the catcher and the panel are added to it
     stageCanvas  the stage canvas (not used for drawing: kept so the module can tell the two apart)
     section      'scene' | 'legend' | 'data' | 'try' | 'real': open scrolled so that heading is at the top
     getStage     () => the Stage. The legend drawings are made from its own sprites and its own
                  draw methods, so the legend cannot drift from the scene
     getState     () => { mode: 'live' | 'sim', resting: boolean, ready?: boolean }. `resting` keeps
                  the panel from waking a resting village; `ready` (the lights are on) starts the hint
     features     { santa, switcher, aurora, strings, flakes, train, sledders, nameTag }: copy and legend lines about
                  things that ship separately. All false until the feature exists. setFeatures() changes
                  them at any time, also while the panel is open
     samples      optional { santa, aurora, flake, train, nametag }: each a function (ctx, w, h) that draws the
                  legend picture of a feature built elsewhere. ctx is a 56 x 40 canvas context at 2x,
                  already scaled, so w and h are 56 and 40. A missing santa, aurora, flake or
                  train gets a labelled placeholder; a missing nametag uses the name stake's picture

   The panel is built once and kept in the DOM. The scene keeps running behind it.

   DOM rule of this file (see the top of hud.js): nothing here builds HTML from a string. Every node is
   made with createElement and its text set with textContent. The copy is static, but it follows the rule.
   ========================================================================== */
import './info.css';
import { SN } from './sn.js';
import { lightOf } from './stage.js';
import { makeRope, stepRope, G_ROPE, STEP } from './physics.js';

const { STAGE, P } = SN;
const SEEN_KEY = 'sn.info.seen';
const SW = 56, SH = 40;                         // a legend sample: CSS px (HUD units), drawn at 2x
const HINT_AT = [6000, 14000, 22000];           // after the lights come on: three pulses, then never again

const el = (tag, cls, text) => { const e = document.createElement(tag); if (cls) e.className = cls; if (text != null) e.textContent = text; return e; };

/* ------------------------------------------------------------------------ */
/* The copy. Final wording from the design spec (C5). A line that needs a   */
/* feature that ships separately carries `need`.                             */
/* ------------------------------------------------------------------------ */
const TITLE = 'What you are looking at';

const SCENE = [
  'Silent Night is a live picture of Hyperliquid, the perpetual futures exchange.',
  'Every warm light is a real trading wallet with a position open. The houses are the most active wallets of the last 24 hours. The lights on the hills are up to 400 more.',
  'When a wallet is liquidated, its light goes out. Only the market can put a light out.',
  'The snowmen and the pine trees are decoration. Everything else on this list is driven by data.',
];
/* with the sledders (F6) the fourth paragraph names them too */
const SCENE_SLEDDERS = 'The snowmen, the pine trees and the children on sleds are decoration. Everything else on this list is driven by data.';

/* Three sentences the designer marked as unsure were checked against the code and reworded by the lead:
   the front row (wallets are seated largest first, replacements take the empty slot), the wait before a
   new wallet (DARK_MS, three minutes by default, longer if no candidate is ready) and the Info API
   (prices from allMids; wallet lookups go through the batch states call). */
const LEGEND = [
  { sample: 'lit', term: 'A lit house', text: 'A wallet with a position open. The biggest wallets start in the front row.' },
  { sample: 'strings', need: 'strings', term: 'Strings of lights', text: 'A string shivers when the price of that wallet\u2019s riskiest market moves.' },
  { sample: 'brown', term: 'Browning out', text: 'The price is getting close to this wallet\u2019s liquidation price. The bulbs turn amber and the windows dip.' },
  { sample: 'critical', term: 'Critical', text: 'Liquidation is very close. The bulbs turn red and throw sparks.' },
  { sample: 'dark', term: 'Dark', text: 'Liquidated. The bulbs burst, the string falls, a ring spreads and the church bell tolls. After a few minutes a new wallet moves in.' },
  { sample: 'asleep', term: 'Asleep', text: 'This wallet closed every position and was not liquidated. One window stays lit upstairs.' },
  { sample: 'puff', term: 'Chimney puff', text: 'This wallet just traded. A bigger trade makes a bigger puff.' },
  { sample: 'present', term: 'Present', text: 'This wallet closed trades at a profit. A bigger present means a bigger profit.' },
  { sample: 'coal', term: 'Coal', text: 'This wallet closed trades at a loss.' },
  { sample: 'wreath', term: 'Wreath on the door', text: 'This wallet has a stop loss resting. If the wreath falls, the stop was pulled or filled.' },
  { sample: 'pennant', term: 'Pennant on the roof', text: 'A new wallet just moved in.' },
  { sample: 'stake', not: 'nameTag', term: 'Name stake', text: 'The sign in front of a big house gives the wallet and its riskiest position.' },
  { sample: 'nametag', need: 'nameTag', term: 'Name tag', text: 'A tag moves from house to house and gives the wallet and its largest position. Tap it to open that wallet.' },
  { sample: 'far', term: 'Lights on the hills', text: 'More wallets, further away. A light flares when its wallet trades and goes out when it is liquidated.' },
  { sample: 'wind', term: 'Wind', text: 'The snow leans toward whoever is winning. Buyers push it right, sellers push it left. A large market order sends a gust.' },
  { sample: 'snow', term: 'Snowfall', text: 'It snows harder when more trades go through the exchange.' },
  { sample: 'flake', need: 'flakes', term: 'Large snowflake', text: 'A trade of $50,000 or more. A bigger flake means a bigger trade.' },
  { sample: 'bell', term: 'The church bell', text: 'It tolls for liquidations. Loud when a house goes dark, faint for a light on the hills or a large liquidation outside the village.' },
  { sample: 'star', term: 'Falling star', text: 'A wallet outside the village was liquidated for $10,000 or more.' },
  { sample: 'comet', term: 'Comet and storm cloud', text: 'A market order of $1 million or more. A comet is a buy. A storm cloud over the moon is a sell.' },
  { sample: 'aurora', need: 'aurora', term: 'Aurora', text: 'Green when Bitcoin rose over the last minute, violet when it fell. Taller when it moved more.' },
  { sample: 'santa', need: 'santa', term: 'Santa', text: 'He crosses the sky every few minutes and leaves one silver gift at the house whose wallet closed the most profit since his last visit. If nobody closed in profit, he flies on. The silver gift is always the same size and stays until his next gift lands or a new wallet moves in.' },
  { sample: 'train', need: 'train', term: 'The train', text: 'Its wagons are the busiest markets of the last minute. A longer wagon means more volume.' },
  { sample: 'board', term: 'Closest to dark', text: 'The five wallets nearest to liquidation, and how far the price still has to move. Pick a row to open that wallet.' },
  { sample: 'tag', term: 'The four tags', lines: [
    'Lights on: wallets shown with a position open.',
    'Gone dark tonight: lights that have gone dark in the village. The count starts again when the village is rebuilt.',
    'Positions watched: the size of every position shown, added up.',
    'Liquidated, 24h: liquidations on all of Hyperliquid in the last 24 hours.',
  ] },
];

const FEEDS_INTRO = 'Each light under the stage is one Quicknode product. It glints green when data arrives.';
const FEEDS = [
  { term: 'gRPC trades', text: 'Every trade on Hyperliquid as it happens. It drives the puffs, presents, coal, wind, snowfall and liquidations.' },
  { term: 'gRPC TP/SL', text: 'Stop and take-profit orders as they are placed and pulled. It hangs the wreaths and takes them down.' },
  { term: 'Batch states', text: 'The positions of every wallet shown, and of any wallet you search for, read many at a time. It sets how close each light is to going dark.' },
  { term: 'SQL Explorer', text: 'Finds the most active wallets, the 24 hour liquidation total and how often each wallet was liquidated in 2026.' },
  { term: 'Info API', text: 'Prices for every market, so each light\u2019s distance to liquidation keeps moving between reads.' },
];

const TRY = [
  'Point at a house to see its wallet, its positions and how far it is from liquidation. Click to pin the card. Press Esc to let go.',
  'Drag a string of lights and let it swing.',
  'Click the sky or the snow to throw a snowball. Hit the bell tower and it rings.',
  'Search for a wallet on stage by address or name, or paste any full Hyperliquid address. If that wallet has a large enough position open, its light is added to the hills.',
  'Turn the sound on with the bell. A music box plays three carols, and the market adds the bells, chimes and pops.',
];

const REAL = [
  { text: 'Mainnet is real. Real wallets, real trades, a second or two behind the exchange. The tag under the title reads \u201cLive from Hyperliquid\u201d.' },
  { text: 'Simulator is a made-up market, so you can watch everything happen, including liquidations, which are rare on real data. No wallet or amount in it is real. The tag reads \u201cSimulated market\u201d.' },
  { need: 'switcher', text: 'Use the Mainnet and Simulator switch under the title to change. The village clears and the lights come on again.' },
  { need: 'switcher', text: 'Mainnet reads data through the Quicknode endpoint of whoever runs this copy and uses their credits while a page is connected. The simulator uses none.' },
  { text: 'The person running this copy can trigger an event by hand to check it. On Mainnet the ticker marks those \u201cTest event\u201d. They are not real.' },
  { text: 'After 30 minutes without a touch the village rests and disconnects. Move the mouse, tap or press a key to wake it.' },
  { text: 'This is a picture of the market, not advice.' },
];

/* ------------------------------------------------------------------------ */
/* Legend drawings                                                           */
/* Each is made from the stage's own sprites and its own draw methods: a    */
/* private "probe" shares everything with the live stage (Object.create) but*/
/* draws into the sample's context, at a fixed time, with no wind. A house  */
/* is a clone of one real house, so nothing the scene does to it is touched.*/
/* ------------------------------------------------------------------------ */
const FIXED_T = 40;                             // the time every sample is drawn at (s): far from any arrival or fade

/** A mid-size house with a chimney, from the live stage. null when the village is not seated yet. */
function pickHouse(stage) {
  const ok = (stage.houses || []).filter((h) => h && h.sp && h.geom && h.anchors && h.sp.kind !== 'tower' && h.geom.pieces && h.geom.pieces.chimney && h.unlit);
  if (!ok.length) return null;
  const front = ok.filter((h) => h.wallet.row === 'front');
  const pool = front.length >= 3 ? front : ok;
  pool.sort((a, b) => a.sp.w - b.sp.w);
  return pool[Math.floor(pool.length / 2)];
}
function probeOf(env, ctx, t, reduced) {
  const p = Object.create(env.stage);
  Object.assign(p, { ctx, t: t == null ? FIXED_T : t, reduced: !!reduced, wind: 0, cam: 0, puffs: [], sparks: [], balls: [], shocks: [], sinking: [], zoom: null });
  return p;
}
/** One time at which this house's light has the wanted level (the flicker is a function of time). */
function timeAt(c, level) {
  let best = FIXED_T, err = 9;
  for (let t = 0; t < 40; t += 0.01) {
    const e = Math.abs(lightOf(c, t, false).level - level);
    if (e < err) { err = e; best = t; if (e < 0.004) break; }
  }
  return best;
}
/** A private copy of the house in the state a sample needs, with its own string. */
function cloneHouse(env, spec) {
  const h = env.house, st = env.stage, c = Object.create(h);
  const T = spec.t == null ? FIXED_T : spec.t;
  Object.assign(c, {
    state: spec.state || 'lit', band: spec.band || 'calm', phase: 'idle', dist: spec.dist == null ? null : spec.dist, arriveT: null,
    sinceT: T - 99, darkT: T - 99, lift: 0, light: null, topWindow: null, ember: h.ember || null, veil: null, stake: null,
    pennantUntil: spec.pennant ? 1e9 : -1, stop: { v: spec.stop === true ? true : false, sprite: spec.stop === true ? SN.paintWreath(h.sp.s, h.sp.seed) : null, ang: 0, vel: 0, t0: -9 },
  });
  if (spec.d) c.d = spec.d;
  if (spec.label) c.label = spec.label;
  st.stringHouse(c, false);                     // new ropes and bulbs from the same clips; a dark house gets the loose end
  const n = c.bulbs.length;
  c.bulbs.forEach((b, i) => { b.q = 0.9; b.popped = c.state === 'dark'; b.onAt = -1; });
  if (spec.deadBulbs) spec.deadBulbs.forEach((u) => { const b = c.bulbs[Math.min(n - 1, Math.round(u * (n - 1)))]; if (b) b.q = 0.05; });
  for (const rp of c.ropes) for (let i = 0; i < 160; i++) stepRope(rp, STEP, () => 0, G_ROPE, 0.985);
  return c;
}
/** Put the house's foot at (28, 36) of the sample, scaled so it is `tall` px high. Returns the zoom. */
function seat(ctx, h, tall) {
  const top = Math.min(h.anchors.top[1], h.anchors.chimney[1]), hgt = h.wallet.baseY - top;
  const z = Math.min(tall / hgt, 52 / (2 * h.sp.w));
  ctx.translate(SW / 2, 36);
  ctx.scale(z, z);
  ctx.translate(-h.wallet.x, -h.wallet.baseY);
  return z;
}
/** Centre the world point (x, y) on the sample point (sx, sy), at zoom z. */
function focus(ctx, x, y, z, sx, sy) {
  ctx.translate(sx == null ? SW / 2 : sx, sy == null ? SH / 2 : sy);
  ctx.scale(z, z);
  ctx.translate(-x, -y);
}
const snowBank = (ctx, y) => {
  ctx.fillStyle = SN.mix(P.hillFront, '#DCEBFA', 0.5);
  ctx.fillRect(0, y, SW, SH - y);
  ctx.fillStyle = 'rgba(255,255,255,.35)';
  ctx.fillRect(0, y, SW, 0.6);
};
const drawUnlit = (ctx, h) => SN.drawSheet(ctx, h.unlit, h.wallet.x - h.unlit.ox, h.wallet.baseY - h.unlit.oy);
/** A house in one state: the paper house, its light, its roof snow and its string, in the scene's order. */
function renderHouse(env, ctx, spec, frame) {
  const c = cloneHouse(env, spec);
  const t = spec.level != null ? timeAt(c, spec.level) : spec.t == null ? FIXED_T : spec.t;
  const p = probeOf(env, ctx, t, spec.reduced);
  if (spec.ground !== false) snowBank(ctx, 36);
  ctx.save();
  const z = frame ? frame(ctx, c) : seat(ctx, c, 34);
  drawUnlit(ctx, c);
  p.drawHouseLight(c);
  p.drawRoofSnow(c);
  p.drawString(c);
  if (spec.after) spec.after(p, c, z);
  ctx.restore();
}

function placeholder(ctx, label) {
  ctx.save();
  ctx.strokeStyle = 'rgba(147,168,204,.55)';
  ctx.lineWidth = 1;
  ctx.setLineDash([3, 2]);
  ctx.strokeRect(2.5, 2.5, SW - 5, SH - 5);
  ctx.setLineDash([]);
  ctx.fillStyle = 'rgba(243,234,211,.8)';
  ctx.font = '600 7px "Jost", sans-serif';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText(label, SW / 2, SH / 2);
  ctx.restore();
}

const SAMPLES = {
  lit(ctx, env) { renderHouse(env, ctx, { state: 'lit', band: 'calm', reduced: true }); },
  brown(ctx, env) { renderHouse(env, ctx, { state: 'lit', band: 'danger', level: 0.66, deadBulbs: [0.2, 0.5, 0.8] }); },
  critical(ctx, env) {
    renderHouse(env, ctx, { state: 'lit', band: 'critical', level: 0.5, after(p, c) {
      // three flecks below the eave, from three of its bulbs
      const bs = c.bulbs, s = c.sp.s;
      p.sparks = [0.18, 0.5, 0.82].map((u, i) => { const b = bs[Math.round(u * (bs.length - 1))]; return { kind: 'spark', x: b.n.x, y: b.n.y + 9 * s, vx: (i - 1) * 260, vy: 200, row: null, life: 0.6, k: 2.6 }; });
      p.drawEvents();
    } });
  },
  dark(ctx, env) { renderHouse(env, ctx, { state: 'dark', band: 'calm' }); },
  asleep(ctx, env) { renderHouse(env, ctx, { state: 'asleep', band: 'calm', reduced: true }); },
  puff(ctx, env) {
    renderHouse(env, ctx, { state: 'lit', band: 'calm', reduced: true, ground: false, after(p, c) {
      // three discs of tracing paper climbing from the chimney mouth, as the scene's small puff has them
      const [x, y] = c.anchors.chimney, s = c.sp.s;
      p.puffs = [[0.35, 4], [0.7, 13], [1.05, 24]].map(([age, rise]) => ({ h: c, x, y: y - rise * s, age, life: 1.9, s, k: 1.1 }));
      p.drawPuffs(c.row);
    } }, (cx, c) => {
      focus(cx, c.anchors.chimney[0], c.anchors.chimney[1] + 4 * c.sp.s, 1, SW / 2, 32);
      return 1;
    });
  },
  present(ctx, env) { parcels(ctx, env, [['present', 1, 17, 28], ['present', 3, 40, 29]]); },
  coal(ctx, env) { parcels(ctx, env, [['coal', 1, 17, 29], ['coal', 2, 40, 28]]); },
  wreath(ctx, env) {
    renderHouse(env, ctx, { state: 'lit', band: 'calm', reduced: true, stop: true, ground: false }, (cx, c) => {
      focus(cx, c.anchors.door[0], c.anchors.doorTop[1] + 2 * c.sp.s, 2, SW / 2, 22);
      return 2;
    });
  },
  pennant(ctx, env) {
    renderHouse(env, ctx, { state: 'lit', band: 'calm', reduced: true, pennant: true, ground: false, after(p, c) { p.drawPennant(c); } }, (cx, c) => {
      focus(cx, c.anchors.top[0], c.anchors.top[1] - 4 * c.sp.s, 0.85, SW / 2, 26);
      return 0.85;
    });
  },
  stake(ctx, env) {
    // The scene paints a stake only on a big desktop stage; the same method is called with those two
    // numbers held for this one synchronous call, then given back.
    const c = cloneHouse(env, { state: 'lit', band: 'calm', reduced: true, d: { addr: '0x67d0', risk: { notional: 12_400_000, coin: 'BTC', side: 'long' }, notional: 12_400_000 }, label: '0x67d0...6b40' });
    c.id = 0;
    const keep = { scale: STAGE.scale, stakes: STAGE.stakes };
    STAGE.scale = 1; STAGE.stakes = Math.max(1, keep.stakes);
    try {
      const scratch = document.createElement('canvas').getContext('2d');
      probeOf(env, scratch, FIXED_T, true).drawStake(c);          // builds c.stake (cached by its text)
      const sk = c.stake;
      const side = c.anchors.door[0] < c.wallet.x ? 1 : -1, x = c.wallet.x + side * c.sp.w * 0.16, y = SN.RIDGE[c.row.ridge](x) + 47;
      const z = Math.min(1, 52 / (sk.canvas.lw - 24));
      ctx.save();
      focus(ctx, x, y - 14, z, SW / 2, 19);
      probeOf(env, ctx, FIXED_T, true).drawStake(c);
      ctx.restore();
    } finally { STAGE.scale = keep.scale; STAGE.stakes = keep.stakes; }
  },
  far(ctx, env) {
    const L = env.stage.sprites.lights;
    const pts = [[7, 27, 'gold', 0.9], [15, 20, 'gold', 0.8], [22, 28, 'gold', 1], [30, 17, 'gold', 0.85], [38, 25, 'ember', 0.9], [46, 18, 'gold', 0.8], [51, 29, 'gold', 0.7]];
    ctx.save();
    ctx.globalCompositeOperation = 'lighter';
    pts.forEach(([x, y, hue, k], i) => {
      if (i === 5) { SN.stamp(ctx, L.core.dead, x, y, 0.5, 0.9); return; }             // one is out
      SN.stamp(ctx, L.far[hue], x, y, i === 3 ? 2.4 : k * 0.8, i === 3 ? 0.9 : 0.55);  // one flared
      SN.stamp(ctx, L.core[hue], x, y, i === 3 ? 0.5 : 0.3 * k + 0.1, 0.95);
    });
    ctx.restore();
  },
  wind(ctx, env) {
    const sky = ctx.createLinearGradient(0, 0, 0, SH);
    sky.addColorStop(0, P.sky2); sky.addColorStop(1, P.sky3);
    ctx.fillStyle = sky; ctx.fillRect(0, 0, SW, SH);
    const fl = env.stage.sprites.flakes.sharp, r = SN.rng(31);
    for (let i = 0; i < 12; i++) {
      const sp = fl[i % fl.length], k = r.range(0.55, 0.9);
      ctx.save();
      ctx.translate(4 + (i % 4) * 14 + r.range(-3, 3), 6 + Math.floor(i / 4) * 12 + r.range(-3, 3));
      ctx.rotate(-0.5);                           // the streak leans right: the snow is driven that way
      ctx.scale(k * 0.55, k * 1.9);
      SN.drawSheet(ctx, sp, -sp.r, -sp.r);
      ctx.restore();
    }
  },
  snow(ctx, env) {
    const sky = ctx.createLinearGradient(0, 0, 0, SH);
    sky.addColorStop(0, P.sky2); sky.addColorStop(1, P.sky3);
    ctx.fillStyle = sky; ctx.fillRect(0, 0, SW, SH);
    const fl = env.stage.sprites.flakes.sharp, r = SN.rng(53);
    for (let i = 0; i < 16; i++) {
      const sp = fl[i % fl.length], k = r.range(0.35, 0.8);
      ctx.save();
      ctx.translate(r.range(3, SW - 3), r.range(3, SH - 3));
      ctx.rotate(r.range(0, 6));
      ctx.scale(k, k * 0.85);
      SN.drawSheet(ctx, sp, -sp.r, -sp.r);
      ctx.restore();
    }
  },
  bell(ctx, env) {
    const st = env.stage, sheet = st.sheets.farB, at = st.bellAt, ratio = sheet.width / sheet.lw;
    // the belfry is part of the far hill's sheet: take that window, at 2x
    const w = SW / 2, h = SH / 2, x0 = at.x - w / 2, y0 = at.y + 3 - h / 2;
    ctx.drawImage(sheet, (x0 + STAGE.PAD) * ratio, (y0 + STAGE.YO) * ratio, w * ratio, h * ratio, 0, 0, SW, SH);
    ctx.save();
    ctx.scale(2, 2);
    ctx.translate(-x0, -y0);
    const b = st.sprites.bell;
    ctx.translate(at.x, at.y - 6);
    ctx.scale(0.72, 0.72);
    SN.drawSheet(ctx, b, -b.px, -b.py);
    ctx.restore();
  },
  star(ctx, env) {
    const L = env.stage.sprites.lights, sp = env.stage.sprites.stars[2];
    ctx.strokeStyle = 'rgba(226,238,255,0.5)';
    ctx.lineWidth = 0.9;
    ctx.beginPath(); ctx.moveTo(12, 0); ctx.lineTo(12, 22); ctx.stroke();      // the thread it came off, empty
    ctx.save();
    ctx.globalCompositeOperation = 'lighter';
    [[21, 13], [26, 9], [31, 5]].forEach(([x, y], i) => SN.stamp(ctx, L.spark, x, y, 0.95 - i * 0.2, 0.9 - i * 0.2));
    ctx.restore();
    ctx.save();
    ctx.translate(37, 26);
    ctx.rotate(0.55);
    ctx.scale(0.62, 0.62);
    SN.drawSheet(ctx, sp, -sp.r - sp.m, -sp.r - sp.m);
    ctx.restore();
  },
  comet(ctx, env) {
    const st = env.stage, L = st.sprites.lights, star = st.sprites.stars[2];
    ctx.save();
    ctx.beginPath(); ctx.rect(0, 0, SW / 2 - 1, SH); ctx.clip();       // the left half: a comet and its dotted trail
    ctx.globalCompositeOperation = 'lighter';
    for (let i = 1; i <= 9; i++) SN.stamp(ctx, L.spark, 21 - i * 2.4, 26 - i * 1.5, 1.5 - i * 0.12, 0.8 - i * 0.07);
    ctx.globalCompositeOperation = 'source-over';
    ctx.translate(23, 25); ctx.rotate(0.6); ctx.scale(0.4, 0.4);
    SN.drawSheet(ctx, star, -star.r - star.m, -star.r - star.m);
    ctx.restore();
    ctx.save();
    ctx.beginPath(); ctx.rect(SW / 2 + 1, 0, SW / 2, SH); ctx.clip();  // the right half: a storm cloud over a sliver of moon
    const moon = st.sprites.moon, mk = 0.2;
    ctx.save();
    ctx.translate(47, 37); ctx.scale(mk, mk);
    SN.drawSheet(ctx, moon, -moon.r - moon.m, -moon.r - moon.m);
    ctx.restore();
    const cl = st.sprites.storm, ck = 0.1;
    ctx.translate(42, 12); ctx.scale(ck, ck);
    SN.drawSheet(ctx, cl, -cl.w0 / 2 - cl.m, -cl.m);
    ctx.restore();
    ctx.fillStyle = 'rgba(6,9,24,.55)';
    ctx.fillRect(SW / 2 - 0.5, 0, 1, SH);
  },
  strings(ctx, env) { SAMPLES.lit(ctx, env); },
  nametag(ctx, env) { SAMPLES.stake(ctx, env); },       // the stake's picture, until the phone's own tag is supplied (samples.nametag)
  santa(ctx, env) { placeholder(ctx, 'SANTA'); },
  flake(ctx, env) { placeholder(ctx, 'FLAKE'); },
  train(ctx, env) { placeholder(ctx, 'TRAIN'); },
  aurora(ctx, env) { placeholder(ctx, 'AURORA'); },
};
/** Presents and coal on snow, through the stage's own parcel drawing. list: [kind, tier, x, y]. */
function parcels(ctx, env, list) {
  const sp = env.stage.sprites.parcels;
  snowBank(ctx, 24);
  const bodies = list.map(([kind, tier, x, y]) => {
    const s = kind === 'present' ? sp.presents[tier] : sp.coal[tier];
    return { plugin: kind === 'present' ? { kind, sprite: s, w: s.w0 * 1.5 } : { kind, sprite: s, rad: s.r * 1.5 }, position: { x, y }, angle: kind === 'present' ? -0.08 : 0.3 };
  });
  probeOf(env, ctx, FIXED_T, true).drawParcels({ row: null, world: { bodies } });
}

/* ------------------------------------------------------------------------ */
/* The module                                                                */
/* ------------------------------------------------------------------------ */
export function mountInfo(opt) {
  const { hud, getStage, getState } = opt;
  let F = Object.assign({ santa: false, switcher: false, aurora: false, strings: false, flakes: false, train: false, sledders: false, nameTag: false }, opt.features || {});
  const custom = opt.samples || {};
  let open = false, hideT = 0, drawnFor = null, retry = false;
  let hintTimers = [], hintPoll = 0, hintStarted = false, hintDone = false;

  const state = () => { try { return (getState && getState()) || {}; } catch (e) { return {}; } };
  const reduced = () => window.matchMedia('(prefers-reduced-motion: reduce)').matches || document.documentElement.classList.contains('motion-less');
  const seen = () => { try { return localStorage.getItem(SEEN_KEY) === '1'; } catch (e) { return false; } };
  const markSeen = () => { try { localStorage.setItem(SEEN_KEY, '1'); } catch (e) { /* no storage: the hint just comes back */ } };

  /* ---- the seal ---- */
  const btn = el('button', 'info', 'i');
  btn.type = 'button';
  btn.setAttribute('aria-label', 'About this scene');
  btn.setAttribute('aria-expanded', 'false');
  btn.setAttribute('aria-controls', 'info-panel');
  btn.title = 'What am I looking at?';

  /* ---- the catcher (and, on a phone, the scrim) ---- */
  const catcher = el('div', 'info-catch');
  catcher.hidden = true;
  catcher.setAttribute('aria-hidden', 'true');

  /* ---- the panel: a hanging tag, built once ---- */
  const panel = el('div', 'hang i');
  panel.id = 'info-panel';
  panel.hidden = true;
  panel.setAttribute('role', 'dialog');
  panel.setAttribute('aria-modal', 'true');
  panel.setAttribute('aria-labelledby', 'info-title');
  const tag = el('div', 'tag info-tag');
  const face = el('div', 'tag-face two-eye');
  const grip = el('i', 'info-grip');
  grip.setAttribute('aria-hidden', 'true');
  const head = el('div', 'info-head');
  const title = el('h2', null, TITLE);
  title.id = 'info-title';
  const closeBtn = el('button', 'info-close', 'Close');
  closeBtn.type = 'button';
  head.append(title, closeBtn);
  const body = el('div', 'info-body');
  body.tabIndex = 0;
  body.setAttribute('role', 'region');
  body.setAttribute('aria-label', 'About this scene');
  face.append(grip, head, body);
  tag.appendChild(face);
  panel.append(el('i', 'thread'), el('i', 'thread'), tag);

  hud.append(catcher, btn, panel);               // after the tags, so the seal is last in the top row's tab order

  /* ---- the copy and the legend ---- */
  let canvases = [];                              // { key, canvas } for every legend drawing
  function section(heading, key) { const s = el('section', 'info-sec'); s.dataset.section = key; s.appendChild(el('h3', null, heading)); return s; }
  function paras(parent, list) { list.forEach((t) => parent.appendChild(el('p', null, t))); }
  function row(item, withSample) {
    const li = el('li', 'info-row' + (withSample ? '' : ' plain'));
    if (withSample) {
      if (item.sample === 'board') li.appendChild(miniBoard());
      else if (item.sample === 'tag') li.appendChild(miniTag());
      else { const c = el('canvas', 'info-sample'); c.width = SW * 2; c.height = SH * 2; c.setAttribute('aria-hidden', 'true'); c.dataset.key = item.sample; canvases.push({ key: item.sample, canvas: c }); li.appendChild(c); }
    }
    const txt = el('div');
    txt.appendChild(el('b', 'term', item.term));
    if (item.lines) item.lines.forEach((t) => txt.appendChild(el('p', null, t)));
    else txt.appendChild(el('p', null, item.text));
    li.appendChild(txt);
    return li;
  }
  function miniBoard() {
    const m = el('div', 'info-mini'), f = el('div', 'mini-face'), r = el('div', 'mini-row');
    r.append(el('span', 'mini-rank', '1'), el('span', 'mini-who', '0x3f9b...3b6a'));
    const b = el('span', 'mini-bulbs');
    for (let i = 0; i < 5; i++) b.appendChild(el('i', i < 2 ? 'on' : ''));
    f.append(r, b, el('span', 'mini-pct', '3.9%'));
    m.setAttribute('aria-hidden', 'true');
    m.appendChild(f);
    return m;
  }
  function miniTag() {
    const m = el('div', 'info-mini'), f = el('div', 'mini-face tag-eye');
    f.append(el('span', 'mini-label', 'Lights on'), el('span', 'mini-value', '432'));
    m.setAttribute('aria-hidden', 'true');
    m.appendChild(f);
    return m;
  }
  function buildBody() {
    canvases = [];
    body.textContent = '';
    const scene = section('The scene', 'scene');
    paras(scene, F.sledders ? SCENE.slice(0, 3).concat(SCENE_SLEDDERS) : SCENE);
    const what = section('What each thing means', 'legend');
    const ul = el('ul', 'info-list');
    ul.setAttribute('role', 'list');
    LEGEND.filter((i) => (!i.need || F[i.need]) && !(i.not && F[i.not])).forEach((i) => ul.appendChild(row(i, true)));
    what.appendChild(ul);
    const data = section('Where the data comes from', 'data');
    data.appendChild(el('p', null, FEEDS_INTRO));
    const dl = el('ul', 'info-list');
    dl.setAttribute('role', 'list');
    FEEDS.forEach((i) => dl.appendChild(row(i, false)));
    data.appendChild(dl);
    const tryIt = section('Things to try', 'try');
    paras(tryIt, TRY);
    const real = section('Is this real?', 'real');
    paras(real, REAL.filter((i) => !i.need || F[i.need]).map((i) => i.text));
    const credit = el('p', 'info-credit');
    credit.append(el('b', null, 'Powered by Quicknode.'), document.createTextNode(' Carols: \u201cSilent Night\u201d (Gruber, 1818), \u201cDeck the Halls\u201d (traditional) and \u201cJingle Bells\u201d (Pierpont, 1857).'));
    body.append(scene, what, data, tryIt, real, credit);
    drawnFor = null;
  }

  /* ---- the drawings: made when the panel first opens, again only if the stage was rebuilt ---- */
  function drawSamples() {
    let stage = null;
    try { stage = getStage && getStage(); } catch (e) { stage = null; }
    if (!stage || !stage.sprites) { retry = true; return; }
    const house = pickHouse(stage);
    const env = { stage, SN, house, W: SW, H: SH };
    retry = false;
    for (const { key, canvas } of canvases) {
      const ctx = canvas.getContext('2d');
      ctx.setTransform(1, 0, 0, 1, 0, 0);
      ctx.clearRect(0, 0, canvas.width, canvas.height);
      ctx.fillStyle = '#1B2A5E';
      ctx.fillRect(0, 0, canvas.width, canvas.height);
      ctx.save();
      ctx.scale(2, 2);
      try {
        const need = ['lit', 'strings', 'brown', 'critical', 'dark', 'asleep', 'puff', 'wreath', 'pennant', 'stake', 'nametag'].includes(key) && !custom[key];
        if (custom[key]) custom[key](ctx, SW, SH, env);
        else if (need && !house) { placeholder(ctx, '...'); retry = true; }
        else SAMPLES[key](ctx, env);
      } catch (e) {
        ctx.restore(); ctx.save(); ctx.scale(2, 2);
        placeholder(ctx, key.toUpperCase());
        retry = true;
      }
      ctx.restore();
    }
    drawnFor = stage.sprites;
  }
  function ensureSamples() {
    let stage = null;
    try { stage = getStage && getStage(); } catch (e) { /* none yet */ }
    if (drawnFor && stage && stage.sprites === drawnFor && !retry) return;
    drawSamples();
  }

  /* ---- open and close ---- */
  const ms = (n) => (reduced() ? 0 : n);
  function scrollTo(key) {
    const sec = key && body.querySelector(`[data-section="${key}"]`);
    if (sec) { const b = body.getBoundingClientRect(), k = (b.height / body.offsetHeight) || 1; body.scrollTop += (sec.getBoundingClientRect().top - b.top) / k; }   // rects are in screen px, scrollTop in HUD units (--k)   // instant: no smooth scrolling, so reduced motion is honoured too
  }
  function openPanel(o) {
    const key = o && typeof o === 'object' ? o.section : null;
    if (open) { scrollTo(key); return; }
    open = true;
    clearTimeout(hideT);
    stopHint();
    markSeen();
    ensureSamples();
    panel.hidden = false;
    catcher.hidden = false;
    hud.classList.add('info-open');
    void panel.offsetWidth;                       // the closed look is laid out first, so the open is a transition
    panel.classList.add('is-open');
    catcher.classList.add('is-on');
    btn.setAttribute('aria-expanded', 'true');
    scrollTo(key);
    closeBtn.focus({ preventScroll: true });
  }
  function closePanel() {
    if (!open) return;
    open = false;
    panel.classList.remove('is-open');
    catcher.classList.remove('is-on');
    hud.classList.remove('info-open');
    btn.setAttribute('aria-expanded', 'false');
    const phone = hud.classList.contains('phone');
    clearTimeout(hideT);
    hideT = setTimeout(() => { if (!open) { panel.hidden = true; catcher.hidden = true; } }, ms(phone ? 200 : 160) + 20);
    btn.focus({ preventScroll: true });
  }

  btn.addEventListener('click', () => (open ? closePanel() : openPanel()));
  closeBtn.addEventListener('click', closePanel);
  // an outside click only closes: the catcher is under the pointer, so the stage and the controls never see it
  catcher.addEventListener('click', (e) => { e.preventDefault(); closePanel(); });
  catcher.addEventListener('contextmenu', (e) => e.preventDefault());

  /* One listener, in the capture phase on the window, ahead of main.js's own (mountInfo is called before
     the page wires its activity listeners):
       Esc        closes the panel and goes no further, so it does not also let go of a pinned card
       Tab        cycles Close, the scroll region, Close
       resting    an input on the seal, the panel or the catcher is not passed on, so it does not wake the village */
  const mine = (t) => t instanceof Node && (btn.contains(t) || panel.contains(t) || catcher.contains(t));
  function onInput(e) {
    if (e.type === 'keydown' && open) {
      if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); closePanel(); }
      else if (e.key === 'Tab') {
        const ring = [closeBtn, body], i = ring.indexOf(document.activeElement);
        e.preventDefault();
        ring[i < 0 ? (e.shiftKey ? 1 : 0) : 1 - i].focus({ preventScroll: true });
      }
    }
    if (state().resting && (mine(e.target) || (open && e.type === 'keydown'))) e.stopImmediatePropagation();
  }
  const INPUTS = ['pointerdown', 'pointermove', 'keydown', 'touchstart', 'wheel'];
  INPUTS.forEach((n) => window.addEventListener(n, onInput, { capture: true, passive: false }));
  // focus never leaves a modal panel: if something outside takes it, it goes back to Close
  const onFocusIn = (e) => { if (open && !panel.contains(e.target) && e.target !== btn) closeBtn.focus({ preventScroll: true }); };
  document.addEventListener('focusin', onFocusIn);

  /* ---- the first-visit hint ---- */
  const pulse = () => {
    if (hintDone || open || seen() || reduced()) return;
    btn.classList.remove('is-pulse');
    void btn.offsetWidth;
    btn.classList.add('is-pulse');
  };
  btn.addEventListener('animationend', () => btn.classList.remove('is-pulse'));
  function stopHint() {
    hintDone = true;
    clearInterval(hintPoll);
    hintTimers.forEach(clearTimeout);
    hintTimers = [];
    btn.classList.remove('is-pulse', 'is-hint');
  }
  function startHint() {
    hintStarted = true;
    clearInterval(hintPoll);
    if (reduced()) {
      // no ring: the border is gold for as long as the hint would have run
      btn.classList.add('is-hint');
      hintTimers.push(setTimeout(() => btn.classList.remove('is-hint'), HINT_AT[2]));
    }
    HINT_AT.forEach((at) => hintTimers.push(setTimeout(pulse, at)));
  }
  if (seen()) hintDone = true;
  else {
    // the clock starts when the lights have finished coming on
    const go = () => { const s = state(); if (!hintStarted && !hintDone && s.ready !== false) startHint(); };
    hintPoll = setInterval(go, 400);
    go();
  }

  buildBody();

  return {
    open: openPanel,
    close: closePanel,
    isOpen: () => open,
    setFeatures(f) {
      F = Object.assign(F, f || {});
      const top = body.scrollTop;
      buildBody();
      body.scrollTop = top;
      if (open) drawSamples();
    },
    destroy() {
      stopHint();
      clearTimeout(hideT);
      INPUTS.forEach((n) => window.removeEventListener(n, onInput, true));
      document.removeEventListener('focusin', onFocusIn);
      hud.classList.remove('info-open');
      btn.remove(); panel.remove(); catcher.remove();
      open = false;
    },
  };
}
