/* ==========================================================================
   Silent Night: Santa's paper sprites
   --------------------------------------------------------------------------
   Cut once into offscreen canvases at the current backing scale, then only
   blitted. Cool paper only: the reindeer and the sleigh are silver blue with a
   pale rim on the top and left edges, the sack is a darker blue, and the coat
   and hat are flat cranberry paper (the one warm colour, and it is paper, not
   light). Nothing here glows: no additive blending, no light sprite, no nose.

   Every sprite faces right and is drawn about its own centre. `k` is the size
   factor (1 on a desktop stage, 1.35 on the phone stage).
   ========================================================================== */
import { SN } from './sn.js';
import './paper.js';

const { rng, sheetCanvas, facetPath, handCut, cutSheet } = SN;

export const COL = {
  body: '#6F86B8', rim: '#DCE6F7', sack: '#4A5E8E', coat: '#B5323B', trim: '#F3EAD3',
  silver: '#DCE6F7', shade: '#AFC6E6', ribbon: '#B5323B', tag: '#F3EAD3', star: '#DCE6F5', ink: '#2A3A66',
};
const SHADOW = { blur: 6, y: 5, color: 'rgba(1,3,12,0.5)' };
const RIM = { light: COL.rim, dark: null, w: 1.5, x: 0.75, y: 0.75 };     // 1.5 units of pale lip, top and left
const PAD = 14;                                                           // room for the drop shadow

/** One path from several hand-cut pieces (they fill as one sheet and cast one shadow). */
function pieces(list, r, amp) {
  const p = new Path2D();
  for (const pts of list) p.addPath(facetPath(handCut(pts, r, { amp: amp || 0.18, seg: 6, bow: 0.3, corner: 0.25 })));
  return p;
}
/** A sheet `w` x `h` units (before k), centred: the sprite's origin is its middle. */
function sheet(w, h, k) {
  const sc = sheetCanvas((w + PAD * 2) * k, (h + PAD * 2) * k);
  sc.ctx.translate((w / 2 + PAD) * k, (h / 2 + PAD) * k);
  sc.ctx.scale(k, k);
  sc.canvas.ox = (w / 2 + PAD) * k;
  sc.canvas.oy = (h / 2 + PAD) * k;
  return sc;
}
function strokeLines(c, lines, w, alpha) {
  c.save();
  c.shadowColor = SHADOW.color; c.shadowBlur = SHADOW.blur * SN.getDPR(); c.shadowOffsetY = SHADOW.y * SN.getDPR();
  c.strokeStyle = COL.rim; c.globalAlpha = alpha; c.lineWidth = w; c.lineCap = 'round'; c.lineJoin = 'round';
  c.beginPath();
  for (const pts of lines) { c.moveTo(pts[0][0], pts[0][1]); for (let i = 1; i < pts.length; i++) c.lineTo(pts[i][0], pts[i][1]); }
  c.stroke();
  c.restore();
}

/* Attachment points in sprite units (facing right, origin at the centre, before k). */
export const DEER = {
  w: 46, h: 40, cy: -6,              // the sheet's box is centred 6 units above the body's centre line
  shoulder: [8, -2], front: [12, -1], rump: [-15, -2], top: [0, -6],
};
export const SLEIGH = {
  w: 84, h: 56, cy: -6,
  hand: [19, -7], runner: [-38, 19], threads: [[-30, 0], [26, -5]], sack: [-22, -6],
};

/** A reindeer in mid leap: a paper puppet, legs cut as separate pieces, no leg frames. */
export function buildReindeer(k) {
  const sc = sheet(DEER.w, DEER.h, k), c = sc.ctx;
  c.translate(0, -DEER.cy);
  const r = rng(2412);
  const body = [
    [[-15, -5], [-6, -7], [6, -6], [12, -4], [13, 1], [9, 6], [-6, 6], [-14, 4], [-17, 0]],                  // torso
    [[8, -4], [12, -11], [15, -14], [18, -12], [14, -6], [12, -1]],                                          // neck
    [[13, -15], [18, -16], [23, -12.5], [22.5, -10], [17, -10], [13.5, -11.5]],                            // head
    [[14, -14.5], [10.5, -18], [12.5, -13.5]],                                                               // ear
    [[-15, -5], [-19.5, -8.5], [-17, -3]],                                                                   // tail
    [[6.5, 3.5], [10, 3], [18.5, 9.5], [17.5, 12], [14.5, 11]],                                              // forelegs, reaching forward
    [[3.5, 4.5], [7, 4.5], [13.5, 13], [11.5, 14.5], [9, 12]],
    [[-9.5, 2.5], [-13, 4.5], [-21.5, 9], [-22.5, 6.5], [-15, 1.5]],                                         // hind legs, stretched back
    [[-6.5, 4], [-10, 6.5], [-18.5, 12.5], [-19.5, 10], [-12, 3.5]],
  ];
  cutSheet(c, pieces(body, r), { fill: COL.body, shadow: SHADOW, grain: 0.7, rim: RIM });
  // antlers: pale paper strips
  strokeLines(c, [
    [[15.5, -15], [13, -21.5], [9.5, -25.5]], [[13, -21.5], [16, -25]],
    [[18, -15.5], [19.5, -21.5], [22.5, -25]], [[19.3, -20.5], [16.8, -23.6]],
  ], 1.6, 1);
  c.fillStyle = COL.ink;
  c.beginPath(); c.arc(19, -13.2, 0.9, 0, 7); c.fill();       // the eye: a dark dot. No nose of any colour
  return sc.canvas;
}

