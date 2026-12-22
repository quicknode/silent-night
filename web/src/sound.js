/* ==========================================================================
   Silent Night: sound
   --------------------------------------------------------------------------
   All synthesised with Web Audio, no samples, no worklets, no workers, and
   silent until the visitor turns it on. Master at -12 dB: this is something
   people leave on a second monitor. Everything is panned by where it happens
   on the stage.

   A music box plays three carols in turn, all public domain: "Silent Night"
   (Gruber, 1818), "Deck the Halls" (traditional Welsh) and "Jingle Bells"
   (Pierpont, 1857). It plays without stopping while the sound is on, phrase
   after phrase, with a breath of 2.5 s between carols. The market colours it:
   a busy tape plays it a little faster, and the phrase after a piece of coal
   is played on felt. (The first version played one phrase per parcel; on
   mainnet parcels are rare and the visitor heard almost no music.) A church
   bell tolls one fixed note (G3) for a liquidated house and silences the music
   while it does. The voices are section D of the spec.

   Buses: music, bells, fx and wind, each a GainNode into master. Master goes
   through a limiter (a compressor, the last node) into the destination. One
   shared ConvolverNode is the room.

   Time: every sound is scheduled on the audio clock. now() is ctx.currentTime
   unless a test sets sound.clock, which is how the module is rendered offline.
   Voices: at most 24 over everything. Each voice owns its nodes and stops and
   disconnects them when it ends.
   ========================================================================== */
const HZ = {
  F3: 174.61, G3: 196.0, C4: 261.63, D4: 293.66, E4: 329.63, G4: 392.0,
  B4: 493.88, C5: 523.25, D5: 587.33, E5: 659.25, F5: 698.46, Fs5: 739.99, G5: 783.99, A5: 880.0, B5: 987.77,
  C6: 1046.5, D6: 1174.66, E6: 1318.51, F6: 1396.91, G6: 1567.98, C7: 2093.0,
};
/* The carols. Each is a list of phrases of the same length (beats), with the length of a beat when
   the market is at rest (ms). Melody: pitch and length in beats, back to back (R is a rest). Bass:
   pitch and the beat it sounds on. All three are in C. */
const carol = (name, beats, ms, rows) => ({
  name, beats, ms,
  phrases: rows.map(([mel, bass]) => {
    const m = mel.split(' '), notes = [], b = bass.split(' '), basses = [];
    let at = 0;
    for (let i = 0; i < m.length; i += 2) { const d = Number(m[i + 1]); if (m[i] !== 'R') notes.push([HZ[m[i]], at, d]); at += d; }
    for (let i = 0; i < b.length; i += 2) basses.push([HZ[b[i]], Number(b[i + 1])]);
    return { notes, basses, len: at };
  }),
});
const SN_A = ['G5 1.5 A5 .5 G5 1 E5 3', 'C4 0 G3 3'], SN_B = ['A5 2 A5 1 C6 1.5 B5 .5 A5 1', 'F3 0 C4 3'];
const DH_A = ['G5 1.5 F5 .5 E5 1 D5 1 C5 1 D5 1 E5 1 C5 1', 'C4 0 G3 2 C4 4 G3 6'];
const DH_B = ['D5 .5 E5 .5 F5 .5 D5 .5 E5 1.5 D5 .5 C5 1 B4 1 C5 2', 'G3 0 G3 2 C4 4 G3 5 C4 6'];
const JB_A = ['E5 1 E5 1 E5 2 E5 1 E5 1 E5 2', 'C4 0 G3 2 C4 4 G3 6'], JB_B = ['E5 1 G5 1 C5 1.5 D5 .5 E5 4', 'C4 0 G3 2 C4 4 G3 6'];
const JB_C = ['F5 1 F5 1 F5 1.5 F5 .5 F5 1 E5 1 E5 1 E5 .5 E5 .5', 'F3 0 C4 2 C4 4 G3 6'];
export const TUNES = [
  carol('Silent Night', 6, 380, [                  // 6/8, the beat is a quaver
    SN_A, SN_A,
    ['D6 2 D6 1 B5 3', 'G3 0 D4 3'],
    ['C6 2 C6 1 G5 3', 'C4 0 G3 3'],
    SN_B, SN_A, SN_B, SN_A,
    ['D6 2 D6 1 F6 1.5 D6 .5 B5 1', 'G3 0 D4 3'],
    ['C6 3 E6 3', 'C4 0 G3 3'],
    ['C6 1 G5 1 E5 1 G5 1.5 F5 .5 D5 1', 'C4 0 G3 3'],
    ['C5 3 R 3', 'C4 0 E4 0 G4 0'],
  ]),
  carol('Deck the Halls', 8, 345, [                // 4/4, the beat is a crotchet, two bars to a phrase
    DH_A, DH_B, DH_A, DH_B,
    ['D5 1.5 E5 .5 F5 1 D5 1 E5 1.5 F5 .5 G5 1 D5 1', 'G3 0 D4 2 C4 4 G3 6'],
    ['E5 .5 Fs5 .5 G5 1 A5 .5 B5 .5 C6 1 B5 1 A5 1 G5 2', 'C4 0 D4 2 G3 4 D4 5 G3 6'],
    DH_A,
    ['A5 .5 A5 .5 A5 .5 A5 .5 G5 1.5 F5 .5 E5 1 D5 1 C5 2', 'F3 0 F3 2 C4 4 G3 5 C4 6'],
  ]),
  carol('Jingle Bells', 8, 330, [                  // the chorus, 4/4, two bars to a phrase
    JB_A, JB_B, JB_C,
    ['E5 1 D5 1 D5 1 E5 1 D5 2 G5 2', 'D4 0 D4 2 G3 4 G3 6'],
    JB_A, JB_B, JB_C,
    ['G5 1 G5 1 F5 1 D5 1 C5 4', 'G3 0 G3 2 C4 4 E4 4 G4 4'],
  ]),
];
const BREATH = 2.5;                                 // seconds of rest between one carol and the next
const BELLS = [                                   // partial, ratio to f, relative gain, decay to 0.001 in s
  [0.5, 0.35, 4.5], [1, 0.5, 3.0], [1.2, 0.35, 2.2], [1.5, 0.15, 1.6], [2, 0.4, 1.4], [3, 0.12, 0.8],
];
const BELL_STRIKE = 0.1;
const BELL_NORM = 1.3;                              // set from the measured peak of the unscaled sum (scripts: levels)
const SHAKE_CAL = 3.6;                              // the band-passes drop the noise a long way; this brings an accent to its level
const SHAKES = [2637, 3520, 4186, 5588];
const CAPS = { music: 8, bell: 6, pop: 1, sleigh: 1, gust: 1, fx: 5, wind: 1, buzz: 1 };
const MAX_VOICES = 24;
const db = (x) => Math.pow(10, x / 20);
const clamp = (v, a, b) => Math.max(a, Math.min(b, v));

