// retire.mjs - a task may retire kept views of earlier tasks that its own,
// planned change makes invalid (for example a placeholder it replaces, or a
// panel that now covers part of the screen). tasks/<id>/retire.json:
//
//   [ { "view": "t001-default", "reason": "t002 replaces the placeholder box this view measures" } ]
//
// Only views currently re-run as regression views can be retired, at most
// three per task, each with a reason. The reviewer sees every retirement,
// and the run report lists them.

import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { acceptedTasks, retiredViews } from '../state.mjs';
import { parseChecks } from './validate.mjs';

export const MAX_RETIRE = 3;

// Names of the regression views currently in force (kept views of accepted
// tasks, minus those retired by accepted tasks or by `forTask` itself).
export function activeRegressionViews(root, events, forTask = null) {
  const accepted = new Set(acceptedTasks(events).map((a) => a.id));
  const retired = new Set(retiredViews(events).filter((r) => r.by === forTask || accepted.has(r.by)).map((r) => r.view));
  const names = [];
  for (const id of accepted) {
    if (id === forTask) continue;
    const f = join(root, 'tasks', id, 'checks.json');
    if (!existsSync(f)) continue;
    const { doc } = parseChecks(readFileSync(f, 'utf8'));
    for (const v of doc?.views || []) if (v.keep && !retired.has(`${id}-${v.name}`)) names.push(`${id}-${v.name}`);
  }
  return names;
}

// Returns { items, errors }. A missing file is an empty list.
export function readRetire(root, id, events) {
  const f = join(root, 'tasks', id, 'retire.json');
  if (!existsSync(f)) return { items: [], errors: [] };
  let doc;
  try { doc = JSON.parse(readFileSync(f, 'utf8')); } catch (e) { return { items: [], errors: [`retire.json is not valid JSON: ${e.message}`] }; }
  const errors = [];
  if (!Array.isArray(doc)) return { items: [], errors: ['retire.json must be a list like [{"view": "t001-default", "reason": "..."}]'] };
  if (doc.length > MAX_RETIRE) errors.push(`retire.json: at most ${MAX_RETIRE} views can be retired by one task`);
  const active = new Set(activeRegressionViews(root, events, null));
  const seen = new Set();
  doc.forEach((r, i) => {
    const w = `retire.json[${i}]`;
    if (!r || typeof r !== 'object' || Array.isArray(r)) return errors.push(`${w}: must be an object with "view" and "reason"`);
    for (const k of Object.keys(r)) if (k !== 'view' && k !== 'reason') errors.push(`${w}: unknown field "${k}"`);
    if (typeof r.view !== 'string' || !active.has(r.view)) errors.push(`${w}: "${r.view}" is not a regression view in force; those are: ${[...active].join(', ') || 'none'}`);
    else if (seen.has(r.view)) errors.push(`${w}: "${r.view}" is listed twice`);
    seen.add(r.view);
    if (!(typeof r.reason === 'string' && r.reason.trim().length >= 10 && r.reason.length <= 400)) errors.push(`${w}: "reason" must say (10-400 characters) what this task deliberately changes that makes the view invalid`);
  });
  return { items: errors.length ? [] : doc, errors };
}
