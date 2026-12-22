/* ==========================================================================
   Silent Night: touch
   --------------------------------------------------------------------------
   Pointer and keyboard wiring for the two direct interactions. Kept apart from
   live.js so the physics has no idea where its inputs come from: in the real
   app the same Stage methods are called by market data.

     drag a light string        Stage.nodeNear()  -> pin the node to the pointer
     click anywhere else        Stage.throwSnowball()
     G / Shift+G                Stage.gust(+ / -)
   ========================================================================== */
(function () {
  'use strict';
  const SN = window.SN;

  function attachPlay(stage) {
    const canvas = stage.canvas;
    const toStage = (e) => {
      const b = canvas.getBoundingClientRect();
      return [((e.clientX - b.left) * SN.STAGE.W) / b.width, ((e.clientY - b.top) * SN.STAGE.H) / b.height];
    };
    let held = null;

    canvas.addEventListener('pointerdown', (e) => {
      const [x, y] = toStage(e);
      held = stage.nodeNear(x, y, 26);
      if (held) {
        held.node.pin = true;
        try { canvas.setPointerCapture(e.pointerId); } catch (err) { /* synthetic or lost pointer: dragging still works inside the canvas */ }
      } else {
        stage.throwSnowball(x, y);
      }
    });
    canvas.addEventListener('pointermove', (e) => {
      const [x, y] = toStage(e);
      if (held) {
        const n = held.node;
        n.x = n.px = x - held.dx;
        n.y = n.py = y;
      } else {
        canvas.style.cursor = stage.nodeNear(x, y, 26) ? 'grab' : 'crosshair';
      }
    });
    const drop = () => { if (held) { held.node.pin = false; held = null; } };
    canvas.addEventListener('pointerup', drop);
    canvas.addEventListener('pointercancel', drop);

    addEventListener('keydown', (e) => {
      if (e.target && e.target.tagName === 'INPUT') return;
      if (e.key === 'g') stage.gust(620);
      if (e.key === 'G') stage.gust(-620);
    });
  }

  SN.attachPlay = attachPlay;
})();
