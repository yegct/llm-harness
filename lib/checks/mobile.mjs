// mobile.mjs - the phone pass: the demo's default view on a phone and a
// tablet, in WebKit with touch, checked by the harness on its own (no model).
// It runs once, before the final review (and on "harness check --mobile");
// task checks run a phone or tablet only in views that name a "device".
//
// For each of a phone held upright and a tablet held sideways: the demo
// starts, shows something, logs no errors, is laid out at the device's width
// (the viewport meta tag), its canvas fits the screen and covers most of it,
// the page doesn't scroll, the canvas renders at a pixel ratio of at most 2
// and isn't stretched, and the canvas keeps touch gestures from the browser
// (touch-action). Then the device is turned and the layout is checked again.
// On the phone: a double tap doesn't zoom the page, and a tap, a swipe and a
// pinch cause no errors. There is no frame timing: the frame-rate target is
// for the laptop only.

import { DEVICES } from './validate.mjs';
import { touchGesture, pinchPoints } from './touch.mjs';

export const PHONE_PASS = [
  { device: 'phone-portrait', shot: 'mobile-phone-portrait', turnedShot: 'mobile-phone-turned', gestures: true },
  { device: 'tablet-landscape', shot: 'mobile-tablet-landscape', turnedShot: 'mobile-tablet-turned', gestures: false },
];
export const MOBILE = { maxPixelRatio: 2, minCover: 0.5, fullCover: 0.98, maxStretch: 0.03, minStdDev: 8 };

// What the page looks like to a phone: run in the page.
function measureLayout() {
  const se = document.scrollingElement || document.documentElement;
  const els = [...document.querySelectorAll('canvas')].map((el) => ({ el, r: el.getBoundingClientRect() }))
    .filter(({ r }) => r.width > 0 && r.height > 0).sort((a, b) => b.r.width * b.r.height - a.r.width * a.r.height);
  let canvas = null;
  if (els.length) {
    const { el, r } = els[0];
    // The browser's gestures are off if the canvas or anything around it says touch-action: none.
    const actions = [];
    for (let e = el; e && e.nodeType === 1; e = e.parentElement) actions.push(getComputedStyle(e).touchAction);
    canvas = { x: +r.left.toFixed(1), y: +r.top.toFixed(1), w: +r.width.toFixed(1), h: +r.height.toFixed(1), bw: el.width, bh: el.height, touchAction: actions[0], touchNone: actions.includes('none') };
  }
  return {
    vw: innerWidth, vh: innerHeight, sw: se.scrollWidth, sh: se.scrollHeight, sx: scrollX, sy: scrollY,
    zoom: window.visualViewport ? +visualViewport.scale.toFixed(3) : 1, dpr: devicePixelRatio, canvas,
    meta: document.querySelector('meta[name="viewport"]')?.getAttribute('content') || null,
  };
}

// The problems a layout shows, for a device of width x height CSS pixels:
// { failures, notes }, without a label.
export function layoutProblems(L, width, height, { touch = true } = {}) {
  const failures = [], notes = [];
  if (Math.abs(L.vw - width) > 2) {
    failures.push(`the page is laid out ${L.vw} px wide instead of the screen's ${width} px, so everything is drawn small: it needs <meta name="viewport" content="width=device-width, initial-scale=1"> in the page's head (a custom src/index.html must keep it)${L.meta ? ` (its viewport meta tag says "${L.meta}")` : ''}`);
  }
  const c = L.canvas;
  if (!c) { failures.push('no canvas is visible'); return { failures, notes }; }
  const fits = c.x >= -1 && c.y >= -1 && c.x + c.w <= L.vw + 1 && c.y + c.h <= L.vh + 1;
  if (!fits) failures.push(`the canvas (${c.w}x${c.h} at ${c.x}, ${c.y}) doesn't fit the ${L.vw}x${L.vh} screen, so part of the picture is cut off: size it from the window (innerWidth, innerHeight) and follow resize events`);
  const vis = Math.max(0, Math.min(c.x + c.w, L.vw) - Math.max(c.x, 0)) * Math.max(0, Math.min(c.y + c.h, L.vh) - Math.max(c.y, 0));
  const cover = vis / (L.vw * L.vh);
  if (cover < MOBILE.minCover) failures.push(`the canvas covers only ${Math.round(cover * 100)}% of the ${L.vw}x${L.vh} screen (${c.w}x${c.h}): the picture should fill the screen in either orientation`);
  else if (fits && (c.w < L.vw * MOBILE.fullCover || c.h < L.vh * MOBILE.fullCover)) notes.push(`the canvas (${c.w}x${c.h}) doesn't fill the ${L.vw}x${L.vh} screen (${Math.round(cover * 100)}% of it)`);
  if (L.sw > L.vw + 1 || L.sh > L.vh + 1) failures.push(`the page is larger than the screen (${L.sw}x${L.sh} on a ${L.vw}x${L.vh} screen), so on a phone it scrolls or zooms out: nothing may stick out past the window (canvas sized from the window, body margin 0, overflow hidden)`);
  const ratio = c.bw / c.w;
  if (ratio > MOBILE.maxPixelRatio + 0.05) failures.push(`the canvas renders ${c.bw}x${c.bh} pixels for ${c.w}x${c.h} on screen (pixel ratio ${ratio.toFixed(2)}, the device's is ${L.dpr}): cap it at ${MOBILE.maxPixelRatio}, e.g. renderer.setPixelRatio(Math.min(devicePixelRatio, ${MOBILE.maxPixelRatio})), or a phone renders up to 9 times the pixels`);
  else if (ratio < 0.9) notes.push(`the canvas renders ${c.bw}x${c.bh} pixels for ${c.w}x${c.h} on screen (pixel ratio ${ratio.toFixed(2)}): it looks blurry`);
  const stretch = Math.abs(c.bw / c.bh - c.w / c.h) / (c.w / c.h);
  if (stretch > MOBILE.maxStretch) failures.push(`the canvas's drawing buffer (${c.bw}x${c.bh}) has a different shape from the canvas on screen (${c.w}x${c.h}), so the picture is stretched: on resize, call renderer.setSize(innerWidth, innerHeight) and update camera.aspect`);
  if (touch && !c.touchNone) failures.push(`the canvas lets the browser use touch gestures itself (touch-action "${c.touchAction}" on the canvas and the elements around it), so a drag scrolls or zooms the page instead of reaching the demo: set touch-action: none on the canvas (CSS)`);
  return { failures, notes };
}

