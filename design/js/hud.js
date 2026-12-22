/* ==========================================================================
   Silent Night: HUD
   --------------------------------------------------------------------------
   The HUD is DOM, not canvas: it is text, lists and one input, and it must
   stay crisp and selectable. It borrows the box's logic so it does not read
   as a dashboard laid over a picture:

     top     paper tags hanging from the mat on threads (they sway with wind)
     left    the hover card: a tag tied to the hovered house by a thread
     bottom  the stage apron: Quicknode lockup, five footlights (one per data
             product, they glint when data lands), the ticker, search, sound

   All copy lives in this file. No em dashes. "Quicknode", never "QuickNode".
   ========================================================================== */
(function (root) {
  'use strict';
  const SN = root.SN;
  const { P, STAGE, fmtUsd, fmtPx } = SN;

  const QN_MARK = 'M 7.021 5.492 C 4.398 8.438 2.872 12.401 2.872 16.959 C 2.872 26.514 9.559 33.451 19.051 33.899 L 20.03 33.924 L 40 33.924 L 40 33.438 L 33.263 29.296 C 33.263 29.296 32.924 29.192 32.908 28.804 C 32.902 28.65 32.95 28.542 33.052 28.426 C 35.672 25.479 37.198 21.52 37.198 16.965 C 37.198 7.41 30.511 0.473 21.02 0.025 L 20.03 0 L 0 0 L 0 0.486 L 6.82 4.637 C 6.82 4.637 7.098 4.729 7.156 5.047 C 7.203 5.303 7.021 5.495 7.021 5.495 M 7.963 16.962 C 7.963 9.489 12.916 4.621 20.046 4.621 C 27.176 4.621 32.13 9.489 32.13 16.962 C 32.13 24.435 27.176 29.303 20.046 29.303 C 12.916 29.303 7.963 24.435 7.963 16.962 Z';

  const el = (tag, cls, html) => { const e = document.createElement(tag); if (cls) e.className = cls; if (html != null) e.innerHTML = html; return e; };
  const bandOf = (d) => (d == null ? 'dark' : d < 3 ? 'critical' : d < 8 ? 'danger' : d < 15 ? 'uneasy' : 'calm');

  /** A row of small bulbs: how much light a wallet has left. */
  function bulbMeter(dist, n, max) {
    const lit = dist == null ? 0 : Math.max(1, Math.round(Math.min(1, dist / max) * n));
    const band = bandOf(dist);
    let s = `<span class="bulbs ${band}">`;
    for (let i = 0; i < n; i++) s += `<i class="${i < lit ? 'on' : ''}"></i>`;
    return s + '</span>';
  }

  /** Something hanging from the mat on one or two threads. */
  function hang(x, len, width, threads, angle) {
    const h = el('div', 'hang');
    h.style.cssText = `left:${x}px;width:${width}px;--len:${len}px;--a:${angle || 0}deg`;
    threads.forEach((tx) => { const t = el('i', 'thread'); t.style.left = tx + 'px'; h.appendChild(t); });
    return h;
  }

  function buildHud(stage, opt) {
    const hud = document.getElementById('hud');
    const world = stage.world;
    hud.innerHTML = '';
    hud.style.setProperty('--grain', `url(${SN.grainTile('frame').toDataURL()})`);
    const dark = world.scenario === 'dark';
    const lean = dark ? -1.1 : 0.25; // degrees: tags lean with the wind (stat tags cap at 1.5, placards at 0.6)

    /* ---- tagline: the three-second read ---- */
    const tag = el('p', 'tagline', 'Every light is a live trader on Hyperliquid.<br>When one is liquidated, the light goes out.');
    hud.appendChild(tag);

    /* ---- closest to dark (hangs lowest, behind the stat tags) ---- */
    const board = hang(1556, 152, 310, [26, 284], lean * 0.5);
    let rows = '';
    world.closest.forEach((w, i) => {
      const band = bandOf(w.dist);
      rows += `<li class="${band}">
        <span class="rank">${i + 1}</span>
        <span class="who"><b>${w.label}</b><em>${w.coin} ${w.side} · ${w.lev}x · ${fmtUsd(w.ntl)}</em></span>
        <span class="pct"><b>${w.dist.toFixed(1)}%</b>${bulbMeter(w.dist, 5, 15)}</span>
      </li>`;
    });
    board.appendChild(el('div', 'tag board', `
      <div class="tag-face two-eye">
        <h2>Closest to dark</h2>
        <p class="sub">distance to liquidation</p>
        <ol>${rows}</ol>
      </div>`));
    hud.appendChild(board);

    /* ---- four stat tags ---- */
    const stats = [
      ['Lights on', world.stats.on.toLocaleString('en-US'), 'gold'],
      ['Gone dark tonight', String(world.stats.dark), dark ? 'alert' : ''],
      ['Positions watched', fmtUsd(world.stats.watched, 2), ''],
      ['Liquidated, 24h', fmtUsd(world.stats.liq24, 1), dark ? 'alert' : ''],
    ];
    const lens = [24, 40, 28, 44];
    stats.forEach(([label, value, cls], i) => {
      const w = 160;
      const h = hang(1186 + i * 172, lens[i], w, [w / 2], lean * (0.7 + (i % 2) * 0.5) + (i - 1.5) * 0.12);
      h.appendChild(el('div', 'tag stat', `<div class="tag-face one-eye"><span class="label">${label}</span><span class="value ${cls}">${value}</span></div>`));
      hud.appendChild(h);
    });

    /* ---- hover card ---- */
    if (opt.hover) {
      const target = pickHover(stage);
      if (target) hud.appendChild(hoverCard(stage, target, lean));
    }

    /* ---- the liquidation, called out where it happens ---- */
    if (stage.victim) {
      const v = stage.victim.wallet;
      const f = el('div', 'flag', `<b>Light out</b><span>${v.label} · ${fmtUsd(v.ntl)} ${v.coin} ${v.side}</span>`);
      f.style.left = v.x + 'px';
      f.style.top = stage.victim.anchors.top[1] - 12 + 'px';
      hud.appendChild(f);
    }

    /* ---- stage apron ---- */
    const apron = el('div', 'apron');
    apron.appendChild(el('div', 'lockup', `
      <svg viewBox="0 0 40 34" width="26" height="22" aria-hidden="true"><path d="${QN_MARK}" fill="currentColor"/></svg>
      <span><small>Powered by</small><b>Quicknode</b></span>`));

    const feeds = [
      ['gRPC trades', '312 / s', true],
      ['gRPC TP/SL', '18 / s', false],
      ['Batch states', '5 s ago', dark],
      ['SQL Explorer', '48 s ago', false],
      ['Info API', 'on hover', !!opt.hover],
    ];
    const foot = el('div', 'footlights');
    feeds.forEach(([name, rate, on], i) => {
      foot.appendChild(el('div', 'foot' + (on ? ' on' : ''), `
        <svg viewBox="0 0 34 18" width="34" height="18" aria-hidden="true">
          <path class="shell" d="M1 17 C1 8 8 1 17 1 C26 1 33 8 33 17 Z"/>
          <path class="rib" d="M17 17 L5.5 8.2 M17 17 L10.5 3.6 M17 17 L17 1.6 M17 17 L23.5 3.6 M17 17 L28.5 8.2"/>
        </svg>
        <b>${name}</b><em>${rate}</em>`));
    });
    apron.appendChild(foot);
    stage.footlights = feeds.map((f, i) => ({ x: 372 + i * 128, on: f[2] ? 1 : 0 }));

    const tick = el('div', 'ticker');
    let items = '';
    world.ticker.forEach((it) => {
      const cls = it.t === 'gift' ? 'up' : it.t === 'coal' ? 'down' : it.t === 'liq' ? 'liq' : '';
      items += `<span class="item ${it.t}${it.now ? ' now' : ''}"><i class="glyph"></i>${it.text} <b class="${cls}">${it.amt}</b><em>${it.note}</em></span>`;
    });
    tick.innerHTML = `<div class="tape">${items}</div>`;
    apron.appendChild(tick);

    apron.appendChild(el('label', 'search', `
      <svg viewBox="0 0 16 16" width="15" height="15" aria-hidden="true"><circle cx="6.8" cy="6.8" r="4.6" fill="none" stroke="currentColor" stroke-width="1.4"/><path d="M10.4 10.4 L14.4 14.4" stroke="currentColor" stroke-width="1.4" stroke-linecap="round"/></svg>
      <input type="text" placeholder="Find a light: address or name" spellcheck="false">`));
    apron.appendChild(el('button', 'sound', `
      <svg viewBox="0 0 20 20" width="18" height="18" aria-hidden="true"><path d="M10 2.6 C7.2 2.6 5.6 4.8 5.6 7.6 C5.6 11 4.4 12.4 3.4 13.4 L16.6 13.4 C15.6 12.4 14.4 11 14.4 7.6 C14.4 4.8 12.8 2.6 10 2.6 Z" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linejoin="round"/><circle cx="10" cy="15.9" r="1.5" fill="currentColor"/></svg>
      <span>Sound on</span>`));
    hud.appendChild(apron);
  }

  /** Which house the style frame pretends the pointer is on. */
  function pickHover(stage) {
    const hs = stage.houses;
    if (stage.world.scenario === 'dark') return hs.find((h) => h.wallet.state === 'critical');
    return hs.find((h) => h.wallet.row === 'front' && h.wallet.state === 'calm' && h.wallet.hasStop && h.wallet.x > 420 && h.wallet.x < 1000)
      || hs.find((h) => h.wallet.row === 'front' && h.wallet.state === 'calm' && h.wallet.x > 420 && h.wallet.x < 1000)
      || hs[1];
  }

  function hoverCard(stage, house, lean) {
    const w = house.wallet;
    const band = bandOf(w.dist);
    const X = 62, LEN = 232, WIDTH = 322;
    const wrap = hang(X, LEN, WIDTH, [WIDTH / 2], lean * 0.4);
    wrap.classList.add('hover');
    let pos = '';
    w.positions.forEach((p) => {
      pos += `<tr><td><b>${p.coin}</b></td><td class="${p.side}">${p.side} ${p.lev}x</td><td>${fmtUsd(p.ntl)}</td><td>${p.liqPx ? fmtPx(p.liqPx) : 'none'}</td></tr>`;
    });
    const word = { calm: 'Steady', uneasy: 'Uneasy', danger: 'Browning out', critical: 'About to go dark' }[band];
    wrap.appendChild(el('div', 'tag card', `
      <div class="tag-face one-eye">
        <header>
          <h3>${w.label}</h3>
          <p class="addr">${w.address.slice(0, 10)}…${w.address.slice(-8)}</p>
        </header>
        <section class="dist ${band}">
          <span class="label">Distance to dark</span>
          <div class="big"><b>${w.dist.toFixed(1)}%</b><i>${word}</i></div>
          ${bulbMeter(w.dist, 14, 30)}
        </section>
        <section class="pair">
          <div><span class="label">Account value</span><b>${fmtUsd(w.acct, 2)}</b></div>
          <div><span class="label">Unrealized PnL</span><b class="${w.upnl >= 0 ? 'up' : 'down'}">${w.upnl >= 0 ? '+' : ''}${fmtUsd(w.upnl, 2)}</b></div>
        </section>
        <section>
          <table>
            <thead><tr><th>Position</th><th>Side</th><th>Value</th><th>Liq. price</th></tr></thead>
            <tbody>${pos}</tbody>
          </table>
        </section>
        <footer>
          <span class="${w.hasStop ? 'stop yes' : 'stop'}"><i class="wreath"></i>${w.hasStop ? 'Stop loss resting' : 'No stop loss'}</span>
          <span>${w.liqs2026 ? `Gone dark ${w.liqs2026}× in 2026` : 'Never dark in 2026'}</span>
        </footer>
      </div>`));

    // the thread from the card to the house it describes
    const from = [X + WIDTH - 4, 22 + LEN + 150];
    const to = [house.wallet.x, house.anchors.top[1] + 2];
    stage.tether = { from, to };
    stage.hovered = house;
    return wrap;
  }

  /** Tags are pendulums too: they lean with the wind and never quite stop. Capped so text stays readable. */
  function tickHud(stage) {
    const lean = (stage.wind / 900) * 2.4;
    document.querySelectorAll('#hud .hang').forEach((h, i) => {
      const big = h.offsetWidth > 200;                 // the placards barely move
      const cap = big ? 0.6 : 1.5;
      const raw = (big ? 0.3 : 1) * (lean * (0.6 + (i % 3) * 0.2) + 0.22 * Math.sin(stage.t * (0.7 + (i % 4) * 0.13) + i * 1.7));
      h.style.setProperty('--a', Math.max(-cap, Math.min(cap, raw)).toFixed(3) + 'deg');
    });
  }

  Object.assign(SN, { buildHud, tickHud });
})(window);
