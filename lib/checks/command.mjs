// command.mjs - "harness check": build, then run the generic checks, the
// current task's locked checks and the regression views.
//
//   harness check                   full check of the current task
//   harness check --view a,b        only views whose names contain a or b
//                                   (quick iteration; never a pass)
//   harness check --draft FILE      plan step: try draft checks against the
//                                   current build before they are locked; shows
//                                   every measured value (never a pass)
//   harness check --all             every regression view (otherwise, with more
//                                   than 10, a check runs a sample of them)
//   Runner-only options: --task ID, --no-bank, --no-build, --out DIR,
//   --no-regressions
//
// Prints a summary ending in "RESULT: ...". Exit codes: 0 pass, 1 fail,
// 2 harness problem (not the project's fault). Draft and partial runs exit 0
// when they ran, whatever they found.

import { readFileSync, existsSync, writeFileSync, mkdirSync } from 'node:fs';
import { join, relative, resolve } from 'node:path';
import { build } from '../build.mjs';
import { loadMachine } from '../machine.mjs';
import { paths, loadSettings } from '../project.mjs';
import { readEvents, currentTask, acceptedTasks, lockOf, retiredViews } from '../state.mjs';
import { readRetire } from './retire.mjs';
import { parseChecks } from './validate.mjs';
import { runViews } from './run.mjs';
import { bank } from '../bank.mjs';
import { clockLine } from '../session.mjs';

import { sha256 } from './lock.mjs';
export { sha256 };
export const REGRESSION_SAMPLE = 10; // regression views a sampled check runs,
export const RECENT_TASKS = 3;       // always including those of the last three accepted tasks

function parseArgs(argv) {
  const o = { view: null, draft: null, task: null, bank: true, build: true, out: null, regressions: true, machine: null, regressionsOnly: false, shoot: null, all: false };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    const val = () => { const v = argv[++i]; if (v === undefined || v.startsWith('--')) throw new Error(`${a} needs a value`); return v; };
    if (a === '--view') o.view = val().split(',').map((s) => s.trim()).filter(Boolean);
    else if (a === '--draft') o.draft = val();
    else if (a === '--task') o.task = val();
    else if (a === '--out') o.out = val();
    else if (a === '--machine') o.machine = val();
    else if (a === '--no-bank') o.bank = false;
    else if (a === '--no-build') o.build = false;
    else if (a === '--no-regressions') o.regressions = false;
    else if (a === '--regressions-only') o.regressionsOnly = true;
    else if (a === '--all') o.all = true;
    else if (a === '--shoot') o.shoot = val();
    else throw new Error(`unknown option ${a}`);
  }
  return o;
}

function harnessError(msg) {
  console.log(`HARNESS ERROR: ${msg}`);
  console.log('RESULT: FAIL (harness problem, not necessarily the project)');
  return 2;
}

