// bare.test.mjs - "harness run --bare": when the loop goes on and when it
// ends, what each session is given and may change, and that the agent guide
// has the right parts for each kind of run. Sessions and checks are stubs.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, mkdirSync, readFileSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { bareNext, bareSessions, runBare, saysDone } from '../lib/runner/bare.mjs';
import { Runner, resumePlan, runCommand } from '../lib/runner/main.mjs';
import { statusText, writeReport } from '../lib/runner/report.mjs';
import { agentGuide } from '../lib/runner/templates.mjs';
import { isBareRun } from '../lib/state.mjs';
import { allowlist, matches } from '../lib/guard.mjs';

process.env.HARNESS_PAUSE_POLL_SECONDS = '0.02';
const T = mkdtempSync(join(tmpdir(), 'harness-bare-'));
process.on('exit', () => rmSync(T, { recursive: true, force: true }));

const ev = (event, detail = '') => ({ time: '2026-12-31T10:00:00Z', task: '-', event, detail });
const ses = (n, o = {}) => ev('bare-session', Object.entries({ n, secs: 60, commit: 'c', check: 'pass', starts: 1, changed: 1, idle: 0, done: 0, ...o }).map(([k, v]) => `${k}=${v}`).join(';'));
const budget = { usedHours: 1, limitHours: 10, limitMinutes: 180 };

test('the loop ends when two sessions in a row say done and the second changed nothing in src/', () => {
  const next = (...e) => bareNext(e, budget);
  assert.deepEqual(next(), { step: 'session', n: 1, minutes: 180, left: 540, lastDone: false });
  assert.deepEqual(next(ses(1, { done: 1 })), { step: 'session', n: 2, minutes: 180, left: 540, lastDone: true });
  assert.equal(next(ses(1, { done: 1 }), ses(2, { done: 1 })).step, 'session', 'the second still found something to change');
  assert.equal(next(ses(1), ses(2, { done: 1, changed: 0 })).step, 'session', 'only one says so');
  assert.deepEqual(next(ses(1, { done: 1 }), ses(2, { done: 1, changed: 0 })), { step: 'finish', why: 'done' });
});

test('the budget ends the run, and shortens its last session', () => {
  const at = (usedHours) => bareNext([ses(1)], { ...budget, usedHours });
  assert.equal(at(9).minutes, 60);
  assert.equal(at(9.8).step, 'session');
  assert.deepEqual(at(9.9), { step: 'finish', why: 'budget' });
  assert.deepEqual(at(12), { step: 'finish', why: 'budget' });
  assert.deepEqual(bareNext([ses(1)], { ...budget, wrapUp: true }), { step: 'finish', why: 'wrap-up' });
});

test('three sessions in a row that change nothing stop the loop, until the owner resumes it', () => {
  const idle = [1, 2, 3].map((n) => ses(n, { changed: 0, idle: 1 }));
  assert.equal(bareNext(idle.slice(1), budget).step, 'session');
  assert.equal(bareNext(idle, budget).step, 'stuck');
  assert.equal(bareNext([...idle, ev('resumed', 'after=idle;by=continue')], budget).step, 'session');
  assert.equal(bareNext([...idle, ses(4)], budget).step, 'session');
});

test('"Status: done" counts only on the first line of progress.md', () => {
  for (const t of ['Status: done\n', '\nstatus: Done.\n# Progress', '**Status: done**\n', '# Status: done\n']) assert.ok(saysDone(t), t);
  for (const t of ['', null, '# Progress\nStatus: done\n', 'Status: not done\n', 'Status: doneish\n', 'Done\n']) assert.ok(!saysDone(t), String(t));
});