/** One sounding thing. It owns its nodes, stops its sources, and disconnects everything when the last one ends. */
class Voice {
  constructor(snd, cat, t0, t1) {
    this.snd = snd; this.cat = cat; this.t0 = t0; this.t1 = t1;
    this.srcs = []; this.nodes = []; this.n = 0; this.dead = false; this.out = null;
  }
  keep(...nodes) { for (const n of nodes) this.nodes.push(n); return nodes[0]; }
  /** Schedule a source from a to b. A buffer source plays the buffer from off for b - a seconds. */
  src(node, a, b, off) {
    this.srcs.push(node); this.nodes.push(node); this.n++;
    node.onended = () => { if (--this.n <= 0) this.free(); };
    const open = !isFinite(b);                                        // a bed that runs until the page goes
    if (node.buffer !== undefined) { if (open) node.start(a, off || 0); else node.start(a, off || 0, Math.max(0.001, b - a)); }
    else { node.start(a); if (!open) node.stop(b); }
    return node;
  }
  /** Fade out from t over r seconds, or never start if it has not started. */
  release(t, r) {
    if (this.dead) return;
    if (t <= this.t0) {
      for (const s of this.srcs) { try { s.stop(0); } catch (e) { /* not started */ } }
      this.free();
      return;
    }
    const g = this.out && this.out.gain;
    if (g) { g.cancelScheduledValues(t); g.setValueAtTime(g.value, t); g.linearRampToValueAtTime(0, t + r); }
    for (const s of this.srcs) { try { s.stop(t + r); } catch (e) { /* already stopped */ } }
    this.t1 = Math.min(this.t1, t);                                   // a note in its 60 ms fade no longer counts toward the caps
  }
  free() {
    if (this.dead) return;
    this.dead = true;
    for (const n of this.nodes) { try { n.disconnect(); } catch (e) { /* already gone */ } }
    this.nodes.length = 0; this.srcs.length = 0;
    const i = this.snd.vlist.indexOf(this);
    if (i >= 0) this.snd.vlist.splice(i, 1);
  }
}

/* Master level. The recipe's starting mix was 0.25 (-12 dB), where one phrase of the carol measured
   -23 dBFS at the output: too faint on laptop speakers. 0.5 (-6 dB) raises everything together, so
   the balance between sounds is unchanged; the worst pile-up then reaches about -7 dBFS, where the
   limiter starts to work. This is the one number to turn if the whole thing is too quiet or too loud. */
const MASTER = 0.5;

export class Sound {
  /** new Sound() builds its own context on enable(). new Sound({ context }) uses that one (offline tests). */
  constructor(opt) {
    this.opt = opt || {};
    this.on = false;
    this.ctx = null;
    this.clock = null;                  // a test may set a function returning the time to schedule at
    this.tune = 0;                      // the carol the box is playing (index into TUNES)
    this.note = 0;                      // the phrase of that carol it plays next
    this.feltNext = false;              // the next phrase is played on felt (a piece of coal just landed)
    this.lastPop = 0;
    this.width = 1920;
    this.log = { bell: 0, pop: 0, tock: 0, thud: 0, chime: 0, rustle: 0, phrase: 0, gust: 0, star: 0, gift: 0 };
    this.vlist = [];                    // live and scheduled voices
    this.maxLive = 0;
    this.plist = [];                    // phrases scheduled and not yet finished: { idx, start, end, voices }
    this.gap = 5;                       // smoothed seconds between parcel landings
    this.beat = TUNES[0].ms;            // ms, the beat of the carol being played (set at its first phrase)
    this.lastLand = -Infinity;
    this.lastPlay = -Infinity;
    this.restUntil = 0;
    this.shutUntil = 0;
    this.quiet = false; this.qRest = false; this.qHide = false;
    this.santa = null;
    this.tmp = [];                      // panners handed out by out()
  }

  get voices() { return this.ctx ? this.liveAt(this.now()) : 0; }
  now() { return this.clock ? this.clock() : this.ctx.currentTime; }