export async function checkCommand(argv, root = process.cwd()) {
  let o;
  try { o = parseArgs(argv); } catch (e) { return harnessError(`${e.message}. Usage: harness check [--view a,b] [--draft FILE]`); }
  const P = paths(root);
  let settings, machine;
  try { settings = loadSettings(root); } catch (e) { return harnessError(e.message); }
  try { machine = loadMachine(o.machine || undefined); } catch (e) { return harnessError(e.message); }
  const events = readEvents(P.state);

  const task = o.task || currentTask(events);
  const draftRel = o.draft ? relative(root, resolve(root, o.draft)) : '';
  const draftTask = o.draft && ((draftRel.match(/^tasks\/([^/]+)\//) || [])[1] || (draftRel.startsWith('showcase/') ? 'showcase' : null));
  const mode = o.shoot ? 'shoot' : o.regressionsOnly ? 'final' : o.draft ? 'draft' : o.view ? 'partial' : 'full';
  if (mode === 'shoot') o.regressions = false;
  const fails = [];

  // ---- which checks ----
  let own;
  if (mode === 'final') own = { views: [] };
  else if (mode === 'shoot') {
    const parsed = parseChecks(readFileSync(resolve(root, o.shoot), 'utf8'), { showcase: true });
    if (parsed.errors.length) return harnessError(`${o.shoot} is not valid: ${parsed.errors.join('; ')}`);
    own = parsed.doc;
  } else if (o.draft) {
    const file = resolve(root, o.draft);
    if (!existsSync(file)) return harnessError(`draft file ${o.draft} does not exist`);
    const showcase = /^showcase\//.test(relative(root, file));
    const parsed = parseChecks(readFileSync(file, 'utf8'), { showcase });
    if (parsed.errors.length) {
      console.log(`The draft checks in ${o.draft} are not valid:`);
      for (const e of parsed.errors.slice(0, 30)) console.log(`  - ${e}`);
      console.log('RESULT: INVALID (fix the file and run again)');
      return 1;
    }
    own = parsed.doc;
  } else {
    if (!task) return harnessError('there is no current task with locked checks. In a plan step, use: harness check --draft <file>');
    const file = P.checks(task);
    if (!existsSync(file)) return harnessError(`tasks/${task}/checks.json is missing`);
    const buf = readFileSync(file);
    const lock = lockOf(events, task);
    if (!lock) return harnessError(`task ${task}'s checks are not locked yet. In a plan step, use: harness check --draft <file>`);
    if (sha256(buf) !== lock) {
      fails.push(`tasks/${task}/checks.json has changed since it was locked. Locked checks can't be changed (the runner restores them). Undo your change to that file.`);
    }
    const parsed = parseChecks(buf.toString('utf8'));
    if (parsed.errors.length) return harnessError(`the locked checks of ${task} don't validate: ${parsed.errors[0]}`);
    own = parsed.doc;
  }

  let views = own.views.map((v) => ({ ...v, task: task || 'draft' }));
  const retiredNow = new Map(); // view -> task that retired it
  if (o.regressions) {
    const accepted = new Set(acceptedTasks(events).map((a) => a.id));
    for (const r of retiredViews(events)) if (r.by === task || accepted.has(r.by)) retiredNow.set(r.view, r.by);
    if (mode === 'draft' && draftTask) {
      // Draft retirements of the task being planned, so its draft checks can be tried as they will run.
      const dr = readRetire(root, draftTask, events);
      for (const r of dr.items) retiredNow.set(r.view, `${draftTask} (draft)`);
      for (const e of dr.errors) console.log(`NOTE: ${e}`);
    }
    for (const acc of acceptedTasks(events)) {
      if (acc.id === task) continue;
      const file = P.checks(acc.id);
      if (!existsSync(file)) { fails.push(`regression: tasks/${acc.id}/checks.json (an accepted task) is missing`); continue; }
      const buf = readFileSync(file);
      if (acc.lock && sha256(buf) !== acc.lock) { fails.push(`regression: tasks/${acc.id}/checks.json has changed since it was locked`); continue; }
      const parsed = parseChecks(buf.toString('utf8'));
      if (parsed.errors.length) continue;
      for (const v of parsed.doc.views) if (v.keep && !retiredNow.has(`${acc.id}-${v.name}`)) views.push({ ...v, name: `${acc.id}-${v.name}`, task: acc.id, regression: true });
    }
  }
  // Many regression views make every check slow. The model's own checks
  // (full and draft) run a sample: all views of the most recently accepted
  // tasks plus a rotating selection of the rest. --all runs every one; the
  // runner's checks (--task, --regressions-only) always run every one.
  let sampled = null;
  const regs = views.filter((v) => v.regression);
  if (!o.all && !o.task && !o.view && (mode === 'full' || mode === 'draft') && regs.length > REGRESSION_SAMPLE) {
    const order = acceptedTasks(events).map((a) => a.id);
    const recentTasks = new Set(order.slice(-RECENT_TASKS));
    const recent = regs.filter((v) => recentTasks.has(v.task));
    const rest = regs.filter((v) => !recentTasks.has(v.task));
    const k = Math.max(0, REGRESSION_SAMPLE - recent.length);
    const counterFile = join(root, 'scratch', '.regression-rotation');
    let counter = 0;
    try { counter = Number(readFileSync(counterFile, 'utf8')) || 0; } catch {}
    const picked = new Set();
    for (let i = 0; i < Math.min(k, rest.length); i++) picked.add(rest[(counter * k + i) % rest.length].name);
    try { mkdirSync(join(root, 'scratch'), { recursive: true }); writeFileSync(counterFile, String(counter + 1)); } catch {}
    const keep = new Set([...recent.map((v) => v.name), ...picked]);
    sampled = { run: keep.size, of: regs.length };
    views = views.filter((v) => !v.regression || keep.has(v.name));
  }
  if (o.view) {
    views = views.filter((v) => o.view.some((f) => v.name.includes(f)));
    if (!views.length) return harnessError(`no view matches --view ${o.view.join(',')}`);
  }

  // ---- build ----
  if (o.build) {
    const b = await build(root);
    for (const m of b.messages) console.log(m);
    if (!b.ok) {
      console.log('BUILD FAILED, so nothing was checked.');
      console.log('RESULT: FAIL');
      return 1;
    }
  }
  if (!existsSync(P.dist)) return harnessError('dist/index.html does not exist (build first)');

  const outDir = o.out ? resolve(root, o.out) : P.checkOut(o.draft ? draftTask || 'unplanned' : task || mode, mode);
  const r = await runViews(views, {
    pagePath: P.dist, outDir, machine,
    limits: { maxFrameMs: settings.maxFrameMs, startupSeconds: settings.startupSeconds },
    generic: mode !== 'partial' && mode !== 'shoot',
  });
  if (r.harnessError) return harnessError(r.harnessError);
  const failures = [...fails, ...r.failures];
  const pass = failures.length === 0;

  // ---- report ----
  const rel = relative(root, outDir) || '.';
  const title = mode === 'final' ? 'Final views (default view and regression views of accepted tasks)' : mode === 'shoot' ? `Showcase views from ${o.shoot}` : mode === 'draft' ? `Draft checks from ${o.draft}` : mode === 'partial' ? `Partial check of ${task} (views matching ${o.view.join(', ')})` : `Check of ${task}`;
  console.log(`${title}`);
  console.log(`  GPU: ${r.gpu}`);
  if (r.firstConsoleError) console.log(`  FIRST CONSOLE ERROR: ${r.firstConsoleError}`);
  if (r.startupSeconds != null) console.log(`  Startup (page load to ready): ${r.startupSeconds} s; limit ${settings.startupSeconds} s`);
  if (r.frame) console.log(`  Frame time, default view at ${r.frame.viewport}: median ${r.frame.medianMs} ms of [${r.frame.runsMs.join(', ')}]; limit ${settings.maxFrameMs} ms`);
  for (const [name, v] of Object.entries(r.views)) {
    const tag = v.regression ? ' (regression)' : '';
    if (v.skipped) { console.log(`  View "${name}"${tag}: not run (stopped early)`); continue; }
    if (!v.image) { console.log(`  View "${name}"${tag}: no screenshot`); continue; }
    console.log(`  View "${name}"${tag}: ${rel}/${v.screenshot}  mean rgb(${v.image.mean}), std. dev. ${v.image.stdDev}`);
    if (v.annotated) console.log(`    with the checks drawn on it: ${rel}/${v.annotated}`);
    if (mode === 'draft' || mode === 'partial') {
      // Show every measured value, so thresholds can be set from what exists.
      for (const p of v.probes || []) console.log(`      probe "${p.label}": ${p.error ? `error: ${p.error}` : p.value} (want ${p.want}) ${p.ok ? 'ok' : 'FAILS'}`);
      for (const p of v.image.pixels) console.log(`      pixel "${p.label}": rgb(${p.got}) (want rgb(${p.expected}) ±${p.tolerance}) ${p.ok ? 'ok' : 'FAILS'}`);
      for (const g of v.image.regions) console.log(`      region "${g.label}": mean rgb(${g.mean}), texture ${g.texture}, dx/dy ${g.dxOverDy}${g.holes !== undefined ? `, holes ${g.holes}` : ''} ${g.ok ? 'ok' : 'FAILS'}`);
    }
    if (v.frame) console.log(`      frame time at ${v.frame.viewport}: median ${v.frame.medianMs} ms of [${v.frame.runsMs.join(', ')}]`);
  }
  if (sampled) console.log(`  Regression views: ${sampled.run} of ${sampled.of} run (a sample: those of the last ${RECENT_TASKS} accepted tasks plus a rotating selection). Run "harness check --all" to run every one; the runner's own check always does.`);
  for (const [v, by] of retiredNow) console.log(`  Retired regression view (not run): ${v}, retired by ${by}`);
  for (const n of r.notes) console.log(`  NOTE: ${n}`);
  for (const f of failures.slice(0, 30)) console.log(`  FAIL: ${f}`);
  if (failures.length > 30) console.log(`  ... and ${failures.length - 30} more (see ${rel}/result.json)`);
  console.log(`  Details: ${rel}/result.json`);
  const clock = clockLine(root);
  if (clock) console.log(`  ${clock}`);

  if (mode === 'final' || mode === 'shoot') {
    console.log(`RESULT: DONE (${mode === 'final' ? 'final views' : 'showcase'}: ${failures.length} failure(s))`);
    return 0;
  }
  if (mode === 'draft') {
    console.log(`RESULT: DRAFT ${pass ? 'all measures pass' : `${failures.length} failure(s)`} (a draft is never a pass; new features are expected to fail until they are built, but regression views and the default view should pass)`);
    return 0;
  }
  if (mode === 'partial') {
    console.log(`RESULT: PARTIAL ${pass ? 'PASS' : 'FAIL'} (only some views ran; this is never a task pass: run "harness check" before finishing)`);
    return 0;
  }
  if (pass && o.bank) {
    try {
      const c = bank(root, task, `banked ${task}: harness check passed at ${new Date().toISOString()}`);
      console.log(`  Banked: this passing state is saved (${c.slice(0, 10)}); later changes can't lose it.`);
    } catch (e) {
      console.log(`  NOTE: could not bank this state: ${String(e.message).split('\n')[0]}`);
    }
  }
  console.log(`RESULT: ${pass ? 'PASS' : 'FAIL'}`);
  return pass ? 0 : 1;
}
