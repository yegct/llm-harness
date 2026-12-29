// run.mjs - run the generic checks and a set of declarative views against
// dist/index.html in headless Chromium, and analyse the screenshots. Views
// with a "device" run in headless WebKit (Safari's engine) as a phone or
// tablet with touch input, and so does the phone pass (runPhonePass below).
//
// Environment (normally unset):
//   HARNESS_CHROME_PATH      use this browser executable instead of Playwright's Chromium
//   HARNESS_ALLOW_SOFTWARE=1 allow software rendering (frame time and startup become notes)

import { mkdirSync, rmSync, writeFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { DEVICES } from './validate.mjs';
import { SYNTH_POINTER, touchShim, touchGesture, pinchPoints } from './touch.mjs';
import { runPhonePass } from './mobile.mjs';

// Added to the machine's GPU flags: stop Chromium capping frames at the
// display rate, so frame times reflect real rendering cost.
const TIMING_FLAGS = ['--disable-gpu-vsync', '--disable-frame-rate-limit', '--autoplay-policy=no-user-gesture-required'];

export const SETTINGS = {
  viewport: { width: 1280, height: 720 },
  perfViewport: { width: 1920, height: 1200 },
  readyTimeoutSeconds: 45,
  warmupSeconds: 2,
  measureSeconds: 4,
  // One run is enough when it is well under the limit (at most this share
  // of it); closer to the limit, the median of measureRuns runs counts.
  // Frame times vary by milliseconds between runs, hence the wide margin.
  measureRuns: 3,
  quickShare: 0.5,
  // Views without frame timing that run at the same time, each in its own
  // page (the machine profile's check_parallel, or HARNESS_CHECK_PARALLEL).
  parallel: 3,
  minStdDev: 8,
  stepDt: 1 / 60,
  jsTimeoutSeconds: 15,
};
// For testing the harness itself: frame-time measurements as short as they
// can be (every run still counts at least one frame).
if (process.env.HARNESS_FAST_PERF === '1') Object.assign(SETTINGS, { warmupSeconds: 0, measureSeconds: 0.1 });

const short = (s, n = 300) => String(s).split('\n')[0].slice(0, n);

// A problem with the harness's own setup, reported as a harness error.
class SetupProblem extends Error {}

// Something in the page did not finish in time. The page goes on running it,
// so its main thread may still be busy: nothing more can be asked of it.
class Timeout extends Error {}

function withTimeout(promise, seconds, what) {
  let t;
  return Promise.race([promise, new Promise((_, rej) => { t = setTimeout(() => rej(new Timeout(`${what} did not finish within ${seconds} s`)), seconds * 1000); })]).finally(() => clearTimeout(t));
}

// A view whose page stopped answering: what happened (stuck), as a failure.
const stuckFailure = (stuck) => `${stuck}, so the page's main thread was still busy and the rest of the view was skipped (no screenshot). A step that slow, or code that never finishes, blocks the demo`;
// A screenshot that failed, as a failure of the view (not a harness error).
export const shotFailure = (e) => `the screenshot could not be taken (${short(e.message, 200)}): the page drew no frame in time, so the demo's main thread is probably busy or stuck`;
// Name the view or device an unexpected error happened in.
async function inView(where, fn) {
  try { return await fn(); } catch (e) {
    if (e && typeof e === 'object' && !e.where && !(e instanceof SetupProblem)) e.where = where;
    throw e;
  }
}

const since = (t0) => +((Date.now() - t0) / 1000).toFixed(1);

// Views that look from exactly the same setup (URL parameters, actions and
// viewport) share one page load: their actions run once, then every view's
// probes, one screenshot, and each view's own measures on it. Groups keep
// the order of their first view.
export function groupViews(views) {
  const groups = new Map();
  for (const v of views) {
    const key = JSON.stringify([(v.query || '').replace(/^\?/, ''), v.actions || [], !!v.frameTime, v.device || null]);
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(v);
  }
  return [...groups.values()];
}

// How many views run at the same time on this machine.
export function parallelViews(machine) {
  const n = Number(process.env.HARNESS_CHECK_PARALLEL || machine?.checkParallel || SETTINGS.parallel);
  return Number.isInteger(n) && n >= 1 ? Math.min(n, 8) : SETTINGS.parallel;
}

// views: [{ ...view, name, regression?: true, task }]
// opts: { pagePath, outDir, machine, limits: { maxFrameMs, startupSeconds }, generic: bool, mobile: bool, label }
// generic: the default view, startup and frame time; mobile: the phone pass.
//
// Speed: views without frame timing run several at a time (parallelViews),
// views with the same setup share a page load (groupViews), and views with
// frame timing run afterwards, one at a time with nothing else running. A
// view that fails after running alongside others or sharing a page is run
// again on its own, as every view used to run, and that result counts: a
// failure is always one the view shows by itself.
export async function runViews(views, opts) {
  const { chromium } = await import('playwright');
  const { outDir, limits } = opts;
  const tStart = Date.now();
  rmSync(outDir, { recursive: true, force: true });
  mkdirSync(join(outDir, 'shots'), { recursive: true });

  const failures = [];
  const notes = [];
  const result = { time: new Date().toISOString(), secs: null, parallel: parallelViews(opts.machine), pageLoads: 0, gpu: null, software: false, startupSeconds: null, frame: null, generic: null, mobile: null, views: {}, retiredFailures: [], blockedRequests: [] };
  let stopped = null;

  const pageUrl = (query) => {
    const p = new URLSearchParams((query || '').replace(/^\?/, ''));
    p.set('harness', '1');
    return `${pathToFileURL(opts.pagePath).href}?${p.toString().replace(/%2C/g, ',')}`;
  };

  const launch = { headless: true, args: [...opts.machine.chromiumFlags, ...TIMING_FLAGS] };
  if (process.env.HARNESS_CHROME_PATH) launch.executablePath = process.env.HARNESS_CHROME_PATH;
  else launch.channel = 'chromium';
  let browser;
  try {
    browser = await chromium.launch(launch);
  } catch (e) {
    return { harnessError: `could not launch Chromium: ${short(e.message)}` };
  }

  // WebKit, for phone and tablet pages: launched the first time one is needed.
  let webkitBrowser = null;
  const webkit = () => {
    if (!webkitBrowser) {
      webkitBrowser = import('playwright').then(({ webkit: wk }) => wk.launch({ headless: true })).catch((e) => {
        throw new SetupProblem(`could not launch WebKit, which runs the phone and tablet checks: ${short(e.message)}. Install it as in INSTRUCTIONS.md (npx playwright install webkit, and its system libraries)`);
      });
    }
    return webkitBrowser;
  };

  // A frame-time or startup problem: a failure, or only a note under software rendering.
  const frameIssue = (o, msg) => (result.software ? o.notes.push(`${msg} (not counted: software rendering)`) : o.failures.push(msg));

  // Open the page, block the network, collect console errors, wait for ready.
  // With a device: in WebKit, as that phone or tablet, with touch.
  async function openDemo(query, viewport, device = null) {
    result.pageLoads++;
    let page, ctx = null;
    if (device) {
      const d = DEVICES[device];
      ctx = await (await webkit()).newContext({ viewport: { width: d.width, height: d.height }, deviceScaleFactor: d.dpr, isMobile: true, hasTouch: true });
      await ctx.addInitScript(touchShim, SYNTH_POINTER);
      page = await ctx.newPage();
    } else page = await browser.newPage({ viewport, deviceScaleFactor: 1 });
    const close = () => page.close().then(() => ctx?.close()).catch(() => {});
    const errors = [];
    const noteError = (t) => { errors.push(t); };
    await page.route('**/*', (route) => {
      const u = route.request().url();
      if (u.startsWith('file:') || u.startsWith('data:') || u.startsWith('blob:')) return route.continue();
      result.blockedRequests.push(u.slice(0, 200));
      noteError(`the page tried to load ${u.slice(0, 200)}; the demo must be self-contained (no network)`);
      return route.abort();
    });
    page.on('console', (m) => { if (m.type() === 'error') noteError(short(m.text(), 500)); });
    page.on('pageerror', (e) => noteError(`uncaught: ${short(e.message || e, 500)}`));
    const t0 = Date.now();
    await page.goto(pageUrl(query), { waitUntil: 'load', timeout: 30000 }).catch((e) => noteError(`page load: ${short(e.message)}`));
    const notReady = await untilReady(page, errors, t0);
    return { page, close, errors, ready: !notReady, seconds: since(t0), notReady };
  }

  // Wait for the demo to be ready, but give up after 5 s if an uncaught error
  // happened since t0 and the demo hasn't even created window.__demo (it has
  // crashed). Returns null, or what went wrong.
  async function untilReady(page, errors, t0, errorsBefore = 0) {
    let ready = false;
    const deadline = t0 + SETTINGS.readyTimeoutSeconds * 1000;
    while (Date.now() < deadline) {
      const st = await page.evaluate(() => (window.__demo ? (window.__demo.ready === true ? 'ready' : 'waiting') : 'none')).catch(() => 'none');
      if (st === 'ready') { ready = true; break; }
      if (st === 'none' && errors.slice(errorsBefore).some((e) => e.startsWith('uncaught')) && Date.now() - t0 > 5000) break;
      await page.waitForTimeout(100);
    }
    if (ready) return null;
    const state = await page.evaluate(() => (window.__demo ? JSON.stringify(window.__demo, (k, v) => (typeof v === 'function' ? 'function' : v)).slice(0, 200) : 'undefined')).catch(() => '?');
    return `the demo never set window.__demo.ready = true within ${SETTINGS.readyTimeoutSeconds} s (window.__demo is ${state})${errors.length > errorsBefore ? `; first console error: ${errors[errorsBefore]}` : '; no console errors'}`;
  }

  // Screenshots are taken at CSS size (a phone's 393x852, not 1179x2556).
  const screenshot = (page, file) => page.screenshot({ path: join(outDir, 'shots', file), timeout: 90000, scale: 'css' });

  // Throws a Timeout if the page doesn't answer.
  async function measureFrames(page) {
    const once = () => withTimeout(page.evaluate(async (secs) => {
      const f0 = window.__demo.frame;
      const t0 = performance.now();
      await new Promise((resolve) => { const tick = (now) => (now - t0 < secs * 1000 ? requestAnimationFrame(tick) : resolve()); requestAnimationFrame(tick); });
      const elapsed = performance.now() - t0;
      const frames = window.__demo.frame - f0;
      return { frames, meanMs: frames > 0 ? +(elapsed / frames).toFixed(2) : null };
    }, SETTINGS.measureSeconds), SETTINGS.measureSeconds + SETTINGS.jsTimeoutSeconds, 'the frame-time measurement');
    await page.waitForTimeout(SETTINGS.warmupSeconds * 1000);
    const runs = [await once()];
    // Well under the limit (or not rendering at all), one run settles it.
    const quick = runs[0].meanMs === null || runs[0].meanMs <= limits.maxFrameMs * SETTINGS.quickShare;
    if (!quick) for (let i = 1; i < SETTINGS.measureRuns; i++) runs.push(await once());
    const sorted = [...runs].sort((a, b) => (a.meanMs ?? 1e9) - (b.meanMs ?? 1e9));
    const mid = sorted[Math.floor(sorted.length / 2)];
    return { medianMs: mid.meanMs, frames: mid.frames, runsMs: runs.map((r) => r.meanMs), viewport: `${page.viewportSize().width}x${page.viewportSize().height}` };
  }

  function checkFrames(o, fr, label) {
    if (!(fr.frames > 0)) o.failures.push(`[${label}] window.__demo.frame did not increase: the render loop is not running or not counting frames`);
    else if (fr.medianMs > limits.maxFrameMs) frameIssue(o, `[${label}] median frame time ${fr.medianMs} ms at ${fr.viewport} is over the ${limits.maxFrameMs} ms limit (runs: ${fr.runsMs.join(', ')} ms)`);
  }

  // Returns { failed, stuck, gone }: the failures, without a view's label, and
  // if the page stopped answering, what happened (the remaining actions are
  // skipped: they would only wait behind it). gone: the demo didn't come back
  // after a reload, so there is nothing left to measure.
  async function runActions(page, actions, errors) {
    const failed = [];
    let stuck = null;
    const held = new Set();
    const list = actions || [];
    for (const [i, a] of list.entries()) {
      const [k] = Object.keys(a); const v = a[k];
      const vp = page.viewportSize(); // changes when the device is turned
      const at = ([x, y]) => [x * vp.width, y * vp.height];
      try {
        if (k === 'step') {
          await withTimeout(page.evaluate(([s, dt]) => {
            for (let t = 0; t < s - 1e-9; t += dt) window.__demo.step(Math.min(dt, s - t));
            return new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
          }, [v, SETTINGS.stepDt]), SETTINGS.jsTimeoutSeconds * 4, `step(${v})`);
        } else if (k === 'wait') await page.waitForTimeout(v);
        else if (k === 'down') { await page.keyboard.down(v); held.add(v); }
        else if (k === 'up') { await page.keyboard.up(v); held.delete(v); }
        else if (k === 'press') await page.keyboard.press(v);
        else if (k === 'js') await withTimeout(page.evaluate(v), SETTINGS.jsTimeoutSeconds, 'the js action');
        else if (k === 'reload') {
          const t0 = Date.now(), before = errors.length;
          held.clear(); // the new page knows nothing of keys held before
          await page.reload({ waitUntil: 'load', timeout: 30000 });
          const notReady = await untilReady(page, errors, t0, before);
          if (notReady) return { failed: [...failed, `action ${i + 1} ({"reload":true}): after loading the page again, ${notReady}`], stuck: null, gone: true };
        } else if (k === 'move') await page.mouse.move(...at(v));
        else if (k === 'click') await page.mouse.click(...(typeof v === 'string' ? await elementCentre(page, v) : at(v)));
        else if (k === 'drag') {
          const [p0, p1] = v.map(at);
          await page.mouse.move(...p0); await page.mouse.down();
          for (let s = 1; s <= 10; s++) await page.mouse.move(p0[0] + ((p1[0] - p0[0]) * s) / 10, p0[1] + ((p1[1] - p0[1]) * s) / 10);
          await page.mouse.up();
        } else if (k === 'tap') await page.touchscreen.tap(...(typeof v === 'string' ? await elementCentre(page, v) : at(v)));
        else if (k === 'swipe') await touchGesture(page, [at(v[0])], [at(v[1])]);
        else if (k === 'pinch') await touchGesture(page, ...pinchPoints(at(v.at), v.scale, vp));
        else if (k === 'rotate') {
          await page.setViewportSize({ width: vp.height, height: vp.width });
          await page.waitForTimeout(300); // resize handlers may wait a frame or debounce
        }
      } catch (e) {
        if (e instanceof Timeout) {
          const left = list.length - i - 1;
          stuck = `action ${i + 1} (${JSON.stringify(a).slice(0, 160)}): ${e.message}${left ? ` (${left} later action${left > 1 ? 's' : ''} not run)` : ''}`;
          break;
        }
        failed.push(`action ${i + 1} (${JSON.stringify(a).slice(0, 160)}) failed: ${short(e.message)}`);
      }
    }
    if (stuck) return { failed, stuck };
    for (const key of held) await page.keyboard.up(key).catch(() => {});
    // Let the result of the last action reach the screen.
    try {
      await withTimeout(page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)))), SETTINGS.jsTimeoutSeconds, 'drawing a frame after the actions');
    } catch (e) {
      if (e instanceof Timeout) stuck = `the page did not draw a frame within ${SETTINGS.jsTimeoutSeconds} s after the actions`;
    }
    return { failed, stuck };
  }

  try {
    // ---- GPU ----
    const probe = await browser.newPage();
    result.gpu = await probe.evaluate(() => {
      const gl = document.createElement('canvas').getContext('webgl2');
      if (!gl) return 'NO WEBGL2';
      const d = gl.getExtension('WEBGL_debug_renderer_info');
      return d ? gl.getParameter(d.UNMASKED_RENDERER_WEBGL) : gl.getParameter(gl.RENDERER);
    });
    await probe.close();
    if (/swiftshader|llvmpipe|software|NO WEBGL2/i.test(result.gpu)) {
      if (process.env.HARNESS_ALLOW_SOFTWARE === '1') { result.software = true; notes.push(`software rendering (${result.gpu}): frame time and startup are not meaningful`); }
      else { await browser.close(); return { harnessError: `Chromium is not rendering on the GPU (renderer: ${result.gpu}). Check the machine profile's chromium_flags.` }; }
    }

    // ---- generic: the demo's default view, startup and frame time ----
    if (opts.generic) {
      const label = 'default';
      const t0 = Date.now();
      const { page, close, errors, ready, seconds, notReady } = await openDemo('', SETTINGS.perfViewport);
      result.generic = { ready, errors };
      if (!ready) { failures.push(`[${label}] ${notReady}`); stopped = 'the demo did not start in its default view'; }
      else await inView('the default view', async () => {
        result.startupSeconds = seconds;
        if (seconds > limits.startupSeconds) frameIssue({ failures, notes }, `[${label}] startup took ${seconds} s (page load to ready); the limit is ${limits.startupSeconds} s`);
        try {
          result.frame = await measureFrames(page);
        } catch (e) {
          if (!(e instanceof Timeout)) throw e;
          failures.push(`[${label}] ${stuckFailure(e.message)}`);
          return;
        }
        checkFrames({ failures, notes }, result.frame, label);
        let png;
        try { png = await screenshot(page, 'default.png'); } catch (e) { failures.push(`[${label}] ${shotFailure(e)}`); return; }
        result.generic.screenshot = 'shots/default.png';
        result.generic.image = await analyse(browser, png, [], []);
        if (result.generic.image.stdDev < SETTINGS.minStdDev) failures.push(`[${label}] the default view is nearly blank (brightness std. dev. ${result.generic.image.stdDev}, need at least ${SETTINGS.minStdDev}); is anything being drawn?`);
      });
      if (errors.length) failures.push(`[${label}] ${errors.length} console error(s); first: ${errors[0]}`);
      await withTimeout(close(), SETTINGS.jsTimeoutSeconds, 'closing the page').catch(() => {});
      result.generic.secs = since(t0);
    }

    // ---- views ----
    // One group of views with the same setup, on one page. Returns each
    // view's outcome: its entry in result.views, its failures and notes.
    async function runGroup(group) {
      const t0 = Date.now();
      const v0 = group[0];
      const outs = group.map((v) => ({ view: v, vr: { task: v.task, regression: !!v.regression, ...(v.retired ? { retired: true } : {}), ...(v.device ? { device: v.device } : {}) }, failures: [], notes: [] }));
      const { page, close, errors, ready, seconds, notReady } = await openDemo(v0.query, v0.frameTime ? SETTINGS.perfViewport : SETTINGS.viewport, v0.device || null);
      const secs = { load: seconds };
      for (const o of outs) { o.vr.ready = ready; if (!ready) o.failures.push(`[${o.view.name}] ${notReady}`); }
      if (ready) await inView(group.length > 1 ? `views ${group.map((v) => `"${v.name}"`).join(', ')} (sharing a page)` : `view "${v0.name}"`, async () => {
        let t = Date.now();
        // What made the page stop answering, if it did: the rest is skipped.
        let stuck = null;
        const { failed: actionFailures, stuck: stuckActions, gone } = await runActions(page, v0.actions, errors);
        stuck = stuckActions;
        for (const o of outs) for (const f of actionFailures) o.failures.push(`[${o.view.name}] ${f}`);
        secs.actions = since(t);
        if (gone) return; // the failure above says why; no screenshot
        if (v0.frameTime && !stuck) {
          t = Date.now();
          try {
            const fr = await measureFrames(page);
            for (const o of outs) { o.vr.frame = fr; checkFrames(o, fr, o.view.name); }
          } catch (e) {
            if (!(e instanceof Timeout)) throw e;
            stuck = e.message;
          }
          secs.frame = since(t);
        }
        t = Date.now();
        const wanted = [];
        for (const { view, vr, failures: fails } of outs) {
          if (stuck) break;
          vr.probes = [];
          for (const p of view.probes || []) {
            if (stuck) break;
            let value, error;
            try { value = await withTimeout(page.evaluate(p.js), SETTINGS.jsTimeoutSeconds, 'the probe'); } catch (e) {
              error = short(e.message);
              if (e instanceof Timeout) stuck = `probe "${p.label}": ${e.message}`;
            }
            let ok = error === undefined;
            if (ok && p.truthy) ok = !!value;
            if (ok && p.min !== undefined) ok = typeof value === 'number' && value >= p.min;
            if (ok && p.max !== undefined) ok = ok && typeof value === 'number' && value <= p.max;
            if (ok && p.equals !== undefined) ok = JSON.stringify(value) === JSON.stringify(p.equals);
            const shown = typeof value === 'number' ? +value.toFixed(4) : (JSON.stringify(value) ?? 'undefined').slice(0, 160);
            const want = p.truthy ? 'truthy' : p.equals !== undefined ? `equal to ${JSON.stringify(p.equals).slice(0, 80)}` : [p.min !== undefined ? `>= ${p.min}` : '', p.max !== undefined ? `<= ${p.max}` : ''].filter(Boolean).join(' and ');
            vr.probes.push({ label: p.label, value: shown, want, ok, error });
            // An earlier task's probe: say where it comes from and what it runs,
            // so a session needn't dig it out of that task's checks.json.
            const from = view.regression ? ` (tasks/${view.task}/checks.json, js: ${p.js.length > 200 ? `${p.js.slice(0, 199)}…` : p.js})` : '';
            if (!ok) fails.push(`[${view.name}] probe "${p.label}": ${error ? `error: ${error}` : `got ${shown}, expected ${want}`}${from}`);
          }
          const pixels = [];
          for (const p of view.pixels || []) {
            if (stuck) break;
            if (p.rgbJs) {
              try {
                const rgb = await withTimeout(page.evaluate(p.rgbJs), SETTINGS.jsTimeoutSeconds, 'rgbJs');
                if (!Array.isArray(rgb) || rgb.length < 3 || rgb.slice(0, 3).some((c) => typeof c !== 'number' || !Number.isFinite(c))) throw new Error(`returned ${JSON.stringify(rgb)?.slice(0, 80)}, not [r, g, b]`);
                pixels.push({ ...p, rgb: rgb.slice(0, 3).map(Math.round) });
              } catch (e) {
                if (e instanceof Timeout) stuck = `pixel "${p.label}": ${e.message}`;
                else fails.push(`[${view.name}] pixel "${p.label}": could not compute the expected colour: ${short(e.message, 200)}`);
              }
            } else pixels.push(p);
          }
          wanted.push(pixels);
        }
        let png = null;
        if (!stuck) {
          try { png = await screenshot(page, `${v0.name}.png`); } catch (e) {
            for (const o of outs) o.failures.push(`[${o.view.name}] ${shotFailure(e)}`);
          }
        }
        if (stuck) for (const o of outs) { o.vr.stuck = stuck; o.failures.push(`[${o.view.name}] ${stuckFailure(stuck)}`); }
        if (png) for (const [i, { view, vr, failures: fails }] of outs.entries()) {
          if (i > 0) writeFileSync(join(outDir, 'shots', `${view.name}.png`), png);
          vr.screenshot = `shots/${view.name}.png`;
          vr.image = await analyse(browser, png, wanted[i], view.regions || [], { zoom: !view.regression });
          // A copy with the checks drawn on it, so a session can see where each
          // region and pixel check looks (and how it came out).
          if (vr.image.annotated) {
            writeFileSync(join(outDir, 'shots', `${view.name}-annotated.png`), Buffer.from(vr.image.annotated, 'base64'));
            vr.annotated = `shots/${view.name}-annotated.png`;
            delete vr.image.annotated;
          }
          if (vr.image.zooms.length) {
            vr.zooms = vr.image.zooms.map((z) => {
              const f = `shots/${view.name}-R${z.region}-zoom.png`;
              writeFileSync(join(outDir, f), Buffer.from(z.png, 'base64'));
              return f;
            });
          }
          delete vr.image.zooms;
          for (const p of vr.image.pixels) if (!p.ok) fails.push(`[${view.name}] pixel "${p.label}": expected about rgb(${p.expected}) ±${p.tolerance} at (${p.x}, ${p.y}), got rgb(${p.got})`);
          for (const r of vr.image.regions) for (const f of r.failures) fails.push(`[${view.name}] region "${r.label}" (${r.x0}, ${r.y0})-(${r.x1}, ${r.y1}): ${f}`);
        }
        secs.measure = since(t);
      });
      // A page still busy may not close promptly: don't wait on it for long.
      await withTimeout(close(), SETTINGS.jsTimeoutSeconds, 'closing the page').catch(() => {});
      secs.total = since(t0);
      for (const o of outs) {
        o.vr.errors = errors;
        if (errors.length) o.failures.push(`[${o.view.name}] ${errors.length} console error(s); first: ${errors[0]}`);
        o.vr.secs = secs;
        if (group.length > 1) o.vr.sharedWith = group.filter((v) => v !== o.view).map((v) => v.name);
      }
      return outs;
    }

    const outcome = new Map(); // view name -> outcome
    let notReadyRun = 0;
    const record = (outs) => {
      for (const o of outs) outcome.set(o.view.name, o);
      notReadyRun = outs[0].vr.ready ? 0 : notReadyRun + 1;
      if (notReadyRun >= 2 && !stopped) stopped = 'the demo did not start in two views in a row';
    };
    const groups = stopped ? [] : groupViews(views);
    const plain = groups.filter((g) => !g[0].frameTime);
    const timed = groups.filter((g) => g[0].frameTime);
    // Views without frame timing, several at a time.
    let next = 0;
    const workers = Array.from({ length: Math.min(result.parallel, plain.length) }, async () => {
      while (!stopped && next < plain.length) record(await runGroup(plain[next++]));
    });
    await Promise.all(workers);
    // Views with frame timing, one at a time with nothing else running.
    for (const g of timed) { if (stopped) break; record(await runGroup(g)); }
    // A failure in a view that ran alongside others or shared a page counts
    // only if the view fails on its own too.
    const alongside = result.parallel > 1 && plain.length > 1 ? new Set(plain.flat()) : new Set();
    notReadyRun = 0;
    for (const v of views) {
      if (stopped) break;
      const o = outcome.get(v.name);
      if (!o || v.retired || !o.failures.length || !(alongside.has(v) || o.vr.sharedWith)) continue;
      const [again] = await runGroup([v]);
      if (!again.failures.length) again.notes.push(`[${v.name}] failed when run ${o.vr.sharedWith ? 'sharing a page with other views' : 'alongside other views'} but passed on its own, so it counts as passing (first failure then: ${short(o.failures[0].replace(/^\[[^\]]*\] /, ''), 200)})`);
      again.vr.retried = true;
      record([again]);
    }
    for (const v of views) {
      const o = outcome.get(v.name);
      if (!o) { result.views[v.name] = { task: v.task, regression: !!v.regression, skipped: true }; continue; }
      result.views[v.name] = o.vr;
      // Retired measures run for the reviewer only: their failures don't count.
      if (v.retired) result.retiredFailures.push(...o.failures);
      else failures.push(...o.failures);
      notes.push(...o.notes);
    }

    // ---- phones and tablets ----
    if (opts.mobile && !stopped) {
      result.mobile = await runPhonePass({ openDemo, screenshot, shotFailure, analyse: (png) => analyse(browser, png, [], []) });
      failures.push(...result.mobile.failures);
      notes.push(...result.mobile.notes);
    }
  } catch (e) {
    await browser.close().catch(() => {});
    if (webkitBrowser) await webkitBrowser.then((b) => b.close()).catch(() => {});
    if (e instanceof SetupProblem) return { harnessError: e.message };
    return { harnessError: `unexpected error${e?.where ? ` in ${e.where}` : ''}: ${short(e.stack || e.message, 500)}` };
  }
  await browser.close();
  if (webkitBrowser) await webkitBrowser.then((b) => b.close()).catch(() => {});

  // The first console error, in view order.
  const firstError = [['default', result.generic?.errors || []], ...Object.entries(result.views).map(([n, v]) => [n, v.errors || []]), ...Object.entries(result.mobile?.devices || {}).map(([n, d]) => [n, d.errors || []])].map(([n, es]) => (es.length ? `[${n}] ${es[0]}` : null)).find(Boolean) || null;
  if (stopped) failures.unshift(`STOPPED EARLY: ${stopped}, so the remaining views were not run. Fix this first.${firstError ? ` First console error: ${firstError}` : ' There were no console errors: check that the demo sets window.__demo.ready = true after its first frame.'}`);
  result.blockedRequests = [...new Set(result.blockedRequests)];
  result.failures = failures;
  result.notes = notes;
  result.firstConsoleError = firstError;
  result.secs = since(tStart);
  result.pass = failures.length === 0;
  writeFileSync(join(outDir, 'result.json'), JSON.stringify(result, null, 2) + '\n');
  return result;
}