  /** Must be called from a user gesture. */
  enable() {
    if (this.on) return true;
    if (!this.ctx) {
      const AC = this.opt.context ? null : (window.AudioContext || window.webkitAudioContext);
      if (!this.opt.context && !AC) return false;
      const ctx = (this.ctx = this.opt.context || new AC());
      this.offline = typeof ctx.startRendering === 'function';
      this.build(ctx);
      if (!this.offline && typeof document !== 'undefined') {
        document.addEventListener('visibilitychange', () => { if (this.on) this.setQuiet(document.hidden, false); });
      }
    }
    this.on = true;
    const ctx = this.ctx;
    if (!this.offline) { const p = ctx.resume(); if (p && p.catch) p.catch(() => {}); }
    const t = this.now();
    this.master.gain.cancelScheduledValues(t);
    this.master.gain.setValueAtTime(0, t);
    if (!this.quiet) this.master.gain.linearRampToValueAtTime(MASTER, t + 0.05);    // quick: the visitor must hear the notes at once
    if (!this.opt.noIntro) {                                          // the visitor must hear something at once
      this.box(HZ.G5, t + 0.02, { level: 0.08, bus: 'fx' });
      this.box(HZ.C6, t + 0.16, { level: 0.08, bus: 'fx' });
      this.restUntil = Math.max(this.restUntil, t + 0.7);            // the carol starts once the two notes have spoken
    }
    return true;
  }
  disable() {
    this.on = false;
    if (!this.ctx) return;
    this.cancelPhrases(this.now());
    this.santaStop();
    const t = this.now();
    this.master.gain.cancelScheduledValues(t);
    this.master.gain.setTargetAtTime(0, t, 0.08);
    if (!this.offline) setTimeout(() => { if (!this.on && this.ctx.state === 'running') this.ctx.suspend(); }, 600);
  }

  /** The graph: noise, buses, room, master, limiter, the wind bed and the buzz. */
  build(ctx) {
    this.master = ctx.createGain();
    this.master.gain.value = 0;
    const lim = (this.limiter = ctx.createDynamicsCompressor());
    lim.threshold.value = -8; lim.knee.value = 6; lim.ratio.value = 12; lim.attack.value = 0.003; lim.release.value = 0.25;
    this.master.connect(lim).connect(ctx.destination);
    this.bus = {};
    for (const k of ['music', 'bells', 'fx', 'wind']) { const g = (this.bus[k] = ctx.createGain()); g.connect(this.master); }
    this.mIn = ctx.createGain();                                   // the far-toll dip sits before the music bus, so it never fights the gate
    this.mIn.connect(this.bus.music);
    // the room: one convolver for everything, with its own sends
    this.room = ctx.createConvolver();
    this.room.normalize = true;
    this.room.buffer = this.impulse();
    const ret = (this.ret = ctx.createGain()); ret.gain.value = 1;
    this.room.connect(ret).connect(this.master);
    const send = (from, amount) => { const g = ctx.createGain(); g.gain.value = amount; if (from) from.connect(g); g.connect(this.room); return g; };
    send(this.bus.music, 0.2);
    send(this.bus.bells, 0.32);
    this.sendChime = send(null, 0.25);                             // star, chimes, gust: voices connect to it themselves
    this.noise = this.makeNoise(2, false);
    this.pink = this.makeNoise(4, true);
    // the wind bed: pink noise through a low-pass whose gain and cutoff follow abs(W)
    const wv = (this.windVoice = this.alloc('wind', this.now(), Infinity));
    const src = ctx.createBufferSource();
    src.buffer = this.pink; src.loop = true;
    this.windLp = ctx.createBiquadFilter(); this.windLp.type = 'lowpass'; this.windLp.frequency.value = 220; this.windLp.Q.value = 0.4;
    this.windGain = ctx.createGain(); this.windGain.gain.value = 0.02;
    src.connect(this.windLp).connect(this.windGain).connect(this.bus.wind);
    wv.keep(this.windLp, this.windGain); wv.src(src, this.now(), Infinity);
    // a critical house: a faint G1 (49 Hz) buzz that follows its light
    const bv = (this.buzzVoice = this.alloc('buzz', this.now(), Infinity));
    const buzz = ctx.createOscillator(); buzz.type = 'sawtooth'; buzz.frequency.value = 49;
    const blp = ctx.createBiquadFilter(); blp.type = 'lowpass'; blp.frequency.value = 320;
    this.buzzGain = ctx.createGain(); this.buzzGain.gain.value = 0;
    this.buzzPan = ctx.createStereoPanner ? ctx.createStereoPanner() : null;
    buzz.connect(blp).connect(this.buzzGain);
    (this.buzzPan ? this.buzzGain.connect(this.buzzPan) : this.buzzGain).connect(this.bus.fx);
    bv.keep(blp, this.buzzGain); if (this.buzzPan) bv.keep(this.buzzPan);
    bv.src(buzz, this.now(), Infinity);
  }
  /** 2 channels, 1.8 s, white noise times exp(-t / 0.42), each sample through a one-pole low-pass at 5000 Hz. */
  impulse() {
    const ctx = this.ctx, sr = ctx.sampleRate, n = Math.floor(sr * 1.8), buf = ctx.createBuffer(2, n, sr);
    const a = 1 - Math.exp((-2 * Math.PI * 5000) / sr);
    for (let c = 0; c < 2; c++) {
      const d = buf.getChannelData(c);
      let y = 0;
      for (let i = 0; i < n; i++) { y += a * ((Math.random() * 2 - 1) * Math.exp(-i / sr / 0.42) - y); d[i] = y; }
    }
    return buf;
  }
  makeNoise(secs, pink) {
    const ctx = this.ctx, buf = ctx.createBuffer(1, Math.floor(ctx.sampleRate * secs), ctx.sampleRate), d = buf.getChannelData(0);
    let b0 = 0, b1 = 0, b2 = 0;
    for (let i = 0; i < d.length; i++) {
      const w = Math.random() * 2 - 1;
      if (!pink) { d[i] = w; continue; }
      b0 = 0.99765 * b0 + w * 0.099046; b1 = 0.963 * b1 + w * 0.2965164; b2 = 0.57 * b2 + w * 1.0526913;
      d[i] = (b0 + b1 + b2 + w * 0.1848) * 0.22;
    }
    return buf;
  }

  /* ---- voices -------------------------------------------------------- */

