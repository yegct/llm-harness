// validate.mjs - the declarative check format, and its validator.
//
// A task's checks (tasks/<id>/checks.json) look like:
// {
//   "views": [
//     {
//       "name": "valley-noon",                 lower-case letters, digits, hyphens
//       "query": "cam=valley&time=12",         URL parameters; the demo defines them
//       "actions": [ ... ],                    see ACTIONS below, run in order
//       "probes":  [ {"label", "js", "min"?, "max"?, "truthy"?, "equals"?} ],
//       "pixels":  [ {"label", "x", "y", "rgb" | "rgbJs", "tolerance"} ],
//       "regions": [ {"label", "x0", "y0", "x1", "y1", measures...} ],
//       "frameTime": true,                     measure frame time at this view
//       "device": "phone-portrait",            run as a phone or tablet (in WebKit); see DEVICES
//       "keep": true                           re-run in later tasks (regression)
//     }
//   ]
// }
// Coordinates are fractions of the screen (0..1, from the top left).

// Phones and tablets a view can run as: CSS pixels and pixel ratio. Views
// with a device run in WebKit (Safari's engine) with touch input.
export const DEVICES = {
  'phone-portrait': { width: 393, height: 852, dpr: 3 },
  'phone-landscape': { width: 852, height: 393, dpr: 3 },
  'tablet-portrait': { width: 820, height: 1180, dpr: 2 },
  'tablet-landscape': { width: 1180, height: 820, dpr: 2 },
};

export const LIMITS = { views: 8, keep: 2, actions: 40, probes: 12, pixels: 12, regions: 8, js: 2000, query: 500, label: 120, waitMs: 5000, stepSeconds: 120, selector: 200 };

const ACTION_KEYS = {
  step: 'seconds of simulated time (number, > 0)',
  wait: 'milliseconds of real time, only for loading (number, up to 5000)',
  down: 'a key to hold down, e.g. "KeyW" or "ArrowLeft"',
  up: 'a key to release',
  press: 'a key to press and release',
  js: 'JavaScript to evaluate in the page (may return a promise)',
  reload: 'true: load the page again, as on the next visit, and wait until it is ready; what it saved in the browser is still there',
  move: 'move the mouse to [x, y]',
  click: 'click at [x, y], or on the element a CSS selector names (the first one that matches)',
  drag: 'drag from [x0, y0] to [x1, y1], as [[x0, y0], [x1, y1]]',
  tap: 'tap with one finger at [x, y], or on the element a CSS selector names (views with a "device")',
  swipe: 'slide one finger from [x0, y0] to [x1, y1], as [[x0, y0], [x1, y1]] (views with a "device")',
  pinch: 'two fingers spread or close around a point, as {"at": [x, y], "scale": s}: s above 1 spreads (zoom in), below 1 closes (views with a "device")',
  rotate: 'true: turn the device, swapping the screen\'s width and height (views with a "device")',
};
export const TOUCH_ACTIONS = ['tap', 'swipe', 'pinch', 'rotate'];
const VIEW_KEYS = ['name', 'query', 'actions', 'probes', 'pixels', 'regions', 'frameTime', 'device', 'keep'];
const PROBE_KEYS = ['label', 'js', 'min', 'max', 'truthy', 'equals'];
const PIXEL_KEYS = ['label', 'x', 'y', 'rgb', 'rgbJs', 'tolerance'];
const REGION_KEYS = ['label', 'x0', 'y0', 'x1', 'y1', 'minTexture', 'maxTexture', 'meanMin', 'meanMax', 'minDiff', 'maxHoles', 'maxDxOverDy', 'brighterThan', 'darkerThan', 'differsFrom'];
// Measures that compare a region with another area of the same screenshot.
export const COMPARISONS = ['brighterThan', 'darkerThan', 'differsFrom'];
const COMPARE_KEYS = ['x0', 'y0', 'x1', 'y1', 'by'];
const REGION_MEASURES = REGION_KEYS.slice(5);

const isNum = (v) => typeof v === 'number' && Number.isFinite(v);
const isFrac = (v) => isNum(v) && v >= 0 && v <= 1;
const isKey = (v) => typeof v === 'string' && /^[A-Za-z0-9]+$/.test(v) && v.length <= 20;
const isPoint = (v) => Array.isArray(v) && v.length === 2 && v.every(isFrac);
const isSelector = (v) => typeof v === 'string' && v.trim().length > 0 && v.length <= LIMITS.selector;
const isRgbLimit = (v) => Array.isArray(v) && v.length === 3 && v.every((x) => x === null || (isNum(x) && x >= 0 && x <= 255));