/** The sleigh with Santa and his sack. */
export function buildSleigh(k) {
  const sc = sheet(SLEIGH.w, SLEIGH.h, k), c = sc.ctx;
  c.translate(0, -SLEIGH.cy);
  const r = rng(1225);
  // runners and struts under everything: pale strips
  strokeLines(c, [[[-26, 11], [-26, 19]], [[0, 11], [0, 19]], [[22, 11], [22, 19]]], 1.4, 0.8);
  c.save();
  c.shadowColor = SHADOW.color; c.shadowBlur = SHADOW.blur * SN.getDPR(); c.shadowOffsetY = SHADOW.y * SN.getDPR();
  c.strokeStyle = COL.rim; c.globalAlpha = 0.8; c.lineWidth = 1.9; c.lineCap = 'round';
  c.beginPath(); c.moveTo(-40, 19); c.lineTo(28, 19); c.quadraticCurveTo(40, 19, 40, 11); c.quadraticCurveTo(40, 5.5, 35, 7); c.stroke();
  c.restore();
  // the sack, behind Santa
  const sack = [];
  for (let i = 0; i < 14; i++) { const a = (i / 14) * Math.PI * 2; sack.push([SLEIGH.sack[0] + Math.cos(a) * 14 * (1 + r.jit(0.06)), SLEIGH.sack[1] + Math.sin(a) * 13 * (1 + r.jit(0.06))]); }
  cutSheet(c, pieces([sack, [[-27, -18], [-22, -22], [-19, -18], [-23, -17]]], r, 0.3), { fill: COL.sack, shadow: SHADOW, grain: 0.8, rim: RIM });
  // Santa: coat and arm (flat cranberry paper), the mitten on the reins
  cutSheet(c, pieces([
    [[-8, 1], [-7, -14], [-3, -19], [7, -19], [10, -13], [11, 1]],
    [[5, -15.5], [17, -10.5], [18.5, -7], [16, -5.5], [4.5, -10]],
  ], r), { fill: COL.coat, shadow: SHADOW, grain: 0.8, rim: { light: 'rgba(255,214,206,0.35)', dark: null, w: 1.2, x: 0.6, y: 0.6 } });
  cutSheet(c, pieces([[[16, -9.5], [20.5, -9], [20.5, -5], [16.5, -5.5]]], r), { fill: COL.sack, shadow: null, grain: 0.6, rim: null });
  // face and beard, then the hat with its trim and bobble
  cutSheet(c, pieces([[[-1.5, -23], [9.5, -23], [10.5, -16], [5.5, -9.5], [-0.5, -15]]], r), { fill: COL.trim, shadow: SHADOW, grain: 0.6, rim: null });
  c.fillStyle = COL.ink;
  c.beginPath(); c.arc(6.6, -20.6, 0.75, 0, 7); c.fill();
  cutSheet(c, pieces([[[-1, -24], [9.5, -24], [5.5, -31], [-2, -33.5], [-6.5, -30.5], [-1.5, -28]]], r), { fill: COL.coat, shadow: SHADOW, grain: 0.8, rim: { light: 'rgba(255,214,206,0.35)', dark: null, w: 1.2, x: 0.6, y: 0.6 } });
  cutSheet(c, pieces([[[-2.5, -25.5], [10.5, -25.5], [10.5, -22.3], [-2.5, -22.3]]], r), { fill: COL.trim, shadow: null, grain: 0.6, rim: null });
  c.fillStyle = COL.trim;
  c.beginPath(); c.arc(-6.6, -30.4, 2.3, 0, 7); c.fill();
  // the sleigh body over Santa's knees
  const shell = [[-38, -7], [-34, -4], [-30, 2], [18, 2], [26, -6], [33, -12.5], [38, -10.5], [36.5, -4], [30, 6], [24, 12], [-32, 12], [-37.5, 6]];
  cutSheet(c, pieces([shell], r, 0.25), { fill: COL.body, shadow: SHADOW, grain: 0.7, rim: RIM });
  strokeLines(c, [[[-30, 7], [22, 7]]], 1.1, 0.55);           // one pale strip of trim along the side
  return sc.canvas;
}