  liveAt(t, cat) {
    let n = 0;
    for (const v of this.vlist) if (!v.dead && v.t0 <= t + 1e-9 && v.t1 > t && (!cat || v.cat === cat)) n++;
    return n;
  }
  /** Most voices at once, over [a, b), of a category (or all), counting those that start inside it. */
  peakIn(a, b, cat) {
    let m = this.liveAt(a, cat);
    for (const v of this.vlist) if (!v.dead && v.t0 > a && v.t0 < b && (!cat || v.cat === cat)) m = Math.max(m, this.liveAt(v.t0, cat));
    return m;
  }
  /** A voice slot of a category from t0 to t1, or null if the caps say no. Music makes room by releasing its oldest note. */
  alloc(cat, t0, t1) {
    this.vlist = this.vlist.filter((v) => !v.dead && v.t1 > this.now() - 0.5);
    if (cat === 'music') {
      for (let guard = 0; guard < 8 && this.peakIn(t0, t1, 'music') >= CAPS.music; guard++) {
        const old = this.vlist.filter((v) => !v.dead && v.cat === 'music' && v.t0 < t0 && v.t1 > t0).sort((a, b) => a.t0 - b.t0)[0];
        if (!old) return null;
        old.release(t0, 0.06);
      }
    } else if (this.peakIn(t0, t1, cat) >= CAPS[cat]) return null;
    if (this.peakIn(t0, t1) >= MAX_VOICES) return null;
    const v = new Voice(this, cat, t0, t1);
    this.vlist.push(v);
    this.maxLive = Math.max(this.maxLive, this.liveAt(t0));
    return v;
  }
  stats() {
    const t = this.now(), by = {};
    for (const k in CAPS) by[k] = this.liveAt(t, k);
    return { live: this.liveAt(t), by, max: this.maxLive, phrases: this.plist.length };
  }
  pan(x) { return clamp(((x / this.width) * 2 - 1) * 0.85, -0.85, 0.85); }
  /** Connect a voice's output to a bus, panned by x when given, with the room send (a node) when given. */
  route(v, bus, x, room) {
    const ctx = this.ctx;
    let n = v.out;
    if (room) n.connect(room);
    if (x != null && ctx.createStereoPanner) { const p = ctx.createStereoPanner(); p.pan.value = this.pan(x); n.connect(p); v.keep(p); n = p; }
    n.connect(bus);
  }
  /** A voice with a level gain as its output, routed. */
  vox(cat, t0, t1, level, bus, x, room) {
    const v = this.alloc(cat, t0, t1);
    if (!v) return null;
    v.out = v.keep(this.ctx.createGain());
    v.out.gain.value = level;
    this.route(v, this.bus[bus], x, room);
    return v;
  }
  /** Old API: a node to connect to, panned by where it happens. Its panner is disconnected a few seconds later. */
  out(x) {
    if (!this.ctx) return null;
    const ctx = this.ctx, t = this.now();
    for (let i = this.tmp.length - 1; i >= 0; i--) if (this.tmp[i].t < t - 10) { try { this.tmp[i].p.disconnect(); } catch (e) { /* gone */ } this.tmp.splice(i, 1); }
    if (x == null || !ctx.createStereoPanner) return this.bus.fx;
    const p = ctx.createStereoPanner();
    p.pan.value = this.pan(x);
    p.connect(this.bus.fx);
    this.tmp.push({ t, p });
    return p;
  }
  /** A burst of the shared noise through a filter and an envelope, as a voice. */
  burst(dur, type, freq, q, gain, x, rate, cat, tail) {
    const ctx = this.ctx, t = this.now();
    const v = this.vox(cat || 'fx', t, t + dur + (tail == null ? 0.03 : tail), 1, 'fx', x);
    if (!v) return null;
    const src = ctx.createBufferSource(), bp = v.keep(ctx.createBiquadFilter()), g = v.keep(ctx.createGain());
    src.buffer = this.noise;
    src.playbackRate.value = rate || 1;
    bp.type = type; bp.frequency.value = freq; bp.Q.value = q;
    g.gain.setValueAtTime(gain, t);
    g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
    src.connect(bp).connect(g).connect(v.out);
    v.src(src, t, t + dur + 0.02, Math.random() * 1.5);
    return v;
  }
  /** A sine from f0 to f1 (exponential over slide s) with its own envelope, into a voice's output. */
  tone(v, type, f0, f1, slide, t, att, peak, dec, stop) {
    const ctx = this.ctx, o = ctx.createOscillator(), g = v.keep(ctx.createGain());
    o.type = type; o.frequency.setValueAtTime(f0, t);
    if (f1 !== f0) o.frequency.exponentialRampToValueAtTime(f1, t + slide);
    g.gain.setValueAtTime(0.0001, t); g.gain.exponentialRampToValueAtTime(peak, t + att); g.gain.exponentialRampToValueAtTime(0.0001, t + dec);
    o.connect(g).connect(v.out);
    v.src(o, t, t + stop);
    return o;
  }

  /* ---- the music box ------------------------------------------------- */