// Decode a screenshot in a blank page and measure it there.
// The middle of the first element a selector matches, in CSS pixels, for a
// click or tap by selector: real input there, as a person's would be. Throws,
// saying what is wrong, if nothing matches or it can't be pressed.
async function elementCentre(page, selector) {
  const box = await page.evaluate((sel) => {
    let el;
    try { el = document.querySelector(sel); } catch { return { problem: 'is not a valid CSS selector' }; }
    if (!el) return { problem: 'matches no element' };
    const st = getComputedStyle(el), r = el.getBoundingClientRect();
    if (st.display === 'none' || st.visibility === 'hidden' || Number(st.opacity) === 0 || r.width < 1 || r.height < 1) return { problem: 'matches an element that is hidden' };
    const x = r.left + r.width / 2, y = r.top + r.height / 2;
    if (x < 0 || y < 0 || x >= innerWidth || y >= innerHeight) return { problem: `matches an element whose middle (${Math.round(x)}, ${Math.round(y)}) is outside the view` };
    const top = document.elementFromPoint(x, y);
    if (top && top !== el && !el.contains(top)) return { problem: `matches an element covered at its middle by <${top.tagName.toLowerCase()}${top.id ? `#${top.id}` : ''}${typeof top.className === 'string' && top.className ? `.${top.className.trim().split(/\s+/).join('.')}` : ''}>` };
    return { x, y };
  }, selector);
  if (box.problem) throw new Error(`the selector ${JSON.stringify(selector)} ${box.problem}`);
  return [box.x, box.y];
}

export async function analyse(browser, png, wanted, regions, { zoom = false } = {}) {
  const page = await browser.newPage();
  const out = await page.evaluate(async ({ b64, wanted, regions, zoom }) => {
    const img = new Image();
    img.src = `data:image/png;base64,${b64}`;
    await img.decode();
    const c = document.createElement('canvas');
    c.width = img.width; c.height = img.height;
    const ctx = c.getContext('2d', { willReadFrequently: true });
    ctx.drawImage(img, 0, 0);
    const { data } = ctx.getImageData(0, 0, c.width, c.height);
    const L = (x, y) => { const i = (y * c.width + x) * 4; return 0.2126 * data[i] + 0.7152 * data[i + 1] + 0.0722 * data[i + 2]; };
    let n = 0, sr = 0, sg = 0, sb = 0, sl = 0, sl2 = 0;
    for (let i = 0; i < data.length; i += 4 * 7) {
      const l = 0.2126 * data[i] + 0.7152 * data[i + 1] + 0.0722 * data[i + 2];
      sr += data[i]; sg += data[i + 1]; sb += data[i + 2]; sl += l; sl2 += l * l; n++;
    }
    const mean = [sr / n, sg / n, sb / n].map(Math.round);
    const stdDev = +Math.sqrt(Math.max(0, sl2 / n - (sl / n) ** 2)).toFixed(1);
    const pixels = wanted.map((p) => {
      const cx = Math.round(p.x * (c.width - 1)), cy = Math.round(p.y * (c.height - 1));
      let k = 0, r = 0, g = 0, b = 0;
      for (let y = cy - 2; y <= cy + 2; y++) for (let x = cx - 2; x <= cx + 2; x++) {
        if (x < 0 || y < 0 || x >= c.width || y >= c.height) continue;
        const i = (y * c.width + x) * 4; r += data[i]; g += data[i + 1]; b += data[i + 2]; k++;
      }
      const got = [r / k, g / k, b / k].map(Math.round);
      return { label: p.label, x: p.x, y: p.y, expected: p.rgb, tolerance: p.tolerance, got, ok: got.every((v, j) => Math.abs(v - p.rgb[j]) <= p.tolerance) };
    });
    const names = ['red', 'green', 'blue'];
    const luma = (m) => +(0.2126 * m[0] + 0.7152 * m[1] + 0.0722 * m[2]).toFixed(1);
    // Mean colour and brightness (0-255) of an area, sampling every other pixel.
    const area = (a) => {
      const xa = Math.round(a.x0 * c.width), xb = Math.round(a.x1 * c.width), ya = Math.round(a.y0 * c.height), yb = Math.round(a.y1 * c.height);
      let k = 0, rr = 0, gg = 0, bb = 0;
      for (let y = ya; y < yb; y += 2) for (let x = xa; x < xb; x += 2) { const i = (y * c.width + x) * 4; rr += data[i]; gg += data[i + 1]; bb += data[i + 2]; k++; }
      const m = k ? [rr / k, gg / k, bb / k] : [0, 0, 0];
      return { mean: m.map(Math.round), brightness: luma(m) };
    };
    const regionStats = regions.map((r) => {
      const xa = Math.round(r.x0 * c.width), xb = Math.round(r.x1 * c.width);
      const ya = Math.round(r.y0 * c.height), yb = Math.round(r.y1 * c.height);
      // Texture: mean brightness difference between neighbouring pixels.
      let k = 0, t = 0, rr = 0, gg = 0, bb = 0, sdx = 0, sdy = 0;
      for (let y = ya; y < yb - 1; y += 2) for (let x = xa; x < xb - 1; x += 2) {
        const l = L(x, y), dx = Math.abs(L(x + 1, y) - l), dy = Math.abs(L(x, y + 1) - l);
        t += dx + dy; sdx += dx; sdy += dy; k += 2;
        const i = (y * c.width + x) * 4; rr += data[i]; gg += data[i + 1]; bb += data[i + 2];
      }
      const exact = [rr / (k / 2), gg / (k / 2), bb / (k / 2)];
      const m = exact.map(Math.round);
      const brightness = luma(exact);
      const texture = +(t / k).toFixed(3);
      const dxOverDy = +(sdx / Math.max(sdy, 1e-6)).toFixed(2);
      // Holes: magenta-ish pixels (every pixel is tested; gaps can be one pixel wide).
      let holes = 0; const holeAt = [];
      if (r.maxHoles !== undefined) {
        for (let y = ya; y < yb; y++) for (let x = xa; x < xb; x++) {
          const i = (y * c.width + x) * 4;
          if (data[i] - data[i + 1] > 90 && data[i + 2] - data[i + 1] > 90) { holes++; if (holeAt.length < 5) holeAt.push([+(x / c.width).toFixed(3), +(y / c.height).toFixed(3)]); }
        }
      }
      const f = [];
      if (r.minTexture !== undefined && texture < r.minTexture) f.push(`texture ${texture} is below the minimum ${r.minTexture} (mean rgb(${m})): too smooth, or nothing drawn there`);
      if (r.maxTexture !== undefined && texture > r.maxTexture) f.push(`texture ${texture} is above the maximum ${r.maxTexture} (mean rgb(${m})): noisier than expected`);
      for (let j = 0; j < 3; j++) {
        if (r.meanMin && r.meanMin[j] != null && m[j] < r.meanMin[j]) f.push(`mean ${names[j]} ${m[j]} is below ${r.meanMin[j]} (mean rgb(${m}))`);
        if (r.meanMax && r.meanMax[j] != null && m[j] > r.meanMax[j]) f.push(`mean ${names[j]} ${m[j]} is above ${r.meanMax[j]} (mean rgb(${m}))`);
      }
      for (const [a, b, min] of r.minDiff || []) if (m[a] - m[b] < min) f.push(`mean ${names[a]} minus ${names[b]} is ${m[a] - m[b]}, must be at least ${min} (mean rgb(${m}))`);
      if (r.maxHoles !== undefined && holes > r.maxHoles) f.push(`${holes} magenta pixel(s), at most ${r.maxHoles} allowed; first at (x, y as fractions) ${JSON.stringify(holeAt)}`);
      if (r.maxDxOverDy !== undefined && dxOverDy > r.maxDxOverDy) f.push(`horizontal/vertical pixel-difference ratio ${dxOverDy} is above ${r.maxDxOverDy}: looks vertically striped`);
      // Comparisons with another area of the same screenshot.
      const compare = {};
      for (const kind of ['brighterThan', 'darkerThan', 'differsFrom']) {
        const a = r[kind];
        if (!a) continue;
        const ref = area(a);
        const got = kind === 'brighterThan' ? +(brightness - ref.brightness).toFixed(1)
          : kind === 'darkerThan' ? +(ref.brightness - brightness).toFixed(1)
            : Math.max(...exact.map((v, j) => Math.abs(Math.round(v) - ref.mean[j])));
        const ok = got >= a.by;
        // How it compares, in words: "12.5 above" or "3 below".
        const d = +(brightness - ref.brightness).toFixed(1);
        const rel = kind === 'differsFrom' ? `differs by ${got}` : d >= 0 ? `${d} above` : `${-d} below`;
        const want = kind === 'differsFrom' ? `${a.by}+` : `${a.by}+ ${kind === 'brighterThan' ? 'above' : 'below'}`;
        compare[kind] = { x0: a.x0, y0: a.y0, x1: a.x1, y1: a.y1, by: a.by, mean: ref.mean, brightness: ref.brightness, got, rel, want, ok };
        if (ok) continue;
        if (kind === 'differsFrom') f.push(`mean colour rgb(${m}) differs from the comparison area's rgb(${ref.mean}) by ${got} at most in any channel; must differ by at least ${a.by} (differsFrom)`);
        else f.push(`brightness ${brightness} is ${rel} the comparison area's ${ref.brightness}; must be at least ${a.by} ${kind === 'brighterThan' ? 'above' : 'below'} (${kind})`);
      }
      return { label: r.label, x0: r.x0, y0: r.y0, x1: r.x1, y1: r.y1, mean: m, brightness, texture, dxOverDy, holes: r.maxHoles !== undefined ? holes : undefined, compare: Object.keys(compare).length ? compare : undefined, failures: f, ok: f.length === 0 };
    });
    // Small regions, enlarged from the clean screenshot (crisp pixels, with
    // some of what is around them), so a session can see what each one
    // covers without writing a crop script.
    const zooms = [];
    if (zoom) regionStats.forEach((r, i) => {
      const rw = (r.x1 - r.x0) * c.width, rh = (r.y1 - r.y0) * c.height;
      if (rw * rh > c.width * c.height / 16) return; // a larger region is plain enough in the screenshot
      const mx = Math.max(rw * 0.5, 24), my = Math.max(rh * 0.5, 24);
      const x0 = Math.max(0, Math.floor(r.x0 * c.width - mx)), y0 = Math.max(0, Math.floor(r.y0 * c.height - my));
      const x1 = Math.min(c.width, Math.ceil(r.x1 * c.width + mx)), y1 = Math.min(c.height, Math.ceil(r.y1 * c.height + my));
      const k = Math.min(4, Math.floor(1280 / (x1 - x0)), Math.floor(720 / (y1 - y0)));
      if (k < 2) return;
      const z = document.createElement('canvas');
      z.width = (x1 - x0) * k; z.height = (y1 - y0) * k;
      const zc = z.getContext('2d');
      zc.imageSmoothingEnabled = false;
      zc.drawImage(img, x0, y0, x1 - x0, y1 - y0, 0, 0, z.width, z.height);
      const colour = r.ok ? '#3ddc5a' : '#ff4040';
      const bx = (r.x0 * c.width - x0) * k, by = (r.y0 * c.height - y0) * k;
      zc.lineWidth = 3; zc.strokeStyle = 'rgba(0,0,0,0.8)'; zc.strokeRect(bx, by, rw * k, rh * k);
      zc.lineWidth = 2; zc.strokeStyle = colour; zc.setLineDash([8, 4]); zc.strokeRect(bx, by, rw * k, rh * k); zc.setLineDash([]);
      zc.font = 'bold 13px sans-serif';
      const text = `R${i + 1} ${r.label.length > 60 ? `${r.label.slice(0, 59)}…` : r.label}: ${k}x, (${r.x0}, ${r.y0})-(${r.x1}, ${r.y1})`;
      zc.fillStyle = 'rgba(0,0,0,0.75)'; zc.fillRect(0, 0, Math.min(z.width, zc.measureText(text).width + 8), 18);
      zc.fillStyle = colour; zc.fillText(text, 4, 13.5);
      zooms.push({ region: i + 1, png: z.toDataURL('image/png').split(',')[1] });
    });
    // Draw the checks on the screenshot: regions as outlines, pixel checks as
    // crosshairs, numbered and labelled, green if they passed, red if not,
    // over a faint grid in tenths of the view, labelled along the top and left.
    let annotated = null;
    if (regions.length || wanted.length) {
      const s = Math.max(1, c.width / 1280);
      ctx.save();
      ctx.lineWidth = 1; ctx.strokeStyle = 'rgba(255,255,255,0.22)'; ctx.setLineDash([2 * s, 6 * s]);
      ctx.font = `${Math.round(11 * s)}px sans-serif`;
      for (let g = 1; g < 10; g++) {
        const gx = Math.round((g / 10) * c.width) + 0.5, gy = Math.round((g / 10) * c.height) + 0.5;
        ctx.beginPath(); ctx.moveTo(gx, 0); ctx.lineTo(gx, c.height); ctx.moveTo(0, gy); ctx.lineTo(c.width, gy); ctx.stroke();
        for (const [tx, ty] of [[gx + 2 * s, 11 * s], [2 * s, gy - 2 * s]]) {
          ctx.fillStyle = 'rgba(0,0,0,0.6)'; ctx.fillRect(tx - 1, ty - 10 * s, 20 * s, 12 * s);
          ctx.fillStyle = 'rgba(255,255,255,0.85)'; ctx.fillText(`0.${g}`, tx, ty);
        }
      }
      ctx.restore();
      const tag = (x, y, text, colour) => {
        ctx.font = `bold ${Math.round(13 * s)}px sans-serif`;
        const w = ctx.measureText(text).width + 8 * s, h = 18 * s;
        const tx = Math.min(Math.max(0, x), c.width - w), ty = Math.min(Math.max(0, y), c.height - h);
        ctx.fillStyle = 'rgba(0,0,0,0.75)'; ctx.fillRect(tx, ty, w, h);
        ctx.fillStyle = colour; ctx.fillText(text, tx + 4 * s, ty + 13.5 * s);
      };
      const cut = (t, n) => (t && t.length > n ? `${t.slice(0, n - 1)}…` : t || '');
      const refTags = new Map(); // comparison areas already tagged, so several tags on one area stack
      regionStats.forEach((r, i) => {
        const colour = r.ok ? '#3ddc5a' : '#ff4040';
        const xa = r.x0 * c.width, ya = r.y0 * c.height, w = (r.x1 - r.x0) * c.width, h = (r.y1 - r.y0) * c.height;
        ctx.lineWidth = 3 * s; ctx.strokeStyle = 'rgba(0,0,0,0.8)'; ctx.strokeRect(xa, ya, w, h);
        ctx.lineWidth = 2 * s; ctx.strokeStyle = colour; ctx.setLineDash([8 * s, 4 * s]); ctx.strokeRect(xa, ya, w, h); ctx.setLineDash([]);
        // The two tags go inside a box big enough for them, else below it
        // (above it at the bottom of the view), so they don't hide what it covers.
        const roomy = h >= 44 * s && w >= 160 * s;
        const ty = roomy ? ya + 2 * s : ya + h + 42 * s <= c.height ? ya + h + 2 * s : ya - 42 * s;
        tag(xa + 2 * s, ty, `R${i + 1} ${cut(r.label, 40)}`, colour);
        tag(xa + 2 * s, ty + 20 * s, `mean rgb(${r.mean}) brightness ${r.brightness} texture ${r.texture}${r.ok ? '' : ': FAIL'}`, colour);
        // The areas it is compared with: dotted, tagged with what was compared.
        for (const [kind, a] of Object.entries(r.compare || {})) {
          const ac = a.ok ? '#3ddc5a' : '#ff4040';
          const bx = a.x0 * c.width, by = a.y0 * c.height, bw = (a.x1 - a.x0) * c.width, bh = (a.y1 - a.y0) * c.height;
          ctx.lineWidth = 3 * s; ctx.strokeStyle = 'rgba(0,0,0,0.8)'; ctx.strokeRect(bx, by, bw, bh);
          ctx.lineWidth = 2 * s; ctx.strokeStyle = ac; ctx.setLineDash([2 * s, 4 * s]); ctx.strokeRect(bx, by, bw, bh); ctx.setLineDash([]);
          const what = kind === 'differsFrom' ? `rgb(${a.mean}): R${i + 1} ${a.rel}, want ${a.want}` : `brightness ${a.brightness}: R${i + 1} is ${a.rel}, want ${a.want}`;
          const key = `${a.x0},${a.y0}`, n = refTags.get(key) || 0;
          refTags.set(key, n + 1);
          tag(bx + 2 * s, by + 2 * s + n * 20 * s, `R${i + 1} ${kind} this area, ${what}`, ac);
        }
      });
      pixels.forEach((p, i) => {
        const colour = p.ok ? '#3ddc5a' : '#ff4040';
        const x = p.x * (c.width - 1), y = p.y * (c.height - 1), r = 9 * s;
        for (const [lw, st] of [[4 * s, 'rgba(0,0,0,0.8)'], [2 * s, colour]]) {
          ctx.lineWidth = lw; ctx.strokeStyle = st;
          ctx.beginPath(); ctx.arc(x, y, r, 0, 2 * Math.PI); ctx.moveTo(x - 2 * r, y); ctx.lineTo(x - r / 2, y); ctx.moveTo(x + r / 2, y); ctx.lineTo(x + 2 * r, y);
          ctx.moveTo(x, y - 2 * r); ctx.lineTo(x, y - r / 2); ctx.moveTo(x, y + r / 2); ctx.lineTo(x, y + 2 * r); ctx.stroke();
        }
        tag(x + 2.2 * r, y - 9 * s, `P${i + 1} ${cut(p.label, 32)}: rgb(${p.got})${p.expected ? ` want rgb(${p.expected}) ±${p.tolerance}` : ''}`, colour);
      });
      annotated = c.toDataURL('image/png').split(',')[1];
    }
    return { width: c.width, height: c.height, mean, stdDev, pixels, regions: regionStats, annotated, zooms };
  }, { b64: png.toString('base64'), wanted, regions, zoom });
  await page.close();
  return out;
}

// An image scaled down to `width` pixels wide (for attaching to sessions),
// in the same format: mime is image/png (screenshots), image/jpeg or
// image/webp (the owner's reference pictures).
export async function downscale(browser, data, width, mime = 'image/png') {
  const page = await browser.newPage();
  const b64 = await page.evaluate(async ({ b64, width, mime }) => {
    const img = new Image(); img.src = `data:${mime};base64,${b64}`; await img.decode();
    if (img.width <= width) return b64;
    const c = document.createElement('canvas'); c.width = width; c.height = Math.round((img.height * width) / img.width);
    const ctx = c.getContext('2d'); ctx.imageSmoothingQuality = 'high'; ctx.drawImage(img, 0, 0, c.width, c.height);
    return c.toDataURL(mime, 0.9).split(',')[1];
  }, { b64: data.toString('base64'), width, mime });
  await page.close();
  return Buffer.from(b64, 'base64');
}

// Downscale image files: pairs of [source, destination], in one browser.
// The type comes from the source's extension (PNG unless it says otherwise).
export async function downscaleAll(pairs, width, machine) {
  if (!pairs.length) return;
  const { chromium } = await import('playwright');
  const { readFileSync, writeFileSync } = await import('node:fs');
  const { imageMime } = await import('../reference.mjs');
  const launch = { headless: true, args: [...(machine?.chromiumFlags || [])] };
  if (process.env.HARNESS_CHROME_PATH) launch.executablePath = process.env.HARNESS_CHROME_PATH;
  else launch.channel = 'chromium';
  const browser = await chromium.launch(launch);
  try {
    for (const [src, dst] of pairs) writeFileSync(dst, await downscale(browser, readFileSync(src), width, imageMime(src) || 'image/png'));
  } finally { await browser.close(); }
}

export const exists = existsSync;

// ---------- CDN smoke check ----------
// The CDN page (build --cdn) must behave like the bundled build it was made
// from: it starts, logs no errors, loads nothing but the pinned three.js
// files, and its default view under harness=1 looks the same. The bundled
// page is opened twice first: if the demo's own screenshots differ (unseeded
// randomness, say), the pictures can't be compared and only the rest counts.
// Returns { status: 'verified' | 'unverified' | 'failed', problems[], notes[],
// diff, seconds }; 'unverified' means the CDN could not be reached.
export const SMOKE = { maxMeanDiff: 1.5, maxChangedShare: 0.005, channelTolerance: 24 };

export async function smokeCdn({ bundledPath, cdnPath, cdnBase, outDir, machine }) {
  const t0 = Date.now();
  const { chromium } = await import('playwright');
  rmSync(outDir, { recursive: true, force: true });
  mkdirSync(outDir, { recursive: true });
  const problems = [];
  const notes = [];
  const out = (status, extra = {}) => {
    const r = { time: new Date().toISOString(), status, problems, notes, ...extra, seconds: +((Date.now() - t0) / 1000).toFixed(1) };
    writeFileSync(join(outDir, 'result.json'), JSON.stringify(r, null, 2) + '\n');
    return r;
  };
  const launch = { headless: true, args: [...(machine?.chromiumFlags || [])] };
  if (process.env.HARNESS_CHROME_PATH) launch.executablePath = process.env.HARNESS_CHROME_PATH;
  else launch.channel = 'chromium';
  let browser;
  try { browser = await chromium.launch(launch); } catch (e) { problems.push(`could not launch Chromium: ${short(e.message)}`); return out('unverified'); }

  // Open a page under harness=1, wait for ready, and take a screenshot.
  async function shoot(path, name, allowCdn) {
    const page = await browser.newPage({ viewport: SETTINGS.viewport, deviceScaleFactor: 1 });
    const r = { errors: [], blocked: [], cdnFailed: [], fetched: 0, ready: false };
    await page.route('**/*', (route) => {
      const u = route.request().url();
      if (u.startsWith('file:') || u.startsWith('data:') || u.startsWith('blob:')) return route.continue();
      if (allowCdn && u.startsWith(cdnBase)) { r.fetched++; return route.continue(); }
      r.blocked.push(u.slice(0, 200));
      return route.abort();
    });
    page.on('requestfailed', (q) => { if (allowCdn && q.url().startsWith(cdnBase)) r.cdnFailed.push(`${q.url().slice(cdnBase.length)}: ${q.failure()?.errorText}`); });
    page.on('console', (m) => { if (m.type() === 'error') r.errors.push(short(m.text(), 300)); });
    page.on('pageerror', (e) => r.errors.push(`uncaught: ${short(e.message || e, 300)}`));
    const start = Date.now();
    await page.goto(`${pathToFileURL(path).href}?harness=1`, { waitUntil: 'load', timeout: 30000 }).catch((e) => r.errors.push(`page load: ${short(e.message)}`));
    while (Date.now() - start < SETTINGS.readyTimeoutSeconds * 1000) {
      const st = await page.evaluate(() => (window.__demo ? (window.__demo.ready === true ? 'ready' : 'waiting') : 'none')).catch(() => 'none');
      if (st === 'ready') { r.ready = true; break; }
      if (st === 'none' && (r.cdnFailed.length || r.errors.length) && Date.now() - start > 5000) break;
      await page.waitForTimeout(100);
    }
    if (r.ready) {
      await page.evaluate(() => new Promise((res) => requestAnimationFrame(() => requestAnimationFrame(res)))).catch(() => {});
      r.png = await page.screenshot({ path: join(outDir, `${name}.png`), timeout: 90000 });
    }
    await page.close();
    return r;
  }

  // Mean absolute difference per channel, and the share of pixels where any
  // channel differs by more than SMOKE.channelTolerance.
  const diff = async (a, b) => {
    const page = await browser.newPage();
    try {
      return await page.evaluate(async ({ a, b, tol }) => {
        const load = async (b64) => { const i = new Image(); i.src = `data:image/png;base64,${b64}`; await i.decode(); return i; };
        const [ia, ib] = await Promise.all([load(a), load(b)]);
        if (ia.width !== ib.width || ia.height !== ib.height) return { sizeMismatch: true };
        const px = (img) => { const c = document.createElement('canvas'); c.width = img.width; c.height = img.height; const x = c.getContext('2d'); x.drawImage(img, 0, 0); return x.getImageData(0, 0, c.width, c.height).data; };
        const da = px(ia); const db = px(ib);
        let sum = 0; let changed = 0;
        for (let i = 0; i < da.length; i += 4) {
          let worst = 0;
          for (let k = 0; k < 3; k++) { const d = Math.abs(da[i + k] - db[i + k]); sum += d; if (d > worst) worst = d; }
          if (worst > tol) changed++;
        }
        const n = da.length / 4;
        return { meanDiff: +(sum / (n * 3)).toFixed(3), changedShare: +(changed / n).toFixed(5) };
      }, { a: a.toString('base64'), b: b.toString('base64'), tol: SMOKE.channelTolerance });
    } finally { await page.close(); }
  };
  const same = (d) => d && !d.sizeMismatch && d.meanDiff <= SMOKE.maxMeanDiff && d.changedShare <= SMOKE.maxChangedShare;

  try {
    const a = await shoot(bundledPath, 'bundled-1', false);
    if (!a.ready) { problems.push(`the bundled build itself did not start${a.errors.length ? ` (${a.errors[0]})` : ''}, so there is nothing to compare with`); return out('unverified'); }
    const b = await shoot(bundledPath, 'bundled-2', false);
    const c = await shoot(cdnPath, 'cdn', true);
    const extra = { cdnFiles: c.fetched };
    if (c.cdnFailed.length && !c.ready) {
      problems.push(`the CDN could not be reached: ${c.cdnFailed[0]}`);
      return out('unverified', extra);
    }
    if (!c.ready) problems.push(`the CDN page never set window.__demo.ready = true${c.errors.length ? `; first console error: ${c.errors[0]}` : ''}`);
    else if (c.errors.length) problems.push(`${c.errors.length} console error(s); first: ${c.errors[0]}`);
    if (c.blocked.length) problems.push(`the CDN page tried to load something other than the pinned three.js files: ${c.blocked[0]}`);
    if (c.ready && b.png) {
      const own = await diff(a.png, b.png);
      extra.repeatability = own;
      if (!same(own)) notes.push(`the bundled build's own screenshots differ (mean ${own.meanDiff}, changed ${own.changedShare}), so the pictures were not compared`);
      else {
        const d = await diff(a.png, c.png);
        extra.diff = d;
        if (!same(d)) problems.push(d.sizeMismatch ? 'the screenshots have different sizes' : `the CDN page looks different from the bundled build: mean difference ${d.meanDiff} (at most ${SMOKE.maxMeanDiff}), ${(d.changedShare * 100).toFixed(2)}% of pixels changed (at most ${SMOKE.maxChangedShare * 100}%); see cdn.png and bundled-1.png`);
      }
    }
    return out(problems.length ? 'failed' : 'verified', extra);
  } catch (e) {
    problems.push(`unexpected error: ${short(e.stack || e.message, 300)}`);
    return out('unverified');
  } finally {
    await browser.close().catch(() => {});
  }
}