// Returns a list of error strings (empty when valid). With
// { showcase: true }: up to 12 views, measures optional, no "keep".
export function validateChecks(doc, opts = {}) {
  const maxViews = opts.showcase ? 12 : LIMITS.views;
  const maxKeep = opts.showcase ? 0 : LIMITS.keep;
  const errs = [];
  const err = (where, msg) => errs.push(`${where}: ${msg}`);
  if (!doc || typeof doc !== 'object' || Array.isArray(doc)) return ['the file must contain a JSON object with a "views" list'];
  for (const k of Object.keys(doc)) if (k !== 'views') err('top level', `unknown field "${k}" (only "views" is allowed)`);
  if (!Array.isArray(doc.views)) return [...errs, 'top level: "views" must be a list'];
  if (doc.views.length < 1 || doc.views.length > maxViews) err('views', `need 1 to ${maxViews} views, found ${doc.views.length}`);
  const names = new Set();
  let keeps = 0;
  doc.views.forEach((v, i) => {
    const w = `views[${i}]${v && typeof v.name === 'string' ? ` ("${v.name}")` : ''}`;
    if (!v || typeof v !== 'object' || Array.isArray(v)) return err(w, 'must be an object');
    for (const k of Object.keys(v)) if (!VIEW_KEYS.includes(k)) err(w, `unknown field "${k}" (allowed: ${VIEW_KEYS.join(', ')})`);
    if (typeof v.name !== 'string' || !/^[a-z0-9][a-z0-9-]{0,39}$/.test(v.name)) err(w, '"name" must be 1-40 characters: lower-case letters, digits and hyphens');
    else if (names.has(v.name)) err(w, `duplicate view name "${v.name}"`);
    else names.add(v.name);
    if (v.query !== undefined) {
      if (typeof v.query !== 'string' || v.query.length > LIMITS.query) err(w, `"query" must be a string of at most ${LIMITS.query} characters`);
      else if (/(^|&)harness=/.test(v.query.replace(/^\?/, ''))) err(w, '"query" may not set "harness"; the harness always adds harness=1');
    }
    if (v.frameTime !== undefined && typeof v.frameTime !== 'boolean') err(w, '"frameTime" must be true or false');
    if (v.keep !== undefined && typeof v.keep !== 'boolean') err(w, '"keep" must be true or false');
    if (v.device !== undefined && !(typeof v.device === 'string' && v.device in DEVICES)) err(w, `"device" must be one of ${Object.keys(DEVICES).map((d) => `"${d}"`).join(', ')}`);
    if (v.device !== undefined && v.frameTime) err(w, '"frameTime" can\'t be used with "device": the frame-rate target is for the laptop only, not for phones and tablets');
    if (v.keep) keeps++;
    for (const list of ['actions', 'probes', 'pixels', 'regions']) {
      if (v[list] !== undefined && !Array.isArray(v[list])) err(w, `"${list}" must be a list`);
      else if (v[list] && v[list].length > LIMITS[list]) err(w, `at most ${LIMITS[list]} ${list}, found ${v[list].length}`);
    }
    const measures = (v.probes || []).length + (v.pixels || []).length + (v.regions || []).length + (v.frameTime ? 1 : 0);
    if (measures === 0 && !opts.showcase) err(w, 'measures nothing: add probes, pixels, regions or "frameTime": true');

    (Array.isArray(v.actions) ? v.actions : []).forEach((a, j) => {
      const aw = `${w} actions[${j}]`;
      if (!a || typeof a !== 'object' || Array.isArray(a)) return err(aw, 'must be an object like {"step": 2}');
      const ks = Object.keys(a);
      if (ks.length !== 1 || !(ks[0] in ACTION_KEYS)) return err(aw, `must have exactly one of: ${Object.entries(ACTION_KEYS).map(([k, d]) => `"${k}" (${d})`).join('; ')}`);
      const [k] = ks; const val = a[k];
      if (k === 'step' && !(isNum(val) && val > 0 && val <= LIMITS.stepSeconds)) err(aw, `"step" must be a number of seconds, more than 0 and at most ${LIMITS.stepSeconds}`);
      if (k === 'wait' && !(isNum(val) && val >= 0 && val <= LIMITS.waitMs)) err(aw, `"wait" must be milliseconds between 0 and ${LIMITS.waitMs}`);
      if (['down', 'up', 'press'].includes(k) && !isKey(val)) err(aw, `"${k}" must be a key name such as "KeyW", "Space", "ArrowLeft" or "Digit1"`);
      if (k === 'js' && !(typeof val === 'string' && val.length > 0 && val.length <= LIMITS.js)) err(aw, `"js" must be a non-empty string of at most ${LIMITS.js} characters`);
      if (k === 'move' && !isPoint(val)) err(aw, '"move" must be [x, y] with fractions from 0 to 1');
      if ((k === 'click' || k === 'tap') && !isPoint(val) && !isSelector(val)) err(aw, `"${k}" must be [x, y] with fractions from 0 to 1, or a CSS selector (a string of at most ${LIMITS.selector} characters) naming the element to ${k}`);
      if ((k === 'drag' || k === 'swipe') && !(Array.isArray(val) && val.length === 2 && val.every(isPoint))) err(aw, `"${k}" must be [[x0, y0], [x1, y1]] with fractions from 0 to 1`);
      if (k === 'pinch' && !(val && typeof val === 'object' && !Array.isArray(val) && Object.keys(val).every((pk) => pk === 'at' || pk === 'scale') && isPoint(val.at) && isNum(val.scale) && val.scale >= 0.25 && val.scale <= 4 && val.scale !== 1)) err(aw, '"pinch" must be {"at": [x, y], "scale": s} with fractions from 0 to 1 and s from 0.25 to 4, not 1 (above 1 spreads the fingers, below 1 closes them)');
      if (k === 'rotate' && val !== true) err(aw, '"rotate" must be true');
      if (k === 'reload' && val !== true) err(aw, '"reload" must be true');
      if (TOUCH_ACTIONS.includes(k) && v.device === undefined) err(aw, `"${k}" needs the view to set "device" (one of ${Object.keys(DEVICES).join(', ')}): touch input and turning the screen only exist on a phone or tablet`);
    });

    (Array.isArray(v.probes) ? v.probes : []).forEach((p, j) => {
      const pw = `${w} probes[${j}]`;
      if (!p || typeof p !== 'object' || Array.isArray(p)) return err(pw, 'must be an object');
      for (const k of Object.keys(p)) if (!PROBE_KEYS.includes(k)) err(pw, `unknown field "${k}" (allowed: ${PROBE_KEYS.join(', ')})`);
      labelOk(p, pw, err);
      if (!(typeof p.js === 'string' && p.js.length > 0 && p.js.length <= LIMITS.js)) err(pw, `"js" must be a non-empty JavaScript expression of at most ${LIMITS.js} characters`);
      const kinds = ['min', 'max', 'truthy', 'equals'].filter((k) => p[k] !== undefined);
      if (!kinds.length) err(pw, 'needs an expectation: "min" and/or "max" (numbers), "truthy": true, or "equals" (any JSON value)');
      if (p.min !== undefined && !isNum(p.min)) err(pw, '"min" must be a number');
      if (p.max !== undefined && !isNum(p.max)) err(pw, '"max" must be a number');
      if (isNum(p.min) && isNum(p.max) && p.min > p.max) err(pw, '"min" is greater than "max"');
      if (p.truthy !== undefined && p.truthy !== true) err(pw, '"truthy" can only be true');
      if (p.equals !== undefined && kinds.length > 1) err(pw, '"equals" cannot be combined with other expectations');
    });

    (Array.isArray(v.pixels) ? v.pixels : []).forEach((p, j) => {
      const pw = `${w} pixels[${j}]`;
      if (!p || typeof p !== 'object' || Array.isArray(p)) return err(pw, 'must be an object');
      for (const k of Object.keys(p)) if (!PIXEL_KEYS.includes(k)) err(pw, `unknown field "${k}" (allowed: ${PIXEL_KEYS.join(', ')})`);
      labelOk(p, pw, err);
      if (!isFrac(p.x) || !isFrac(p.y)) err(pw, '"x" and "y" must be fractions from 0 to 1');
      const hasRgb = p.rgb !== undefined, hasJs = p.rgbJs !== undefined;
      if (hasRgb === hasJs) err(pw, 'needs exactly one of "rgb" ([r, g, b], 0-255) or "rgbJs" (JavaScript returning [r, g, b])');
      if (hasRgb && !(Array.isArray(p.rgb) && p.rgb.length === 3 && p.rgb.every((c) => isNum(c) && c >= 0 && c <= 255))) err(pw, '"rgb" must be [r, g, b] with values 0-255');
      if (hasJs && !(typeof p.rgbJs === 'string' && p.rgbJs.length > 0 && p.rgbJs.length <= LIMITS.js)) err(pw, `"rgbJs" must be a JavaScript expression of at most ${LIMITS.js} characters`);
      if (!(isNum(p.tolerance) && p.tolerance >= 0 && p.tolerance <= 255)) err(pw, '"tolerance" must be a number from 0 to 255 (allowed difference per channel)');
    });

    (Array.isArray(v.regions) ? v.regions : []).forEach((r, j) => {
      const rw = `${w} regions[${j}]`;
      if (!r || typeof r !== 'object' || Array.isArray(r)) return err(rw, 'must be an object');
      for (const k of Object.keys(r)) if (!REGION_KEYS.includes(k)) err(rw, `unknown field "${k}" (allowed: ${REGION_KEYS.join(', ')})`);
      labelOk(r, rw, err);
      if (![r.x0, r.y0, r.x1, r.y1].every(isFrac)) err(rw, '"x0", "y0", "x1", "y1" must be fractions from 0 to 1');
      else if (!(r.x1 - r.x0 >= 0.01 && r.y1 - r.y0 >= 0.01)) err(rw, 'the region must have x1 > x0 and y1 > y0 (at least 0.01 apart)');
      if (!REGION_MEASURES.some((k) => r[k] !== undefined)) err(rw, `measures nothing: give at least one of ${REGION_MEASURES.join(', ')}`);
      for (const k of ['minTexture', 'maxTexture', 'maxDxOverDy']) if (r[k] !== undefined && !(isNum(r[k]) && r[k] >= 0)) err(rw, `"${k}" must be a number, 0 or more`);
      if (r.maxHoles !== undefined && !(Number.isInteger(r.maxHoles) && r.maxHoles >= 0)) err(rw, '"maxHoles" must be a whole number, 0 or more');
      for (const k of ['meanMin', 'meanMax']) if (r[k] !== undefined && !isRgbLimit(r[k])) err(rw, `"${k}" must be [r, g, b], each 0-255 or null (no limit)`);
      if (r.minDiff !== undefined) {
        if (!(Array.isArray(r.minDiff) && r.minDiff.length >= 1 && r.minDiff.every((d) => Array.isArray(d) && d.length === 3 && [0, 1, 2].includes(d[0]) && [0, 1, 2].includes(d[1]) && d[0] !== d[1] && isNum(d[2]) && Math.abs(d[2]) <= 255))) {
          err(rw, '"minDiff" must be a list of [a, b, min]: channel a minus channel b (0 red, 1 green, 2 blue) is at least min');
        }
      }
      for (const k of COMPARISONS) {
        const c = r[k];
        if (c === undefined) continue;
        const cw = `${rw} ${k}`;
        if (!c || typeof c !== 'object' || Array.isArray(c)) { err(cw, 'must be an object like {"x0": 0.1, "y0": 0.6, "x1": 0.3, "y1": 0.8, "by": 15}: the area to compare with, and by how much'); continue; }
        for (const ck of Object.keys(c)) if (!COMPARE_KEYS.includes(ck)) err(cw, `unknown field "${ck}" (allowed: ${COMPARE_KEYS.join(', ')})`);
        if (![c.x0, c.y0, c.x1, c.y1].every(isFrac)) err(cw, '"x0", "y0", "x1", "y1" must be fractions from 0 to 1');
        else if (!(c.x1 - c.x0 >= 0.01 && c.y1 - c.y0 >= 0.01)) err(cw, 'the area must have x1 > x0 and y1 > y0 (at least 0.01 apart)');
        if (!(isNum(c.by) && c.by >= 0 && c.by <= 255)) err(cw, '"by" must be a number from 0 to 255 (brightness or colour levels)');
      }
    });
  });
  if (keeps > maxKeep) err('views', `at most ${maxKeep} views may have "keep": true, found ${keeps}`);
  return errs;
}

function labelOk(o, where, err) {
  if (!(typeof o.label === 'string' && o.label.trim().length > 0 && o.label.length <= LIMITS.label)) err(where, `"label" must be a short description (1-${LIMITS.label} characters) of what is being checked`);
}

export function parseChecks(text, opts = {}) {
  let doc;
  try { doc = JSON.parse(text); } catch (e) { return { errors: [`not valid JSON: ${e.message}`] }; }
  const errors = validateChecks(doc, opts);
  return errors.length ? { errors } : { doc, errors: [] };
}