  /**
   * One music box note at time t, level and voice as the recipe. bus 'music' (the default) is gated by the
   * church bell; 'fx' is for chimes that must not be, with the room send of star and chimes.
   */
  box(f, t, o) {
    if (!this.ctx) return null;
    const ctx = this.ctx, felt = !!o.felt, dec = o.dec || 2.2;
    const v = this.alloc('music', t, t + dec + 0.1);
    if (!v) return null;
    const out = (v.out = v.keep(ctx.createGain()));
    out.gain.value = o.level;
    const sum = v.keep(ctx.createGain());
    const part = (ratio, gain, d, att) => {
      const os = ctx.createOscillator(), g = v.keep(ctx.createGain());
      os.type = 'sine'; os.frequency.value = f * ratio;
      g.gain.setValueAtTime(0, t); g.gain.linearRampToValueAtTime(gain, t + att); g.gain.exponentialRampToValueAtTime(0.001, t + d);
      os.connect(g).connect(sum);
      v.src(os, t, t + d + 0.1);
    };
    part(1, 1.0, dec, 0.002);
    part(4, felt ? 0.06 : 0.18, 0.35, 0.002);
    const lp = v.keep(ctx.createBiquadFilter());
    lp.type = 'lowpass'; lp.frequency.value = felt ? 1800 : 7000; lp.Q.value = 0.5;
    if (felt) sum.connect(lp);
    else {
      part(6.27, 0.07, 0.12, 0.002);
      const ns = ctx.createBufferSource(), nb = v.keep(ctx.createBiquadFilter()), ng = v.keep(ctx.createGain());   // the pluck: 6 ms of noise
      ns.buffer = this.noise;
      nb.type = 'bandpass'; nb.frequency.value = 5000; nb.Q.value = 1;
      ng.gain.value = 0.03;
      ns.connect(nb).connect(ng).connect(sum);
      v.src(ns, t, t + 0.006, Math.random() * 1.5);
      const pk = v.keep(ctx.createBiquadFilter());                                   // the box: a little wood around 420 Hz
      pk.type = 'peaking'; pk.frequency.value = 420; pk.Q.value = 2; pk.gain.value = 3;
      sum.connect(pk).connect(lp);
    }
    lp.connect(out);
    if (o.bus === 'fx') this.route(v, this.bus.fx, o.x, this.sendChime);
    else out.connect(this.mIn);
    return v;
  }
  /** Schedule phrase idx of the current carol at time start with a beat of beat seconds. Returns its record. */
  play(idx, felt, start, beat) {
    const tune = TUNES[this.tune], ph = tune.phrases[idx], rec = { tune: this.tune, idx, start, end: start + tune.beats * beat, voices: [] };
    const dec = clamp(beat * 4.4, 1.3, 2.2);          // a faster carol rings shorter, so its notes do not pile up
    for (const [f, at] of ph.notes) { const v = this.box(f, start + at * beat, { felt, level: felt ? 0.09 : 0.11, dec }); if (v) rec.voices.push(v); }
    for (const [f, at] of ph.basses) { const v = this.box(f, start + at * beat, { felt, level: felt ? 0.035 : 0.045, dec: dec + 0.5 }); if (v) rec.voices.push(v); }
    this.plist.push(rec);
    this.log.phrase++;
    return rec;
  }
  /** Schedule the next phrase if the rules allow: rest, shut bus, queue of 2. t is the time of asking. */
  nextPhrase(felt, t) {
    if (t < this.restUntil || t < this.shutUntil) return null;
    this.plist = this.plist.filter((p) => p.end > t);
    const first = t + 0.12;
    const busy = this.plist.reduce((m, p) => Math.max(m, p.end), 0);
    let start = first;
    if (busy > first) {
      if (this.plist.filter((p) => p.start > t).length >= 2) return null;       // the queue holds two
      start = busy;                                                             // on the beat after the previous phrase ends
    }
    const tune = TUNES[this.tune], idx = this.note;
    // The tempo is chosen once for each carol, at its first phrase: up to a tenth faster on a busy
    // tape (parcels landing back to back), up to a tenth slower on a quiet one.
    if (idx === 0) this.beat = tune.ms * clamp(0.9 + 0.012 * this.gap, 0.9, 1.1);
    const rec = this.play(idx, felt, start, this.beat / 1000);
    this.lastPlay = Math.max(this.lastPlay, start);
    if (idx === tune.phrases.length - 1) { this.note = 0; this.tune = (this.tune + 1) % TUNES.length; this.restUntil = rec.end + BREATH; }
    else this.note = idx + 1;
    return rec;
  }
  /** Keeps the box turning. Called a few times a second: when the phrase being played has under 0.7 s left, or none is, the next is scheduled on its beat. */
  keep(t) {
    if (t < this.restUntil || t < this.shutUntil) return;
    let busy = 0;
    for (const p of this.plist) if (p.end > busy) busy = p.end;
    if (busy - t > 0.7) return;
    if (this.nextPhrase(this.feltNext, t)) this.feltNext = false;
  }
  /** Stop everything the box has not finished, and put the counter back at the earliest phrase that was cut. */
  cancelPhrases(t) {
    let back = null;
    for (const p of this.plist) {
      if (p.end <= t) continue;
      for (const v of p.voices) v.release(t, 0.06);
      if (!back || p.start < back.start) back = p;
    }
    if (back) { this.tune = back.tune; this.note = back.idx; this.restUntil = 0; }
    this.plist = [];
  }
  /** The music bus to silence: 40 ms time constant, exact silence at 200 ms, shut until t + hold, then open over 600 ms. */
  shut(t, hold) {
    const g = this.bus.music.gain;
    g.cancelScheduledValues(t);
    g.setTargetAtTime(0, t, 0.04);
    g.setValueAtTime(0, t + 0.2);
    g.setValueAtTime(0, t + hold);
    g.linearRampToValueAtTime(1, t + hold + 0.6);
    this.shutUntil = Math.max(this.shutUntil, t + hold);
  }
  /** The music bus 6 dB down for 1.5 s. Nothing is cancelled. */
  dip(t) {
    const g = this.mIn.gain;
    g.cancelScheduledValues(t);
    g.setTargetAtTime(0.5, t, 0.03);
    g.setValueAtTime(0.5, t + 1.5);
    g.linearRampToValueAtTime(1, t + 1.8);
  }

