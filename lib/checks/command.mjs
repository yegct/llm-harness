// command.mjs - "harness check": build, then run the generic checks, the
// current task's locked checks and the regression views.
//
//   harness check                   full check of the current task
//   harness check --view a,b        only views whose names contain a or b
//                                   (quick iteration; never a pass);
//                                   --view a --view b does the same
//   harness check --draft FILE      plan step: try draft checks against the
//                                   current build before they are locked; shows
//                                   every measured value (never a pass)
//   In a --bare run there are no tasks: a full check is the generic checks
//   and the phone pass, and a draft's views need no measures.
//   harness check --all             every regression view (otherwise, with more
//                                   than 10, a check runs a sample of them)
//   harness check --mobile          only the phone pass (see mobile.mjs); the
//                                   final views (--regressions-only) include it
//                                   unless project.json says "mobile": false
//   Runner-only options: --task ID, --no-bank, --no-build, --out DIR,
//   --no-regressions, --regressions-only, --shoot FILE
//
// Prints a summary ending in "RESULT: ...". Exit codes: 0 pass, 1 fail,
// 2 harness problem (not the project's fault). Draft and partial runs exit 0
// when they ran, whatever they found.

import { readFileSync, existsSync, writeFileSync, mkdirSync } from 'node:fs';
import { join, relative, resolve } from 'node:path';
import { build } from '../build.mjs';
import { loadMachine } from '../machine.mjs';
import { paths, loadSettings } from '../project.mjs';
import { readEvents, currentTask, acceptedTasks, lockOf, retiredViews, retiredKey, retiredName, rejectedRetirements, isBareRun } from '../state.mjs';
import { parseWorklist } from '../worklist.mjs';
import { readRetire, withoutRetired, onlyRetired, RETIRED_SUFFIX } from './retire.mjs';
import { parseChecks, COMPARISONS } from './validate.mjs';
import { runViews } from './run.mjs';
import { bank } from '../bank.mjs';
import { clockLine } from '../session.mjs';

import { sha256 } from './lock.mjs';
export { sha256 };
export const REGRESSION_SAMPLE = 10; // regression views a sampled check runs,
export const RECENT_TASKS = 3;       // always including those of the last three accepted tasks
export const SLOW_KEPT_SECONDS = 8;  // a draft check points out a kept view whose actions take longer

// The task's own views marked "keep" whose actions (nearly always long
// steps) took longer than that, slowest first. results: runViews' views.
export function slowKeptViews(views, results) {
  return views.filter((v) => v.keep && !v.regression && !v.retired)
    .map((v) => ({ name: v.name, secs: results[v.name]?.secs?.actions ?? 0, stepped: (v.actions || []).reduce((s, a) => s + (a.step || 0), 0) }))
    .filter((v) => v.secs > SLOW_KEPT_SECONDS)
    .sort((a, b) => b.secs - a.secs);
}

function parseArgs(argv) {
  const o = { view: null, draft: null, task: null, bank: true, build: true, out: null, regressions: true, machine: null, regressionsOnly: false, shoot: null, all: false, mobile: false };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    const val = () => { const v = argv[++i]; if (v === undefined || v.startsWith('--')) throw new Error(`${a} needs a value`); return v; };
    if (a === '--view') o.view = [...(o.view || []), ...val().split(',').map((s) => s.trim()).filter(Boolean)];
    else if (a === '--draft') o.draft = val();
    else if (a === '--task') o.task = val();
    else if (a === '--out') o.out = val();
    else if (a === '--machine') o.machine = val();
    else if (a === '--no-bank') o.bank = false;
    else if (a === '--no-build') o.build = false;
    else if (a === '--no-regressions') o.regressions = false;
    else if (a === '--regressions-only') o.regressionsOnly = true;
    else if (a === '--all') o.all = true;
    else if (a === '--mobile') o.mobile = true;
    else if (a === '--shoot') o.shoot = val();
    else throw new Error(`unknown option ${a}`);
  }
  return o;
}

// A frame-time measurement, as the check prints it.
const frameText = (fr) => (fr.runsMs.length === 1 ? `${fr.medianMs} ms (one run: at most half the limit)` : `median ${fr.medianMs} ms of [${fr.runsMs.join(', ')}]`);

