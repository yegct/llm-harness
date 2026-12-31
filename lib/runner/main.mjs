// main.mjs - "harness run": drive a project from its design document to a
// finished demo, one fresh opencode session per step.
//
//   harness run --model <provider/model> --think-model <provider/model> [options]
//                                                        (from the project root, in tmux)
//   harness resume [options]   continue the run on the current branch with the
//                              options it was last started with (any option
//                              given replaces the recorded one)
//
//   --model M              the opencode model for implementation, e.g.
//                          aillm/qwen3.8-27b-coder (required)
//   --reopen               reopen this finished run for tweaks described in
//                          inbox notes (same branch; a new segment)
//   --think-model M        the opencode model for every other session:
//                          planning, plans, reviews, replanning, splits,
//                          rethinks, final review, showcase (required; may be
//                          the same as --model, or an entry for the same
//                          server model with a lower per-step output limit)
//   --machine NAME         machine profile (default: by hostname)
//   --pause-after-planning wait for "continue" in the inbox after planning
//   --budget-hours N       hour budget for this run (default: project.json's
//                          budgetHours, if any; always at most twice the
//                          model's initial estimates)
//   --branch NAME          run branch (default: continue the current run
//                          branch if it is unfinished, else <model>/run-<n>)
//   --new                  start a new run branch even if on an unfinished one
//   --bare                 almost no structure: fresh sessions that each do
//                          the most valuable thing next, until --budget-hours
//                          (then required) is used up (see bare.mjs)
//   --skip-preflight       don't run the preflight checks
//
// Environment: HARNESS_LIMITS="implement=360,verdict=60" overrides session
// limits in minutes (for testing); OPENCODE, OPENCODE_EXTRA_ARGS (see session.mjs).

import { existsSync, readFileSync, writeFileSync, mkdirSync, rmSync, readdirSync, copyFileSync, renameSync, chmodSync } from 'node:fs';
import { join, basename } from 'node:path';
import { tmpdir, userInfo } from 'node:os';
import { spawn, execFileSync } from 'node:child_process';
import { HARNESS_ROOT } from '../paths.mjs';
import { loadMachine } from '../machine.mjs';
import { paths, loadSettings } from '../project.mjs';
import { readEvents, appendEvent, acceptedTasks, lockOf } from '../state.mjs';
import { parseWorklist, validateWorklist, diffWorklists, nextFreeId, formatWorklist, parentOf } from '../worklist.mjs';
import { enforce, allowlist } from '../guard.mjs';
import { ensureInbox, takeNotes, openQuestions, parseNote, peekControl, holdNote, guideNotes } from '../inbox.mjs';
import { prepareLock } from '../checks/lock.mjs';
import { readRetire, quoteIn, QUOTE_MIN_WORDS, RETIRED_SUFFIX } from '../checks/retire.mjs';
import { retiredViews, retiredDetail, retiredName, retiredKey, rejectedRetirements, isBareRun } from '../state.mjs';
import { parseChecks } from '../checks/validate.mjs';
import { runSession, stopCurrent, writeSessionClock, clearSessionClock, opencodeVersion } from '../session.mjs';
import { outputCap, sameServerModel, opencodeModel, serverModelName, modelRefProblem } from '../opencode-config.mjs';
import { SessionStats, ServerPoller, LiveSession, writeLive } from '../live.mjs';
import { bankedCommit, dropBank } from '../bank.mjs';
import { Git } from './git.mjs';
import { Fatal, Stop } from './errors.mjs';
import { runBare } from './bare.mjs';
import { prompt, minutes, timeVars, agentGuide, localStamp, projectReadme, README_MARK, wrap } from './templates.mjs';
import { parseShape, shapeProblems } from './shape.mjs';
import { writeReport, statusText, machineCandidates, lessonsToAddText, LESSONS_TO_ADD } from './report.mjs';
import { preflight } from '../preflight.mjs';
import { downscaleAll } from '../checks/run.mjs';
import { cdnCopy } from '../build.mjs';
import { offLimitsCalls } from './offlimits.mjs';
import { referenceImages, referenceWarnings, referenceList, REFERENCE_DIR } from '../reference.mjs';

// The growth limit allows at least this many tasks beyond the initial plan
// (HARNESS_GROWTH_MIN_ADD overrides it, for tests).
const GROWTH_MIN_ADD = process.env.HARNESS_GROWTH_MIN_ADD !== undefined ? Number(process.env.HARNESS_GROWTH_MIN_ADD) : 6;
const LIMITS_MIN = { reopen: 60, 'initial-planning': 120, plan: 120, implement: 360, verdict: 60, replan: 60, split: 120, rethink: 60, dispute: 120, 'final-review': 60, showcase: 60, bare: 180 };
export const LESSONS_CAP = 8000;
const LESSONS_PRUNE_AT = 0.7; // replanning prunes above this share of the cap
const MAX_ATTEMPTS = 2;
const MAX_ADD = 5;
const FINAL_ROUNDS = 2;
const FINAL_MAX_ADD = 8;
const GITIGNORE = ['dist/', 'scratch/', 'logs/', 'inbox/', 'archive/', 'node_modules/', 'run/live.json*'];
const LEFTOVERS = ['logs', 'scratch', 'dist']; // a run's untracked folders, archived when it ends
// The commit that holds an implementation while its check dispute is judged
// (handleDispute), and where it is set aside if the runner stopped then.
const heldSubject = (id) => `${id}: implementation held during the dispute (temporary)`;
const HELD_SUBJECT = /^(t\d{3}[a-e]?): implementation held during the dispute \(temporary\)$/;
const heldRef = (id) => `refs/harness/held-dispute/${id}`;

export async function runCommand(argv) {
  const o = { model: null, thinkModel: null, machine: null, pauseAfterPlanning: false, budgetHours: null, branch: null, new: false, bare: false, preflight: true };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    const val = () => { const v = argv[++i]; if (v === undefined) throw new Error(`${a} needs a value`); return v; };
    if (a === '--model') o.model = val();
    else if (a === '--think-model') o.thinkModel = val();
    else if (a === '--reopen') o.reopen = true;
    else if (a === '--machine') o.machine = val();
    else if (a === '--pause-after-planning') o.pauseAfterPlanning = true;
    else if (a === '--budget-hours') o.budgetHours = Number(val());
    else if (a === '--branch') o.branch = val();
    else if (a === '--new') o.new = true;
    else if (a === '--bare') o.bare = true;
    else if (a === '--skip-preflight') o.preflight = false;
    else { console.log(`unknown option ${a} (see: harness help run)`); return 2; }
  }
  if (!o.model || !o.thinkModel) {
    console.log([
      'Both --model and --think-model are required, for example:',
      '  harness run --model aillm/qwen3.8-27b-coder --think-model aillm/qwen3.8-27b-coder-brief',
      '',
      '--model is used for implementation; --think-model for every other session (planning, plans,',
      'reviews, replanning, splits, rethinks, final review, showcase). They may be the same. A',
      'separate opencode entry for the same server model with a lower per-step output limit',
      '(limit.output) stops a single step of reasoning from running for half an hour; another',
      'model entirely also works. See "Two model entries" in the harness INSTRUCTIONS.md.',
    ].join('\n'));
    return 2;
  }
  if (o.budgetHours !== null && !(o.budgetHours > 0)) { console.log('--budget-hours needs a number of hours above 0, such as 20'); return 2; }
  const pointless = o.bare && (o.reopen ? '--reopen' : o.pauseAfterPlanning ? '--pause-after-planning' : null);
  if (pointless) { console.log(`--bare doesn't take ${pointless}: such a run has no plan or tasks (see "Runs without the structure" in the harness INSTRUCTIONS.md).`); return 2; }
  const refProblems = [modelRefProblem('--model', o.model), modelRefProblem('--think-model', o.thinkModel)].filter(Boolean);
  if (refProblems.length) { console.log(refProblems.join('\n')); return 2; }
  const r = new Runner(process.cwd(), o);
  try {
    return await r.main();
  } catch (e) {
    if (e instanceof Stop) { r.say(e.message); return 0; }
    if (e instanceof Fatal) { r.say(`STOPPED: ${e.message}`); return 3; }
    r.say(`RUNNER ERROR: ${e.stack || e.message}`);
    return 1;
  }
}

// The options a run was last started or restarted with, from its events:
// the models, and the --machine and --budget-hours given, if any. (A
// "resumed" event without models is a pause ending, not a restart.)
export function runOptions(events) {
  const o = { model: null, thinkModel: null, machine: null, budgetHours: null };
  for (const e of events.filter((x) => x.event === 'run-started' || x.event === 'resumed')) {
    const d = kv(e.detail);
    if (!d.model) continue;
    Object.assign(o, { model: d.model, thinkModel: d.think || d.model, machine: d.machineOption || null, budgetHours: d.budget ? Number(d.budget) : null });
  }
  return o;
}

// What "harness resume" runs: the run command with the recorded options,
// then the ones given (later options win), or why it can't.
export function resumePlan(events, branch, argv) {
  const own = argv.find((a) => a === '--new' || a === '--branch');
  if (own) return { error: `harness resume continues the run on the current branch, so it doesn't take ${own}: use harness run for that.` };
  if (!/\/run-\d+$/.test(branch || '') || !events.some((e) => e.event === 'run-started')) {
    return { error: `harness resume continues the run on the current branch, but ${branch ? `${branch} isn't a run branch with a run on it` : 'this isn\'t a run branch'}. Switch to the run's branch first (git switch <model>/run-<n>), or start a run with harness run.` };
  }
  const last = events.filter((e) => e.event === 'finished' || e.event === 'reopened').pop();
  const bare = isBareRun(events);
  if (bare && (last?.event === 'finished' || argv.includes('--reopen'))) return { error: `The run on ${branch} is a --bare run, and those can't be reopened. To run the design again, use harness run --new.` };
  if (last?.event === 'finished' && !argv.includes('--reopen')) return { error: `The run on ${branch} is finished. To make small changes to it, put notes in inbox/ and run harness resume --reopen.` };
  const o = runOptions(events);
  if (!o.model) return { error: `The run on ${branch} has no models recorded: continue it with harness run --model M --think-model M.` };
  return { args: ['--model', o.model, '--think-model', o.thinkModel, ...(o.machine ? ['--machine', o.machine] : []), ...(bare && !argv.includes('--bare') ? ['--bare'] : []), ...argv] };
}