/**
 * Santa's silver gift, `S` units wide: silver paper with a shade side, a cranberry ribbon 5 units wide
 * with a bow, and a cream tag 9 x 12 with a silver star. Fixed size, never sized by an amount.
 */
export function buildGift(S) {
  const H = Math.round(S * 0.86 * 10) / 10, m = 10;
  const sc = sheetCanvas(S + m * 2, H + m * 2 + 6);
  const c = sc.ctx;
  c.translate(m, m + 6);
  const r = rng(1224 + Math.round(S));
  const d = S * 0.2, f = S - d;                               // the side face and the front face
  const front = [[0, d * 0.55], [f, d * 0.55], [f, H], [0, H]];
  const side = [[f, d * 0.55], [S, 0], [S, H - d * 0.55], [f, H]];
  const top = [[0, d * 0.55], [d, 0], [S, 0], [f, d * 0.55]];
  const shadow = { blur: 3, y: 1.5, color: 'rgba(0,2,10,0.6)' };
  cutSheet(c, facetPath(handCut([[0, d * 0.55], [d, 0], [S, 0], [S, H - d * 0.55], [f, H], [0, H]], r, { amp: 0.2, seg: 8, corner: 0.3 })), { fill: COL.silver, shadow, grain: 0.7, softGrain: true, rim: { w: 1 } });
  c.fillStyle = COL.shade; c.fill(facetPath(side));
  c.fillStyle = 'rgba(255,255,255,0.35)'; c.fill(facetPath(top));
  // the ribbon, 5 units wide, round the front, the side and the top
  const rw = 5, cx = f * 0.5, cy = d * 0.55 + (H - d * 0.55) * 0.5;
  c.fillStyle = COL.ribbon;
  c.fillRect(cx - rw / 2, d * 0.55, rw, H - d * 0.55);
  c.fillRect(0, cy - rw / 2, f, rw);
  c.beginPath(); c.moveTo(f, cy - rw / 2); c.lineTo(S, cy - rw / 2 - d * 0.55); c.lineTo(S, cy + rw / 2 - d * 0.55); c.lineTo(f, cy + rw / 2); c.closePath(); c.fill();
  c.beginPath(); c.moveTo(cx - rw / 2, d * 0.55); c.lineTo(cx - rw / 2 + d, 0); c.lineTo(cx + rw / 2 + d, 0); c.lineTo(cx + rw / 2, d * 0.55); c.closePath(); c.fill();
  // the bow: two loops and a knot on the top
  const bx = cx + d * 0.5, by = d * 0.25;
  c.save();
  c.shadowColor = 'rgba(0,2,10,0.5)'; c.shadowBlur = 2 * SN.getDPR(); c.shadowOffsetY = 1 * SN.getDPR();
  c.beginPath(); c.ellipse(bx - 3.6, by - 2.2, 3.8, 2.4, -0.5, 0, 7); c.ellipse(bx + 3.6, by - 2.2, 3.8, 2.4, 0.5, 0, 7); c.fill();
  c.restore();
  c.fillStyle = '#8E2530';
  c.beginPath(); c.arc(bx, by - 1.2, 1.6, 0, 7); c.fill();
  // the tag, 9 x 12 cream card on a string from the bow, with a silver star
  const tx = bx + 4.5, ty = by + 1;
  c.strokeStyle = 'rgba(243,234,211,0.8)'; c.lineWidth = 0.6;
  c.beginPath(); c.moveTo(bx + 1, by - 1); c.lineTo(tx + 3, ty + 1); c.stroke();
  c.save();
  c.translate(tx, ty);
  c.rotate(0.28);
  cutSheet(c, facetPath([[1.5, 0], [7.5, 0], [9, 1.5], [9, 12], [0, 12], [0, 1.5]]), { fill: COL.tag, shadow: { blur: 1.5, y: 1, color: 'rgba(0,2,10,0.5)' }, grain: 0.5, rim: null });
  c.fillStyle = COL.star; c.strokeStyle = COL.body; c.lineWidth = 0.6;
  const st = SN.starPath ? SN.starPath(4.5, 6.8, 3.4, 1.45, 5, null) : null;
  if (st) { c.fill(st); c.stroke(st); }
  c.restore();
  Object.assign(sc.canvas, { w0: S, h0: H, ox: m + S / 2, oy: m + 6 + H / 2 });
  return sc.canvas;
}