  /**
   * A parcel landed: its landing sound. kind is 'present' or 'coal'. The carol plays on by itself (keep());
   * the phrase after a piece of coal is played on felt, the one after a present on the bright comb.
   * size is the parcel's width in stage units.
   */
  land(kind, x, size) {
    if (!this.on || this.quiet) return;
    const t = this.now(), coal = kind !== 'present';
    if (coal) this.thud(x); else this.tock(size, x);
    if (this.lastLand > -Infinity) this.gap = 0.5 * this.gap + 0.5 * Math.min(60, t - this.lastLand);
    this.lastLand = t;
    this.feltNext = coal;
  }
  /** A chimney puff of usd. Large ones (100,000 or more) breathe. */
  puff(usd, x) {
    if (!this.on || this.quiet) return;
    const t = this.now();
    if (usd >= 100_000) {
      const ctx = this.ctx, v = this.vox('fx', t, t + 0.2, 1, 'fx', x);
      if (v) {
        const src = ctx.createBufferSource(), lp = v.keep(ctx.createBiquadFilter()), g = v.keep(ctx.createGain());
        src.buffer = this.pink;
        lp.type = 'lowpass'; lp.frequency.value = 700;
        g.gain.setValueAtTime(0.0001, t); g.gain.linearRampToValueAtTime(0.053, t + 0.02); g.gain.exponentialRampToValueAtTime(0.0001, t + 0.18);   // 0.053 on the pink noise: a mean peak of 0.03
        src.connect(lp).connect(g).connect(v.out);
        v.src(src, t, t + 0.18, Math.random() * 3);
      }
    }
  }

  /* ---- the bell ------------------------------------------------------ */

  /**
   * The church bell. voice 1 = a house, 0.6 = a far light, 0.45 = a liquidation outside the village (stage.strike);
   * tolls 1 and 2 pass voice * 0.55^toll. A house rings G3, the others G4 with all decays halved. The strike (toll 0)
   * and the swing-backs are all house tolls to the music: the bus goes to silence for 5 s after the last one.
   */
  bell(voice, ntl, toll, x) {
    if (!this.on || this.quiet) return;
    const t = this.now(), base = voice / Math.pow(0.55, toll || 0);
    const kind = base >= 0.95 ? 'house' : base >= 0.52 ? 'far' : 'out';
    if (kind === 'house') {
      this.cancelPhrases(t);
      this.shut(t, 5);
      const sg = this.sleighDip && this.sleighDip.gain;
      if (sg) { sg.cancelScheduledValues(t); sg.setTargetAtTime(db(-12), t, 0.05); sg.setValueAtTime(db(-12), t + 4); sg.linearRampToValueAtTime(1, t + 4.5); }
    } else this.dip(t);
    // bigger liquidations ring louder
    const size = ntl ? Math.max(0.35, Math.min(1, 0.45 + 0.2 * Math.log10(Math.max(1, ntl) / 100_000))) : 0.6;
    const swing = toll === 1 ? db(-8) : toll === 2 ? db(-14) : 1;
    const level = (kind === 'house' ? 0.5 * size : kind === 'far' ? 0.07 : 0.04) * swing;
    const f = kind === 'house' ? HZ.G3 : HZ.G4, half = kind === 'house' ? 1 : 0.5;
    const ctx = this.ctx, longest = 4.5 * half;
    const v = this.vox('bell', t, t + longest + 0.2, 1, 'bells', x);
    if (!v) return;
    for (const [r, gain, dec] of BELLS) {
      const o = ctx.createOscillator(), g = v.keep(ctx.createGain()), d = dec * half;
      o.type = 'sine'; o.frequency.value = f * r;
      g.gain.setValueAtTime(0, t); g.gain.linearRampToValueAtTime((gain * level) / BELL_NORM, t + 0.004); g.gain.exponentialRampToValueAtTime(0.001 * level, t + d);
      o.connect(g).connect(v.out);
      v.src(o, t, t + d + 0.1);
    }
    const ns = ctx.createBufferSource(), nb = v.keep(ctx.createBiquadFilter()), ng = v.keep(ctx.createGain());   // the strike
    ns.buffer = this.noise;
    nb.type = 'bandpass'; nb.frequency.value = 2500; nb.Q.value = 1.5;
    ng.gain.value = (BELL_STRIKE * level) / BELL_NORM;
    ns.connect(nb).connect(ng).connect(v.out);
    v.src(ns, t, t + 0.012, Math.random() * 1.5);
    this.log.bell++;
  }
  /** A soft tap: a snowball on the bell tower. Never the liquidation toll. */
  bellTap(x) {
    if (!this.on || this.quiet) return;
    const t = this.now(), v = this.vox('fx', t, t + 0.8, 1, 'fx', x);
    if (!v) return;
    this.tone(v, 'sine', 1046.5, 1046.5, 0, t, 0.003, 0.09, 0.7, 0.75);
  }

  /* ---- the events ---------------------------------------------------- */