export async function resumeCommand(argv) {
  const root = process.cwd();
  let branch = '';
  try { branch = execFileSync('git', ['branch', '--show-current'], { cwd: root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim(); } catch {}
  const plan = resumePlan(readEvents(paths(root).state), branch, argv);
  if (plan.error) { console.log(plan.error); return 2; }
  console.log(`Resuming the run on ${branch}: harness run ${plan.args.join(' ')}`);
  return runCommand(plan.args);
}

export class Runner {
  constructor(root, o) {
    this.root = root;
    this.o = o;
    this.P = paths(root);
    this.git = new Git(root, (m) => this.say(m));
    this.limits = { ...LIMITS_MIN };
    for (const kv of (process.env.HARNESS_LIMITS || '').split(',').filter(Boolean)) {
      const [k, v] = kv.split('=');
      if (k in this.limits) this.limits[k] = Number(v);
    }
    // Per-step output limits (opencode's limit.output) of the two models.
    this.caps = { model: outputCap(o.model), think: outputCap(o.thinkModel) };
  }

  say(msg) {
    const line = `${localStamp()}  ${msg}`;
    console.log(line);
    try { mkdirSync(join(this.root, 'logs'), { recursive: true }); writeFileSync(join(this.root, 'logs', 'runner.log'), `${line}\n`, { flag: 'a' }); } catch {}
  }
  // A boxed message in the pane, also written to logs/runner.log (unless
  // `log` is false: at the very end, logs/ has already been archived).
  banner(lines, log = true) {
    if (log) {
      const stamp = localStamp();
      try { mkdirSync(join(this.root, 'logs'), { recursive: true }); writeFileSync(join(this.root, 'logs', 'runner.log'), lines.map((l) => `${stamp}  ### ${l}\n`).join(''), { flag: 'a' }); } catch {}
    }
    // At most 80 columns: a long line wraps, its later lines indented.
    const rows = lines.flatMap((l) => wrap(l, 76, '  '));
    const w = Math.max(...rows.map((l) => l.length)) + 4;
    console.log(`\n${'#'.repeat(w)}\n${rows.map((l) => `# ${l.padEnd(w - 4)} #`).join('\n')}\n${'#'.repeat(w)}\n`);
  }

  // ---------- events and files ----------
  events() { return readEvents(this.P.state); }
  event(task, ev, detail = '') { appendEvent(this.P.state, task, ev, detail); }
  read(rel) { const f = join(this.root, rel); return existsSync(f) ? readFileSync(f, 'utf8') : null; }
  write(rel, text) { const f = join(this.root, rel); mkdirSync(join(f, '..'), { recursive: true }); writeFileSync(f, text); }
  worklist() {
    const text = this.read('worklist.md');
    if (text === null) return { tasks: [], errors: ['worklist.md is missing'] };
    return parseWorklist(text);
  }
  commit(subject, body = '') {
    const c = this.git.commit(subject, `${body ? `${body}\n\n` : ''}Model: ${this.o.model}\nThink model: ${this.o.thinkModel}\nRun: ${this.branch}`);
    return c;
  }
  // After a rewind the branch must be force-pushed, until one push succeeds.
  push(refs = [], force = false) {
    const f = force || this.forcePush;
    const ok = this.git.push(this.branch, refs, f);
    this.forcePush = f && !ok;
  }
  tagName(id) { return `${this.branch}/${id}`; }

  // Task bookkeeping derived from events.
  ctx(extraSplit = []) {
    const ev = this.events();
    const accepted = new Set(acceptedTasks(ev).map((a) => a.id));
    const skipped = new Set(ev.filter((e) => e.event === 'skipped').map((e) => e.task));
    const retired = new Set([...accepted, ...skipped, ...ev.filter((e) => ['dropped', 'split'].includes(e.event)).map((e) => e.task)]);
    const splitAllowed = new Set([...ev.filter((e) => e.event === 'split').map((e) => e.task), ...extraSplit]);
    return { accepted, skipped, retired, splitAllowed };
  }
  usedIds() {
    const ids = new Set(this.events().map((e) => e.task).filter((t) => t && t !== '-'));
    for (const t of this.worklist().tasks) ids.add(t.id);
    return ids;
  }
  taskEvents(id) { return this.events().filter((e) => e.task === id); }
  activeSeconds(ev = this.events()) {
    return ev.filter((e) => e.event === 'phase').reduce((s, e) => s + (Number(kv(e.detail).secs) || 0), 0);
  }

  // The events of the current segment: everything after the last reopening
  // (or the whole run if it was never reopened).
  segmentEvents() {
    const ev = this.events();
    let i = -1;
    ev.forEach((e, k) => { if (e.event === 'reopened') i = k; });
    return i < 0 ? ev : ev.slice(i);
  }

  // Finished, and not reopened since.
  runFinished() {
    const last = this.events().filter((e) => e.event === 'finished' || e.event === 'reopened').pop();
    return Boolean(last && last.event === 'finished');
  }

  // ---------- startup ----------
  async main() {
    const root = this.root;
    if (!existsSync(join(root, '.git'))) throw new Fatal('this is not a git repository (run from the project root)');
    if (!existsSync(this.P.design)) throw new Fatal('DESIGN.md is missing: the design document must be at the root of the project, named DESIGN.md');
    try { this.settings = loadSettings(root); } catch (e) { throw new Fatal(e.message); }
    try { this.machine = loadMachine(this.o.machine || undefined); } catch (e) { throw new Fatal(e.message); }

    if (this.o.bare) {
      // Its only end, unless the model says it is done.
      const kept = this.o.new || this.o.branch ? null : runOptions(this.events()).budgetHours;
      if ((this.o.budgetHours ?? kept ?? this.settings.budgetHours) == null) throw new Fatal('--bare needs --budget-hours N (or budgetHours in project.json): the run finishes when its hours are used up. To compare it with an ordinary run, give it about the hours that one took');
    }

    process.on('SIGINT', () => this.interrupt());
    process.on('SIGTERM', () => this.interrupt());

    this.excludeLocally();
    this.recoverWorkingTree();
    this.setAsideHeldDispute();
    this.chooseBranch();
    this.isolateRun();
    this.lockArchive();
    this.scaffold();
    // The options given that a restart without them keeps (see runOptions).
    const given = () => `${this.o.machine ? `;machineOption=${this.o.machine}` : ''}${this.o.budgetHours != null ? `;budget=${this.o.budgetHours}` : ''}`;
    if (!this.events().some((e) => e.event === 'run-started')) {
      const opencode = opencodeVersion();
      this.event('-', 'run-started', `model=${this.o.model};think=${this.o.thinkModel};machine=${this.machine.name};harness=${harnessVersion()}${opencode ? `;opencode=${opencode}` : ''}${this.o.bare ? ';bare=1' : ''}${this.buildsOn() ? ';builds-on=src' : ''}${given()}`);
      if (this.buildsOn()) this.say('src/ already holds code: this run builds on it (an earlier stage of the project).');
      this.commit('Harness: start run', `Machine profile: ${this.machine.name}. Harness ${harnessVersion()}.`);
      this.push();
    } else {
      const prev = runOptions(this.events());
      if (prev.model && (prev.model !== this.o.model || prev.thinkModel !== this.o.thinkModel)) {
        this.say(`Note: this run was using --model ${prev.model} --think-model ${prev.thinkModel}; it continues with ${this.o.model} and ${this.o.thinkModel} (recorded in the report).`);
      }
      // The budget belongs to the run: a restart without --budget-hours keeps
      // the one given before.
      if (this.o.budgetHours == null && prev.budgetHours != null) {
        this.o.budgetHours = prev.budgetHours;
        this.say(`Budget: ${prev.budgetHours} h, as given with --budget-hours earlier in this run.`);
      }
      this.event('-', 'resumed', `model=${this.o.model};think=${this.o.thinkModel};harness=${harnessVersion()}${given()}`);
    }
    this.say(`Run ${this.branch}, machine ${this.machine.name}. Logs: logs/ (tail -f logs/<task>/<phase>.log)`);
    this.say(`To follow the run from another terminal: cd ${this.root} && harness watch`);
    if (this.o.bare) this.say(`A --bare run: every session with ${this.o.model} (${capText(this.caps.model)}), the showcase with ${this.o.thinkModel} (${capText(this.caps.think)}).`);
    else this.say(`Models: implementation ${this.o.model} (${capText(this.caps.model)}); every other session ${this.o.thinkModel} (${capText(this.caps.think)}).`);

    if (this.o.preflight) await this.runPreflight();

    if (this.o.bare) { await runBare(this); return 0; }

    if (this.reopening) await this.reopen();

    if (!this.events().some((e) => e.event === 'planned')) {
      await this.initialPlanning();
      if (this.o.pauseAfterPlanning) await this.pause('planning', 'planning is done; review approach.md and worklist.md, then send "continue"');
    }

    for (;;) {
      await this.boundary();
      const wl = this.worklist();
      if (wl.errors.length) throw new Fatal(`worklist.md is invalid at a task boundary (it should have been rolled back): ${wl.errors[0]}`);
      if (!wl.tasks.length) {
        const more = await this.endOfRun();
        if (!more) break;
        continue;
      }
      await this.runTask(wl.tasks[0]);
    }
    return 0;
  }

  interrupt() {
    if (this.interrupting) return;
    this.interrupting = true;
    this.say('Interrupt received: stopping the session (nothing more is committed).');
    this.runState = 'STOPPED (interrupted)';
    this.writeLiveState();
    stopCurrent().finally(() => {
      clearSessionClock(this.root);
      this.say('Stopped. Run harness resume to continue from the last committed step.');
      process.exit(130);
    });
  }

  // The harness's ignored folders are ignored from the start, even before
  // .gitignore lists them (so the inbox survives recovering the working tree).
  excludeLocally() {
    const f = join(this.root, '.git', 'info', 'exclude');
    const cur = existsSync(f) ? readFileSync(f, 'utf8') : '';
    const missing = GITIGNORE.filter((l) => !cur.split('\n').includes(l));
    if (missing.length) { mkdirSync(join(f, '..'), { recursive: true }); writeFileSync(f, `${cur}${cur && !cur.endsWith('\n') ? '\n' : ''}${missing.join('\n')}\n`); }
  }

  // A run's untracked folders (logs, scratch, dist) and unread inbox notes
  // move to archive/<name>/, so the next run starts clean and every run's
  // files stay together; that folder is then compressed to
  // archive/<name>.tar.xz (see packArchive). Returns what was written
  // (archive/<name>.tar.xz, or archive/<name>/ if compressing failed), or
  // null if nothing moved. Unread notes are archived only at the end of a
  // run: notes already in the inbox when a run starts are meant for that run.
  archiveLeftovers(name, why, withNotes = false) {
    const present = LEFTOVERS.filter((d) => existsSync(join(this.root, d)));
    const inbox = join(this.root, 'inbox');
    const notes = withNotes && existsSync(inbox) ? readdirSync(inbox).filter((f) => f !== 'README.md') : [];
    if (!present.length && !notes.length) return null;
    this.unlockArchive();
    const taken = (d) => existsSync(d) || existsSync(`${d}.tar.xz`);
    let dir = join(this.root, 'archive', name);
    for (let k = 2; taken(dir); k++) dir = join(this.root, 'archive', `${name}-${k}`);
    // Logged before moving, so the line ends up in the archived runner.log
    // (say() would otherwise recreate logs/).
    const moved = [...present.map((d) => `${d}/`), ...(notes.length ? [`${notes.length} unread inbox note(s)`] : [])];
    this.say(`Archiving ${moved.join(', ')} ${why}, into ${join('archive', basename(dir))}.tar.xz.`);
    mkdirSync(dir, { recursive: true });
    for (const d of present) renameSync(join(this.root, d), join(dir, d));
    if (notes.length) { mkdirSync(join(dir, 'inbox'), { recursive: true }); for (const f of notes) renameSync(join(inbox, f), join(dir, 'inbox', f)); }
    const packed = this.packArchive(dir);
    this.lockArchive();
    return packed;
  }

  // archive/<name>/ becomes archive/<name>.tar.xz: an archived run is
  // rarely looked at again, and its logs are text that shrinks several times
  // over; so xz at its highest setting (-9e), on every core: it splits
  // its input into 192 MB blocks, so a large archive packs faster for a
  // little less compression. The tarball is written under a temporary name
  // and renamed once complete, and the folder removed only then, so a
  // failure (a full disk) leaves the folder as it was, and says so.
  packArchive(dir) {
    const name = basename(dir);
    const tar = `${dir}.tar.xz`, part = `${tar}.part`;
    try {
      execFileSync('tar', ['-I', 'xz -9e -T0', '-cf', part, '-C', join(dir, '..'), name], { stdio: ['ignore', 'ignore', 'pipe'] });
      renameSync(part, tar);
      rmSync(dir, { recursive: true, force: true });
      return join('archive', `${name}.tar.xz`);
    } catch (e) {
      rmSync(part, { force: true });
      const why = (e.stderr?.toString().trim().split('\n').pop()) || e.message;
      // Not say(): logs/ has just been archived; the line goes to the
      // archived runner.log instead.
      const line = `${localStamp()}  Couldn't compress ${join('archive', name)}/ (${why}); it stays an ordinary folder.`;
      console.log(line);
      try { if (existsSync(join(dir, 'logs'))) writeFileSync(join(dir, 'logs', 'runner.log'), `${line}\n`, { flag: 'a' }); } catch {}
      return `${join('archive', name)}/`;
    }
  }

  // archive/ is closed to its owner except while the runner adds to it, so
  // sessions (which run as the same user) can't stumble on earlier runs'
  // work: they would have to chmod it first. To look at it: chmod 700
  // archive. The mode is 050, not 000: the owner's bits decide for the
  // owner, so it is just as locked, but the group bits are also the ACL
  // mask, and r-x there keeps a read-only account granted access by ACL
  // (INSTRUCTIONS.md, "The vibe user") able to read it.
  lockArchive() { try { if (existsSync(join(this.root, 'archive'))) chmodSync(join(this.root, 'archive'), 0o050); } catch {} }
  unlockArchive() { try { chmodSync(join(this.root, 'archive'), 0o750); } catch {} }

  // Earlier runs stay out of this run's reach in git too: other runs'
  // branches and tags are removed from the local repository (only when the
  // NAS has them, so nothing is lost), fetching is limited to main, and the
  // reflog is emptied, so git log --all, git reflog and the like show only
  // main and this run.
  isolateRun() {
    const own = this.branch;
    const keep = (ref) => ref === 'refs/heads/main' || ref === `refs/heads/${own}` || ref.startsWith(`refs/heads/${own}-archive-`)
      || ref.startsWith(`refs/tags/${own}/`) || ref.startsWith(`refs/tags/${own}-archive-`) || ref === 'refs/remotes/origin/main'
      || (ref.startsWith('refs/harness/') && !this.newRun)
      // The owner's own tags on this run's history (such as stage-2 on main) hide nothing.
      || (/^refs\/tags\/[^/]+$/.test(ref) && this.git.try(['merge-base', '--is-ancestor', ref, 'HEAD']) !== null);
    const local = (this.git.try(['for-each-ref', '--format=%(refname) %(objectname)', 'refs/heads', 'refs/tags', 'refs/remotes', 'refs/harness']) || '').split('\n').filter(Boolean).map((l) => l.split(' '));
    const remote = this.remoteRefs();
    const removed = [], unpushed = [];
    for (const [ref, sha] of local) {
      if (keep(ref)) continue;
      const pushedOrCopy = ref.startsWith('refs/remotes/') || ref.startsWith('refs/harness/') || (remote && remote.get(ref) === sha);
      if (!pushedOrCopy) { unpushed.push(ref.replace(/^refs\/(heads|tags)\//, '')); continue; }
      this.git.run(['update-ref', '--no-deref', '-d', ref]);
      if (/^refs\/(heads|tags)\//.test(ref)) removed.push(ref);
    }
    if (this.git.hasRemote()) {
      this.git.run(['config', 'remote.origin.fetch', '+refs/heads/main:refs/remotes/origin/main']);
      this.git.run(['config', 'remote.origin.tagOpt', '--no-tags']);
    }
    this.git.try(['reflog', 'expire', '--expire=now', '--expire-unreachable=now', '--all']);
    this.git.try(['gc', '--quiet', '--prune=now']);
    if (removed.length) this.say(`Earlier runs hidden from this one: ${removed.length} local branch(es) and tag(s) removed (they are on the NAS).`);
    if (unpushed.length) this.say(`Warning: ${unpushed.length} branch(es) or tag(s) of earlier runs stay visible to this run, because ${remote ? "the NAS doesn't have them (yet)" : this.git.hasRemote() ? "the NAS couldn't be reached" : 'there is no "origin" remote'}: ${unpushed.slice(0, 5).join(', ')}${unpushed.length > 5 ? ', ...' : ''}.`);
  }

  // The remote's branches and tags (ref name -> commit), or null without a
  // remote or when it can't be reached.
  remoteRefs() {
    if (this._remote !== undefined) return this._remote;
    if (!this.git.hasRemote()) return (this._remote = null);
    const out = this.git.try(['ls-remote', '--heads', '--tags', 'origin']);
    if (out === null) return (this._remote = null);
    return (this._remote = new Map(out.split('\n').filter(Boolean).map((l) => l.split('\t').reverse()).filter(([r]) => !r.endsWith('^{}'))));
  }

  // The archive name for leftovers found in the folder: the run branch they
  // came from, or the current branch and a date.
  leftoverName(cur) {
    const slug = (b) => b.replace(/[^A-Za-z0-9._-]/g, '-');
    return /\/run-\d+$/.test(cur) ? slug(cur) : `${slug(cur)}-${new Date().toISOString().slice(0, 16).replace(/[:T]/g, '-')}`;
  }

  recoverWorkingTree() {
    if (this.git.isClean()) return;
    mkdirSync(join(this.root, 'scratch', 'interrupted'), { recursive: true });
    const f = join('scratch', 'interrupted', `${new Date().toISOString().replace(/[:.]/g, '-')}.patch`);
    writeFileSync(join(this.root, f), this.git.diff('HEAD'));
    this.git.resetHard('HEAD');
    this.say(`Uncommitted changes (from an interrupted session) were saved to ${f} and discarded.`);
  }

  // Stopped while a check dispute was being judged: HEAD is still the commit
  // holding the implementation. Move it out of the branch (to a ref under
  // refs/harness/, kept from one start to the next) before anything else is
  // committed; the task picks it up again and judges the dispute (attempt()).
  setAsideHeldDispute() {
    const m = (this.git.try(['log', '-1', '--format=%s']) || '').match(HELD_SUBJECT);
    if (!m) return;
    const held = this.git.head();
    this.git.run(['update-ref', heldRef(m[1]), held]);
    this.git.resetHard(`${held}~1`);
    // The held commit took in the runner's events of the attempt too (its
    // start and its session): keep them, or the attempt looks never started.
    this.git.run(['checkout', held, '--', 'run/state.tsv']);
    this.git.commitPaths(`${m[1]}: the runner's events from before the restart`, ['run/state.tsv']);
    this.say(`The runner stopped while ${m[1]}'s check dispute was being judged; its implementation is set aside, to judge the dispute again.`);
  }

  chooseBranch() {
    const cur = this.git.branch();
    const slug = `${runSlug(this.o.model, this.o.thinkModel)}${this.o.bare ? '.bare' : ''}`;
    const isRun = (b) => /\/run-\d+$/.test(b);
    if (this.o.branch) {
      if (this.git.try(['rev-parse', '--verify', '--quiet', `refs/heads/${this.o.branch}`])) {
        if (cur !== this.o.branch) this.git.run(['switch', '--quiet', this.o.branch]);
        this.sameMode(this.o.branch);
      } else {
        this.archiveLeftovers(this.leftoverName(cur), `before starting the new run ${this.o.branch}`);
        this.git.run(['switch', '--quiet', '-c', this.o.branch]);
        this.newRun = true;
      }
      this.branch = this.o.branch;
      return;
    }
    const finished = () => this.runFinished();
    if (this.o.reopen) {
      if (!isRun(cur)) throw new Fatal(`--reopen reopens the finished run on the current branch, but ${cur} isn't a run branch; switch to it first (git switch <model>/run-<n>)`);
      if (isBareRun(this.events())) throw new Fatal(`the run on ${cur} is a --bare run, and those can't be reopened`);
      if (!finished()) throw new Fatal(`the run on ${cur} isn't finished; run without --reopen to continue it`);
      const inbox = join(this.root, 'inbox');
      if (!existsSync(inbox) || !readdirSync(inbox).some((f) => f !== 'README.md' && !/^[.#]|~$|\.(swp|tmp)$/.test(f))) throw new Fatal('reopening needs at least one note in inbox/ saying what to change (see "Small changes to a finished run" in the harness INSTRUCTIONS.md); nothing was changed');
      this.branch = cur;
      this.reopening = true;
      this.say(`Reopening the finished run on ${cur} for tweaks.`);
      return;
    }
    if (isRun(cur) && !this.o.new && !finished()) { this.sameMode(cur); this.branch = cur; this.say(`Continuing the unfinished run on ${cur}.`); return; }
    // Earlier runs' branches may exist only on the NAS (see isolateRun).
    if (this.git.hasRemote() && this.remoteRefs() === null) throw new Fatal('the NAS (git remote "origin") can\'t be reached, so the next run number can\'t be chosen safely. Check the network and run the same command again');
    const exists = (b) => this.git.try(['rev-parse', '--verify', '--quiet', `refs/heads/${b}`]) || this.remoteRefs()?.has(`refs/heads/${b}`);
    let n = 1;
    while (exists(`${slug}/run-${n}`)) n++;
    this.branch = `${slug}/run-${n}`;
    const base = this.git.try(['rev-parse', '--verify', '--quiet', 'refs/heads/main']) ? 'main' : 'HEAD';
    if (isRun(cur) && base === 'HEAD') throw new Fatal('there is no "main" branch to start a new run from');
    this.archiveLeftovers(this.leftoverName(cur), `before starting the new run ${this.branch}`);
    this.git.run(['switch', '--quiet', '-c', this.branch, base]);
    this.newRun = true;
    this.say(`New run branch ${this.branch} from ${base}.`);
  }

  // A run is --bare or not from its start to its end.
  sameMode(branch) {
    const ev = this.events();
    if (!ev.some((e) => e.event === 'run-started') || isBareRun(ev) === Boolean(this.o.bare)) return;
    throw new Fatal(this.o.bare
      ? `the unfinished run on ${branch} isn't a --bare run, and a run can't change its mode. Add --new to start a separate --bare run`
      : `the unfinished run on ${branch} is a --bare run. Continue it with harness resume, or add --new to start an ordinary run`);
  }

  // Whether this run started from an earlier stage's code: src/ was there
  // before anything was planned. Decided at the start and recorded, because
  // every run has a src/ later on.
  buildsOn() {
    const started = this.events().find((e) => e.event === 'run-started');
    if (started) return kv(started.detail)['builds-on'] === 'src';
    return Boolean(this.git.try(['ls-files', '--', 'src']));
  }

  scaffold() {
    const gi = this.read('.gitignore') || '';
    const missing = GITIGNORE.filter((l) => !gi.split('\n').includes(l));
    if (missing.length) this.write('.gitignore', `${gi}${gi && !gi.endsWith('\n') ? '\n' : ''}${missing.join('\n')}\n`);
    const ref = referenceImages(this.root);
    this.reference = ref.images;
    if (ref.images.length) this.say(`Reference pictures: ${ref.images.join(', ')}.`);
    for (const w of referenceWarnings(ref, this.read('DESIGN.md') || '')) this.say(`  Warning: ${w}.`);
    this.write('AGENTS.md', agentGuide(this.machine, this.settings, this.limits.implement, LESSONS_CAP, this.caps, this.reference, this.buildsOn(), Boolean(this.o.bare)));
    mkdirSync(join(this.root, 'run'), { recursive: true });
    if (!existsSync(this.P.state)) this.write('run/state.tsv', '# time\ttask\tevent\tdetail (written by the runner only)\n');
    ensureInbox(this.root);
    this.writeProjectReadme(null);
    this.commit('Harness: set up the project', 'AGENTS.md (the agent guide), README.md, .gitignore, run/state.tsv.');
  }

  // The project's README.md, for the owner. Never overwrites a README the
  // harness didn't write.
  writeProjectReadme(finishedAt) {
    const cur = this.read('README.md');
    if (cur !== null && !cur.startsWith(README_MARK)) return;
    const title = ((this.read('DESIGN.md') || '').match(/^#\s+(.+)$/m) || [])[1] || basename(this.root);
    const started = this.events().find((e) => e.event === 'run-started');
    this.write('README.md', projectReadme({
      title: title.trim(), branch: this.branch, model: this.o.model, thinkModel: this.o.thinkModel, harness: harnessVersion(),
      finished: finishedAt, startedAt: started ? localStamp(started.time, false) : localStamp(new Date().toISOString(), false),
      cdn: existsSync(join(this.root, 'build', 'cdn', 'index.html')), mobile: this.settings.mobile, bare: Boolean(this.o.bare),
    }));
  }

  async runPreflight() {
    this.say('Preflight: checking the model server, opencode, image input and the GPU.');
    this.say(`  Implementation model ${this.o.model}:`);
    const r = await preflight({ root: this.root, model: this.o.model, machine: this.machine, say: (m) => this.say(`    ${m}`) });
    if (!r.ok) throw new Fatal(`preflight failed for ${this.o.model}: ${r.problem}`);
    if (this.o.thinkModel !== this.o.model) {
      this.say(`  Thinking model ${this.o.thinkModel} (it reviews screenshots, so it needs image input too):`);
      const t = await preflight({ root: this.root, model: this.o.thinkModel, machine: this.machine, gpu: false, label: 'think-', say: (m) => this.say(`    ${m}`) });
      if (!t.ok) throw new Fatal(`preflight failed for ${this.o.thinkModel}: ${t.problem}`);
      for (const [k, v] of Object.entries(t.record)) r.record[`think-${k}`] = v;
    }
    this.event('-', 'preflight', Object.entries(r.record).map(([k, v]) => `${k}=${v}`).join(';'));
    this.commit('Harness: preflight passed');
  }

  // ---------- sessions ----------
  // limitMinutes: this session's time limit, if it isn't its phase's.
  async session(phase, id, text, { cwd = this.root, files = [], attempt = null, logDir = null, limitMinutes = this.limits[phase] } = {}) {
    const limit = Math.round(limitMinutes * 60);
    const name = `${phase}${attempt ? `-${attempt}` : ''}`;
    const dir = logDir || join('logs', id || 'run');
    const promptRel = join(dir, `${name}-prompt.md`);
    this.write(promptRel, text);
    let message;
    if (cwd === this.root) message = `Read the file ${promptRel} and follow its instructions exactly.`;
    else { writeFileSync(join(cwd, 'PROMPT.md'), text); message = 'Read the file PROMPT.md in the current directory and follow its instructions exactly.'; }
    const label = `${id ? `${id} ` : ''}${name}`;
    // run/state.tsv as the runner left it: a session may not change it.
    let stateBefore = readFileSync(this.P.state, 'utf8');
    const keepState = () => {
      if (readFileSync(this.P.state, 'utf8') === stateBefore) return;
      writeFileSync(this.P.state, stateBefore);
      this.say('  The session changed run/state.tsv; restored (only the runner writes it).');
      this.event(id || '-', 'reverted', `phase=${name};paths=run/state.tsv`);
    };
    const clock = (usedSecs) => writeSessionClock(this.root, { phase, task: id || 'the project', started: new Date(Date.now() - usedSecs * 1000).toISOString(), limitSeconds: limit });
    clock(0);
    this.say(`${label}: session started (limit ${minutes(limit)}; log ${join(dir, `${name}.log`)})`);
    // used: seconds the session has run so far, pauses left out.
    let used = 0, runT0 = Date.now(), paused = false;
    const beat = setInterval(() => { if (!paused) this.say(`${label}: ${minutes(used + (Date.now() - runT0) / 1000)} elapsed`); }, 15 * 60 * 1000);
    const implements_ = phase === 'implement' || phase === 'bare';
    const model = implements_ ? this.o.model : this.o.thinkModel;
    const cap = implements_ ? this.caps.model.cap : this.caps.think.cap;
    const live = this.liveSession({ id, name, model, cap, limit, log: join(dir, `${name}.log`) });
    // A "pause" note pauses the session after its current step (see pauseMidSession).
    let pausing = null;
    const lookForPause = () => {
      if (pausing || paused) return;
      pausing = peekControl(this.root, ['pause']);
      if (!pausing) {
        // Guidance for the task being implemented: the session stops after its
        // current step, as for a pause, and carries on at once with the note.
        if (phase !== 'implement' || !guideNotes(this.root, id).some((g) => !g.held && g.finished && g.text)) return;
        pausing = { guidance: true };
        this.say(`${label}: guidance from the owner; the session gets it once the current step is done.`);
        return;
      }
      this.say(`${label}: a "pause" note (inbox/${pausing.name}): pausing once the current step is done.`);
      this.writeStatus(`PAUSING (after the current step of ${label})`);
      live.write();
    };
    const pauseTimer = setInterval(lookForPause, (Number(process.env.HARNESS_PAUSE_PEEK_SECONDS) || 10) * 1000);
    const tokens = { input: 0, output: 0, reasoning: 0, cacheRead: 0, steps: 0, capped: 0 };
    let s, resume = null, again = false, guidance = '';
    for (;;) {
      runT0 = Date.now();
      // A session resumed after a pause gets what is left of its limit, but at
      // least a minute (or its whole limit, if that is shorter).
      const resumeMessage = `${guidance || 'You were paused by the owner for a while and are now resumed; nothing else ran on the project in the meantime. Carry on with your task from where you left off.'} If you need your instructions again, read the file ${cwd === this.root ? promptRel : 'PROMPT.md in the current directory'}.`;
      s = await runSession({ cwd, model, outputCap: cap, message: resume ? resumeMessage : `${message}${guidance ? `\n\n${guidance}` : ''}`, files: resume ? [] : files, title: `${id || 'run'} ${name}`, timeoutSeconds: Math.max(Math.min(60, limit), limit - used), logBase: join(this.root, dir, name), resume, append: again, pauseRequested: () => pausing !== null, onEvent: (ev) => live.event(ev) });
      used += s.seconds;
      for (const k of Object.keys(tokens)) tokens[k] += s.tokens[k] || 0;
      if (!s.paused || this.interrupting) break;
      paused = true;
      try {
        // A "pause" note that came as well still pauses.
        const note = pausing.guidance ? peekControl(this.root, ['pause']) : pausing;
        if (note) resume = await this.pauseMidSession({ id, name, label, live, note, sessionId: s.sessionId, keepState, used, limit });
        else { keepState(); resume = s.sessionId || null; }
        guidance = phase === 'implement' ? await this.handOverGuidance(id, name) : '';
      } catch (e) { clearInterval(beat); clearInterval(pauseTimer); throw e; }
      stateBefore = readFileSync(this.P.state, 'utf8');
      clock(used);
      pausing = null; paused = false; again = true;
    }
    s = { ...s, seconds: used, tokens };
    clearInterval(beat); clearInterval(pauseTimer);
    const liveFields = await live.stop();
    this.writeLiveState();
    if (this.interrupting) await new Promise(() => {}); // interrupt() exits the process
    clearSessionClock(this.root);
    keepState();
    const why = s.timedOut ? ', timed out' : s.overflowed ? ', stopped: repeated context overflow' : '';
    this.say(`${id ? `${id} ` : ''}${name}: ended after ${minutes(s.seconds)} (exit ${s.code ?? s.signal}${why}); ${s.tokens.input} tokens in, ${s.tokens.output} out${s.tokens.capped ? `; ${s.tokens.capped} step(s) hit the ${cap.toLocaleString('en-CA')}-token output cap` : ''}`);
    if (s.setupError) {
      throw new Fatal(`the ${name} session failed after ${s.seconds} s, which looks like a setup problem (model name, server, credentials). Last output:\n${s.tail.slice(-12).map((l) => `      ${l.slice(0, 300)}`).join('\n')}\nNothing was committed for this step. Fix the problem and run harness resume (with --model or --think-model if the model name was wrong).`);
    }
    this.event(id || '-', 'phase', `phase=${name};secs=${s.seconds};in=${s.tokens.input};out=${s.tokens.output};exit=${s.code ?? s.signal}${s.timedOut ? ';timeout=1' : ''}${s.overflowed ? ';overflow=1' : ''}${s.tokens.capped ? `;capped=${s.tokens.capped}` : ''}${liveFields ? `;${liveFields}` : ''}`);
    this.flagOffLimits(id, name, join(this.root, dir, `${name}.log`));
    return s;
  }

  // The guide notes that arrived during an implement session, as the message
  // it carries on with ('' if none); held, so the next step files them.
  async handOverGuidance(id, name) {
    await this.settleGuideNotes(id);
    const fresh = guideNotes(this.root, id).filter((g) => !g.held && g.text);
    if (!fresh.length) return '';
    for (const g of fresh) { holdNote(this.root, g.name); this.event(id, 'guided', `during=${name};file=${g.name}`); }
    this.say(`${id} ${name}: carries on with the owner's guidance (${fresh.map((g) => `inbox/${g.name}`).join(', ')}).`);
    return `${GUIDANCE_INTRO.session}\n\n${indent(fresh.map((g) => g.text).join('\n\n'), '    > ')}\n\nNote it in the attempt log, then carry on with your task.`;
  }

  // Record (not punish) tool calls that reached for earlier runs' work.
  flagOffLimits(id, name, logFile) {
    let found = [];
    try { found = offLimitsCalls(readFileSync(logFile, 'utf8'), this.branch); } catch { return; }
    if (!found.length) return;
    this.say(`  OFF LIMITS: the ${id ? `${id} ` : ''}${name} session reached for earlier runs' work ${found.length} time(s), e.g. ${found[0].what}: ${found[0].line.slice(0, 120)}`);
    this.event(id || '-', 'off-limits', `phase=${name};count=${found.length};what=${[...new Set(found.map((f) => f.what))].join(',')}`);
  }

  // extra: more paths the session may change (a boundary replanning's record).
  guardAfter(good, phase, id, ...extra) {
    // run/state.tsv is protected by session() itself (the runner appends to it after each session).
    const r = enforce(this.root, good, [...allowlist(phase, id), ...extra, 'run/state.tsv', 'run/status.md']);
    if (r.foldedCommits) this.say(`  The session made ${r.foldedCommits} commit(s); folded back into the working tree.`);
    if (r.reverted.length) {
      this.say(`  Reverted changes the ${phase} session may not make: ${r.reverted.join(', ')}`);
      this.event(id || '-', 'reverted', `phase=${phase};paths=${r.reverted.join(',').slice(0, 500)}`);
    }
    this.checkLessons(good);
    return r;
  }

  checkLessons(good) {
    const text = this.read('LESSONS.md');
    if (text !== null && text.length > LESSONS_CAP) {
      this.say(`  LESSONS.md is ${text.length} characters, over the ${LESSONS_CAP} limit: keeping the previous version.`);
      this.event('-', 'lessons-rejected', `chars=${text.length}`);
      if (this.git.try(['cat-file', '-e', `${good}:LESSONS.md`]) !== null) this.git.run(['checkout', '--quiet', good, '--', 'LESSONS.md']);
      else rmSync(join(this.root, 'LESSONS.md'));
      this.lessonsRejected = true;
    }
  }

  // Run "harness check" as a child process; returns { code, output }. Its
  // time goes in a "check" event: `kind` says which of the runner's checks.
  check(args, kind) {
    const t0 = Date.now();
    return new Promise((resolve) => {
      const child = spawn(process.execPath, [join(HARNESS_ROOT, 'bin', 'harness'), 'check', ...args, ...(this.o.machine ? ['--machine', this.o.machine] : [])], { cwd: this.root, stdio: ['ignore', 'pipe', 'pipe'] });
      let out = '';
      child.stdout.on('data', (d) => { out += d; });
      child.stderr.on('data', (d) => { out += d; });
      child.on('close', (code) => {
        const i = args.indexOf('--task');
        const views = (out.match(/Check time: \d+ s \((\d+) view/) || [])[1];
        this.event(i >= 0 ? args[i + 1] : '-', 'check', `kind=${kind};secs=${Math.round((Date.now() - t0) / 1000)}${views ? `;views=${views}` : ''};code=${code}`);
        resolve({ code, output: out });
      });
    });
  }

  retryNote(errors) {
    return errors.length ? `\n\n**This is a second try.** The previous session's result was rejected by the runner for these reasons; fix them:\n\n${errors.map((e) => `- ${e}`).join('\n')}\n` : '';
  }

  // ---------- planning ----------
  async initialPlanning() {
    let errors = [];
    const existing = this.buildsOn();
    // approach.md as the run found it (in its first commit, which added the
    // event log), not as a failed planning may have left it.
    const first = this.git.try(['log', '--diff-filter=A', '--format=%H', '-1', '--', 'run/state.tsv']);
    const oldApproach = first ? this.git.try(['show', `${first}:approach.md`]) : null;
    for (let attempt = 1; attempt <= 2; attempt++) {
      const good = this.git.head();
      const text = prompt('initial-planning', {
        EXISTING: existing, FRESH: !existing,
        DISCUSSION: existsSync(join(this.root, 'discussion.md')) ? ', `discussion.md` (notes from discussing the design with the owner)' : '',
        RETRY: this.retryNote(errors), ...timeVars(this.limits['initial-planning']), MOBILE: this.settings.mobile,
      });
      await this.session('initial-planning', null, text, { attempt: attempt > 1 ? attempt : null });
      this.guardAfter(good, 'initial-planning');
      const wl = this.worklist();
      errors = [...wl.errors];
      if (!wl.errors.length) errors.push(...validateWorklist(wl.tasks, { accepted: new Set(), skipped: new Set(), retired: new Set(), splitAllowed: new Set() }));
      if (!wl.tasks.length && !wl.errors.length) errors.push('worklist.md has no tasks');
      if (!this.read('approach.md')) errors.push('approach.md is missing');
      else if (existing && oldApproach !== null && this.read('approach.md').trim() === oldApproach.trim()) errors.push("approach.md is still the earlier stage's; write it anew for this stage");
      if (!errors.length) {
        const hours = wl.tasks.reduce((s, t) => s + t.estimate, 0);
        this.event('-', 'planned', `tasks=${wl.tasks.length};hours=${hours}`);
        this.commit(`Plan: ${wl.tasks.length} tasks, ${hours} h estimated`);
        this.push();
        this.say(`Planned ${wl.tasks.length} tasks, ${hours} h estimated.`);
        return;
      }
      this.say(`  Planning was rejected: ${errors.slice(0, 3).join('; ')}`);
      if (attempt === 1) continue; // retry with the files as they are, so they can be fixed
    }
    this.commit('Planning failed', errors.join('\n'));
    throw new Fatal(`planning failed twice; the last problems: ${errors.slice(0, 5).join('; ')}. See logs/run/.`);
  }

  // ---------- one task ----------
  async runTask(t) {
    const id = t.id;
    let ev = this.taskEvents(id);
    if (!ev.some((e) => e.event === 'started')) {
      this.event(id, 'started', `est=${t.estimate};base=${this.git.head()};title=${t.title.replace(/[;\t]/g, ',')}`);
      this.say(`== ${id}: ${t.title} (estimate ${t.estimate} h)`);
    } else this.say(`== ${id}: ${t.title} (continuing)`);
    if (!this.taskEvents(id).some((e) => e.event === 'locked')) {
      const ok = await this.planTask(t);
      if (!ok) return this.skipTask(t, 'no valid checks could be planned (two plan sessions failed)');
    }
    for (;;) {
      await this.takeGuidance(id);
      ev = this.taskEvents(id);
      const done = ev.filter((e) => e.event === 'attempt-ended');
      const lastTimedOut = done.length > 0 && /result=timeout/.test(done[done.length - 1].detail);
      const reason = lastTimedOut ? 'its implementation hit the time limit' : `${done.length} implementation attempt(s) failed`;
      // A committed, passing attempt that hasn't been reviewed (the runner
      // was stopped during its review): review it now.
      const last = done[done.length - 1];
      if (last && kv(last.detail).result === 'pass' && !ev.some((e) => e.event === 'verdict' && kv(e.detail).n === kv(last.detail).n)) {
        const ln = Number(kv(last.detail).n);
        const started = [...ev].reverse().find((e) => e.event === 'attempt' && kv(e.detail).n === String(ln));
        const base = started && kv(started.detail).base;
        if (base) {
          this.say(`  ${id}: attempt ${ln} passed its checks before the restart; reviewing it now.`);
          if ((await this.review(t, ln, base, kv(last.detail).out || `scratch/checks/${id}/verify-${ln}`)) === 'accepted') return;
          continue;
        }
      }
      // Stopped while this attempt's check dispute was being judged (see
      // setAsideHeldDispute): judge it now instead of redoing the attempt.
      const held = this.git.try(['rev-parse', '--verify', '--quiet', heldRef(id)]);
      if (held) {
        const a = [...ev].reverse().find((e) => e.event === 'attempt');
        const an = a && kv(a.detail).n;
        if (an && !ev.some((e) => (e.event === 'attempt-ended' || e.event === 'dispute') && kv(e.detail).n === an)) {
          if ((await this.attempt(t, Number(an), MAX_ATTEMPTS, held)) === 'accepted') return;
          continue;
        }
        this.git.run(['update-ref', '-d', heldRef(id)]);
      }
      const next = nextStep(ev, parentOf(id) !== null);
      if (next.step === 'attempt') {
        if ((await this.attempt(t, next.n, next.of)) === 'accepted') return;
      } else if (next.step === 'rethink') {
        if ((await this.rethink(t, reason)) === 'skip') return;
      } else if (next.step === 'split') return this.splitTask(t, reason);
      else return this.skipTask(t, `failed after splitting and a rethink: ${reason}`);
    }
  }

  async planTask(t) {
    const id = t.id;
    let errors = [];
    for (let attempt = 1; attempt <= 2; attempt++) {
      const good = this.git.head();
      const text = prompt('plan', {
        ID: id, TITLE: t.title, TASK_BLOCK: t.text, CONTEXT: this.planContext(t), RETRY: this.retryNote(errors), ...timeVars(this.limits.plan), MOBILE: this.settings.mobile,
      });
      await this.session('plan', id, text, { attempt: attempt > 1 ? attempt : null });
      this.guardAfter(good, 'plan', id);
      errors = [];
      const lock = prepareLock(this.P.checks(id));
      if (lock.errors) errors.push(...lock.errors.map((e) => `checks.json: ${e}`));
      const rt = readRetire(this.root, id, this.events(), { taskText: t.text });
      errors.push(...rt.errors);
      // The checks are what matter: valid checks without plan.md are kept,
      // with a stub plan (the implementer still has the task description).
      let salvaged = false;
      if (!errors.length && !this.read(`tasks/${id}/plan.md`)) {
        this.write(`tasks/${id}/plan.md`, `# ${id}: plan\n\n*Written by the runner: the plan session ended without writing a plan, but its checks were valid, so they were locked. Work from the task description and the checks.*\n`);
        salvaged = true;
      }
      if (!errors.length) {
        this.event(id, 'locked', lock.hash);
        if (salvaged) { this.event(id, 'plan-salvaged', ''); this.say(`  ${id}: the plan session wrote valid checks but no plan.md; checks kept, stub plan written.`); }
        for (const r of rt.items) this.event(id, 'retired', retiredDetail(r));
        if (rt.items.length) this.say(`  ${id}: retires earlier checks: ${rt.items.map(retiredName).join(', ')} (reasons in tasks/${id}/retire.json).`);
        this.commit(`${id}: plan and locked checks`);
        this.push();
        this.say(`  ${id}: checks locked.`);
        return true;
      }
      this.say(`  ${id}: plan rejected: ${errors.slice(0, 3).join('; ')}`);
    }
    return false;
  }

  planContext(t) {
    const acc = acceptedTasks(this.events()).slice(-5).map((a) => a.id);
    return acc.length ? `Recently finished tasks (their files are in \`tasks/<id>/\`): ${acc.join(', ')}.` : 'This is the first task.';
  }

  // held: the commit an earlier start set aside while this attempt's check
  // dispute was being judged; the attempt resumes there, without a session.
  async attempt(t, n, max, held = null) {
    const id = t.id;
    let good = this.git.head();
    let s = null;
    if (held) {
      try {
        // The implementation and the dispute back in the working tree, as the
        // implement session left them: every file the held commit changed,
        // except the runner's own records (kept when it was set aside).
        for (const f of this.git.run(['diff', '-z', '--name-only', `${held}~1`, held]).split('\0').filter((x) => x && !/^run\/(state\.tsv|status\.md)$/.test(x))) {
          if (this.git.try(['cat-file', '-e', `${held}:${f}`]) !== null) this.git.run(['checkout', held, '--', f]);
          else rmSync(join(this.root, f), { force: true });
        }
        this.git.run(['reset', '--quiet']);
        const f = `tasks/${id}/check-dispute-${n}.md`;
        const text = this.read(f);
        if (text !== null) { rmSync(join(this.root, f)); this.write(`tasks/${id}/check-dispute.md`, text); }
        const d = kv(([...this.taskEvents(id)].reverse().find((e) => e.event === 'phase' && kv(e.detail).phase === `implement-${n}`) || {}).detail);
        s = { seconds: Number(d.secs || 0), timedOut: d.timeout === '1' };
        this.say(`  ${id}: attempt ${n}'s check dispute is judged again (the implementation is the one set aside).`);
      } catch (e) {
        this.git.resetHard(good);
        this.say(`  ${id}: the implementation set aside during attempt ${n}'s dispute couldn't be put back (${String(e.message).split('\n')[0]}); the attempt is done again.`);
      }
      this.git.run(['update-ref', '-d', heldRef(id)]);
    }
    if (!s) {
      dropBank(this.root, id);
      this.event(id, 'attempt', `n=${n};base=${good}`);
      const text = prompt('implement', {
        ID: id, TITLE: t.title, TASK_BLOCK: t.text, ATTEMPT: n, ATTEMPTS: max, HISTORY: this.history(id, n), ESTIMATE: `${t.estimate} h`, ...timeVars(this.limits.implement),
      });
      s = await this.session('implement', id, text, { attempt: n });
      this.guardAfter(good, 'implement', id);
    }

    // The implementer may dispute a locked check instead of bending the
    // feature to pass it: an independent session judges the dispute first.
    if (this.read(`tasks/${id}/check-dispute.md`) !== null) {
      const moved = await this.handleDispute(t, n, good);
      if (moved) good = this.git.head();
    }

    // The runner's own verification.
    let outRel = `scratch/checks/${id}/verify-${n}`;
    let v = await this.check(['--task', id, '--no-bank', '--out', outRel], 'verify');
    let banked = false;
    if (v.code !== 0 && v.code !== 2) {
      const b = bankedCommit(this.root, id);
      if (b) {
        this.say(`  ${id}: the final state fails, but the check passed earlier in the session; verifying that saved version.`);
        this.write(`tasks/${id}/attempt-${n}-final-state.patch`, this.git.diff(good));
        const keep = this.keepFiles(id, n, [`tasks/${id}/attempt-${n}-final-state.patch`]);
        this.git.checkoutTree(b);
        this.restoreKept(keep);
        outRel = `scratch/checks/${id}/verify-${n}-banked`;
        v = await this.check(['--task', id, '--no-bank', '--out', outRel], 'verify-banked');
        banked = v.code === 0;
      }
    }
    if (v.code === 2) throw new Fatal(`the harness could not check ${id} (a harness problem, not the model's):\n${tailLines(v.output, 8)}`);
    const passed = v.code === 0;
    this.write(`tasks/${id}/attempt-${n}-result.md`, `# ${id} attempt ${n}: check ${passed ? 'passed' : 'failed'}${banked ? ' (the version saved when the check passed)' : ''}\n\n\`\`\`\n${checkSummary(v.output)}\n\`\`\`\n`);
    const result = passed ? 'pass' : s.timedOut ? 'timeout' : 'fail';
    this.event(id, 'attempt-ended', `n=${n};result=${result};secs=${s.seconds};banked=${banked ? 1 : 0};out=${outRel}`);
    this.say(`  ${id} attempt ${n}: check ${passed ? 'PASSED' : 'FAILED'}${banked ? ' (saved version)' : ''}`);

    if (passed) {
      // Commit the passing work before the review, so a restart during the
      // review resumes at the review instead of redoing the implementation.
      if (!this.read(`tasks/${id}/changes.md`)) this.write(`tasks/${id}/changes.md`, `# Changes (written by the runner; the implementer wrote none)\n\n\`\`\`\n${this.git.diffStat(good, ['src'])}\n\`\`\`\n`);
      this.commit(`${id}: attempt ${n} passed its checks (awaiting review)`);
      this.push();
      return this.review(t, n, good, outRel);
    }
    // Failed: keep the record, put the source back (nothing was committed since `good`).
    this.write(`tasks/${id}/attempt-${n}.patch`, this.git.diff(good, ['src']));
    const keep = this.keepFiles(id, n);
    this.git.resetHard(good);
    this.restoreKept(keep);
    this.commit(`${id}: attempt ${n} ${result === 'timeout' ? 'timed out' : 'failed'}`, `Saved: tasks/${id}/attempt-${n}.patch and the attempt log.`);
    this.push();
    return result;
  }

  // The review of a committed, passing attempt. `base` is the commit the
  // attempt started from. Returns 'accepted' or 'sent-back'.
  async review(t, n, base, outRel) {
    const id = t.id;
    let checkOutput = this.read(`tasks/${id}/attempt-${n}-result.md`) || '';
    if (!existsSync(join(this.root, outRel, 'shots'))) {
      // Resuming after the scratch output was lost: shoot the views again.
      outRel = `scratch/checks/${id}/verify-${n}-review`;
      const v = await this.check(['--task', id, '--no-bank', '--out', outRel], 'review');
      if (v.code === 2) throw new Fatal(`the harness could not check ${id}:\n${tailLines(v.output, 8)}`);
      checkOutput = v.output;
    }
    const verdict = await this.verdict(t, n, outRel, checkOutput);
    if (verdict.accept) { await this.accept(t, n, outRel); return 'accepted'; }
    this.say(`  ${id}: sent back by the reviewer.`);
    // Put the source back to where the attempt started, with a new commit
    // (the passing work is already committed and pushed: history isn't rewritten).
    this.write(`tasks/${id}/attempt-${n}.patch`, this.git.diff(base, ['src']));
    this.git.run(['rm', '-r', '-q', '--ignore-unmatch', '--', 'src']);
    if (this.git.try(['cat-file', '-e', `${base}:src`]) !== null) this.git.run(['checkout', '--quiet', base, '--', 'src']);
    this.git.run(['reset', '--quiet']);
    this.commit(`${id}: attempt ${n} sent back`, `Saved: tasks/${id}/attempt-${n}.patch and the verdict.`);
    this.push();
    return 'sent-back';
  }

  // Files that survive putting the source back after an attempt.
  keepFiles(id, n, extra = []) {
    const rels = ['run/state.tsv', 'run/status.md', 'LESSONS.md', 'questions.md', `tasks/${id}/attempt-log.md`, `tasks/${id}/attempt-${n}.patch`, `tasks/${id}/attempt-${n}-result.md`, `tasks/${id}/verdict-${n}.md`, ...extra];
    return rels.map((r) => [r, this.read(r)]).filter(([, t]) => t !== null);
  }
  restoreKept(keep) { for (const [r, t] of keep) this.write(r, t); }

  history(id, n) {
    if (n === 1) {
      const rt = this.read(`tasks/${id}/rethink.md`);
      return `${rt ? `A rethink after earlier failures decided this, in \`tasks/${id}/rethink.md\`; follow it:\n\n${rt}` : 'This is the first attempt.'}${this.guidanceFor(id, 'implement')}`;
    }
    const parts = [`This is attempt ${n}. Earlier attempts did not succeed; the source has been put back to where it was before attempt 1, so none of their changes are present. What you have from them:`];
    parts.push(`- \`tasks/${id}/attempt-log.md\`: the attempt log. **Read it first** and append to it (don't replace it).`);
    for (let k = 1; k < n; k++) {
      const res = this.read(`tasks/${id}/attempt-${k}-result.md`);
      const verdict = this.read(`tasks/${id}/verdict-${k}.md`);
      parts.push(`- Attempt ${k}: \`tasks/${id}/attempt-${k}.patch\` (its changes; reuse what worked, e.g. with \`git apply\`), \`tasks/${id}/attempt-${k}-result.md\` (its check result).${verdict ? ` The check passed, but the reviewer **sent it back**; the reasons, in \`tasks/${id}/verdict-${k}.md\`:\n\n${indent(verdict.trim(), '    > ')}` : ''}`);
      if (!verdict && res) parts.push(`  Its check summary:\n\n${indent(checkBrief(res), '      ')}`);
      const dv = this.read(`tasks/${id}/dispute-${k}.md`);
      if (dv) parts.push(`  It disputed a locked check; the judgement, in \`tasks/${id}/dispute-${k}.md\`:\n\n${indent(dv.trim(), '      > ')}`);
    }
    const rt = this.read(`tasks/${id}/rethink.md`);
    if (rt) parts.push(`\nA rethink session decided how to do this attempt (\`tasks/${id}/rethink.md\`); follow it:\n\n${indent(rt.trim(), '    > ')}`);
    return `${parts.join('\n')}${this.guidanceFor(id, 'implement')}`;
  }

  // ---------- the owner's guidance for a task in progress ----------
  // A note starting "guide t014" goes to the implementer of t014, whose
  // checks are locked (every other note waits for a replanning). It is taken
  // before the task's next step, into tasks/<id>/guidance.md, which every
  // later session of the task is given; one that arrives while the task is
  // being implemented is handed over in that session (see session()), held,
  // and filed at the next step.

  // Whether a task can be guided: its checks are locked and it hasn't ended.
  inProgress(id) {
    const ev = this.taskEvents(id);
    return ev.some((e) => e.event === 'locked') && !ev.some((e) => ['accepted', 'skipped', 'split'].includes(e.event));
  }

  // Take the task's guide notes, once those just written are finished.
  async takeGuidance(id) {
    await this.settleGuideNotes(id);
    this.takeInbox({ guide: id });
  }

  async settleGuideNotes(id) {
    while (guideNotes(this.root, id).some((g) => !g.finished)) await new Promise((r) => setTimeout(r, 1000));
  }

  // The guidance as the task's sessions are given it ('' when there is none).
  guidanceFor(id, phase) {
    const text = [this.read(`tasks/${id}/guidance.md`), ...guideNotes(this.root, id).filter((g) => g.held).map((g) => g.text)].filter(Boolean).join('\n\n').trim();
    return text ? `\n\n${GUIDANCE_INTRO[phase]}\n\n${indent(text, '    > ')}` : '';
  }

  // Put the owner's reference pictures in a review's staging directory,
  // downscaled like the screenshots; a picture that can't be scaled (the
  // browser can't decode it) is copied as it is. Returns their paths there.
  async stageReference(stage) {
    if (!this.reference?.length) return [];
    mkdirSync(join(stage, REFERENCE_DIR), { recursive: true });
    const pairs = this.reference.map((f) => [join(this.root, REFERENCE_DIR, f), join(stage, REFERENCE_DIR, f)]).filter(([src]) => existsSync(src));
    try { await downscaleAll(pairs, 1024, this.machine); } catch (e) {
      this.say(`  Couldn't scale the reference pictures (${String(e.message).split('\n')[0].slice(0, 160)}); they are copied as they are.`);
      for (const [src, dst] of pairs) copyFileSync(src, dst);
    }
    return pairs.map(([, dst]) => dst);
  }

  // A directory outside the repository for a narrow-view session, so opencode
  // can't treat the project as its workspace (it would find the code there).
  stageDir(name) {
    const dir = join(tmpdir(), `llm-harness-stage-${userInfo().username}`, `${basename(this.root)}-${this.branch.replace(/[^A-Za-z0-9._-]/g, '-')}`, name);
    rmSync(dir, { recursive: true, force: true });
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    return dir;
  }

  // ---------- verdict ----------
  async verdict(t, n, outRel, checkOutput) {
    const id = t.id;
    const stage = this.stageDir(`${id}-verdict-${n}`);
    rmSync(stage, { recursive: true, force: true });
    mkdirSync(join(stage, 'shots'), { recursive: true });
    mkdirSync(join(stage, 'scratch'));
    copyFileSync(this.P.design, join(stage, 'DESIGN.md'));
    writeFileSync(join(stage, 'task.md'), `${t.text}${this.guidanceFor(id, 'verdict')}\n`);
    copyFileSync(this.P.checks(id), join(stage, 'checks.json'));
    writeFileSync(join(stage, 'check-results.md'), `# Check results\n\n\`\`\`\n${checkSummary(checkOutput)}\n\`\`\`\n`);
    writeFileSync(join(stage, 'changes.md'), this.read(`tasks/${id}/changes.md`) || '(none)\n');
    // What later tasks will add, so the reviewer doesn't send this one back for it.
    const later = this.worklist().tasks.filter((w) => w.id !== id);
    writeFileSync(join(stage, 'later-tasks.md'), `# Tasks planned after this one\n\n${later.length ? later.map((w) => w.text.trim()).join('\n\n') : 'None: this is the last planned task.'}\n`);
    // Each retirement, with what its measure said in this check (run, not counted).
    const retired = retiredViews(this.events()).filter((r) => r.by === id);
    let entries = [];
    try { entries = JSON.parse(this.read(`tasks/${id}/retire.json`) || '[]'); } catch {}
    let checkResult = {};
    try { checkResult = JSON.parse(readFileSync(join(this.root, outRel, 'result.json'), 'utf8')); } catch {}
    const outcomes = retirementOutcomes(retired, Array.isArray(entries) ? entries : [], checkResult);
    if (outcomes.length) writeFileSync(join(stage, 'retired.md'), retiredReport(outcomes));
    const corrected = this.taskEvents(id).some((e) => e.event === 'relocked') && existsSync(join(this.root, 'tasks', id, 'checks-original.json'));
    if (corrected) {
      copyFileSync(join(this.root, 'tasks', id, 'checks-original.json'), join(stage, 'checks-original.json'));
      const why = [...readdirSync(join(this.root, 'tasks', id)).filter((f) => /^dispute-\d+\.md$/.test(f)).sort(), 'rethink.md'].map((f) => this.read(`tasks/${id}/${f}`)).filter(Boolean);
      writeFileSync(join(stage, 'correction.md'), `# Why the checks were corrected\n\n${why.join('\n\n---\n\n')}\n`);
    }
    const viewDocs = parseChecks(readFileSync(this.P.checks(id), 'utf8')).doc?.views || [];
    const ownViews = viewDocs.map((v) => v.name);
    const shotNames = ['default', ...ownViews].filter((v) => existsSync(join(this.root, outRel, 'shots', `${v}.png`)));
    const shots = shotNames.map((v) => [join(this.root, outRel, 'shots', `${v}.png`), join(stage, 'shots', `${v}.png`)]);
    // The attachments carry no names: say which picture is which, in order.
    const shotList = shotNames.map((v, i) => `${i + 1}. \`${v}\` (\`shots/${v}.png\`): ${describeView(v, viewDocs)}`).join('\n');
    const annotated = ownViews.map((v) => [join(this.root, outRel, 'shots', `${v}-annotated.png`), join(stage, 'shots', `${v}-annotated.png`)]).filter(([src]) => existsSync(src));
    // The retired measures' pictures, with the measures drawn on them, after the task's own.
    const retiredShots = [...new Set(outcomes.map((o) => o.shot).filter(Boolean))].map((f) => [join(this.root, outRel, 'shots', f), join(stage, 'shots', f)]).filter(([src]) => existsSync(src));
    // The owner's reference pictures: copied for the reviewer to open when
    // the task is about what they show, not attached (most tasks aren't).
    const refs = await this.stageReference(stage);
    await downscaleAll([...shots, ...annotated, ...retiredShots], 1024, this.machine);
    // The enlarged crops of small regions, as they are (already small).
    for (const f of readdirSync(join(this.root, outRel, 'shots'))) {
      const m = f.match(/^(.+)-R\d+-zoom\.png$/);
      if (m && ownViews.includes(m[1])) copyFileSync(join(this.root, outRel, 'shots', f), join(stage, 'shots', f));
    }
    const files = [...shots, ...retiredShots].map(([, dst]) => dst);
    const retiredList = retiredShots.map(([, dst], i) => {
      const f = basename(dst);
      const nums = outcomes.filter((o) => o.shot === f).map((o) => o.n);
      return `${shotNames.length + i + 1}. \`${f.replace(/\.png$/, '')}\` (\`shots/${f}\`): what retirement ${nums.join(', ')} measured, with the retired measure${nums.length > 1 ? 's' : ''} drawn on it`;
    });
    let verdict = null;
    let rulings = null;
    let again = '';
    for (let k = 1; k <= 2 && !verdict; k++) {
      for (const f of ['verdict.md', 'shape.md']) rmSync(join(stage, f), { force: true });
      const text = prompt('verdict', {
        ID: id, TITLE: t.title, SHOTS: [shotList, ...retiredList].filter(Boolean).join('\n'), ...timeVars(this.limits.verdict),
        REFERENCE: refs.length ? `${wrap(`- \`${REFERENCE_DIR}/\`: the owner's reference pictures (${referenceList(this.reference)}), described in \`DESIGN.md\`. They are not attached: when this task is about what they show, open them and compare the screenshots with them;`, 74, '  ').join('\n')}\n` : '',
        RETIREMENTS: outcomes.length ? retirementSteps(outcomes) : '',
        RETIRED: `${outcomes.length ? `- \`retired.md\`: ${outcomes.length > 1 ? `the ${outcomes.length} earlier checks` : 'the earlier check'} this task retired, each with the task's words it quotes, its reason, and what it measured in this check (it still ran, but doesn't count);\n` : ''}${corrected ? '\n**This task\'s checks were corrected** after a dispute or a rethink: the original checks are in `checks-original.json` and the reasons in `correction.md`. Judge whether the correction only fixed a real mistake; if it lowered the bar, send the task back and say so.\n' : ''}`,
      });
      await this.session('verdict', id, text + again, { cwd: stage, files, attempt: n });
      const v = existsSync(join(stage, 'verdict.md')) ? readFileSync(join(stage, 'verdict.md'), 'utf8') : '';
      const first = v.split('\n').find((l) => l.trim()) || '';
      const ruled = parseRetirementRulings(v, outcomes.length);
      const badQuotes = misquoted(ruled, t.text);
      const shapeText = existsSync(join(stage, 'shape.md')) ? readFileSync(join(stage, 'shape.md'), 'utf8').trim() : '';
      const shape = parseShape(shapeText);
      if (!/^verdict:\s*(accept|send[ -]?back)\b/i.test(first.trim())) this.say(`  ${id}: the verdict file is missing or doesn't start with "Verdict: accept" or "Verdict: send back"${k === 1 ? '; asking again' : ''}.`);
      else if (ruled.missing.length && k === 1) this.say(`  ${id}: the verdict has no "Retirement N: keep" or "Retirement N: reject" line for retirement ${ruled.missing.join(', ')}; asking again.`);
      else if (badQuotes.length && k === 1) {
        this.say(`  ${id}: the reviewer corrected the quote of retirement ${badQuotes.join(', ')} with words that aren't in the task; asking again.`);
        again = `\n\n**This is a second try.** The last one kept retirement ${badQuotes.join(', ')} with a corrected quote that isn't in \`task.md\`, word for word (at least ${QUOTE_MIN_WORDS} words). Copy the words from \`task.md\` exactly, or reject the retirement if no words there make the change.\n`;
      } else if (!shape && k === 1) this.say(`  ${id}: the reviewer's shape.md is missing or incomplete; asking again.`);
      else {
        verdict = { accept: /^verdict:\s*accept\b/i.test(first.trim()), text: v };
        // A corrected quote that still isn't in the task makes no case: rejected.
        rulings = { ...ruled, reject: [...ruled.reject, ...badQuotes], quotes: new Map([...ruled.quotes].filter(([m]) => !badQuotes.includes(m))) };
        if (badQuotes.length) this.say(`  ${id}: the corrected quote of retirement ${badQuotes.join(', ')} still isn't in the task; ${badQuotes.length > 1 ? 'they are' : 'it is'} rejected.`);
        if (ruled.missing.length) this.say(`  ${id}: the verdict still rules on no retirement ${ruled.missing.join(', ')}; ${ruled.missing.length > 1 ? 'they stay' : 'it stays'} retired.`);
        if (!shape) this.say(`  ${id}: shape.md is still missing or incomplete; the object's shape isn't judged separately.`);
        // The runner concludes from the parts the reviewer named, not the reviewer.
        const { problems, notes, excused } = shapeProblems(shape, later);
        if (notes.length && verdict.accept) this.say(`  ${id}: one weak part, not enough to send it back: ${notes[0]}.`);
        if (problems.length && verdict.accept) {
          this.say(`  ${id}: accepted by the reviewer, but sent back for the shape it described (${problems.length} problem${problems.length > 1 ? 's' : ''}).`);
          verdict = { accept: false, text: `Verdict: send back\n\n(The runner changed this from accept, because of what the reviewer wrote about the object's shape:)\n\n${problems.map((p) => `- ${p}`).join('\n')}\n\n${excused.length ? `Also weak, but left to later tasks (improve them now if it is easy):\n\n${excused.map((p) => `- ${p}`).join('\n')}\n\n` : ''}The reviewer's own reasons, for accepting:\n\n${v.replace(/^\s*verdict:[^\n]*\n?/i, '').trim()}\n` };
        }
        if (shape?.object) verdict.text = `${verdict.text.trimEnd()}\n\nThe reviewer on the object's shape:\n\n${indent(shapeText, '    ')}\n`;
      }
    }
    if (!verdict) {
      verdict = { accept: true, text: 'Verdict: accept\n\n(Written by the runner: two verdict sessions produced no valid verdict, and the locked checks pass.)\n' };
      this.event(id, 'verdict', `n=${n};result=none`);
    }
    // A retirement kept with the right words: only its quote was wrong, so the
    // reviewer's quote replaces it and it stays in force.
    const requoted = outcomes.filter((o) => rulings?.quotes.has(o.n));
    if (requoted.length && Array.isArray(entries)) {
      for (const o of requoted) {
        const e = entries.find((x) => x && retiredKey({ view: x.view, measure: x.measure }) === retiredKey(o.r));
        if (e) e.quote = rulings.quotes.get(o.n);
      }
      this.write(`tasks/${id}/retire.json`, `${JSON.stringify(entries, null, 2)}\n`);
      this.say(`  ${id}: the reviewer kept retiring ${requoted.map((o) => retiredName(o.r)).join(', ')}, with the task's right words as the quote.`);
    }
    // Rejected retirements are undone: the measure counts again for this task
    // and can't be retired again. One that fails here sends the task back.
    const rejected = outcomes.filter((o) => rulings?.reject.includes(o.n));
    if (rejected.length) {
      for (const o of rejected) this.event(id, 'unretired', retiredDetail(o.r));
      const gone = new Set(rejected.map((o) => retiredKey(o.r)));
      if (Array.isArray(entries)) this.write(`tasks/${id}/retire.json`, `${JSON.stringify(entries.filter((e) => !gone.has(retiredKey({ view: e?.view, measure: e?.measure }))), null, 2)}\n`);
      this.say(`  ${id}: the reviewer rejected retiring ${rejected.map((o) => retiredName(o.r)).join(', ')}; ${rejected.length > 1 ? 'they count' : 'it counts'} again.`);
      const failing = rejected.filter((o) => o.status === 'fails');
      if (failing.length && verdict.accept) {
        verdict = { accept: false, text: `Verdict: send back\n\n(The runner changed this from accept: the reviewer rejected retiring ${failing.map((o) => retiredName(o.r)).join(', ')}, which ${failing.length > 1 ? 'fail' : 'fails'} on this attempt, so the result breaks an earlier check.)\n\n${verdict.text.replace(/^\s*verdict:[^\n]*\n?/i, '')}` };
      }
    }
    if (rulings) this.event(id, 'verdict', `n=${n};result=${verdict.accept ? 'accept' : 'send-back'}${outcomes.length ? `;retirements-kept=${outcomes.length - rejected.length};retirements-rejected=${rejected.length}` : ''}`);
    this.write(`tasks/${id}/verdict-${n}.md`, verdict.text);
    return verdict;
  }

  // ---------- outcomes ----------
  async accept(t, n, outRel) {
    const id = t.id;
    const dst = join(this.root, 'tasks', id, 'shots');
    rmSync(dst, { recursive: true, force: true });
    mkdirSync(dst, { recursive: true });
    const srcDir = join(this.root, outRel, 'shots');
    const pairs = readdirSync(srcDir).filter((f) => f.endsWith('.png') && !f.endsWith('-zoom.png') && !/^t\d{3}[a-e]?-/.test(f)).map((f) => [join(srcDir, f), join(dst, f)]);
    await downscaleAll(pairs, 1024, this.machine);
    const wl = this.worklist();
    this.write('worklist.md', formatWorklist(wl.tasks.filter((x) => x.id !== id)));
    const secs = this.taskEvents(id).filter((e) => e.event === 'attempt-ended').reduce((s, e) => s + Number(kv(e.detail).secs || 0), 0);
    this.event(id, 'accepted', `attempt=${n};secs=${secs};est=${t.estimate}`);
    dropBank(this.root, id);
    this.commit(`${id}: ${t.title}`, `Accepted on attempt ${n}; implementation took ${minutes(secs)} (estimate ${t.estimate} h).`);
    this.git.tag(this.tagName(id));
    this.push([`+refs/tags/${this.tagName(id)}`]);
    this.say(`  ${id}: ACCEPTED, committed and tagged ${this.tagName(id)}.`);
    await this.replan(t, 'accepted');
  }

  async skipTask(t, reason) {
    const id = t.id;
    this.write(`tasks/${id}/skipped.md`, `# ${id} skipped\n\n${reason}\n`);
    const q = this.askAboutSkip(t, reason);
    const wl = this.worklist();
    this.write('worklist.md', formatWorklist(wl.tasks.filter((x) => x.id !== id)));
    this.event(id, 'skipped', `reason=${reason.replace(/[;\t\n]/g, ',').slice(0, 200)}`);
    this.commit(`${id}: skipped`, reason);
    this.push();
    this.say(`  ${id}: SKIPPED (${reason}). Question ${q} in questions.md asks the owner for direction.`);
    await this.replan(t, 'skipped');
  }

  // A skip means part of the design is missing, and often only the owner can
  // unblock it: ask, in questions.md, so it shows with the open questions.
  askAboutSkip(t, reason) {
    const text = this.read('questions.md') || '# Questions\n';
    const nums = [...text.matchAll(/^## Q(\d+)/gm)].map((m) => Number(m[1]));
    const q = `Q${String((nums.length ? Math.max(...nums) : 0) + 1).padStart(3, '0')}`;
    const block = [
      `## ${q}: ${t.id} (${t.title}) was skipped`, '',
      `From the runner, not the model. Why: ${reason}. Details: \`tasks/${t.id}/skipped.md\` and the task's logs.`,
      'Default: replanning decides whether and how to add the work back (as a new task); the final review may add it back too.',
      'Would change: direction from the owner on how to approach it, or to drop it.', '',
    ].join('\n');
    this.write('questions.md', `${text}${text.endsWith('\n') ? '' : '\n'}\n${block}`);
    return q;
  }

  async splitTask(t, reason) {
    const id = t.id;
    let errors = [];
    for (let k = 1; k <= 2; k++) {
      const good = this.git.head();
      const before = this.worklist().tasks;
      const text = prompt('split', { ID: id, TITLE: t.title, REASON: reason, GUIDANCE: this.guidanceFor(id, 'split'), RETRY: this.retryNote(errors), ...timeVars(this.limits.split) });
      await this.session('split', id, text, { attempt: k > 1 ? k : null });
      this.guardAfter(good, 'split', id);
      const wl = this.worklist();
      errors = [...wl.errors];
      if (!errors.length) {
        const ctx = this.ctx([id]);
        ctx.retired.add(id);
        errors.push(...validateWorklist(wl.tasks, ctx));
        const d = diffWorklists(before, wl.tasks);
        const pieces = d.added.filter((x) => parentOf(x) === id);
        const others = d.added.filter((x) => parentOf(x) !== id);
        if (wl.tasks.some((x) => x.id === id)) errors.push(`${id} must be removed from worklist.md (its pieces replace it)`);
        if (pieces.length < 2 || pieces.length > 5) errors.push(`split ${id} into 2 to 5 pieces (${id}a, ${id}b, ...); found ${pieces.length}`);
        if (others.length) errors.push(`a split may only add ${id}'s pieces; also added: ${others.join(', ')}`);
        const dropped = d.dropped.filter((x) => x !== id);
        if (dropped.length) errors.push(`a split may not drop other tasks (dropped: ${dropped.join(', ')})`);
        if (!errors.length) {
          this.event(id, 'split', `pieces=${pieces.join(',')};reason=${reason}`);
          for (const p of pieces) this.event(p, 'added', `source=split;parent=${id}`);
          this.commit(`${id}: split into ${pieces.join(', ')}`, reason);
          this.push();
          this.say(`  ${id}: SPLIT into ${pieces.join(', ')}.`);
          return;
        }
      }
      this.say(`  ${id}: split rejected: ${errors.slice(0, 3).join('; ')}`);
      this.git.run(['checkout', '--quiet', good, '--', 'worklist.md']);
    }
    await this.skipTask(t, `${reason}, and splitting it failed twice`);
  }

  // After the attempts failed. A whole task may be split on its decision (or
  // later, if the next attempt fails too); a piece may be skipped.
  async rethink(t, reason) {
    const id = t.id;
    const piece = parentOf(id) !== null;
    const checkUsed = this.checksCorrected(id);
    for (let k = 1; k <= 2; k++) {
      const good = this.git.head();
      const text = prompt('rethink', {
        ID: id, TITLE: t.title, REASON: reason, PIECE: piece, WHOLE: !piece, GUIDANCE: this.guidanceFor(id, 'rethink'), ...timeVars(this.limits.rethink),
        CHECK_ALLOWED: checkUsed ? " **This task's own checks were already corrected once, so they stand:** here this decision can only retire earlier tasks' measures, in `retire.json`." : '',
      });
      await this.session('rethink', id, text, { attempt: k > 1 ? k : null });
      this.guardAfter(good, 'rethink', id);
      const r = this.read(`tasks/${id}/rethink.md`) || '';
      const first = (r.split('\n').find((l) => l.trim()) || '').trim().toLowerCase();
      let decision = /^decision:\s*change approach/.test(first) ? 'approach' : /^decision:\s*correct the check/.test(first) ? 'check' : piece && /^decision:\s*skip/.test(first) ? 'skip' : !piece && /^decision:\s*split/.test(first) ? 'split' : null;
      if (decision === 'check') {
        const problem = this.applyCheckCorrection(id, checkUsed);
        if (problem) { this.say(`  ${id}: check correction rejected (${problem}); treating the rethink as "change approach".`); decision = 'approach'; }
      }
      if (decision) {
        this.event(id, 'rethink', `decision=${decision}`);
        this.commit(`${id}: rethink (${decision})`);
        this.push();
        this.say(`  ${id}: RETHINK decided: ${decision}.`);
        if (decision === 'skip') await this.skipTask(t, `a rethink after failures decided to skip it (${reason}); see tasks/${id}/rethink.md`);
        return decision;
      }
      this.say(`  ${id}: rethink.md doesn't start with a valid "Decision:" line${k === 1 ? '; asking again' : ''}.`);
    }
    this.event(id, 'rethink', 'decision=none');
    if (!piece) {
      this.commit(`${id}: rethink (no decision)`);
      this.push();
      this.say(`  ${id}: the rethink gave no decision, so the task is split.`);
      return 'none';
    }
    await this.skipTask(t, `${reason}; the rethink session gave no decision`);
    return 'skip';
  }

  // Whether this task's own checks were corrected already, which is allowed
  // once. Retiring an earlier task's measure relocks the same checks, so it
  // doesn't count.
  checksCorrected(id) {
    let lock = null;
    for (const e of this.taskEvents(id)) {
      if (e.event === 'relocked' && e.detail !== lock) return true;
      if (e.event === 'locked') lock = e.detail;
    }
    return false;
  }

  // A correction is a valid checks-proposed.json, new retirements in
  // retire.json, or both. correctionProblem() only looks: the first problem,
  // or null when it can be applied. applyCheckCorrection() applies it (and
  // relocks), returning null, or returns the first problem.
  correction(id, alreadyUsed) {
    const problems = [];
    const proposedFile = join(this.root, 'tasks', id, 'checks-proposed.json');
    const ev = this.events();
    let lock = existsSync(proposedFile) ? prepareLock(proposedFile) : null;
    // The checks in force, for example those of an earlier correction.
    if (lock && lock.hash && lock.hash === lockOf(ev, id)) lock = null;
    if (lock && alreadyUsed) problems.push("this task's own checks were already corrected once, so checks-proposed.json must stay the same as checks.json; only retire.json can change");
    if (lock && lock.errors) problems.push(...lock.errors);
    const already = new Set(retiredViews(ev).filter((r) => r.by === id).map(retiredKey));
    const taskText = this.worklist().tasks.find((w) => w.id === id)?.text ?? null;
    const rt = readRetire(this.root, id, ev, { taskText, known: already, rejected: rejectedRetirements(ev, id) });
    problems.push(...rt.errors);
    const fresh = rt.items.filter((r) => !already.has(retiredKey(r)));
    if (!problems.length && !(lock && lock.hash) && !fresh.length) problems.push(alreadyUsed ? 'no new entries in retire.json' : 'neither a changed checks-proposed.json nor new entries in retire.json');
    return { problem: problems[0] || null, proposedFile, lock, fresh };
  }

  correctionProblem(id, alreadyUsed) { return this.correction(id, alreadyUsed).problem; }

  applyCheckCorrection(id, alreadyUsed) {
    const { problem, proposedFile, lock, fresh } = this.correction(id, alreadyUsed);
    if (problem) return problem;
    if (lock && lock.hash) {
      copyFileSync(join(this.root, 'tasks', id, 'checks.json'), join(this.root, 'tasks', id, 'checks-original.json'));
      copyFileSync(proposedFile, join(this.root, 'tasks', id, 'checks.json'));
      this.event(id, 'relocked', lock.hash);
    }
    for (const r of fresh) this.event(id, 'retired', retiredDetail(r));
    if (!(lock && lock.hash)) this.event(id, 'relocked', prepareLock(this.P.checks(id)).hash);
    return null;
  }

  // ---------- check disputes ----------
  // The implementer wrote tasks/<id>/check-dispute.md. A fresh session judges
  // it against the checks' results on the implementer's work; an upheld
  // dispute corrects the check. The task's own checks are corrected once; after
  // that a dispute is judged only if an earlier task's measure fails, and can
  // only retire such measures. Only the dispute
  // and its outcome are committed; the implementation stays in the working
  // tree for the verification that follows. Returns true if it committed.
  async handleDispute(t, n, good) {
    const id = t.id;
    const text = this.read(`tasks/${id}/check-dispute.md`);
    rmSync(join(this.root, 'tasks', id, 'check-dispute.md'), { force: true });
    this.write(`tasks/${id}/check-dispute-${n}.md`, text);
    const files = [`tasks/${id}/check-dispute-${n}.md`];
    const used = this.checksCorrected(id);
    const outRel = `scratch/checks/${id}/dispute-${n}`;
    const v = await this.check(['--task', id, '--no-bank', '--out', outRel], 'dispute');
    if (v.code === 2) throw new Fatal(`the harness could not check ${id}:\n${tailLines(v.output, 8)}`);
    if (used) {
      let result = null;
      try { result = JSON.parse(this.read(`${outRel}/result.json`)); } catch {}
      if (!earlierFailures(result).length) {
        this.say(`  ${id}: the implementer disputes a locked check, but this task's checks were already corrected once and no earlier task's measure fails; verifying as usual.`);
        this.event(id, 'dispute', `n=${n};decision=ignored`);
        this.git.commitPaths(`${id}: attempt ${n} check dispute (not judged: already corrected once)`, files);
        return true;
      }
    }
    this.say(`  ${id}: the implementer disputes a locked check; a separate session judges it${used ? " (only earlier tasks' measures: its own checks were already corrected once)" : ''}.`);
    // Hold the implementation in a temporary commit, so the guard can undo
    // anything the dispute session changes outside its own files.
    this.git.run(['add', '-A']);
    this.git.try(['commit', '--quiet', '--no-verify', '-m', heldSubject(id)]);
    const held = this.git.head();
    // Asked again once when dispute.md has no valid Decision line, or when it
    // upholds the dispute with a correction the runner can't apply (the
    // session is told what is wrong, so it can fix the correction).
    let decision = null, problem = null;
    for (let k = 1; k <= 2; k++) {
      let prompt_ = prompt('dispute', {
        ID: id, TITLE: t.title, N: n, TASK_BLOCK: t.text, USED: used, DISPUTE: indent(text.trim(), '    > '),
        RESULTS: checkSummary(v.output), SHOTS: `${outRel}/shots/`, GUIDANCE: this.guidanceFor(id, 'dispute'), ...timeVars(this.limits.dispute),
      });
      if (problem) prompt_ += `\n**Your ruling upheld the dispute, but the correction can't be applied:** ${problem}. Fix \`tasks/${id}/checks-proposed.json\` or \`tasks/${id}/retire.json\` (try it with \`harness check --draft\`, which prints these problems), keep your \`dispute.md\` as it is unless your decision changes, and stop. If it isn't fixed, the check stands.\n`;
      // Logs named by the dispute (dispute-1, and dispute-1-2 when asked again),
      // so a later dispute of the same task doesn't overwrite them.
      await this.session('dispute', id, prompt_, { attempt: k > 1 ? `${n}-${k}` : n });
      this.guardAfter(held, 'dispute', id);
      const first = ((this.read(`tasks/${id}/dispute.md`) || '').split('\n').find((l) => l.trim()) || '').trim().toLowerCase();
      decision = /^decision:\s*correct the check/.test(first) ? 'upheld' : /^decision:\s*the check stands/.test(first) ? 'rejected' : null;
      problem = decision === 'upheld' ? this.correctionProblem(id, used) : null;
      if (!decision) this.say(`  ${id}: dispute.md doesn't start with a valid "Decision:" line${k === 1 ? '; asking again' : ''}.`);
      else if (problem) this.say(`  ${id}: the dispute was upheld, but the corrected check is invalid (${problem})${k === 1 ? '; asking again' : ''}.`);
      if (decision && !problem) break;
    }
    // Back to the implementation, uncommitted, on top of `good`.
    this.git.run(['reset', '--quiet', '--soft', good]);
    this.git.run(['reset', '--quiet']);
    if (decision === 'upheld') {
      problem = this.applyCheckCorrection(id, used);
      if (problem) { this.say(`  ${id}: the corrected check is invalid (${problem}); the check stands.`); decision = 'rejected'; }
    }
    decision = decision || 'rejected';
    const verdictText = this.read(`tasks/${id}/dispute.md`);
    // The next attempt reads dispute-N.md: when the runner overruled an
    // upheld dispute, say so there, or it reads "correct the check".
    const overruled = problem ? `\n\n(Added by the runner: this ruling upheld the dispute, but its correction could not be applied (${problem}), so **the check stands** as locked.)\n` : '';
    if (verdictText !== null) { this.write(`tasks/${id}/dispute-${n}.md`, `${verdictText.trimEnd()}${overruled || '\n'}`); rmSync(join(this.root, 'tasks', id, 'dispute.md'), { force: true }); }
    else this.write(`tasks/${id}/dispute-${n}.md`, 'Decision: the check stands\n\n(Written by the runner: the dispute session gave no decision.)\n');
    this.event(id, 'dispute', `n=${n};decision=${decision}`);
    this.say(`  ${id}: dispute ${decision === 'upheld' ? 'UPHELD: the check was corrected' : 'REJECTED: the check stands'} (tasks/${id}/dispute-${n}.md).`);
    files.push(`tasks/${id}/dispute-${n}.md`, `tasks/${id}/checks.json`, `tasks/${id}/checks-original.json`, `tasks/${id}/retire.json`, `tasks/${id}/checks-proposed.json`, 'questions.md', 'LESSONS.md');
    this.git.commitPaths(`${id}: attempt ${n} check dispute ${decision}`, files.filter((f) => existsSync(join(this.root, f))));
    this.push();
    return true;
  }

  // ---------- reopening a finished run ----------
  // The owner's notes in the inbox say what to change. A session turns them
  // into a few tasks; the run then continues as usual (task loop, final
  // review, showcase, final build), with its own growth and budget
  // allowance, and finishes with the next final tag.
  async reopen() {
    const seg = this.events().filter((e) => e.event === 'reopened').length + 2;
    const notes = this.collectNotes();
    if (!notes.length) throw new Fatal('reopening needs at least one note in inbox/ saying what to change (see inbox/README.md); nothing was changed');
    this.event('-', 'reopened', `segment=${seg};notes=${notes.length};harness=${harnessVersion()}`);
    this.writeStatus('RUNNING');
    this.commit(`Harness: reopen the run (segment ${seg})`);
    this.push();
    const noteText = `The owner's notes (also in \`feedback/\`):\n\n${notes.map((nt) => `### ${nt.file}${nt.about ? ` (about ${nt.about})` : ''}${nt.answer ? ` (answer to ${nt.answer})` : ''}\n\n${nt.text}`).join('\n\n')}`;
    const maxAdd = MAX_ADD + 5;
    let errors = [];
    for (let k = 1; k <= 2; k++) {
      const good = this.git.head();
      const text = prompt('reopen', {
        SEGMENT: seg, PROGRESS: this.progressTable(10), NOTES: noteText, MAX_ADD: maxAdd, NEXT_ID: nextFreeId(this.usedIds()),
        RETRY: this.retryNote(errors), ...timeVars(this.limits.reopen),
      });
      await this.session('reopen', null, text, { attempt: k > 1 ? k : null });
      this.guardAfter(good, 'reopen', seg);
      const wl = this.worklist();
      errors = [...wl.errors];
      if (!errors.length) errors.push(...validateWorklist(wl.tasks, this.ctx()));
      if (!errors.length && wl.tasks.length > maxAdd) errors.push(`${wl.tasks.length} tasks; at most ${maxAdd}`);
      if (!errors.length && wl.tasks.some((x) => parentOf(x.id))) errors.push('new tasks get plain IDs (no letter suffix)');
      if (!errors.length) {
        for (const x of wl.tasks) this.event(x.id, 'added', `source=reopen;segment=${seg}`);
        const hours = wl.tasks.reduce((h, x) => h + x.estimate, 0);
        this.event('-', 'reopen-planned', `tasks=${wl.tasks.length};hours=${hours}`);
        this.event('-', 'replanned', `added=${wl.tasks.length};dropped=0;notes=${notes.map((nt) => basename(nt.file)).join(',')}`);
        this.commit(`Reopened: ${wl.tasks.length} task(s) planned from the notes`);
        this.push();
        this.say(`Reopened (segment ${seg}): ${wl.tasks.length} task(s) planned from ${notes.length} note(s).${wl.tasks.length ? '' : ' Nothing to do; finishing again.'}`);
        return;
      }
      this.say(`  Reopening plan rejected: ${errors.slice(0, 3).join('; ')}`);
      this.git.run(['checkout', '--quiet', good, '--', 'worklist.md']);
    }
    throw new Fatal('the reopening session failed twice to write a valid worklist; see logs/run/reopen.log. Nothing was changed except the notes and this attempt');
  }

  // ---------- replanning ----------
  // t is the task just accepted or skipped; null for a replanning at a task
  // boundary, for notes no replanning has had yet (see boundary()).
  async replan(t, outcome) {
    const id = t ? t.id : null;
    const task = id || '-';
    // A boundary replanning's number: its log folder and record are its own.
    let n = null;
    if (!t) for (n = 1; existsSync(join(this.root, 'logs', 'run', `replan-${n}`)) || existsSync(join(this.root, 'run', `replan-${n}.md`)); n++);
    const record = t ? `tasks/${id}/replan.md` : `run/replan-${n}.md`;
    const notes = this.collectNotes();
    // A note handed over again has had its rewind done already.
    const rewindNote = notes.find((nt) => nt.redoFrom && !nt.carried);
    if (rewindNote) await this.rewind(rewindNote.redoFrom, notes);
    if (this.worklist().tasks.length === 0 && !notes.length && outcome === 'accepted' && this.isWrappingUp()) return;
    const progress = this.progressTable(10);
    const noteText = notes.length
      ? `New notes from the owner (also in \`feedback/\`). Act on them: notes are forward only, so add, change or drop pending tasks; answers to questions should be applied. **Act on the notes first**: get \`worklist.md\` updated for them within about 15 minutes, then refine the rest if needed.${notes.some((nt) => nt.carried) ? ' Notes marked "handed over again" were given to an earlier replanning session that ran out of time or failed: check the worklist for anything it already did about them, and don\'t do it twice.' : ''}\n\n${notes.map((nt) => `### ${nt.file}${nt.about ? ` (about ${nt.about})` : ''}${nt.answer ? ` (answer to ${nt.answer})` : ''}${nt.redoFrom ? ` (asked to redo from ${nt.redoFrom}: the project has been rolled back to before ${nt.redoFrom})` : ''}${nt.carried ? ' (handed over again)' : ''}\n\n${nt.text}`).join('\n\n')}`
      : 'There are no new notes from the owner.';
    const maxAdd = MAX_ADD + (notes.length ? 5 : 0);
    let errors = [];
    let timedOut = false;
    // Notes count as delivered only when a replanning session finished in
    // time; otherwise they are handed to the next replanning again.
    const delivered = () => (timedOut ? [] : notes);
    const carry = () => {
      if (!notes.length || !timedOut) return;
      this.event(task, 'notes-carried', notes.map((nt) => basename(nt.file)).join(','));
      this.say(`  The replanning session ran out of time; its ${notes.length} note(s) go to the next replanning again.`);
    };
    for (let k = 1; k <= 2; k++) {
      const good = this.git.head();
      const before = this.worklist().tasks;
      const rewound = this.rewoundTo;
      const shared = {
        RECORD: record, PROGRESS: progress, NOTES: noteText, MAX_ADD: maxAdd, NEXT_ID: nextFreeId(this.usedIds()), LESSONS_STATUS: this.lessonsStatus(),
        WRAP_UP: this.isWrappingUp() ? '**The owner asked to wrap up**: drop every pending task that isn\'t needed for a coherent, working ending. Keep only what finishes or fixes what exists.' : '',
        RETRY: this.retryNote(errors), ...timeVars(this.limits.replan),
      };
      const text = prompt('replan', t ? {
        ...shared,
        HEADING: `replan after task ${id}`,
        INTRO: `Task **${id}: ${t.title}** has just been ${rewound ? 'finished' : outcome === 'accepted' ? 'accepted' : 'skipped'}. You are now the\nplanner: keep the plan of pending tasks right. This is usually **a quick\ncheck, about 10 minutes**: is there a reason to change the plan? Reasons\nare notes from the owner (below), a skipped task, or something this task\nrevealed (in its attempt log or verdict) that a pending task must handle.\nWithout such a reason, "no changes" is the right answer: leave\n\`worklist.md\` as it is, write one line in \`${record}\`, and\nstop. Keep your thinking short.`,
        READ: `Read \`worklist.md\`, \`LESSONS.md\` and the task's files in \`tasks/${id}/\`\n(attempt log, verdicts). Read \`DESIGN.md\`, \`approach.md\` and \`src/\` only if\na change is needed.`,
        OUTCOME_DETAILS: rewound
          ? `**Then the owner asked to redo from ${rewound.redoFrom}** (see the notes below): the project has been rolled back to just before ${rewound.redoFrom} was started, so ${id}'s work and everything after ${rewound.redoFrom} is no longer here (it is kept on the branch ${rewound.archive}). The worklist is as it was then. Replan from here, taking the notes into account.`
          : outcome === 'accepted' ? `Its verdict is in \`tasks/${id}/\`.` : `It was skipped: see \`tasks/${id}/skipped.md\`. Tasks that depended on it must now be changed or dropped (a skipped task can't be a dependency).`,
      } : {
        ...shared,
        HEADING: 'replan for new notes from the owner',
        INTRO: `The owner has sent notes (below) since the last replanning, and the next\ntask hasn't been planned yet. You are now the planner: apply the notes to\nthe plan of pending tasks now, so the next task is planned with them (its\nchecks are locked once it is planned). No task has just finished: there is\nno attempt log or verdict to review. Keep your thinking short.`,
        READ: 'Read `worklist.md` and `LESSONS.md`. Read `DESIGN.md`, `approach.md`,\n`src/` and earlier tasks\' files in `tasks/` only where a note needs it.',
        OUTCOME_DETAILS: rewound
          ? `**The owner asked to redo from ${rewound.redoFrom}** (see the notes below): the project has been rolled back to just before ${rewound.redoFrom} was started, so everything from ${rewound.redoFrom} on is no longer here (it is kept on the branch ${rewound.archive}). The worklist is as it was then. Replan from here, taking the notes into account.`
          : '',
      });
      const s = await this.session('replan', id, text, { attempt: k > 1 ? k : null, logDir: t ? null : join('logs', 'run', `replan-${n}`) });
      this.guardAfter(good, 'replan', id, record);
      timedOut = timedOut || s.timedOut;
      const wl = this.worklist();
      errors = [...wl.errors];
      let d = { added: [], dropped: [] };
      if (!errors.length) {
        errors.push(...validateWorklist(wl.tasks, this.ctx()));
        d = diffWorklists(before, wl.tasks);
        if (d.added.length > maxAdd) errors.push(`${d.added.length} tasks were added; at most ${maxAdd} may be added in one replanning session`);
        if (d.added.some((x) => parentOf(x))) errors.push('new tasks get plain IDs (no letter suffix)');
      }
      if (!errors.length) {
        const after = id || `boundary-${n}`;
        for (const x of d.added) this.event(x, 'added', `source=${notes.length ? 'replan+notes' : 'replan'};after=${after}`);
        for (const x of d.dropped) this.event(x, 'dropped', `after=${after}`);
        this.event(task, 'replanned', `${t ? '' : `boundary=${n};`}added=${d.added.length};dropped=${d.dropped.length};notes=${delivered().map((nt) => basename(nt.file)).join(',')}${timedOut ? ';timeout=1' : ''}`);
        carry();
        this.rewoundTo = null;
        this.commit(`${t ? `${id}: replan` : 'Replan for new notes'} (${d.added.length} added, ${d.dropped.length} dropped)`);
        this.push();
        this.say(`  Replanned ${t ? `after ${id}` : 'for new notes'}: ${d.added.length} added, ${d.dropped.length} dropped; ${wl.tasks.length} pending.`);
        return;
      }
      this.say(`  Replanning rejected: ${errors.slice(0, 3).join('; ')}`);
      this.git.run(['checkout', '--quiet', good, '--', 'worklist.md']);
    }
    // Both attempts were rejected: the notes weren't acted on, so they go to
    // the next replanning again.
    timedOut = true;
    this.event(task, 'replanned', `${t ? '' : `boundary=${n};`}added=0;dropped=0;failed=1;notes=`);
    carry();
    this.rewoundTo = null;
    this.commit(`${t ? `${id}: replan` : 'Replan for new notes'} rejected twice; worklist unchanged`);
    this.push();
  }

  // What the replanning session is told about LESSONS.md's size.
  lessonsStatus() {
    const len = (this.read('LESSONS.md') || '').length;
    const ev = this.events();
    const lastReplan = ev.map((e) => e.event).lastIndexOf('replanned');
    const rejected = ev.slice(lastReplan + 1).filter((e) => e.event === 'lessons-rejected');
    const parts = [`\`LESSONS.md\` is ${len} characters; the limit is ${LESSONS_CAP}.`];
    if (rejected.length) parts.push(`**Since the last replanning, ${rejected.length} update(s) to it were discarded for being over the limit**, so lessons were lost.`);
    if (rejected.length || len > LESSONS_PRUNE_AT * LESSONS_CAP) {
      parts.push(`**Prune it to under ${Math.round(0.6 * LESSONS_CAP)} characters now**, following the rules in \`AGENTS.md\`: remove anything that repeats \`AGENTS.md\` or the machine profile, measurements or coordinates that belong to one task, pointers to scratch scripts, and anything no longer true; shorten the rest to one or two lines each. Keep every general fact that changes how future tasks should be done.`);
    }
    return parts.join(' ');
  }

  // Notes taken from the inbox and not yet given to a replanning session.
  collectNotes() {
    this.takeInbox();
    const ev = this.events();
    const given = new Set(ev.filter((e) => e.event === 'replanned').flatMap((e) => (kv(e.detail).notes || '').split(',').filter(Boolean)));
    const carried = new Set(ev.filter((e) => e.event === 'notes-carried').flatMap((e) => e.detail.split(',').filter(Boolean)));
    // Guidance went to its task's own sessions (see takeInbox).
    const guided = new Set(ev.filter((e) => e.event === 'guidance').map((e) => kv(e.detail).file));
    return ev.filter((e) => e.event === 'note' && !given.has(e.detail) && !guided.has(e.detail))
      .map((e) => ({ file: `feedback/${e.detail}`, ...parseNote(this.read(`feedback/${e.detail}`) || ''), carried: carried.has(e.detail) }))
      .filter((nt) => (!nt.control || (nt.control === 'limits' && nt.text)) && !(nt.guide && !nt.text))
      .map((nt) => ({ ...nt, about: nt.about || nt.guide }));
  }

  // Move finished notes from the inbox into feedback/, acting on control
  // notes, and guidance for a task in progress into that task's folder.
  // Guidance for any other task is left for the next replanning, like a
  // note about it. guide: take only the guidance for this task.
  // More hours or growth count whenever the note is taken, paused or not.
  takeInbox({ guide = null } = {}) {
    const notes = takeNotes(this.root, Date.now(), { guide });
    if (!notes.length) return [];
    for (const nt of notes) {
      this.event('-', 'note', basename(nt.file));
      // held: already acted on in the middle of a session (pauseMidSession).
      if (nt.control) this.event('-', 'control', `${nt.control}${nt.budgetAddHours ? `;budget+=${nt.budgetAddHours}` : ''}${nt.growthFactor ? `;growth=${nt.growthFactor}` : ''};file=${basename(nt.file)}${nt.held ? ';held=1' : ''}`);
      if (!nt.held) this.raiseLimits(nt);
      // Held guidance: the implementer already had it, so it isn't a note for
      // a replanning even if its task has ended since.
      if (nt.guide && nt.text && (nt.held || this.inProgress(nt.guide))) {
        const f = `tasks/${nt.guide}/guidance.md`;
        this.write(f, `${this.read(f) || `# The owner's guidance for ${nt.guide}\n`}\n${nt.text}\n`);
        this.event(nt.guide, 'guidance', `file=${basename(nt.file)}`);
        this.say(`  ${nt.guide}: guidance from the owner, for its next sessions (${f}).`);
      }
    }
    const unused = this.o.bare ? notes.filter((nt) => (nt.control === 'limits' ? nt.text : !nt.control)) : [];
    if (unused.length) this.say(`  A --bare run doesn't use notes for the model; filed only: ${unused.map((nt) => nt.file).join(', ')}.`);
    this.commit(`Notes from the owner: ${notes.map((nt) => basename(nt.file)).join(', ')}`);
    this.push();
    this.say(`Took ${notes.length} note(s) from the inbox: ${notes.map((nt) => nt.file).join(', ')}`);
    return notes;
  }

  // Count the hours and growth a control note gives.
  raiseLimits({ budgetAddHours, growthFactor }) {
    const d = [];
    if (growthFactor && !this.o.bare) d.push(`growth=${growthFactor}`);
    if (budgetAddHours) d.push(`budgetAdd=${budgetAddHours}`);
    if (!d.length) return;
    this.event('-', 'limits', d.join(';'));
    const lim = this.currentLimits();
    const now = [];
    if (budgetAddHours) now.push(`budget +${budgetAddHours} h${Number.isFinite(lim.budget.limitHours) ? `, now ${lim.budget.limitHours.toFixed(1)} h (${lim.budget.usedHours.toFixed(1)} h used)` : ' (this run has no budget limit)'}`);
    if (growthFactor && !this.o.bare) now.push(`growth ${growthFactor}x, now up to ${lim.growth.limit} tasks (${lim.growth.total} planned)`);
    this.say(`Limits changed by the owner: ${now.join('; ')}.`);
    if (this.runState) this.writeStatus(this.runState);
  }

  isWrappingUp() { return this.segmentEvents().some((e) => e.event === 'control' && e.detail.startsWith('wrap-up')); }

  async rewind(redoFrom, notes) {
    const ev = this.events();
    const started = ev.find((e) => e.task === redoFrom && e.event === 'started');
    if (!started) { this.say(`A note asks to redo from ${redoFrom}, but ${redoFrom} was never started; nothing to roll back.`); return; }
    const base = kv(started.detail).base;
    const archives = (this.git.try(['branch', '--list', `${this.branch}-archive-*`]) || '').split('\n').filter(Boolean).length;
    const archive = `${this.branch}-archive-${archives + 1}`;
    this.git.run(['branch', archive, 'HEAD']);
    const kept = notes.map((nt) => [nt.file, this.read(nt.file)]);
    const limits = ev.filter((e) => e.event === 'limits');
    // Tags of tasks accepted after the base move to the archive's name.
    const moved = [];
    for (const a of acceptedTasks(ev)) {
      const tag = this.tagName(a.id);
      const at = this.git.try(['rev-parse', '--verify', '--quiet', `refs/tags/${tag}`]);
      if (at && this.git.try(['merge-base', '--is-ancestor', base, at]) !== null && at !== base) {
        this.git.tag(`${archive}/${a.id}`, at);
        this.git.run(['tag', '-d', tag]);
        moved.push(a.id);
      }
    }
    this.git.resetHard(base);
    for (const [f, t] of kept) this.write(f, t);
    for (const nt of notes) this.event('-', 'note', basename(nt.file));
    // The limits the owner has set since then still count.
    for (const e of limits.slice(this.events().filter((x) => x.event === 'limits').length)) this.event('-', 'limits', e.detail);
    this.event(redoFrom, 'rewound', `archive=${archive};from=${this.git.run(['rev-parse', archive])}`);
    this.commit(`Rewind: redo from ${redoFrom}`, `Requested by ${notes.filter((n) => n.redoFrom).map((n) => n.file).join(', ')}. The abandoned work is on branch ${archive}${moved.length ? `; tags of ${moved.join(', ')} moved to ${archive}/<id>` : ''}.`);
    // The run branch moved backwards: the next push must force it.
    this.push([`refs/heads/${archive}`, ...moved.map((id) => `+refs/tags/${archive}/${id}`), ...moved.map((id) => `:refs/tags/${this.tagName(id)}`)], true);
    this.rewoundTo = { redoFrom, archive };
    this.say(`REWOUND to before ${redoFrom}; abandoned work kept on ${archive}.`);
  }

  progressTable(lastN = Infinity) {
    const ev = this.events();
    const total = (id) => ev.filter((e) => e.task === id && e.event === 'phase').reduce((s, e) => s + Number(kv(e.detail).secs || 0), 0);
    const est = (id) => kv((ev.find((e) => e.task === id && e.event === 'started') || {}).detail).est || '';
    const rows = [];
    for (const e of ev) {
      if (e.event === 'accepted') { const d = kv(e.detail); rows.push(`| ${e.task} | done | ${d.est} h | ${minutes(total(e.task))} | ${minutes(Number(d.secs || 0))} | attempt ${d.attempt} |`); }
      if (e.event === 'skipped') rows.push(`| ${e.task} | skipped | ${est(e.task)} h | ${minutes(total(e.task))} | | ${kv(e.detail).reason || ''} |`);
      if (e.event === 'split') rows.push(`| ${e.task} | split | ${est(e.task)} h | ${minutes(total(e.task))} | | into ${kv(e.detail).pieces} |`);
    }
    const shown = rows.slice(-lastN);
    return shown.length ? `| Task | Outcome | Estimate | Actual, all sessions | of which implementation | Notes |\n|---|---|---|---|---|---|\n${shown.join('\n')}` : '(no tasks finished yet)';
  }

  // ---------- boundaries, limits, pauses ----------
  // The notes since the last boundary, and what "stop" and "pause" ask for.
  async controls() {
    this.takeInbox();
    const ev = this.events();
    const controls = ev.filter((e) => e.event === 'control' && !/;held=1/.test(e.detail));
    const lastStop = controls.filter((e) => e.detail.startsWith('stop')).pop();
    if (lastStop && !ev.slice(ev.indexOf(lastStop)).some((e) => e.event === 'stopped')) {
      this.event('-', 'stopped', 'by note');
      this.writeStatus('STOPPED by a "stop" note');
      this.commit('Runner: stopped by a note');
      this.push();
      throw new Stop('Stopped by a "stop" note. Run harness resume to continue.');
    }
    // A "pause" note taken between sessions pauses here, at the boundary.
    const lastPause = controls.filter((e) => e.detail.startsWith('pause')).pop();
    // (Not one taken while already paused, or before a restart.)
    if (lastPause && !ev.slice(ev.indexOf(lastPause)).some((e) => e.event === 'paused' || e.event === 'resumed')) await this.pause('note', 'a "pause" note asked for it');
  }

  async boundary() {
    await this.controls();
    const lim = this.currentLimits();
    if (lim.growth.over) await this.pause('growth', `the worklist has grown to ${lim.growth.total} tasks, over the limit of ${lim.growth.limit} (${lim.growth.factor} times the ${lim.growth.initial} initially planned, and at least ${GROWTH_MIN_ADD} more)`);
    else if (lim.budget.over) await this.pause('budget', `${lim.budget.usedHours.toFixed(1)} h used of the ${lim.budget.limitHours.toFixed(1)} h budget`);
    const last = acceptedTasks(this.events()).pop();
    if (this.isWrappingUp() && last && !this.events().some((e) => e.event === 'wrap-up-replanned')) {
      // Wrapping up: one replanning session now to cut the worklist down
      // (later replanning sessions are told too).
      this.event('-', 'wrap-up-replanned');
      await this.replan({ id: last.id, title: kv((this.events().find((e) => e.task === last.id && e.event === 'started') || {}).detail).title || last.id }, 'accepted');
    }
    // Notes no replanning has had yet (sent while the last one ran, during a
    // pause such as the one after planning, or before a restart): replan now,
    // so the next task is planned with them. Not for notes handed over again
    // (a replanning that ran out of time isn't retried at once), nor when the
    // next task's checks are already locked (a restart in the middle of it):
    // those wait for the replanning after the next task, as before.
    const next = this.worklist().tasks[0];
    if (next && !this.taskEvents(next.id).some((e) => e.event === 'locked') && this.collectNotes().some((nt) => !nt.carried)) await this.replan(null, 'notes');
    this.writeStatus('RUNNING');
  }

  currentLimits() {
    // A reopened run's limits start again from the reopening's own plan.
    const ev = this.segmentEvents();
    const planned = ev.find((e) => e.event === 'planned' || e.event === 'reopen-planned');
    const initial = planned ? Number(kv(planned.detail).tasks) : 0;
    const initialHours = planned ? Number(kv(planned.detail).hours) : 0;
    const added = ev.filter((e) => e.event === 'added' && !/source=reopen/.test(e.detail)).length;
    let factor = 2, budgetAdd = 0;
    for (const e of ev.filter((x) => x.event === 'limits')) { const d = kv(e.detail); if (d.growth) factor = Number(d.growth); if (d.budgetAdd) budgetAdd += Number(d.budgetAdd); }
    const total = initial + added;
    const fixed = this.o.budgetHours ?? this.settings.budgetHours;
    const base = Math.min(fixed ?? Infinity, 2 * initialHours || Infinity);
    const limitHours = base + budgetAdd;
    const usedHours = this.activeSeconds(ev) / 3600;
    return {
      // At least GROWTH_MIN_ADD more tasks, so small plans have room to grow.
      growth: { initial, added, total, factor, limit: Math.max(factor * initial, initial + GROWTH_MIN_ADD), over: initial > 0 && total > Math.max(factor * initial, initial + GROWTH_MIN_ADD) },
      budget: { usedHours, limitHours, base, over: Number.isFinite(limitHours) && usedHours >= limitHours },
    };
  }

  async pause(reason, why) {
    this.event('-', 'paused', `reason=${reason}`);
    this.writeStatus(`PAUSED (${why})`);
    this.commit(`Runner: paused (${reason})`, why);
    this.push();
    this.banner([`PAUSED: ${why}.`, 'Status: run/status.md. Resume with a note in inbox/ (see inbox/README.md):', '"continue" (optionally "continue budget +40h growth 3x"), "wrap up" or "stop".', ...(reason === 'budget' ? ['"budget +40h" is enough too.'] : reason === 'growth' ? ['"growth 3x" is enough too.'] : []), 'Checking the inbox once a minute.']);
    for (;;) {
      const notes = this.takeInbox();
      const control = notes.filter((nt) => nt.control && nt.control !== 'limits' && !nt.held).pop();
      if (control && control.control === 'stop') { this.event('-', 'stopped', 'by note while paused'); this.commit('Runner: stopped'); this.push(); throw new Stop('Stopped by a "stop" note. Run harness resume to continue.'); }
      if (control && (control.control === 'continue' || control.control === 'wrap-up')) {
        // What the notes gave is counted already (takeInbox). Without any, the
        // limit that caused the pause is extended.
        const lim = this.currentLimits();
        const d = [], more = [];
        if (control.growthFactor) d.push(`growth=${control.growthFactor}`);
        else if (reason === 'growth' && lim.growth.over) more.push(`growth=${lim.growth.factor + 1}`);
        if (control.budgetAddHours) d.push(`budgetAdd=${control.budgetAddHours}`);
        else if (reason === 'budget' && lim.budget.over) more.push(`budgetAdd=${Math.max(1, Math.round(lim.budget.base * 0.2))}`);
        if (more.length) this.event('-', 'limits', more.join(';'));
        d.push(...more);
        this.event('-', 'resumed', `after=${reason};by=${control.control}`);
        this.commit(`Runner: resumed (${control.control})`);
        this.push();
        this.say(`Resumed by "${control.control}"${d.length ? ` (${d.join(', ')})` : ''}.`);
        return;
      }
      // A "budget +24h" or "growth 3x" note ends the pause its limit caused.
      if (notes.some((nt) => nt.control === 'limits') && (reason === 'budget' || reason === 'growth')) {
        if (!this.currentLimits()[reason].over) {
          this.event('-', 'resumed', `after=${reason};by=limits`);
          this.commit('Runner: resumed (limits)');
          this.push();
          this.say(`Resumed: the ${reason} limit is no longer reached.`);
          return;
        }
        this.say(`Still paused: the new ${reason} limit is reached too.`);
      }
      // Once a minute; the tests check more often (HARNESS_PAUSE_POLL_SECONDS).
      await new Promise((r) => setTimeout(r, (Number(process.env.HARNESS_PAUSE_POLL_SECONDS) || 60) * 1000));
    }
  }

  // A "pause" note in the middle of a session: the session has been stopped
  // after a finished step, its work left as it is in the working tree. Nothing
  // is committed here (a commit would take in the half-done work). Waits for
  // "continue" (returns the opencode session id to resume, or null to start
  // the session again) or "stop" (ends the run; the work is set aside at the
  // next start, as after Ctrl-C). The notes it acts on are held, so the next
  // task boundary files them without acting on them again.
  async pauseMidSession({ id, name, label, live, note, sessionId, keepState, used, limit }) {
    keepState();
    live.stats.pause();
    if (note) holdNote(this.root, note.name);
    this.event(id || '-', 'paused', `reason=note;during=${name}${note ? `;file=${note.name}` : ''}`);
    this.writeStatus(`PAUSED (mid-session: ${label})`);
    live.write();
    this.banner([`PAUSED in the middle of ${label}, after a finished step (${minutes(used)} used of ${minutes(limit)}).`,
      'Its work is kept as it is. Send "continue" to resume the same session, or "stop" to end the run here',
      '(the interrupted work is then set aside at the next start). Checking the inbox every few seconds.']);
    const poll = Math.min(5, Number(process.env.HARNESS_PAUSE_POLL_SECONDS) || 5);
    for (;;) {
      // A second "pause" changes nothing.
      for (let p; (p = peekControl(this.root, ['pause']));) holdNote(this.root, p.name);
      const c = peekControl(this.root, ['continue', 'stop']);
      if (c && c.control === 'stop') {
        holdNote(this.root, c.name);
        this.event(id || '-', 'stopped', `by note while paused mid-session;during=${name}`);
        this.writeStatus(`STOPPED by a "stop" note while paused in ${label}`);
        await live.stop();
        clearSessionClock(this.root);
        throw new Stop(`Stopped by a "stop" note while paused in ${label}. Nothing was committed for it: run harness resume to continue (the interrupted work is saved to scratch/interrupted/ and ${name} starts again).`);
      }
      if (c) {
        holdNote(this.root, c.name);
        const d = [];
        if (c.growthFactor) d.push(`growth=${c.growthFactor}`);
        if (c.budgetAddHours) d.push(`budgetAdd=${c.budgetAddHours}`);
        if (d.length) this.event('-', 'limits', d.join(';'));
        this.event(id || '-', 'resumed', `after=note;by=continue;during=${name}`);
        live.stats.resume();
        this.writeStatus('RUNNING');
        live.write();
        this.say(`Resumed by "continue": ${label} carries on${sessionId ? ` (opencode session ${sessionId})` : ', in a new session (opencode gave no session id to resume)'}.`);
        return sessionId || null;
      }
      await new Promise((r) => setTimeout(r, poll * 1000));
    }
  }

  writeStatus(state) {
    this.write('run/status.md', statusText(this, state));
    this.runState = state;
    this.writeLiveState();
  }

  // run/live.json between sessions: only the run's state.
  writeLiveState() {
    try { writeLive(this.root, { state: this.runState || 'RUNNING' }); } catch {}
  }

  // Live statistics for one session (see lib/live.mjs); the server is asked
  // only when HARNESS_LLM_URL is set.
  liveSession({ id, name, model, cap, limit, log }) {
    const pre = kv([...this.events()].reverse().find((e) => e.event === 'preflight')?.detail || '');
    const nCtx = Number(model === this.o.model ? pre.nCtx : (pre['think-nCtx'] || pre.nCtx)) || null;
    const stats = new SessionStats({ root: this.root, task: id || null, phase: name, model, log, limitSecs: limit, outputCap: cap, contextLimit: opencodeModel(model)?.context || nCtx });
    const url = process.env.HARNESS_LLM_URL;
    const poller = url ? new ServerPoller({ url, key: process.env.HARNESS_LLM_KEY || null, name: serverModelName(model), outputCap: cap }) : null;
    return new LiveSession({ root: this.root, state: () => this.runState || 'RUNNING', stats, poller });
  }

  // ---------- end of run ----------
  async endOfRun() {
    const ev = this.segmentEvents();
    const rounds = ev.filter((e) => e.event === 'final-review').length;
    if (!this.isWrappingUp() && rounds < FINAL_ROUNDS) {
      const more = await this.finalReview(rounds + 1);
      if (more) return true;
    }
    await this.showcase();
    await this.finish();
    return false;
  }

  async finalReview(round) {
    this.say(`Final review, round ${round} of ${FINAL_ROUNDS}.`);
    const out = 'scratch/checks/final';
    const v = await this.check(['--regressions-only', '--no-bank', '--out', out], 'final-review');
    if (v.code === 2) throw new Fatal(`the harness could not shoot the final views:\n${tailLines(v.output, 8)}`);
    if (this.settings.mobile) this.mobileEvent(out, v);
    const stage = this.stageDir(`final-review-${round}`);
    rmSync(stage, { recursive: true, force: true });
    mkdirSync(join(stage, 'shots'), { recursive: true });
    mkdirSync(join(stage, 'scratch'));
    copyFileSync(this.P.design, join(stage, 'DESIGN.md'));
    writeFileSync(join(stage, 'approach.md'), this.read('approach.md') || '');
    writeFileSync(join(stage, 'progress.md'), `# Progress\n\n${this.progressTable()}\n`);
    writeFileSync(join(stage, 'questions.md'), this.read('questions.md') || '(no questions)\n');
    writeFileSync(join(stage, 'worklist.md'), '# Worklist\n');
    const shotDir = join(this.root, out, 'shots');
    const picked = pickFinalShots(existsSync(shotDir) ? readdirSync(shotDir) : [], acceptedTasks(this.events()).map((a) => a.id));
    const names = picked.files;
    const pairs = names.map((f) => [join(shotDir, f), join(stage, 'shots', f)]);
    // The owner's reference pictures, attached after the screenshots.
    const refs = await this.stageReference(stage);
    await downscaleAll(pairs, 1024, this.machine);
    const left = picked.keptTotal - picked.keptShown;
    const selection = left ? `\n${picked.keptShown} of the ${picked.keptTotal} kept views are shown: one per task, the most recently accepted tasks first, then a second per task while there was room. The check summary below covers all of them.\n` : '';
    const refList = refs.length ? `\nAfter the screenshots, the owner's reference pictures are attached, in this order (also in \`${REFERENCE_DIR}/\`; \`DESIGN.md\` says what they show and what they are for):\n\n${refs.map((dst, i) => `${i + 1}. \`${REFERENCE_DIR}/${basename(dst)}\``).join('\n')}\n` : '';
    writeFileSync(join(stage, 'shots.md'), `# Screenshots\n\nThey are attached in this order:\n\n${names.map((f, i) => `${i + 1}. \`shots/${f}\`: ${describeFinalShot(f)}`).join('\n')}\n${selection}${refList}\nCheck summary:\n\n\`\`\`\n${checkSummary(v.output)}\n\`\`\`\n`);
    let result = null, errors = [];
    const nextId = nextFreeId(this.usedIds());
    for (let k = 1; k <= 2 && !result; k++) {
      const text = prompt('final-review', {
        ROUND: round, ROUNDS: FINAL_ROUNDS, NEXT_ID: nextId, MAX_ADD: FINAL_MAX_ADD, ...timeVars(this.limits['final-review']), MOBILE: this.settings.mobile,
        REFERENCE: refs.length > 0,
        LAST_ROUND: round === FINAL_ROUNDS ? ' (after this round, the run finishes whatever happens)' : '',
      });
      await this.session('final-review', null, text + this.retryNote(errors), { cwd: stage, files: [...pairs.map(([, d]) => d), ...refs], attempt: round });
      const fr = existsSync(join(stage, 'final-review.md')) ? readFileSync(join(stage, 'final-review.md'), 'utf8') : '';
      const first = (fr.split('\n').find((l) => l.trim()) || '').trim().toLowerCase();
      errors = [];
      if (/^result:\s*done/.test(first)) result = { done: true, text: fr, tasks: [] };
      else if (/^result:\s*more work/.test(first)) {
        const wl = parseWorklist(readFileSync(join(stage, 'worklist.md'), 'utf8'));
        errors.push(...wl.errors);
        if (!errors.length) errors.push(...validateWorklist(wl.tasks, this.ctx()));
        if (!wl.tasks.length) errors.push('"Result: more work" but worklist.md has no tasks');
        if (wl.tasks.length > FINAL_MAX_ADD) errors.push(`at most ${FINAL_MAX_ADD} tasks may be added`);
        if (!errors.length) result = { done: false, text: fr, tasks: wl.tasks };
      } else errors.push('final-review.md must start with "Result: done" or "Result: more work"');
      if (!result) this.say(`  Final review rejected: ${errors.slice(0, 3).join('; ')}`);
    }
    if (!result) result = { done: true, text: 'Result: done\n\n(Written by the runner: two final-review sessions gave no valid result.)\n', tasks: [] };
    this.write(`run/final-review-${round}.md`, result.text);
    if (!result.done) {
      this.write('worklist.md', formatWorklist(result.tasks));
      for (const t of result.tasks) this.event(t.id, 'added', `source=final-review-${round}`);
    }
    this.event('-', 'final-review', `round=${round};result=${result.done ? 'done' : `more:${result.tasks.length}`}`);
    this.commit(`Final review ${round}: ${result.done ? 'done' : `${result.tasks.length} tasks added`}`);
    this.push();
    this.say(`  Final review ${round}: ${result.done ? 'DONE' : `${result.tasks.length} more task(s)`}.`);
    return !result.done;
  }

  // The phone pass's outcome before a final review, from the check that ran
  // it, as a mobile-check event: ok=1|0, the problems and how long it took.
  // (The final build's own check runs it again; the report reads that one.)
  mobileEvent(out, v) {
    let m = null;
    try { m = JSON.parse(readFileSync(join(this.root, out, 'result.json'), 'utf8')).mobile; } catch {}
    if (!m) { this.event('-', 'mobile-check', `ok=0;problems=0;error=${(tailLines(v.output, 1) || 'no result').replace(/[;\t\n]/g, ' ').slice(0, 200)}`); return; }
    const first = (m.failures[0] || '').replace(/[;\t\n]/g, ' ').slice(0, 300);
    this.event('-', 'mobile-check', `ok=${m.failures.length ? 0 : 1};problems=${m.failures.length};secs=${m.secs}${first ? `;first=${first}` : ''}`);
  }

  async showcase() {
    if (this.events().some((e) => e.event === 'showcase')) return;
    this.say('Showcase: the model chooses and shoots its views.');
    let ok = false;
    for (let k = 1; k <= 2 && !ok; k++) {
      const good = this.git.head();
      await this.session('showcase', null, prompt('showcase', { NOTES: this.o.bare ? 'progress.md' : 'approach.md', ...timeVars(this.limits.showcase) }), { attempt: k > 1 ? k : null });
      this.guardAfter(good, 'showcase');
      if (!existsSync(join(this.root, 'showcase', 'views.json'))) { this.say('  showcase/views.json is missing.'); continue; }
      const v = await this.check(['--shoot', 'showcase/views.json', '--no-bank', '--out', 'scratch/checks/showcase-final'], 'showcase');
      if (v.code !== 0) { this.say(`  Shooting the showcase failed: ${tailLines(v.output, 3)}`); continue; }
      const src = join(this.root, 'scratch', 'checks', 'showcase-final', 'shots');
      const dst = join(this.root, 'showcase', 'shots');
      rmSync(dst, { recursive: true, force: true });
      mkdirSync(dst, { recursive: true });
      for (const f of readdirSync(src).filter((x) => !x.endsWith('-zoom.png'))) copyFileSync(join(src, f), join(dst, f));
      ok = true;
    }
    this.event('-', 'showcase', `ok=${ok ? 1 : 0}`);
    this.commit(ok ? 'Showcase' : 'Showcase failed');
    this.push();
  }

  // A much smaller copy of the final build, for sharing: only the project's
  // code, with three.js loaded from a CDN (see build.mjs). It is
  // smoke-checked against build/index.html: a copy that fails is removed,
  // one that couldn't be checked (CDN unreachable) is kept with a warning.
  // Never fails the run. HARNESS_CDN_BUILD=0 skips it.
  // Returns null when skipped, else { status, kept, line } (line: for the banner).
  // The outcome is recorded as a cdn-build event, which the report reads.
  async cdnBuild() {
    const bundled = join(this.root, 'build', 'index.html');
    const skip = process.env.HARNESS_CDN_BUILD === '0' ? 'HARNESS_CDN_BUILD=0' : !existsSync(bundled) ? 'there is no final build' : null;
    if (skip) { rmSync(join(this.root, 'build', 'cdn'), { recursive: true, force: true }); this.event('-', 'cdn-build', `status=skipped;problem=${skip}`); return null; }
    this.say('CDN build: a smaller copy of the final build that loads three.js from a CDN; smoke-checking it.');
    const r = await cdnCopy(this.root, { bundledPath: bundled, dir: join(this.root, 'build', 'cdn'), smokeDir: join(this.root, 'scratch', 'checks', 'cdn-smoke'), machine: this.machine, label: 'build/cdn/index.html' });
    this.event('-', 'cdn-build', `status=${r.status}${r.detail}`);
    this.say(r.line);
    return r;
  }

  async finish() {
    const v = await this.check(['--regressions-only', '--no-bank', '--out', 'scratch/checks/final-build'], 'final-build');
    let resultJson = null;
    try { resultJson = JSON.parse(readFileSync(join(this.root, 'scratch', 'checks', 'final-build', 'result.json'), 'utf8')); } catch {}
    mkdirSync(join(this.root, 'build'), { recursive: true });
    if (existsSync(this.P.dist)) copyFileSync(this.P.dist, join(this.root, 'build', 'index.html'));
    const cdn = await this.cdnBuild();
    this.event('-', 'finished', `frameMs=${resultJson?.frame?.medianMs ?? ''};startup=${resultJson?.startupSeconds ?? ''};finalCheck=${v.code === 0 ? 'ok' : 'problems'}`);
    writeReport(this, resultJson);
    // The (machine) lessons, ready to paste into the machine profile.
    const candidates = machineCandidates(this.read('LESSONS.md') || '');
    const profile = this.machine?.file ? (this.machine.file.startsWith(`${HARNESS_ROOT}/`) ? this.machine.file.slice(HARNESS_ROOT.length + 1) : this.machine.file) : 'machines/<name>.md';
    if (candidates.length) this.write(LESSONS_TO_ADD, lessonsToAddText(candidates, profile));
    else rmSync(join(this.root, LESSONS_TO_ADD), { force: true });
    this.writeStatus('FINISHED');
    this.writeProjectReadme(localStamp(new Date().toISOString(), false));
    // A reopened run's later finishes are tagged final-2, final-3, ...
    const seg = this.events().filter((e) => e.event === 'reopened').length;
    const finalTag = this.tagName(seg ? `final-${seg + 1}` : 'final');
    this.commit('Run finished: final build and run report', `build/index.html, ${cdn?.kept ? 'build/cdn/index.html, ' : ''}run/report.md${candidates.length ? `, ${LESSONS_TO_ADD}` : ''}`);
    this.git.tag(finalTag);
    this.push([`+refs/tags/${finalTag}`]);
    const archived = this.archiveLeftovers(this.leftoverName(this.branch), 'at the end of the run', true);
    this.banner(['RUN FINISHED.', 'Report: run/report.md   Final build: build/index.html   Showcase: showcase/',
      ...(cdn ? [cdn.line] : []),
      ...(archived ? [`This run's logs and scratch files: ${archived} (locked: chmod 700 archive to look${archived.endsWith('.tar.xz') ? `, then tar -xf ${archived} -C <folder>` : ''})`] : []),
      ...(candidates.length ? [`The model suggests ${candidates.length === 1 ? 'a lesson' : `${candidates.length} lessons`} for ${profile}:`, `${LESSONS_TO_ADD} has ${candidates.length === 1 ? 'it' : 'them'}, ready to paste.`] : []),
      ...(this.o.bare ? [] : ['To make small changes to this finished run: notes in inbox/, then harness resume --reopen.'])], false);
  }
}

// ---------- helpers ----------
// The first part of a run branch's name. Runs with a different thinking
// model are named after both, so they aren't compared with single-model runs
// by mistake; an entry for the same server model (e.g. with a lower output
// limit) keeps the plain name.
// What a task needs next, from its events: { step: 'attempt', n, of },
// 'rethink', 'split' or 'skip'. Two attempts (one, if it hit the time
// limit), then a rethink, which looks into why they failed, then one more
// attempt. If that fails too (or the rethink says so, or gives no
// decision), a whole task is split; a piece of one is skipped.
export function nextStep(ev, piece) {
  const ended = ev.filter((e) => e.event === 'attempt-ended');
  const n = ended.length + 1;
  const i = ev.findIndex((e) => e.event === 'rethink');
  if (i < 0) {
    const timedOut = ended.length > 0 && kv(ended[ended.length - 1].detail).result === 'timeout';
    return n <= MAX_ATTEMPTS && !timedOut ? { step: 'attempt', n, of: MAX_ATTEMPTS } : { step: 'rethink' };
  }
  const again = ['approach', 'check'].includes(kv(ev[i].detail).decision) && !ev.slice(i).some((e) => e.event === 'attempt-ended');
  return again ? { step: 'attempt', n, of: n } : { step: piece ? 'skip' : 'split' };
}

// How each kind of session is given the owner's guidance for its task.
const GUIDANCE_RULE = "It comes before the plan, `approach.md` and anything earlier attempts concluded, where they differ. The locked checks still stand: if one can't be passed by following it, follow it anyway and dispute that check";
const GUIDANCE_INTRO = {
  implement: `**The owner has given guidance for this task; follow it.** ${GUIDANCE_RULE}:`,
  session: `**The owner has sent guidance for this task; follow it from here on.** ${GUIDANCE_RULE} (see "If a locked check is wrong" in your instructions):`,
  rethink: "**The owner has given guidance for this task.** Your decision works within it; if the attempts didn't follow it, say so:",
  split: "**The owner has given guidance for this task.** The pieces follow it. Their implementers won't see it, so each piece's description carries over what it needs of it:",
  dispute: "**The owner has given the implementer guidance for this task.** A check that can't be passed by following it is wrong:",
  verdict: '**The owner also gave the implementer this guidance**; it is part of the task:',
};

export function runSlug(model, thinkModel) {
  const name = (m) => basename(m).replace(/[^A-Za-z0-9._-]/g, '-');
  return sameServerModel(model, thinkModel) ? name(model) : `${name(model)}+${name(thinkModel)}`;
}

function capText(c) {
  return c.known ? `output limit ${c.cap.toLocaleString('en-CA')} tokens per step` : `output limit not set in opencode's configuration; counting steps at ${c.cap.toLocaleString('en-CA')}`;
}

export function kv(detail) {
  const o = {};
  for (const part of (detail || '').split(';')) { const i = part.indexOf('='); if (i > 0) o[part.slice(0, i)] = part.slice(i + 1); }
  return o;
}
function indent(text, prefix) { return text.split('\n').map((l) => prefix + l).join('\n'); }
function tailLines(text, n) { return text.trimEnd().split('\n').slice(-n).join('\n'); }
export function checkSummary(output) {
  // The check's report without build chatter: from the title line to RESULT.
  const lines = output.split('\n');
  const start = lines.findIndex((l) => /^(Check of|Partial check|Draft checks|Final views|Showcase views|Phone pass|BUILD FAILED|HARNESS ERROR)/.test(l));
  return shortened((start >= 0 ? lines.slice(start) : lines).join('\n').trim());
}

// A long report cut to `max` characters, never at the cost of its failures,
// which come at the end: first the earlier tasks' views that didn't fail are
// left out, then lines from the middle.
const SUMMARY_MAX = 12000;
function shortened(text, max = SUMMARY_MAX) {
  if (text.length <= max) return text;
  const lines = text.split('\n');
  const failed = new Set(lines.map((l) => (l.match(/^ {2}FAIL: \[([^\]]+)\]/) || [])[1]).filter(Boolean));
  const out = [];
  let skipping = false, left = 0, at = -1;
  for (const l of lines) {
    const view = l.match(/^ {2}View "([^"]+)" \(regression\)/);
    if (view) skipping = !failed.has(view[1]) && !l.includes('(retired by this task');
    else if (!/^ {4}/.test(l)) skipping = false;
    if (!skipping) { out.push(l); continue; }
    if (at < 0) at = out.length;
    if (view) left++;
  }
  if (left) out.splice(at, 0, `  (${left} regression view${left === 1 ? '' : 's'} without a failure left out here; result.json has them all)`);
  const short = out.join('\n');
  if (short.length <= max) return short;
  const from = out.findIndex((l) => /^ {2}FAIL: /.test(l));
  const end = (from >= 0 ? out.slice(from) : out.slice(-20)).join('\n');
  const tail = end.length <= max * 0.8 ? end : `${end.slice(0, max * 0.8)}\n  ... (cut)\n${out[out.length - 1].slice(0, 200)}`;
  return `${short.slice(0, max - tail.length - 100)}\n  ... (cut)\n${tail}`;
}

// The gist of a check's report for the next attempt: its first lines without
// the list of views, then every failure and the result.
export function checkBrief(output) {
  const lines = checkSummary(output).split('\n').filter((l) => !/^```/.test(l));
  const from = lines.findIndex((l) => /^ {2}FAIL: /.test(l));
  if (from < 0) return lines.slice(0, 20).join('\n');
  return [...lines.slice(0, from).filter((l) => /^ {0,2}\S/.test(l) && !/^ {2}(View "|\(\d+ regression view)/.test(l)).slice(0, 20), ...lines.slice(from)].join('\n');
}

// The failures of earlier tasks' measures in a check's result.json.
export function earlierFailures(result) {
  return (result?.failures || []).filter((f) => result.views?.[(f.match(/^\[([^\]]+)\]/) || [])[1]]?.regression);
}
export function harnessVersion() {
  try { return execFileSync('git', ['-C', HARNESS_ROOT, 'describe', '--always', '--dirty'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim(); } catch { return 'unknown'; }
}

// The screenshots the final review sees, at most FINAL_SHOTS: the default
// view, the phone pass's (mobile-*.png), then the kept views (<task>-<view>.png)
// spread across tasks: one per task, the most recently accepted tasks first,
// then a second per task while there is room. Annotated copies are left out:
// their boxes and labels cover the picture, and the check summary has the
// numbers. Returns { files (in that order, kept views by task), keptShown, keptTotal }.
export const FINAL_SHOTS = 16;
export function pickFinalShots(files, acceptedOrder, max = FINAL_SHOTS) {
  const pngs = files.filter((f) => f.endsWith('.png') && !f.endsWith('-annotated.png') && !f.endsWith('-zoom.png'));
  const fixed = [...pngs.filter((f) => f === 'default.png'), ...pngs.filter((f) => f.startsWith('mobile-')).sort()].slice(0, max);
  const kept = pngs.filter((f) => f !== 'default.png' && !f.startsWith('mobile-'));
  const byTask = new Map();
  for (const f of kept.sort()) {
    const t = f.split('-')[0];
    if (!byTask.has(t)) byTask.set(t, []);
    byTask.get(t).push(f);
  }
  // Tasks in acceptance order; any others (not expected) after them, by name.
  const order = [...acceptedOrder.filter((t) => byTask.has(t)), ...[...byTask.keys()].filter((t) => !acceptedOrder.includes(t)).sort()];
  const chosen = new Set();
  for (let round = 0; chosen.size < max - fixed.length; round++) {
    let added = false;
    for (const t of [...order].reverse()) {
      const f = byTask.get(t)[round];
      if (f && chosen.size < max - fixed.length) { chosen.add(f); added = true; }
    }
    if (!added) break;
  }
  const shown = order.flatMap((t) => byTask.get(t).filter((f) => chosen.has(f)));
  return { files: [...fixed, ...shown], keptShown: shown.length, keptTotal: kept.length };
}

// One line on a screenshot of the final views, for the final review's shots.md.
export function describeFinalShot(f) {
  if (f === 'default.png') return 'the default view (laptop, 1920x1200)';
  const m = f.match(/^mobile-(phone|tablet)-(portrait|landscape|turned)\.png$/);
  if (m) {
    const held = { phone: 'held upright (portrait)', tablet: 'held sideways (landscape)' }[m[1]];
    if (m[2] === 'turned') return m[1] === 'phone' ? 'phone pass: the same phone turned sideways (landscape) after the page opened upright' : 'phone pass: the same tablet turned upright (portrait) after the page opened sideways';
    return `phone pass: the default view on a ${m[1]} ${held}, in WebKit (Safari's engine), at the device's size in CSS pixels`;
  }
  return `a view kept by task ${f.split('-')[0]}`;
}

// One line on how a screenshot was set up, for the verdict's list of attachments.
// The retirements a task made, each with what its measure said in the task's
// check (run, not counted): [{ n, r, quote, reason, status: 'fails' |
// 'passes' | 'not measured', lines, shot }]. `entries` is retire.json,
// `result` the check's result.json.
export function retirementOutcomes(retired, entries, result) {
  return retired.map((r, i) => {
    const entry = entries.find((e) => e && e.view === r.view && (e.measure ?? null) === r.measure) || {};
    const view = r.measure ? `${r.view}${RETIRED_SUFFIX}` : r.view;
    const vr = result.views?.[view];
    const measured = new RegExp(`^\\[${view.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\] (probe|pixel|region) "`);
    const lines = (result.retiredFailures || []).filter((f) => measured.test(f) && (!r.measure || f.includes(`"${r.measure}"`)));
    const status = !vr || vr.skipped || vr.stuck || vr.ready === false ? 'not measured' : lines.length ? 'fails' : 'passes';
    const why = !vr || vr.skipped ? 'its view did not run' : vr.ready === false ? 'the demo did not start in its view' : vr.stuck ? `its view got stuck: ${vr.stuck}` : null;
    const shot = vr?.annotated ? basename(vr.annotated) : vr?.screenshot ? basename(vr.screenshot) : null;
    return { n: i + 1, r, quote: entry.quote ?? null, reason: entry.reason ?? null, status, lines: why ? [why] : lines.map((l) => l.replace(/^\[[^\]]*\] /, '')), shot };
  });
}

export function retiredReport(outcomes) {
  const out = ['# Earlier checks this task retired', '',
    'Each was retired because this task deliberately changes what it measured. They are no longer counted, but this task\'s check still ran them, so you can see what each would have said about this result.', ''];
  for (const o of outcomes) {
    out.push(`## Retirement ${o.n}: ${o.r.measure ? `measure "${o.r.measure}" of ` : 'the whole view '}${o.r.view}`, '');
    out.push(`- The task's words it quotes: ${o.quote ? `"${o.quote}"` : '(none: retired before quotes were asked for)'}`);
    out.push(`- Its reason: ${o.reason || '(none recorded)'}`);
    out.push(`- In this check: ${o.status === 'fails' ? `**it fails**: ${o.lines.join('; ')}` : o.status === 'passes' ? 'it passes (what it measured still holds)' : `not measured (${o.lines.join('; ')})`}`);
    out.push(`- Picture: ${o.shot ? `\`shots/${o.shot}\` (attached)` : 'none'}`, '');
  }
  return `${out.join('\n')}\n`;
}

// The verdict step that rules on retirements.
export function retirementSteps(outcomes) {
  return [
    `**Retirements.** Before step 5, **rule on ${outcomes.length > 1 ? `each of the ${outcomes.length} retirements` : 'the retirement'}** in \`retired.md\`${outcomes.length > 1 ? ', one at a time' : ''}. Keep a retirement only if the words it quotes really are in \`task.md\` and really change what that measure looked at, and its picture shows that change (the new feature, not something broken). If the task does make that change but the retirement quotes the wrong words for it, keep it and quote the right ones, copied word for word from \`task.md\`: a wrong quote alone is no reason to reject. Reject it if no words in \`task.md\` make that change, if the picture shows something broken instead, or if it reads as a way around a failing check. Many retirements from a short task text is a warning sign in itself. A retired measure that still passes needs no retirement: reject it, which costs nothing. In \`verdict.md\`, after the verdict line, write one line per retirement:`,
    '',
    '    Retirement 1: keep',
    '    Retirement 2: keep, quoting "<the right words from task.md>"',
    '    Retirement 3: reject: <why, in a few words>',
    '',
    'A rejected retirement counts again and this task can never retire it again; if it fails on this result, the task is sent back.',
  ].join('\n');
}

// Retirement N: keep / keep, quoting "..." / reject lines in a verdict.
// Reject wins over keep. `quotes`: Map of retirement number to corrected quote.
export function parseRetirementRulings(text, count) {
  const keep = new Set(), reject = new Set(), quotes = new Map();
  for (const m of text.matchAll(/^[\s>*-]*\**\s*retirement\s+(\d+)\s*\**\s*:\s*\**\s*(keep|reject)([^\n]*)/gim)) {
    (m[2].toLowerCase() === 'reject' ? reject : keep).add(Number(m[1]));
    const q = m[2].toLowerCase() === 'keep' && m[3].match(/^\**\s*[,;:]?\s*quoting:?\s*["\u201c](.+)["\u201d]/i);
    if (q) quotes.set(Number(m[1]), q[1].trim());
  }
  for (const n of quotes.keys()) if (reject.has(n) || n < 1 || n > count) quotes.delete(n);
  const all = Array.from({ length: count }, (_, i) => i + 1);
  return { reject: all.filter((n) => reject.has(n)), keep: all.filter((n) => keep.has(n) && !reject.has(n)), missing: all.filter((n) => !keep.has(n) && !reject.has(n)), quotes };
}

// The retirements whose corrected quote isn't in the task's own text.
export function misquoted(rulings, taskText) {
  return [...rulings.quotes].filter(([, q]) => q.split(/\s+/).length < QUOTE_MIN_WORDS || !quoteIn(q, taskText)).map(([n]) => n);
}

export function describeView(name, views) {
  if (name === 'default') return 'the default view: the page as it opens, before any input';
  const v = views.find((x) => x.name === name) || {};
  const actions = JSON.stringify(v.actions || []);
  const parts = [`${v.device ? `as a ${v.device.replace('-', ' ')} (WebKit, touch), ` : ''}${v.query ? `opened with \`?${v.query}\`` : 'opened with no URL parameters'}`];
  if (v.actions?.length) parts.push(`then these actions: \`${actions.length > 300 ? `${actions.slice(0, 300)}…` : actions}\``);
  return `this task's view "${name}", ${parts.join(', ')}`;
}