const frames = (page, n = 2) => page.evaluate((k) => new Promise((r) => { const f = () => (--k <= 0 ? r() : requestAnimationFrame(f)); requestAnimationFrame(f); }), n);

// h: { openDemo, screenshot, shotFailure, analyse } from runViews. Returns
// { devices: { <device>: {...} }, failures, notes, secs }.
export async function runPhonePass(h) {
  const t0 = Date.now();
  const out = { devices: {}, failures: [], notes: [], secs: null };
  for (const p of PHONE_PASS) {
    const d = DEVICES[p.device];
    const label = p.device;
    const fail = (where, m) => out.failures.push(`[${where}] ${m}`);
    const note = (where, m) => out.notes.push(`[${where}] ${m}`);
    const t = Date.now();
    const { page, close, errors, ready, notReady } = await h.openDemo('', null, p.device);
    const rec = { ready, size: `${d.width}x${d.height}`, pixelRatio: d.dpr };
    out.devices[label] = rec;
    try {
      if (!ready) { fail(label, notReady); continue; }
      await frames(page);
      // Held as it is. A screenshot that fails is a failure of the device.
      const shoot = async (file, where) => {
        let png;
        try { png = await h.screenshot(page, `${file}.png`); } catch (e) { fail(where, h.shotFailure(e)); return null; }
        const img = await h.analyse(png);
        if (img.stdDev < MOBILE.minStdDev) fail(where, `the screen is nearly blank (brightness std. dev. ${img.stdDev}, need at least ${MOBILE.minStdDev}); see shots/${file}.png`);
        return `shots/${file}.png`;
      };
      rec.layout = await page.evaluate(measureLayout);
      const a = layoutProblems(rec.layout, d.width, d.height);
      a.failures.forEach((m) => fail(label, m)); a.notes.forEach((m) => note(label, m));
      rec.screenshot = await shoot(p.shot, label);
      // Turned.
      const turned = `${label}, turned`;
      await page.setViewportSize({ width: d.height, height: d.width });
      await page.waitForTimeout(500); // resize handlers may wait a frame or debounce
      await frames(page);
      rec.turned = await page.evaluate(measureLayout);
      const b = layoutProblems(rec.turned, d.height, d.width, { touch: false });
      b.failures.forEach((m) => fail(turned, m)); b.notes.forEach((m) => note(turned, m));
      rec.turnedScreenshot = await shoot(p.turnedShot, turned);
      // Touch input.
      if (p.gestures) {
        const where = `${label}, touch`;
        const before = errors.length;
        const vp = page.viewportSize();
        const mid = [vp.width / 2, vp.height / 2];
        await page.touchscreen.tap(...mid);
        await page.waitForTimeout(120);
        await page.touchscreen.tap(...mid);
        await page.waitForTimeout(400);
        rec.afterDoubleTap = await page.evaluate(measureLayout);
        if (rec.afterDoubleTap.zoom > 1.01 || rec.afterDoubleTap.sx || rec.afterDoubleTap.sy) fail(where, `a double tap zoomed or scrolled the page (zoom ${rec.afterDoubleTap.zoom}, scrolled to ${rec.afterDoubleTap.sx}, ${rec.afterDoubleTap.sy}): set touch-action: none on the canvas`);
        await touchGesture(page, [[vp.width * 0.3, vp.height * 0.5]], [[vp.width * 0.7, vp.height * 0.5]]);
        await touchGesture(page, ...pinchPoints(mid, 2, vp));
        await frames(page);
        rec.touchErrors = errors.slice(before);
        if (rec.touchErrors.length) fail(where, `touch input (a double tap, a swipe and a pinch in the middle of the screen) caused ${rec.touchErrors.length} console error(s); first: ${rec.touchErrors[0]}`);
      }
    } catch (e) {
      // Name the device in the harness error this becomes.
      if (e && typeof e === 'object' && !e.where) e.where = `the phone pass (${label})`;
      throw e;
    } finally {
      rec.errors = errors;
      const early = rec.touchErrors ? errors.slice(0, errors.length - rec.touchErrors.length) : errors;
      if (early.length) fail(label, `${early.length} console error(s); first: ${early[0]}`);
      await close();
      rec.secs = +((Date.now() - t) / 1000).toFixed(1);
    }
  }
  out.secs = +((Date.now() - t0) / 1000).toFixed(1);
  return out;
}