test('a resumed --bare run stays one; it can\'t be reopened', () => {
  const started = ev('run-started', 'model=a/m;think=a/t;machine=x;harness=h;bare=1;budget=20');
  const branch = 'm.bare/run-1';
  assert.ok(isBareRun([started]));
  assert.ok(!isBareRun([ev('run-started', 'model=a/m;think=a/t;machine=x;harness=h;budget=20')]));
  assert.deepEqual(resumePlan([started], branch, []).args, ['--model', 'a/m', '--think-model', 'a/t', '--bare']);
  assert.match(resumePlan([started, ev('finished')], branch, []).error, /can't be reopened/);
  assert.match(resumePlan([started, ev('finished')], branch, ['--reopen']).error, /can't be reopened/);
});

test('options that make no sense are refused before anything starts', async () => {
  const said = [], log = console.log;
  console.log = (m) => said.push(m);
  try {
    const m = ['--model', 'a/m', '--think-model', 'a/t'];
    assert.equal(await runCommand([...m, '--bare', '--reopen']), 2);
    assert.equal(await runCommand([...m, '--bare', '--pause-after-planning']), 2);
    assert.equal(await runCommand([...m, '--bare', '--budget-hours', 'twenty']), 2);
  } finally { console.log = log; }
  assert.match(said.join('\n'), /doesn't take --reopen[^]*doesn't take --pause-after-planning[^]*number of hours/);
});

// ---------- the loop on a real repository ----------
let k = 0;
function project({ hours = 10 } = {}) {
  const root = join(T, `p${++k}`);
  mkdirSync(root);
  const git = (...a) => execFileSync('git', ['-C', root, ...a], { encoding: 'utf8' }).trim();
  git('init', '-q', '-b', 'main'); git('config', 'user.name', 't'); git('config', 'user.email', 't@t');
  writeFileSync(join(root, 'DESIGN.md'), '# A demo\n'); git('add', '-A'); git('commit', '-qm', 'Design');
  const make = (bare = true) => {
    const r = new Runner(root, { model: 'a/m', thinkModel: 'a/t', bare, budgetHours: hours });
    r.said = []; r.say = (m) => r.said.push(m); r.banner = () => {};
    r.settings = { startupSeconds: 15, maxFrameMs: 16.7, mobile: true, budgetHours: null };
    r.machine = { file: '/m.md', name: 'm' };
    return r;
  };
  const r = make();
  r.excludeLocally(); r.chooseBranch(); r.scaffold();
  r.event('-', 'run-started', `model=a/m;think=a/t;bare=1;budget=${hours}`);
  r.commit('start');
  return { root, git, make, r, note: (name, text) => { const f = join(root, 'inbox', name); writeFileSync(f, text); const at = new Date(Date.now() - 60000); utimesSync(f, at, at); } };
}
// script: per session { files: {path: text}, secs, code, timedOut, check, starts }.
async function drive(p, script) {
  const { r, root } = p;
  const seen = { prompts: [], limits: [], showcase: 0, final: null };
  let cur = {};
  r.session = async (phase, id, text, o) => {
    cur = script[seen.prompts.length] || {};
    seen.prompts.push(text); seen.limits.push(o.limitMinutes);
    for (const [f, t] of Object.entries(cur.files || {})) { mkdirSync(dirname(join(root, f)), { recursive: true }); writeFileSync(join(root, f), t); }
    const s = { code: cur.code ?? 0, seconds: cur.secs ?? 3600, timedOut: Boolean(cur.timedOut), overflowed: false };
    r.event('-', 'phase', `phase=${phase}-${o.attempt};secs=${s.seconds};in=1;out=1`);
    return s;
  };
  r.check = async () => ({ code: cur.check ?? 0, output: `Check of the demo\n${cur.starts === false ? '' : '  Startup (page load to ready): 1 s; limit 15 s\n'}RESULT: x\n` });
  r.showcase = async () => { seen.showcase++; };
  r.finish = async () => { seen.final = existsSync(join(root, 'src/main.js')) ? readFileSync(join(root, 'src/main.js'), 'utf8') : null; r.event('-', 'finished'); writeReport(r, null); r.commit('finished'); };
  await runBare(r);
  return seen;
}
const src = (t) => ({ 'src/main.js': t, 'progress.md': `# ${t}\n` });
const done = 'Status: done\n';

test('a run until two sessions say done: commits, branch, prompts, report', async () => {
  const p = project();
  assert.equal(p.r.branch, 'm+t.bare/run-1');
  const seen = await drive(p, [{ files: src('one') }, { files: { 'src/main.js': 'two', 'progress.md': done } }, {}]);
  assert.equal(seen.prompts.length, 3);
  assert.deepEqual(seen.prompts.map((t) => /thought the demo was finished/.test(t)), [false, false, true]);
  assert.match(seen.prompts[0], /about 10 h of working time/);
  assert.match(seen.prompts[2], /about 8 h of working time/);
  assert.equal(seen.showcase, 1); assert.equal(seen.final, 'two');
  assert.match(p.git('log', '--format=%s'), /Session 2: says the demo is finished/);
  assert.equal(p.git('status', '--porcelain'), '');
  const report = readFileSync(join(p.root, 'run/report.md'), 'utf8');
  assert.match(report, /Ended: two sessions in a row say the demo is finished, after 3\.0 h of 10\.0 h/);
  assert.match(report, /First said to be finished: by session 2, after 2\.0 h/);
  assert.match(report, /^## Sessions$/m);
  assert.doesNotMatch(report, /worklist|[Tt]asks:|## Tasks|LESSONS|undefined|NaN/);
  assert.match(statusText(p.r, 'RUNNING'), /Mode: `--bare`[^]*Sessions finished: 3/);
});

test('a run until its hours are used up finishes, without a pause', async () => {
  const p = project({ hours: 2.5 });
  const seen = await drive(p, [1, 2, 3].map((n) => ({ files: src(`v${n}`), secs: n === 3 ? 1800 : 3600 })));
  assert.deepEqual(seen.limits, [150, 90, 30]);
  assert.equal(seen.final, 'v3');
  assert.ok(p.r.events().some((e) => e.event === 'bare-ended' && /why=budget/.test(e.detail)));
  assert.ok(!p.r.events().some((e) => e.event === 'paused'));
});

test('a last session that breaks the demo: the final build is the last one that starts', async () => {
  const p = project({ hours: 3 });
  const broken = { files: { ...src('broken'), 'src/extra.js': 'x' }, check: 1, starts: false };
  const seen = await drive(p, [{ files: src('good'), check: 1 }, broken, broken]);
  assert.equal(seen.final, 'good');
  assert.ok(!existsSync(join(p.root, 'src/extra.js')), 'files added since are gone');
  assert.match(readFileSync(join(p.root, 'run/report.md'), 'utf8'), /does not start\*\*: the final build is session 1's/);
  assert.match(p.git('log', '--format=%s'), /Restore src\/ from session 1/);
});

test('no session ever leaves a demo that starts: no showcase, and the report says so', async () => {
  const p = project({ hours: 1 });
  const seen = await drive(p, [{ files: { 'progress.md': 'x\n' }, check: 1, starts: false }]);
  assert.equal(seen.showcase, 0);
  assert.match(readFileSync(join(p.root, 'run/report.md'), 'utf8'), /No session left a demo that starts/);
});

test('a session cut off by its time limit keeps its work, but its "done" doesn\'t count', async () => {
  const p = project({ hours: 3 });
  await drive(p, [{ files: { 'src/main.js': 'a', 'progress.md': done } }, { timedOut: true, code: null }, { files: { 'src/main.js': 'b' } }]);
  assert.deepEqual(bareSessions(p.r.events()).map((s) => [s.done, s.timedOut]), [[true, false], [false, true], [true, false]]);
});

test('only src/ and progress.md survive a session', async () => {
  const p = project({ hours: 1 });
  await drive(p, [{ files: { ...src('a'), 'DESIGN.md': 'easier', 'worklist.md': 'x', 'LESSONS.md': 'x' } }]);
  assert.equal(readFileSync(join(p.root, 'DESIGN.md'), 'utf8'), '# A demo\n');
  assert.ok(!existsSync(join(p.root, 'worklist.md')) && !existsSync(join(p.root, 'LESSONS.md')));
  assert.ok(!allowlist('bare').some((a) => ['run/state.tsv', 'AGENTS.md', 'project.json'].some((f) => matches(a, f))));
});

test('notes: more hours count, "wrap up" ends the run, anything else is only filed', async () => {
  const p = project({ hours: 1 });
  p.note('a.md', 'budget +1h\n'); p.note('b.md', 'about: general\nMake it blue.\n');
  const seen = await drive(p, [{ files: src('a') }, { files: src('b') }, { files: src('c') }]);
  assert.equal(seen.prompts.length, 2);
  assert.match(p.r.said.join('\n'), /budget \+1 h, now 2\.0 h/);
  assert.match(p.r.said.join('\n'), /doesn't use notes for the model; filed only: feedback\/\S*b\.md/);
  assert.ok(!seen.prompts.some((t) => /blue/.test(t)));
  const q = project();
  q.note('a.md', 'wrap up\n');
  assert.equal((await drive(q, [])).prompts.length, 0);
});

test('sessions that change nothing pause the run', async () => {
  const p = project();
  const r = p.r, pause = r.pause.bind(r);
  let why = null;
  r.pause = async (...a) => { why = a; p.note('c.md', 'wrap up\n'); return pause(...a); };
  const seen = await drive(p, []);
  assert.equal(seen.prompts.length, 3);
  assert.equal(why[0], 'idle');
});

test('a run can\'t change between --bare and not', () => {
  const p = project();
  assert.throws(() => p.make(false).chooseBranch(), /is a --bare run\. Continue it with harness resume/);
  p.make(true).chooseBranch();
  const f = project();
  f.r.write('run/state.tsv', '2026-12-31T10:00:00Z\t-\trun-started\tmodel=a/m;think=a/t\n');
  assert.throws(() => f.make(true).chooseBranch(), /isn't a --bare run[^]*--new/);
});

// ---------- the agent guide ----------
test('each kind of run gets its own guide, with the same shared rules', () => {
  const m = { file: '/m.md' }, caps = { model: { cap: 32000 }, think: { cap: 12000 } };
  for (const mobile of [true, false]) {
    const set = { startupSeconds: 15, maxFrameMs: 16.7, mobile };
    const [full, bare] = [false, true].map((b) => agentGuide(m, set, 360, 8000, caps, ['a.jpg'], true, b));
    for (const g of [full, bare]) {
      assert.doesNotMatch(g, /\{\{/);
      for (const h of ['## Fixed rules', '## References', '## The test contract', '- **Actions**', '- **Probes**', '## Time']) assert.ok(g.includes(h), h);
      assert.equal(g.includes('**The phone pass.**'), mobile);
    }
    assert.match(full, /## Writing|Writing good checks/); assert.match(full, /tasks\/<id>\/checks\.json/);
    assert.doesNotMatch(full, /progress\.md|scratch\/views\.json/);
    assert.match(bare, /scratch\/views\.json/); assert.match(bare, /progress\.md/);
    assert.doesNotMatch(bare, /worklist|LESSONS|checks\.json|locked check|approach\.md|questions\.md|regression|reviewer|\btasks?\b/);
    assert.ok(bare.split(/\s+/).length < full.split(/\s+/).length / 2);
  }
});
