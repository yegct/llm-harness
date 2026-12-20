// retire.mjs - a task may retire kept views of earlier tasks, or single
// measures of them, that its own, planned change makes invalid (for example
// a placeholder it replaces, or a panel that now covers part of the screen).
// tasks/<id>/retire.json:
//
//   [ { "view": "t001-default", "quote": "replace the placeholder box with the tower",
//       "reason": "t002 replaces the placeholder box this view measures" },
//     { "view": "t004-night-default", "measure": "stub shadow side stays dimmer",
//       "quote": "the lighthouse stands where the stub was",
//       "reason": "t007 replaces the stub with the lighthouse, whose bands this region now shows" } ]
//
// "measure" is the label of one probe, pixel or region of that view (every
// measure with that label); without it the whole view is retired. Only
// regression views and measures currently in force can be retired, each
// with a reason and a quote: words copied from the task's own text that make
// the change. There is no fixed limit on how many. Instead the task's own
// check still runs every retired measure, without counting it, and the
// reviewer sees each one's result and screenshot and keeps or rejects each
// retirement; the run report lists them.

import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { acceptedTasks, retiredViews, retiredKey } from '../state.mjs';
import { parseChecks } from './validate.mjs';

export const QUOTE_MIN_WORDS = 3;
// The name of the view that runs only the measures a task retired from a kept
// view (a whole retired view runs under its own name).
export const RETIRED_SUFFIX = '~retired';

const measuresOf = (v) => [...(v.probes || []), ...(v.pixels || []), ...(v.regions || [])];

// Drops retired measures from a kept view. Returns the view to run, or null
// if nothing it measures is left. `gone` is a Set of retired measure labels.
export function withoutRetired(v, gone) {
  if (!gone || !gone.size) return v;
  const keep = (list) => (list ? list.filter((m) => !gone.has(m.label)) : list);
  const out = { ...v, probes: keep(v.probes), pixels: keep(v.pixels), regions: keep(v.regions) };
  return measuresOf(out).length || out.frameTime ? out : null;
}

// Only the retired measures of a kept view (all of it for a whole-view
// retirement, `gone` null), without frame timing: what the retiring task's
// check still runs, not counted, for the reviewer. Null if nothing is left.
export function onlyRetired(v, gone) {
  const keep = (list) => (list && gone ? list.filter((m) => gone.has(m.label)) : list);
  const out = { ...v, probes: keep(v.probes), pixels: keep(v.pixels), regions: keep(v.regions) };
  delete out.frameTime;
  return measuresOf(out).length ? out : null;
}