// How long the check took, for the summary (the runner and the session
// statistics read this line: keep "Check time: <n> s").
export function checkTimeLine(r) {
  const ran = Object.values(r.views).filter((v) => !v.skipped).length;
  const shared = Object.values(r.views).filter((v) => v.sharedWith).length;
  const retried = Object.values(r.views).filter((v) => v.retried).length;
  return `Check time: ${Math.round(r.secs)} s (${ran} view${ran === 1 ? '' : 's'}${r.generic ? ' and the default view' : ''}${r.mobile ? ', phone pass' : ''}; ${r.pageLoads} page load${r.pageLoads === 1 ? '' : 's'}${shared ? `, ${shared} views sharing one with another` : ''}; up to ${r.parallel} at a time${retried ? `; ${retried} run again on ${retried === 1 ? 'its' : 'their'} own` : ''})`;
}

function harnessError(msg) {
  console.log(`HARNESS ERROR: ${msg}`);
  console.log('RESULT: FAIL (harness problem, not necessarily the project)');
  return 2;
}

// Where a view looks from: its URL parameters and the input that moves
// things (keys, pointer, and time while a key is held). Waits, time with no
// key held and scripts that only record a value (window.__x = ...) don't
// change the viewpoint, so views differing only in those look from the same
// place.
export function viewpoint(v) {
  const held = new Set();
  const input = [];
  for (const a of v.actions || []) {
    const [k, val] = Object.entries(a)[0] || [];
    if (k === 'down') { held.add(val); input.push(a); } else if (k === 'up') { held.delete(val); input.push(a); } else if (k === 'step') { if (held.size) input.push(a); } else if (k === 'wait') { /* time only */ } else if (k === 'js') { if (!/^\s*window\.__\w+\s*=[^;]*;?\s*$/.test(val)) input.push(a); } else input.push(a);
  }
  return `${v.device ? `${v.device}:` : ''}${(v.query || '').replace(/^\?/, '')}|${JSON.stringify(input)}`;
}

// The area a pixel or region measure looks at, as fractions of the screen.
const areaOf = (m) => ('x0' in m ? [m.x0, m.y0, m.x1, m.y1] : [m.x - 0.01, m.y - 0.01, m.x + 0.01, m.y + 0.01]);
// The share of area a that b covers.
const covered = (a, b) => {
  const w = Math.min(a[2], b[2]) - Math.max(a[0], b[0]), h = Math.min(a[3], b[3]) - Math.max(a[1], b[1]);
  return w > 0 && h > 0 ? (w * h) / ((a[2] - a[0]) * (a[3] - a[1])) : 0;
};
export const OVERLAP_SHARE = 0.15;

