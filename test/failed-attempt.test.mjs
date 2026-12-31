// failed-attempt.test.mjs - what a failed attempt leaves for the next one (its
// failures, a patch git accepts), and disputes after a task's one correction.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, existsSync, rmSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { tmpdir } from 'node:os';
import { execFileSync } from 'node:child_process';
import { Runner, checkSummary, checkBrief, earlierFailures } from '../lib/runner/main.mjs';
import { Git } from '../lib/runner/git.mjs';
import { prepareLock } from '../lib/checks/lock.mjs';

const view = (n, tag = ' (regression)') => `  View "${n}"${tag}: scratch/checks/t009/verify-1/shots/${n}.png  mean rgb(100,90,80), std. dev. 30\n    with the checks drawn on it: scratch/checks/t009/verify-1/shots/${n}-annotated.png`;
const report = (views, fails) => ['building...', 'Check of t009', '  GPU: x', '  Startup (page load to ready): 1 s; limit 15 s', ...views, '  NOTE: a note', ...fails.map((f) => `  FAIL: ${f}`), '  Check time: 300 s', '  Details: result.json', 'RESULT: FAIL', ''].join('\n');
const many = Array.from({ length: 70 }, (_, i) => view(`t001-view-${i}`));

test('a long check report keeps every failure and the views that failed', () => {
  const out = checkSummary(report([...many, view('own', '')], ['[own] probe "a": got 0', '[t001-view-7] probe "b": got 1']));
  assert.ok(out.length <= 12000);
  assert.match(out, /^Check of t009\n {2}GPU: x/);
  assert.match(out, /\(69 regression views without a failure left out here/);
  assert.match(out, /View "t001-view-7"[^\n]*\n {4}with the checks[\s\S]*View "own"[^\n]*\n {4}with the checks[\s\S]*NOTE: a note\n {2}FAIL: \[own\][^\n]*\n {2}FAIL: \[t001-view-7\][\s\S]*RESULT: FAIL$/);
  const short = report(many.slice(0, 3), ['[own] x']);
  assert.equal(checkSummary(short), short.trim().replace(/^building\.\.\.\n/, ''), 'a short one is left alone');
});

test('even a very long one is cut in the middle, not at its failures', () => {
  const own = Array.from({ length: 90 }, (_, i) => view(`own-${i}`, ''));
  const out = checkSummary(report(own, Array.from({ length: 30 }, (_, i) => `[own-${i}] ${'long '.repeat(20)}end-${i}`)));
  assert.ok(out.length <= 12000);
  assert.match(out, /^Check of t009[\s\S]*\(cut\)[\s\S]*end-0\n[\s\S]*end-29\n[\s\S]*RESULT: FAIL$/);
  const huge = checkSummary(report(own, Array.from({ length: 30 }, (_, i) => `[own-${i}] ${'long '.repeat(200)}`)));
  assert.ok(huge.length <= 12000); assert.match(huge, /FAIL: \[own-0\][\s\S]*RESULT: FAIL$/);
});

test('the next attempt is told the failures, not the first views', () => {
  const file = `# t009 attempt 1: check failed\n\n\`\`\`\n${checkSummary(report([...many, view('own', '')], ['[own] probe "a": got 0']))}\n\`\`\`\n`;
  const brief = checkBrief(file);
  assert.match(brief, /^Check of t009[\s\S]*FAIL: \[own\] probe "a": got 0\n[\s\S]*RESULT: FAIL$/);
  assert.doesNotMatch(brief, /View "|with the checks|left out|```/);
  assert.match(checkBrief('BUILD FAILED\nline 1\nline 2'), /^BUILD FAILED\nline 1\nline 2$/);
});

// A project with t001 accepted (one kept view) and t009's checks locked.
const own = (min) => JSON.stringify({ views: [{ name: 'own', query: 'cam=default', probes: [{ label: 'a', js: '1', min }] }] });
function project() {
  const root = mkdtempSync(join(tmpdir(), 'failed-'));
  process.on('exit', () => rmSync(root, { recursive: true, force: true }));
  const w = (f, s) => { mkdirSync(dirname(join(root, f)), { recursive: true }); writeFileSync(join(root, f), s); };
  const git = (...a) => execFileSync('git', ['-C', root, ...a], { encoding: 'utf8' });
  git('init', '-q', '-b', 'm/run-1'); git('config', 'user.name', 't'); git('config', 'user.email', 't@t');
  w('.gitignore', 'inbox/\nlogs/\nscratch/\n');
  w('src/main.js', 'one\ntwo\nthree\n\n');
  w('worklist.md', '# Worklist\n\n## t009: The walk\n\nEstimate: 1 h\nDepends on: t001\n\nAnts walk in wide arcs, which moves every ant the earlier views look at.\n');
  w('tasks/t001/checks.json', JSON.stringify({ views: [{ name: 'crowd', query: 'cam=default', keep: true, probes: [{ label: 'ants at the spot', js: '1', min: 2 }] }] }));
  w('tasks/t009/checks.json', own(5));
  w('run/state.tsv', '');
  const r = new Runner(root, { model: 'x/y', thinkModel: 'x/y' });
  const said = [], asked = [];
  Object.assign(r, { branch: 'm/run-1', settings: {}, say: (m) => said.push(m), push: () => {}, guardAfter: () => {} });
  r.event('t001', 'locked', prepareLock(join(root, 'tasks/t001/checks.json')).hash); r.event('t001', 'accepted', 'attempt=1');
  r.event('t009', 'locked', prepareLock(join(root, 'tasks/t009/checks.json')).hash);
  r.commit('init');
  // One dispute: what fails, and what the judge writes.
  const dispute = async (n, failures, judge) => {
    const good = r.git.head();
    w('src/main.js', `attempt ${n}\n`); w('tasks/t009/check-dispute.md', 'It is wrong.\n');
    r.check = async (args) => {
      w(`${args[args.indexOf('--out') + 1]}/result.json`, JSON.stringify({ views: { own: {}, 't001-crowd': { regression: true } }, failures }));
      return { code: 1, output: report([], failures) };
    };
    r.session = async (phase, id, text) => { asked.push(text); w('tasks/t009/dispute.md', 'Decision: correct the check\n\nWhy.\n'); judge(); return { code: 0 }; };
    await r.handleDispute({ id: 't009', title: 'The walk', text: 'x' }, n, good);
    assert.equal(readFileSync(join(root, 'src/main.js'), 'utf8'), `attempt ${n}\n`, 'the implementation stays');
    return kvLast(r);
  };
  return { root, git, r, w, said, asked, dispute };
}
const kvLast = (r) => r.events().filter((e) => e.event === 'dispute').pop().detail;
const retire = [{ view: 't001-crowd', measure: 'ants at the spot', quote: 'which moves every ant the earlier views look at', reason: 'It counts ants at one instant.' }];

test('after the one correction, a dispute can still retire an earlier measure, and only that', async () => {
  const { root, r, w, said, asked, dispute } = project();
  assert.equal(r.checksCorrected('t009'), false);
  assert.equal(await dispute(1, ['[own] probe "a": got 4'], () => w('tasks/t009/checks-proposed.json', own(4))), 'n=1;decision=upheld');
  assert.equal(r.checksCorrected('t009'), true);
  assert.doesNotMatch(asked[0], /already corrected once, so they stand/);

  // Only its own check fails: not judged.
  assert.equal(await dispute(2, ['[own] probe "a": got 3'], () => assert.fail('no session')), 'n=2;decision=ignored');

  // An earlier measure fails: judged, and its retirement counts.
  assert.equal(await dispute(3, ['[t001-crowd] probe "ants at the spot": got 1'], () => w('tasks/t009/retire.json', JSON.stringify(retire))), 'n=3;decision=upheld', said.join('\n'));
  assert.match(asked.at(-1), /own checks were already corrected once, so they stand/);
  assert.ok(r.events().some((e) => e.task === 't009' && e.event === 'retired' && e.detail.startsWith('view=t001-crowd')));
  assert.equal(readFileSync(join(root, 'tasks/t009/checks.json'), 'utf8'), own(4), 'its own check stands');
});

test('a second correction of its own checks is refused, whatever the judge writes', async () => {
  const { root, w, asked, dispute } = project();
  await dispute(1, ['[own] x'], () => w('tasks/t009/checks-proposed.json', own(4)));
  assert.equal(await dispute(2, ['[t001-crowd] x'], () => { w('tasks/t009/checks-proposed.json', own(1)); w('tasks/t009/retire.json', JSON.stringify(retire)); }), 'n=2;decision=rejected');
  assert.equal(asked.length, 3, 'asked again once');
  assert.match(asked.at(-1), /checks-proposed\.json must stay the same/);
  assert.equal(readFileSync(join(root, 'tasks/t009/checks.json'), 'utf8'), own(4));
});

test('retiring an earlier measure does not use up the correction', async () => {
  const { r, w, dispute } = project();
  assert.equal(await dispute(1, ['[t001-crowd] x'], () => w('tasks/t009/retire.json', JSON.stringify(retire))), 'n=1;decision=upheld');
  assert.equal(r.checksCorrected('t009'), false);
  assert.equal(await dispute(2, ['[own] x'], () => w('tasks/t009/checks-proposed.json', own(4))), 'n=2;decision=upheld');
});

test('earlierFailures picks the failures of earlier tasks', () => {
  assert.deepEqual(earlierFailures({ views: { a: {}, b: { regression: true } }, failures: ['[a] x', '[b] y', '[default] z', 'no label'] }), ['[b] y']);
  assert.deepEqual(earlierFailures(null), []);
});

test('a saved patch applies as it is, also when it ends in a blank line', () => {
  const { root, git, r, w } = project();
  const base = r.git.head();
  w('src/main.js', 'one\n2\nthree\n\n'); w('src/new.js', 'x\n');
  const patch = new Git(root).diff(base, ['src']);
  assert.ok(patch.endsWith('\n'));
  w('scratch/a.patch', patch);
  git('checkout', '-q', base, '--', 'src'); rmSync(join(root, 'src/new.js'));
  git('apply', 'scratch/a.patch');
  assert.equal(readFileSync(join(root, 'src/main.js'), 'utf8'), 'one\n2\nthree\n\n');
  assert.ok(existsSync(join(root, 'src/new.js')));
});