  /** Bulb pop: a 30 ms noise burst through a 2 kHz band-pass, plus a tick. One per 30 ms. */
  pop(x) {
    if (!this.on || this.quiet) return;
    const t = this.now();
    if (t - this.lastPop < 0.03) return;
    this.lastPop = t;
    const v = this.burst(0.03, 'bandpass', 2000, 1.2, 0.4, x, 1, 'pop', 0);
    if (!v) return;
    const o = this.ctx.createOscillator(), g = v.keep(this.ctx.createGain());
    o.type = 'square'; o.frequency.value = 3200;
    g.gain.setValueAtTime(0.05, t); g.gain.exponentialRampToValueAtTime(0.0001, t + 0.008);
    o.connect(g).connect(v.out);
    v.src(o, t, t + 0.012);
    this.log.pop++;
  }
  /** A present lands: a wooden tock, pitch by size, and the soft G6 chime that says it was a gift. */
  tock(size, x) {
    if (!this.on || this.quiet) return;
    const t = this.now(), v = this.vox('fx', t, t + 0.7, 1, 'fx', x);
    if (!v) return;
    const o = this.ctx.createOscillator(), g = v.keep(this.ctx.createGain());
    o.type = 'triangle';
    o.frequency.setValueAtTime(1150 - Math.min(1, ((size || 8) - 8) / 16) * 520, t);
    o.frequency.exponentialRampToValueAtTime(420, t + 0.07);
    g.gain.setValueAtTime(0.0001, t); g.gain.exponentialRampToValueAtTime(0.12, t + 0.002); g.gain.exponentialRampToValueAtTime(0.0001, t + 0.09);
    o.connect(g).connect(v.out); v.src(o, t, t + 0.1);
    const c = this.ctx.createOscillator(), cg = v.keep(this.ctx.createGain());
    c.type = 'sine'; c.frequency.value = HZ.G6;
    cg.gain.setValueAtTime(0.0001, t); cg.gain.exponentialRampToValueAtTime(0.04, t + 0.01); cg.gain.exponentialRampToValueAtTime(0.0001, t + 0.61);
    c.connect(cg); cg.connect(v.out); cg.connect(this.sendChime);
    v.src(c, t, t + 0.65);
    this.log.tock++;
  }
  /** Coal, or a snowball: a dull thud, C3 down to C2 in 120 ms. */
  thud(x, soft) {
    if (!this.on || this.quiet) return;
    const t = this.now(), v = this.vox('fx', t, t + 0.2, 1, 'fx', x);
    if (!v) return;
    this.tone(v, 'sine', 130.81, 65.41, 0.12, t, 0.004, soft ? 0.1 : 0.18, 0.16, 0.18);
    if (soft) this.burst(0.09, 'lowpass', 900, 0.5, 0.07, x);
    this.log.thud++;
  }
  /** A wreath goes up or comes down: a soft rustle. */
  rustle(x) {
    if (!this.on || this.quiet) return;
    this.burst(0.16, 'highpass', 3200, 0.6, 0.05, x, 0.8);
    this.log.rustle++;
  }
  /** A new wallet moves in: G5, C6, E6, 160 ms apart, in the bright voice, as its bulbs light. */
  arrive(x) {
    if (!this.on || this.quiet) return;
    const t0 = this.now() + 0.6;
    [HZ.G5, HZ.C6, HZ.E6].forEach((f, i) => this.box(f, t0 + i * 0.16, { level: 0.06, bus: 'fx', x }));
    this.log.chime++;
  }
  chime(x) { this.arrive(x); }                                   // the old name
  /** A $250,000 market order: three wind-chime notes, rising for a buy (side > 0), falling for a sell. One at a time. */
  gust(side, x) {
    if (!this.on || this.quiet) return;
    const t = this.now(), notes = side >= 0 ? [HZ.C6, HZ.E6, HZ.G6] : [HZ.G6, HZ.E6, HZ.C6];
    const v = this.vox('gust', t, t + 0.18 + 1.35, 1, 'fx', x, this.sendChime);
    if (!v) return;
    notes.forEach((f, i) => {
      const s = t + i * 0.09, g = v.keep(this.ctx.createGain());
      g.gain.setValueAtTime(0, s); g.gain.linearRampToValueAtTime(0.035, s + 0.003); g.gain.exponentialRampToValueAtTime(0.00004, s + 1.2);
      g.connect(v.out);
      for (const [r, a] of [[1, 1], [2.76, 0.3]]) {
        const o = this.ctx.createOscillator(), og = v.keep(this.ctx.createGain());
        o.type = 'sine'; o.frequency.value = f * r; og.gain.value = a;
        o.connect(og).connect(g);
        v.src(o, s, s + 1.25);
      }
    });
    this.log.gust++;
  }
  /** A falling star: one sine from C7 down to C6 in 600 ms. */
  star(x) {
    if (!this.on || this.quiet) return;
    const t = this.now(), v = this.vox('fx', t, t + 1, 1, 'fx', x, this.sendChime);
    if (!v) return;
    const o = this.ctx.createOscillator(), g = v.keep(this.ctx.createGain());
    o.type = 'sine';
    o.frequency.setValueAtTime(2093.0, t); o.frequency.exponentialRampToValueAtTime(1046.5, t + 0.6);
    g.gain.setValueAtTime(0.0001, t); g.gain.exponentialRampToValueAtTime(0.04, t + 0.01); g.gain.exponentialRampToValueAtTime(0.001, t + 0.9);
    o.connect(g).connect(v.out); v.src(o, t, t + 0.95);
    this.log.star++;
  }
  /** Santa's gift lands: a tock, then C6 E6 G6 C7, 70 ms apart. It does not advance the carol. */
  gift(x) {
    if (!this.on || this.quiet) return;
    this.tock(14, x);
    const t = this.now() + 0.1;
    [HZ.C6, HZ.E6, HZ.G6, HZ.C7].forEach((f, i) => this.box(f, t + i * 0.07, { level: 0.1, bus: 'fx', x }));
    this.log.gift++;
  }
  /** The lights come on, at the opening or after a room switch: eight notes up the scale over 2.2 s, then the chord. */
  lightsOn() {
    if (!this.on || this.quiet) return;
    const t = this.now() + 0.05;
    this.cancelPhrases(t);                                            // the run is heard alone; the carol takes up again after the chord
    this.restUntil = Math.max(this.restUntil, t + 3.4);
    [HZ.C5, HZ.D5, HZ.E5, HZ.G5, HZ.A5, HZ.C6, HZ.D6, HZ.E6].forEach((f, i) => this.box(f, t + i * 0.275, { level: 0.06, bus: 'fx' }));
    [HZ.C5, HZ.E5, HZ.G5, HZ.C6].forEach((f) => this.box(f, t + 2.2, { level: 0.05, bus: 'fx' }));
  }
  /** Waking from rest: C5 then G5, 180 ms apart. */
  wake() {
    if (!this.on || this.quiet) return;
    const t = this.now() + 0.05;
    this.box(HZ.C5, t, { level: 0.06, bus: 'fx' });
    this.box(HZ.G5, t + 0.18, { level: 0.06, bus: 'fx' });
  }
  /** The room is being switched: the music to silence in 200 ms, the carol back to its first phrase. Call lightsOn() when the new lights come. */
  roomSwitch() {
    if (!this.on || this.quiet) return;
    const t = this.now();
    this.cancelPhrases(t);
    this.tune = 0; this.note = 0; this.feltNext = false; this.restUntil = 0; this.lastPlay = -Infinity; this.lastLand = -Infinity;
    this.shut(t, 3);
  }
  /**
   * Resting (resting true) or a hidden tab (resting false): master to 0 in 300 ms, then suspend. Coming back:
   * resume, up over 600 ms, and the wake notes if it was a rest. Quiet while either is on.
   */
  setQuiet(on, resting) {
    if (resting) this.qRest = !!on; else this.qHide = !!on;
    const q = !!(this.qRest || this.qHide);
    if (q === this.quiet) return;
    this.quiet = q;
    if (!this.ctx) return;
    const t = this.now(), g = this.master.gain;
    if (q) {
      this.cancelPhrases(t);
      this.santaStop();
      if (!this.on) return;
      g.cancelScheduledValues(t);
      g.setTargetAtTime(0, t, 0.075);
      g.setValueAtTime(0, t + 0.3);
      if (!this.offline) setTimeout(() => { if (this.quiet && this.ctx.state === 'running') this.ctx.suspend(); }, 330);
    } else if (this.on) {
      if (!this.offline) { const p = this.ctx.resume(); if (p && p.catch) p.catch(() => {}); }
      const t2 = this.now();
      g.cancelScheduledValues(t2);
      g.setValueAtTime(0, t2);
      g.linearRampToValueAtTime(MASTER, t2 + 0.6);
      if (resting) this.wake();
    }
  }
  /** Called a few times a second with the wind and the brightest critical house. */
  ambient(absWind, critLevel, critX) {
    if (!this.on || this.quiet) return;
    const t = this.now();
    this.keep(t);
    this.windGain.gain.setTargetAtTime(0.02 + Math.min(1, absWind / 1100) * 0.18, t, 0.25);
    this.windLp.frequency.setTargetAtTime(180 + absWind * 1.5, t, 0.25);
    this.buzzGain.gain.setTargetAtTime(critLevel > 0 ? 0.004 + 0.012 * critLevel : 0, t, 0.05);
    if (this.buzzPan && critX != null) this.buzzPan.pan.setTargetAtTime(this.pan(critX), t, 0.1);
  }