// Regression measures (pixels and regions) of which a view of this task, from
// the same viewpoint, also measures a good part (OVERLAP_SHARE of the area or
// more): a new feature there is likely to change what they see. A feature in
// a corner of a wide region barely moves its mean, so those aren't listed.
export function overlappingMeasures(views) {
  const own = views.filter((v) => !v.regression);
  const out = [];
  for (const rv of views.filter((v) => v.regression)) {
    const mine = own.filter((v) => viewpoint(v) === viewpoint(rv));
    for (const m of [...(rv.pixels || []), ...(rv.regions || [])]) {
      // A comparison measure also looks at the area it compares with.
      const areas = [areaOf(m), ...COMPARISONS.filter((k) => m[k]).map((k) => areaOf(m[k]))];
      for (const v of mine) {
        const hit = [...(v.pixels || []), ...(v.regions || [])].map((n) => ({ n, share: Math.max(...areas.map((a) => covered(a, areaOf(n)))) })).sort((a, b) => b.share - a.share)[0];
        if (hit && hit.share >= OVERLAP_SHARE) { out.push({ view: rv.name, label: m.label, own: v.name, ownLabel: hit.n.label, share: hit.share }); break; }
      }
    }
  }
  return out;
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
  const mode = o.shoot ? 'shoot' : o.regressionsOnly ? 'final' : o.mobile ? 'mobile' : o.draft ? 'draft' : o.view ? 'partial' : 'full';
  if (mode === 'shoot' || mode === 'mobile') o.regressions = false;
  const bare = isBareRun(events);
  const fails = [];

  // ---- which checks ----
  let own;
  if (mode === 'final' || mode === 'mobile') own = { views: [] };
  else if (mode === 'shoot') {
    const parsed = parseChecks(readFileSync(resolve(root, o.shoot), 'utf8'), { showcase: true });
    if (parsed.errors.length) return harnessError(`${o.shoot} is not valid: ${parsed.errors.join('; ')}`);
    own = parsed.doc;
  } else if (o.draft) {
    const file = resolve(root, o.draft);
    if (!existsSync(file)) return harnessError(`draft file ${o.draft} does not exist`);
    const showcase = bare || /^showcase\//.test(relative(root, file));
    const parsed = parseChecks(readFileSync(file, 'utf8'), { showcase });
    if (parsed.errors.length) {
      console.log(`The draft checks in ${o.draft} are not valid:`);
      for (const e of parsed.errors.slice(0, 30)) console.log(`  - ${e}`);
      console.log('RESULT: INVALID (fix the file and run again)');
      return 1;
    }
    own = parsed.doc;
  } else if (bare) {
    if (o.view) return harnessError('--view goes with --draft in this run: harness check --draft scratch/views.json --view <name>');
    own = { views: [] };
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
  const retiredNow = new Map(); // retiredKey -> { r, by }: whole views and single measures
  if (o.regressions) {
    const accepted = new Set(acceptedTasks(events).map((a) => a.id));
    for (const r of retiredViews(events)) if (r.by === task || accepted.has(r.by)) retiredNow.set(retiredKey(r), { r, by: r.by });
    if (mode === 'draft' && draftTask) {
      // Draft retirements of the task being planned, so its draft checks can be tried as they will run.
      const wlFile = join(root, 'worklist.md');
      const taskText = existsSync(wlFile) ? parseWorklist(readFileSync(wlFile, 'utf8')).tasks.find((w) => w.id === draftTask)?.text ?? null : null;
      const known = new Set(retiredViews(events).filter((r) => r.by === draftTask).map(retiredKey));
      const dr = readRetire(root, draftTask, events, { taskText, known, rejected: rejectedRetirements(events, draftTask) });
      for (const r of dr.items) retiredNow.set(retiredKey(r), { r, by: `${draftTask} (draft)` });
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
      for (const v of parsed.doc.views) {
        const name = `${acc.id}-${v.name}`;
        if (!v.keep) continue;
        // This task's own retirements still run, not counted, so the reviewer
        // can see what each retired measure would have said.
        const mine = [...retiredNow.values()].filter(({ r, by }) => by === task && r.view === name).map(({ r }) => r);
        if (mine.length) {
          const shadow = onlyRetired(v, mine.some((r) => !r.measure) ? null : new Set(mine.map((r) => r.measure)));
          if (shadow) views.push({ ...shadow, name: mine.some((r) => !r.measure) ? name : `${name}${RETIRED_SUFFIX}`, task: acc.id, retired: true });
        }
        if (retiredNow.has(name)) continue;
        const gone = new Set([...retiredNow.values()].filter(({ r }) => r.view === name && r.measure).map(({ r }) => r.measure));
        const left = withoutRetired(v, gone);
        if (left) views.push({ ...left, name, task: acc.id, regression: true });
      }
    }
  }
  // Planning: earlier measures that look where this task's own checks look.
  const overlaps = mode === 'draft' && draftTask && draftTask !== 'showcase' ? overlappingMeasures(views) : [];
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

  const outDir = o.out ? resolve(root, o.out) : mode === 'mobile' ? join(root, 'scratch', 'checks', 'mobile') : P.checkOut(o.draft ? draftTask || (bare ? 'bare' : 'unplanned') : task || (bare ? 'bare' : mode), mode);
  const r = await runViews(views, {
    pagePath: P.dist, outDir, machine,
    limits: { maxFrameMs: settings.maxFrameMs, startupSeconds: settings.startupSeconds },
    generic: mode !== 'partial' && mode !== 'shoot' && mode !== 'mobile',
    mobile: mode === 'mobile' || ((mode === 'final' || (bare && mode === 'full')) && settings.mobile),
  });
  if (r.harnessError) return harnessError(r.harnessError);
  const failures = [...fails, ...r.failures];
  const pass = failures.length === 0;

  // ---- report ----
  const rel = relative(root, outDir) || '.';
  const title = mode === 'final' ? `Final views (default view${r.mobile ? ', the phone pass' : ''} and regression views of accepted tasks)` : mode === 'mobile' ? 'Phone pass (the default view on a phone and a tablet, in WebKit)' : mode === 'shoot' ? `Showcase views from ${o.shoot}` : mode === 'draft' ? `${bare ? 'Views' : 'Draft checks'} from ${o.draft}` : bare ? `Check of the demo (default view${r.mobile ? ' and the phone pass' : ''})` : mode === 'partial' ? `Partial check of ${task} (views matching ${o.view.join(', ')})` : `Check of ${task}`;
  console.log(`${title}`);
  console.log(`  GPU: ${r.gpu}`);
  if (r.firstConsoleError) console.log(`  FIRST CONSOLE ERROR: ${r.firstConsoleError}`);
  if (r.startupSeconds != null) console.log(`  Startup (page load to ready): ${r.startupSeconds} s; limit ${settings.startupSeconds} s`);
  if (r.frame) console.log(`  Frame time, default view at ${r.frame.viewport}: ${frameText(r.frame)}; limit ${settings.maxFrameMs} ms`);
  // Earlier tasks' regression views first, the task's own views last, next
  // to the result: those are the values a session looks for, and output is
  // often cut to its last lines. In a draft or partial check, a regression
  // view whose measures all pass takes one line.
  const ordered = Object.entries(r.views).sort(([, a], [, b]) => Number(!a.regression) - Number(!b.regression));
  for (const [name, v] of ordered) {
    const tag = `${v.regression ? ' (regression)' : ''}${v.retired ? ' (retired by this task: run for the reviewer, not counted)' : ''}${v.device ? ` (${v.device}, WebKit)` : ''}`;
    if (v.skipped) { console.log(`  View "${name}"${tag}: not run (stopped early)`); continue; }
    if (!v.image) { console.log(`  View "${name}"${tag}: no screenshot`); continue; }
    const detailed = mode === 'draft' || mode === 'partial' || v.retired;
    const allPass = !v.stuck && (v.probes || []).every((p) => p.ok) && v.image.pixels.every((p) => p.ok) && v.image.regions.every((g) => g.ok);
    if (detailed && v.regression && allPass) {
      const n = (v.probes || []).length + v.image.pixels.length + v.image.regions.length;
      console.log(`  View "${name}"${tag}: ${rel}/${v.screenshot}  all ${n} measure${n === 1 ? '' : 's'} pass`);
      continue;
    }
    console.log(`  View "${name}"${tag}: ${rel}/${v.screenshot}  mean rgb(${v.image.mean}), std. dev. ${v.image.stdDev}`);
    if (v.annotated) console.log(`    with the checks drawn on it: ${rel}/${v.annotated}`);
    if (v.zooms) console.log(`    small regions enlarged: ${v.zooms.map((z) => `${rel}/${z}`).join(', ')}`);
    if (detailed) {
      // Show every measured value, so thresholds can be set from what exists.
      for (const p of v.probes || []) console.log(`      probe "${p.label}": ${p.error ? `error: ${p.error}` : p.value} (want ${p.want}) ${p.ok ? 'ok' : 'FAILS'}`);
      for (const p of v.image.pixels) console.log(`      pixel "${p.label}": rgb(${p.got}) (want rgb(${p.expected}) ±${p.tolerance}) ${p.ok ? 'ok' : 'FAILS'}`);
      for (const g of v.image.regions) {
        const cmp = Object.entries(g.compare || {}).map(([k, a]) => (k === 'differsFrom' ? `; ${k}: ${a.rel} from rgb(${a.mean}) (want ${a.want})` : `; ${k}: ${a.rel} the area's brightness ${a.brightness} (want ${a.want})`)).join('');
        console.log(`      region "${g.label}": mean rgb(${g.mean}), brightness ${g.brightness}, texture ${g.texture}, dx/dy ${g.dxOverDy}${g.holes !== undefined ? `, holes ${g.holes}` : ''}${cmp} ${g.ok ? 'ok' : 'FAILS'}`);
      }
    }
    if (v.frame) console.log(`      frame time at ${v.frame.viewport}: ${frameText(v.frame)}`);
  }
  if (r.mobile) {
    console.log(`  Phones and tablets (WebKit, touch; no frame-rate target): ${r.mobile.failures.length ? `${r.mobile.failures.length} problem(s)` : 'no problems'}`);
    for (const [name, d] of Object.entries(r.mobile.devices)) {
      if (!d.ready) { console.log(`    ${name} (${d.size}): did not start`); continue; }
      const c = d.layout?.canvas;
      console.log(`    ${name} (${d.size}, pixel ratio ${d.pixelRatio}): ${d.screenshot ? `${rel}/${d.screenshot}` : 'no screenshot'}${d.turnedScreenshot ? `, turned: ${rel}/${d.turnedScreenshot}` : ''}${c ? `; canvas ${c.w}x${c.h} drawing ${c.bw}x${c.bh}, touch-action ${c.touchAction}` : ''}`);
    }
  }
  if (sampled) console.log(`  Regression views: ${sampled.run} of ${sampled.of} run (a sample: those of the last ${RECENT_TASKS} accepted tasks plus a rotating selection). Run "harness check --all" to run every one; the runner's own check always does.`);
  for (const { r, by } of retiredNow.values()) console.log(`  Retired regression ${r.measure ? 'measure' : 'view'} (${by === task ? 'run for the reviewer, not counted' : 'not run'}): ${retiredName(r)}, retired by ${by}`);
  for (const f of r.retiredFailures || []) console.log(`  RETIRED, NOT COUNTED: ${f}`);
  if (overlaps.length) {
    console.log('  Earlier measures that look where this task\'s checks look (same viewpoint, overlapping area):');
    for (const x of overlaps.slice(0, 20)) console.log(`    ${x.view} "${x.label}": ${Math.round(100 * x.share)}% of it is inside ${x.own} "${x.ownLabel}"`);
    if (overlaps.length > 20) console.log(`    ... and ${overlaps.length - 20} more`);
    console.log('  They were set for the scene before this task. For each, decide: if this task will change what it sees (it replaces');
    console.log('  something there, or puts something new there), retire that measure in retire.json (see AGENTS.md); otherwise leave it.');
  }
  if (mode === 'draft' && draftTask && draftTask !== 'showcase') {
    for (const v of slowKeptViews(views, r.views)) {
      console.log(`  NOTE: "${v.name}" is slow to keep: its actions took ${Math.round(v.secs)} s${v.stepped ? ` (${+v.stepped.toFixed(1)} s of simulated time)` : ''}, and every later task runs it again.`);
      console.log('  If a shorter view would reliably notice this feature breaking too, keep that one instead and leave this one unkept (see "Make kept views quick" in AGENTS.md).');
    }
  }
  for (const n of r.notes) console.log(`  NOTE: ${n}`);
  for (const f of failures.slice(0, 30)) console.log(`  FAIL: ${f}`);
  if (failures.length > 30) console.log(`  ... and ${failures.length - 30} more (see ${rel}/result.json)`);
  const regNames = new Set(views.filter((v) => v.regression).map((v) => v.name));
  if (!o.task && (mode === 'full' || mode === 'partial') && r.failures.some((f) => regNames.has((f.match(/^\[([^\]]+)\]/) || [])[1]))) {
    console.log('  NOTE: an earlier task\'s regression measure fails. If this task\'s own feature, built as described, is what changed');
    console.log(`  what it sees, don't tune lighting, colours or other objects to satisfy it: dispute it in tasks/${task}/check-dispute.md.`);
  }
  console.log(`  ${checkTimeLine(r)}`);
  console.log(`  Details: ${rel}/result.json`);
  const clock = clockLine(root);
  if (clock) console.log(`  ${clock}`);

  if (mode === 'mobile') {
    console.log(`RESULT: ${pass ? 'PASS' : 'FAIL'} (phone pass)`);
    return pass ? 0 : 1;
  }
  if (mode === 'final' || mode === 'shoot') {
    console.log(`RESULT: DONE (${mode === 'final' ? 'final views' : 'showcase'}: ${failures.length} failure(s))`);
    return 0;
  }
  if (mode === 'draft' && bare) {
    console.log(`RESULT: VIEWS ${pass ? 'shot' : `shot, with ${failures.length} problem(s)`} (your own views; plain "harness check" is the check that counts)`);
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
  if (pass && o.bank && !bare) {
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
