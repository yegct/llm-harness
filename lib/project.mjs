// project.mjs - a project repository's layout and settings.
//
// Files the harness reads in a project (all relative to its root):
//   DESIGN.md          the design document (the person's; never changed by the model)
//   project.json       optional settings, also the person's:
//                        { "frameRate": 60, "startupSeconds": 15, "budgetHours": null,
//                          "mobile": true }
//                      mobile: the demo also works on phones and tablets (touch,
//                      portrait and landscape); false opts out
//   run/state.tsv      the runner's event log
//   tasks/<id>/        per-task files (checks.json is the locked checks)
//   src/, dist/        source and build output
//   scratch/, logs/, inbox/   ignored by git

import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

export const DEFAULTS = { frameRate: 60, startupSeconds: 15, budgetHours: null, mobile: true };

export const paths = (root) => ({
  root,
  design: join(root, 'DESIGN.md'),
  settings: join(root, 'project.json'),
  state: join(root, 'run', 'state.tsv'),
  tasks: join(root, 'tasks'),
  task: (id) => join(root, 'tasks', id),
  checks: (id) => join(root, 'tasks', id, 'checks.json'),
  scratch: join(root, 'scratch'),
  checkOut: (id, kind) => join(root, 'scratch', 'checks', id, kind),
  dist: join(root, 'dist', 'index.html'),
});

// Returns { frameRate, startupSeconds, budgetHours, mobile, maxFrameMs } or throws with a clear message.
export function loadSettings(root) {
  const p = paths(root).settings;
  let s = {};
  if (existsSync(p)) {
    try { s = JSON.parse(readFileSync(p, 'utf8')); } catch (e) { throw new Error(`project.json is not valid JSON: ${e.message}`); }
    for (const k of Object.keys(s)) if (!(k in DEFAULTS)) throw new Error(`project.json: unknown setting "${k}" (known: ${Object.keys(DEFAULTS).join(', ')})`);
  }
  const out = { ...DEFAULTS, ...s };
  if (!(out.frameRate >= 10 && out.frameRate <= 240)) throw new Error('project.json: frameRate must be between 10 and 240');
  if (!(out.startupSeconds >= 1 && out.startupSeconds <= 120)) throw new Error('project.json: startupSeconds must be between 1 and 120');
  if (out.budgetHours !== null && !(out.budgetHours > 0)) throw new Error('project.json: budgetHours must be a positive number or null');
  if (typeof out.mobile !== 'boolean') throw new Error('project.json: mobile must be true or false');
  out.maxFrameMs = +(1000 / out.frameRate).toFixed(1);
  return out;
}