// Text as compared for quotes: no markdown emphasis or code marks, straight
// quotes, one space between words, lower case.
const plain = (t) => String(t).replace(/[*_`]/g, '').replace(/[\u2018\u2019]/g, "'").replace(/[\u201c\u201d]/g, '"').replace(/[\u2013\u2014]/g, '-').replace(/\s+/g, ' ').trim().toLowerCase();
export function quoteIn(quote, text) { return plain(text).includes(plain(quote)); }

// The regression views in force: Map of name (`<task>-<view>`) to the set of
// labels still measured (kept views of accepted tasks, minus what tasks
// accepted, or `forTask` itself, have retired).
export function activeRegressions(root, events, forTask = null) {
  const accepted = new Set(acceptedTasks(events).map((a) => a.id));
  const retired = retiredViews(events).filter((r) => r.by === forTask || accepted.has(r.by));
  const whole = new Set(retired.filter((r) => !r.measure).map((r) => r.view));
  const out = new Map();
  for (const id of accepted) {
    if (id === forTask) continue;
    const f = join(root, 'tasks', id, 'checks.json');
    if (!existsSync(f)) continue;
    const { doc } = parseChecks(readFileSync(f, 'utf8'));
    for (const v of doc?.views || []) {
      const name = `${id}-${v.name}`;
      if (!v.keep || whole.has(name)) continue;
      const gone = new Set(retired.filter((r) => r.view === name && r.measure).map((r) => r.measure));
      const left = measuresOf(v).map((m) => m.label).filter((l) => !gone.has(l));
      if (left.length || v.frameTime) out.set(name, new Set(left));
    }
  }
  return out;
}

export function activeRegressionViews(root, events, forTask = null) {
  return [...activeRegressions(root, events, forTask).keys()];
}

// Returns { items, errors }. A missing file is an empty list. `taskText` is
// the task's text from the worklist: each new entry's quote must be in it
// (not checked when it is null). `known` (Set of retiredKey) are entries
// already in force, written before quotes were asked for: they need none.
// `rejected` (Set of retiredKey) are retirements the reviewer rejected: they
// can't come back.
export function readRetire(root, id, events, { taskText = null, known = new Set(), rejected = new Set() } = {}) {
  const f = join(root, 'tasks', id, 'retire.json');
  if (!existsSync(f)) return { items: [], errors: [] };
  let doc;
  try { doc = JSON.parse(readFileSync(f, 'utf8')); } catch (e) { return { items: [], errors: [`retire.json is not valid JSON: ${e.message}`] }; }
  const errors = [];
  const shape = 'retire.json must be a list like [{"view": "t001-default", "quote": "...", "reason": "..."}] or, for one measure, [{"view": "t001-default", "measure": "<its label>", "quote": "...", "reason": "..."}]';
  if (!Array.isArray(doc)) return { items: [], errors: [shape] };
  const active = activeRegressions(root, events, null);
  const seen = new Set();
  doc.forEach((r, i) => {
    const w = `retire.json[${i}]`;
    if (!r || typeof r !== 'object' || Array.isArray(r)) return errors.push(`${w}: must be an object with "view", "quote", "reason" and, for one measure, "measure"`);
    for (const k of Object.keys(r)) if (!['view', 'measure', 'quote', 'reason'].includes(k)) errors.push(`${w}: unknown field "${k}"`);
    if (typeof r.view !== 'string' || !active.has(r.view)) errors.push(`${w}: "${r.view}" is not a regression view in force; those are: ${[...active.keys()].join(', ') || 'none'}`);
    else if (r.measure !== undefined) {
      const labels = active.get(r.view);
      if (typeof r.measure !== 'string' || !labels.has(r.measure)) errors.push(`${w}: "${r.measure}" is not a measure in force in ${r.view}; its measures are: ${[...labels].map((l) => `"${l}"`).join(', ') || 'none'}`);
    }
    const key = retiredKey({ view: r.view, measure: r.measure });
    if (seen.has(key)) errors.push(`${w}: ${r.measure ? `measure "${r.measure}" of ` : ''}"${r.view}" is listed twice`);
    seen.add(key);
    if (rejected.has(key)) errors.push(`${w}: the reviewer rejected retiring ${r.measure ? `measure "${r.measure}" of ` : ''}"${r.view}" (see this task's verdict), so it can't be retired again; take it out of retire.json`);
    if (!(typeof r.reason === 'string' && r.reason.trim().length >= 10 && r.reason.length <= 400)) errors.push(`${w}: "reason" must say (10-400 characters${typeof r.reason === 'string' ? `; it has ${r.reason.trim().length}` : ''}) what this task deliberately changes that makes the ${r.measure ? 'measure' : 'view'} invalid`);
    if (!known.has(key)) {
      if (!(typeof r.quote === 'string' && r.quote.trim().split(/\s+/).length >= QUOTE_MIN_WORDS)) errors.push(`${w}: "quote" must copy, word for word, the words of the task's text (at least ${QUOTE_MIN_WORDS}) that make the change that invalidates this ${r.measure ? 'measure' : 'view'}`);
      else if (taskText != null && !quoteIn(r.quote, taskText)) errors.push(`${w}: the quote "${r.quote.slice(0, 120)}" is not in the task's text, word for word (only case, spacing and markdown marks may differ). Quote the sentence of the task that makes this change; if no sentence does, the task doesn't change what this measure sees, so don't retire it`);
    }
  });
  if (!errors.length) {
    const whole = new Set(doc.filter((r) => r.measure === undefined).map((r) => r.view));
    for (const r of doc) if (r.measure !== undefined && whole.has(r.view)) errors.push(`retire.json: "${r.view}" is retired whole, so don't also retire its measure "${r.measure}"`);
  }
  return { items: errors.length ? [] : doc.map((r) => ({ view: r.view, measure: r.measure ?? null, quote: r.quote ?? null, reason: r.reason })), errors };
}
