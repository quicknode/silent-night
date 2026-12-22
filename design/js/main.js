/* ==========================================================================
   Silent Night: style frame boot
   --------------------------------------------------------------------------
   URL flags
     ?state=calm   the key frame (default)
     ?state=dark   a bad hour: six houses dark, one critical, one liquidation
                   caught 0.3 s after the light went out
     &still=1      render one deterministic frame and stop (use for captures)
     &hover=0      hide the hover card
     &hud=0        scene only
     &dpr=2        force a device pixel ratio
     &bench=1      time step + draw over a few hundred frames and log it (profiling aid)
     &debug=1      log each house's row, x, state and light level (layout aid)

   Without still=1 the frame runs live and you can touch it:
     drag a light string, click anywhere to throw a snowball,
     press G for a gust from the west, Shift+G for one from the east.
   ========================================================================== */
(function () {
  'use strict';
  const SN = window.SN;
  const q = new URLSearchParams(location.search);
  const scenario = q.get('state') === 'dark' ? 'dark' : 'calm';
  const still = q.get('still') === '1';

  const FONTS = [
    '600 20px "Fraunces"', 'italic 500 20px "Fraunces"', '900 20px "Fraunces"',
    '500 12px "Jost"', '600 12px "Jost"', '400 12px "Jost"', '400 12px "DM Mono"',
  ];

  async function boot() {
    try { await Promise.all(FONTS.map((f) => document.fonts.load(f, 'Silent Night 0123'))); } catch (e) { /* fall back to system faces */ }

    const dpr = parseFloat(q.get('dpr')) || Math.min(window.devicePixelRatio || 1, 2);
    SN.setDPR(dpr);
    SN.initGrain();

    const canvas = document.getElementById('stage');
    canvas.width = SN.STAGE.W * dpr;
    canvas.height = SN.STAGE.H * dpr;

    const t0 = performance.now();
    const world = SN.buildWorld(scenario);
    const stage = new SN.Stage(canvas, world, {});
    const buildMs = performance.now() - t0;
    window.stage = stage;

    // let the snow fall and the mobile find its swing before the first frame
    stage.baseWind = stage.wind = scenario === 'dark' ? -430 : 70;   // a sell-off blows in from the east
    for (let i = 0; i < 150; i++) stage.step(1 / 60);
    if (scenario === 'dark') darkMoment(stage);

    if (q.get('hud') !== '0' && SN.buildHud) SN.buildHud(stage, { hover: q.get('hover') !== '0' });
    stage.draw();
    document.documentElement.classList.add('ready');
    if (q.get('bench')) {
      // Rough cost of one frame (step + draw), then the same with one group of work removed.
      // Readback forces the raster to finish. Headless numbers: use them as ratios, not as fps.
      const time = () => {
        const n = 30, b0 = performance.now();
        for (let i = 0; i < n; i++) { stage.step(1 / 60); stage.draw(); }
        stage.ctx.getImageData(0, 0, 1, 1);
        return (performance.now() - b0) / n;
      };
      const without = (names) => {
        const keep = names.map((k) => stage[k]);
        names.forEach((k) => { stage[k] = function () {}; });
        const ms = time();
        names.forEach((k, i) => { stage[k] = keep[i]; });
        return ms;
      };
      const full = time();
      const out = {
        full, noSnow: without(['drawFlakes', 'drawNearFlakes']), noSheets: without(['drawSheet', 'drawFarLights']),
        noLights: without(['drawHouseLight', 'drawString', 'drawPool', 'drawSmoke', 'drawDoorstep']), noSim: without(['stepStrings', 'stepSnow']),
      };
      console.log(`BENCH dpr ${dpr} build ${buildMs.toFixed(0)} ms | ` + Object.keys(out).map((k) => `${k} ${out[k].toFixed(2)}`).join(' | '));
    }
    if (q.get('debug')) console.log('HOUSES ' + JSON.stringify(stage.houses.map((h) => [h.wallet.id, h.wallet.row, Math.round(h.wallet.x), h.wallet.state, h.sp.kind, h.wallet.label, !!h.ember, h.light && h.light.level.toFixed(2), h.light && h.light.ember])));

    if (!still && SN.attachPlay) SN.attachPlay(stage);
    if (!still) {
      let last = performance.now();
      const tick = (now) => {
        const dt = Math.min(0.033, (now - last) / 1000);
        last = now;
        stage.step(dt);
        if (SN.tickHud) SN.tickHud(stage, dt);
        stage.draw();
        requestAnimationFrame(tick);
      };
      requestAnimationFrame(tick);
    }
  }

  /* The dramatic frame: the largest wallet in the village was liquidated 0.3 s ago. */
  function darkMoment(stage) {
    const r = SN.rng(666);
    const victim = stage.houses.find((h) => h.wallet.state === 'liquidating');
    const critical = stage.houses.find((h) => h.wallet.state === 'critical');

    if (victim) {
      // bulbs pop in sequence along the string: most are gone, one is bursting now
      const all = [];
      victim.ropes.forEach((rp) => rp.bulbs.forEach((b, i) => { if (b) all.push({ b, n: rp.nodes[i] }); }));
      const front = Math.floor(all.length * 0.62);
      all.forEach((it, i) => {
        if (i > front) return;
        it.b.popped = true;
        const fresh = front - i;                       // 0 = bursting now
        if (fresh === 0) stage.sparks.push({ kind: 'pop', x: it.n.x, y: it.n.y + 3, vx: 0, vy: 0 });
        const n = fresh < 4 ? 6 - fresh : 1;
        const age = 0.03 + fresh * 0.05;               // seconds since this bulb went
        for (let k = 0; k < n; k++) {
          const a = r.range(-Math.PI * 0.95, -0.05), v = r.range(70, 250);
          const vx = Math.cos(a) * v, vy = Math.sin(a) * v + 520 * age;
          stage.sparks.push({ x: it.n.x + Math.cos(a) * v * age, y: it.n.y + 3 + Math.sin(a) * v * age + 260 * age * age, vx, vy, shard: k % 2 === 0, k: 0.9 });
        }
      });
      victim.override = { level: 0.3, ember: 1, hue: 'red' };
      // the string lets go at the far eave and starts to fall
      const last = victim.ropes[victim.ropes.length - 1];
      last.nodes[last.nodes.length - 1].pin = false;
      for (let i = 0; i < 10; i++) stage.stepStrings(1 / 60, stage.wind);
      // the jolt shakes snow off the far slope
      const slope = victim.anchors.roofSlopes[victim.anchors.roofSlopes.length - 1];
      for (let i = 0; i < 9; i++) {
        const u = r.range(0.35, 1.05);
        stage.sparks.push({ kind: 'snow', i, x: slope[0][0] + (slope[1][0] - slope[0][0]) * u + r.jit(5), y: slope[0][1] + (slope[1][1] - slope[0][1]) * u + r.range(2, 26) * u,
          vx: 60, vy: 120, rot: r.range(0, 6.28), k: r.range(0.45, 1.1) });
      }
      // shockwave, 0.3 s old
      const top = victim.anchors.top;
      stage.shock = { x: victim.wallet.x, y: (victim.wallet.baseY + top[1]) / 2, t0: stage.t - 0.3, speed: 900 };
      stage.victim = victim;
    }
    if (critical) {
      critical.override = { level: 1, ember: 0.7, hue: 'red', hot: 1 };
      critical.ropes.forEach((rp) => rp.nodes.forEach((n, i) => {
        if (!rp.bulbs[i]) return;
        for (let k = 0; k < 3; k++) {
          const a = r.range(0.15, Math.PI - 0.15), v = r.range(50, 190), age = r.range(0.04, 0.3);
          stage.sparks.push({ x: n.x + Math.cos(a) * v * age + stage.wind * 0.05 * age, y: n.y + 4 + Math.sin(a) * v * age + 200 * age * age, vx: Math.cos(a) * v + stage.wind * 0.1, vy: Math.sin(a) * v + 400 * age, k: r.range(0.6, 1.2) });
        }
      }));
    }
    stage.bell = { t0: stage.t };   // the bell is at the top of its first swing
  }

  boot();
})();