  /* ---- Santa's sleigh bells ------------------------------------------ */

  /** Santa comes on screen: sleigh bells fade in over 1.5 s and run until santaStop(). */
  santaStart(x) {
    if (!this.on || this.santa) return;
    const ctx = this.ctx, t = this.now(), v = this.alloc('sleigh', t, Infinity);
    if (!v) return;
    const env = v.keep(ctx.createGain());
    env.gain.setValueAtTime(0, t); env.gain.linearRampToValueAtTime(1, t + 1.5);
    this.sleighDip = v.keep(ctx.createGain());
    this.sleighPan = ctx.createStereoPanner ? v.keep(ctx.createStereoPanner()) : null;
    env.connect(this.sleighDip);
    (this.sleighPan ? this.sleighDip.connect(this.sleighPan) : this.sleighDip).connect(this.bus.fx);
    if (this.sleighPan && x != null) this.sleighPan.pan.value = this.pan(x);
    v.out = env;
    this.santa = { v, env, next: t + 0.02, k: 0, timer: 0 };
    this.sleighTick(t + 0.4);
    if (!this.offline) this.santa.timer = setInterval(() => this.sleighTick(this.now() + 0.4), 100);
  }
  /** Where Santa is, 0 to the stage width: the bells pan with him. */
  santaMove(x) {
    if (this.santa && this.sleighPan) this.sleighPan.pan.setTargetAtTime(this.pan(x), this.now(), 0.1);
  }
  /** Santa leaves: the bells fade out over 1.5 s. */
  santaStop() {
    const s = this.santa;
    if (!s) return;
    this.santa = null;
    clearInterval(s.timer);
    const t = this.now();
    s.env.gain.cancelScheduledValues(t);
    s.env.gain.setTargetAtTime(0, t, 0.375);
    s.env.gain.setValueAtTime(0, t + 1.6);
    s.v.t1 = t + 1.7;
    if (!this.offline) setTimeout(() => s.v.free(), 1800);
  }
  /** Schedule the shakes up to time upTo: 5.5 a second, each off by up to 8 ms, accents 1, 0.55, 0.8, 0.55. */
  sleighTick(upTo) {
    const s = this.santa;
    if (!s) return;
    const ctx = this.ctx, acc = [1, 0.55, 0.8, 0.55];
    while (s.next < upTo) {
      const t = Math.max(this.now(), s.next + (Math.random() * 16 - 8) / 1000), peak = 0.06 * acc[s.k++ % 4] * SHAKE_CAL;
      s.next += 1 / 5.5;
      const src = ctx.createBufferSource(), env = ctx.createGain(), sum = ctx.createGain(), all = [src, env, sum];
      src.buffer = this.noise;
      env.gain.setValueAtTime(1, t); env.gain.setValueAtTime(1, t + 0.045); env.gain.exponentialRampToValueAtTime(0.001, t + 0.165);   // 45 ms of noise, 120 ms of decay
      sum.gain.value = peak;
      src.connect(env);
      for (const f of SHAKES) { const bp = ctx.createBiquadFilter(); bp.type = 'bandpass'; bp.frequency.value = f; bp.Q.value = 25; env.connect(bp).connect(sum); all.push(bp); }
      sum.connect(s.env);
      src.onended = () => { for (const n of all) { try { n.disconnect(); } catch (e) { /* gone */ } } };
      src.start(t, Math.random() * 1.5, 0.165);
    }
  }
}
