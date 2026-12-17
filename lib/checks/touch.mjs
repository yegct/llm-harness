// touch.mjs - touch input for phone and tablet pages (in WebKit).

// Touch gestures other than a tap are dispatched by the harness as touch
// and pointer events (Playwright's WebKit has no multi-finger input). The
// browser doesn't know those pointers, so setPointerCapture would throw for
// them; on device pages, capture of the harness's pointers (ids from
// SYNTH_POINTER up) is kept here instead, and later events of that pointer
// go to the capturing element, as they would on a real device.
export const SYNTH_POINTER = 4000;
export function touchShim(base) {
  const cap = new Map();
  const P = Element.prototype;
  const set = P.setPointerCapture, rel = P.releasePointerCapture, has = P.hasPointerCapture;
  P.setPointerCapture = function (id) { if (id >= base) { cap.set(id, this); return undefined; } return set.call(this, id); };
  P.releasePointerCapture = function (id) { if (id >= base) { if (cap.get(id) === this) cap.delete(id); return undefined; } return rel.call(this, id); };
  P.hasPointerCapture = function (id) { return id >= base ? cap.get(id) === this : has.call(this, id); };
  Object.defineProperty(window, '__harnessTouch', {
    value: { target: (id, x, y) => cap.get(id) || document.elementFromPoint(x, y) || document.body, done: (id) => cap.delete(id) },
  });
}

// Fingers move from `from` to `to` (lists of [x, y] in CSS pixels, one per
// finger) in `steps` steps, one frame apart: pointer events, then touch
// events, as a browser sends them.
export async function touchGesture(page, from, to, steps = 10) {
  const el = await page.evaluateHandle(([x, y]) => document.elementFromPoint(x, y) || document.body, from[0]);
  const touches = (pts) => pts.map(([x, y], i) => ({ identifier: i, clientX: x, clientY: y, pageX: x, pageY: y, screenX: x, screenY: y, radiusX: 10, radiusY: 10, force: 0.5 }));
  const pointers = (type, pts) => page.evaluate(({ type, pts, base }) => {
    pts.forEach(([x, y], i) => {
      const id = base + i;
      const target = type === 'pointerdown' ? (document.elementFromPoint(x, y) || document.body) : window.__harnessTouch.target(id, x, y);
      target.dispatchEvent(new PointerEvent(type, {
        bubbles: true, cancelable: true, composed: true, pointerId: id, pointerType: 'touch', isPrimary: i === 0,
        clientX: x, clientY: y, screenX: x, screenY: y, button: type === 'pointermove' ? -1 : 0, buttons: type === 'pointerup' ? 0 : 1,
        pressure: type === 'pointerup' ? 0 : 0.5, width: 20, height: 20,
      }));
      if (type === 'pointerup') window.__harnessTouch.done(id);
    });
  }, { type, pts, base: SYNTH_POINTER });
  const frame = () => page.evaluate(() => new Promise((r) => requestAnimationFrame(r)));
  try {
    await pointers('pointerdown', from);
    await el.dispatchEvent('touchstart', { touches: touches(from), targetTouches: touches(from), changedTouches: touches(from) });
    for (let s = 1; s <= steps; s++) {
      const pts = from.map((p, i) => [p[0] + ((to[i][0] - p[0]) * s) / steps, p[1] + ((to[i][1] - p[1]) * s) / steps]);
      await frame();
      await pointers('pointermove', pts);
      await el.dispatchEvent('touchmove', { touches: touches(pts), targetTouches: touches(pts), changedTouches: touches(pts) });
    }
    await pointers('pointerup', to);
    await el.dispatchEvent('touchend', { touches: [], targetTouches: [], changedTouches: touches(to) });
  } finally { await el.dispose().catch(() => {}); }
}

// Two fingers around a point (CSS pixels), spreading (scale above 1) or
// closing: they start a fifth of the screen's shorter side apart.
export function pinchPoints(at, scale, vp) {
  const d0 = 0.2 * Math.min(vp.width, vp.height), d1 = d0 * scale;
  const cx = (x) => Math.max(1, Math.min(vp.width - 1, x));
  return [[[cx(at[0] - d0 / 2), at[1]], [cx(at[0] + d0 / 2), at[1]]], [[cx(at[0] - d1 / 2), at[1]], [cx(at[0] + d1 / 2), at[1]]]];
}
