// stages.test.mjs - a project built in stages: a run that starts from an
// earlier stage's code on main, prepared as in INSTRUCTIONS.md ("Building in
// stages"), and the "reload" action that checks what a page saves.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, execSync } from 'node:child_process';
import { existsSync, mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Runner } from '../lib/runner/main.mjs';
import { agentGuide, prompt, timeVars } from '../lib/runner/templates.mjs';
import { validateChecks } from '../lib/checks/validate.mjs';

const T = mkdtempSync(join(tmpdir(), 'harness-stages-'));
process.on('exit', () => rmSync(T, { recursive: true, force: true }));
const WORKLIST = '# Worklist\n\n## t001: Protect the cube\nEstimate: 1 h\nDepends on: none\n\nThe cube gets a view of its own.\n';

function runner(root) {
  const r = new Runner(root, { model: 'x/m', thinkModel: 'x/m' });
  r.said = []; r.say = (m) => r.said.push(m);
  r.settings = { startupSeconds: 15, maxFrameMs: 16.7, mobile: false };
  r.machine = { file: '/m.md', name: 'm' };
  return r;
}
// What main() does up to the planning.
function start(r) {
  r.excludeLocally(); r.chooseBranch(); r.isolateRun(); r.scaffold();
  r.event('-', 'run-started', `model=x/m;think=x/m${r.buildsOn() ? ';builds-on=src' : ''}`);
  r.commit('Harness: start run'); r.push();
}

// A project whose first run is finished, with its remote.
function project(name) {
  const root = join(T, name), origin = join(T, `${name}.git`);
  mkdirSync(root);
  const sh = (c) => execSync(c, { cwd: root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
  const put = (f, t) => { mkdirSync(join(root, f, '..'), { recursive: true }); writeFileSync(join(root, f), t); };
  execFileSync('git', ['init', '-q', '--bare', origin]);
  sh('git init -q -b main && git config user.name t && git config user.email t@t');
  put('DESIGN.md', '# One\n'); put('reference/old.jpg', 'x');
  sh(`git add -A && git commit -qm Design && git remote add origin ${origin} && git push -q -u origin main`);
  const r = runner(root);
  start(r);
  assert.equal(r.branch, 'm/run-1');
  assert.equal(r.buildsOn(), false, 'an empty project');
  put('src/main.js', 'one'); put('approach.md', '# Stage one\n'); put('LESSONS.md', '- a lesson\n'); put('tasks/t001/checks.json', '{}');
  assert.equal(r.buildsOn(), false, 'a later start of the same run is not a new stage');
  r.event('-', 'finished'); r.commit('t001'); r.git.tag('m/run-1/final'); r.push(['refs/tags/m/run-1/final']);
  return { root, sh, put };
}

// The commands in INSTRUCTIONS.md, "Building in stages".
function nextStage({ sh, put }) {
  sh('git switch -q main');
  sh('git fetch -q origin m/run-1');
  sh('git rm -rq --ignore-unmatch src reference');
  sh('git checkout FETCH_HEAD -- src approach.md LESSONS.md');
  put('DESIGN.md', '# Two\nSee reference/new.jpg.\n'); put('reference/new.jpg', 'x');
  sh('git add -A && git commit -qm "Stage 2" && git tag stage-2 && git push -q origin main stage-2');
}

test('the next stage starts from the chosen run\'s code, unplanned and with its stage tag', () => {
  const p = project('carry');
  nextStage(p);
  const tracked = p.sh('git ls-files').trim().split('\n');
  assert.deepEqual(tracked, ['DESIGN.md', 'LESSONS.md', 'approach.md', 'reference/new.jpg', 'src/main.js'], 'nothing else of the run reaches main');
  const r = runner(p.root);
  start(r);
  assert.equal(r.branch, 'm/run-2');
  assert.equal(r.buildsOn(), true);
  assert.equal(runner(p.root).buildsOn(), true, 'remembered by a restart');
  assert.ok(!r.events().some((e) => e.event === 'planned' || e.event === 'finished'));
  assert.equal(readFileSync(join(p.root, 'src/main.js'), 'utf8'), 'one');
  assert.match(readFileSync(join(p.root, 'AGENTS.md'), 'utf8'), /This run started from finished work/);
  assert.equal(p.sh('git tag').trim(), 'stage-2', 'the stage tag stays; the earlier run\'s tag is hidden');
  assert.equal(p.sh('git branch --format="%(refname:short)"').trim(), 'm/run-2\nmain');
});

test('a tag that isn\'t part of this run\'s history is still hidden', () => {
  const p = project('hidden');
  p.sh('git tag nice m/run-1 && git push -q origin nice');
  nextStage(p);
  start(runner(p.root));
  assert.equal(p.sh('git tag').trim(), 'stage-2');
});

test('planning a later stage must write approach.md anew', async () => {
  const p = project('plan');
  nextStage(p);
  const r = runner(p.root);
  start(r);
  const prompts = [];
  r.session = async (phase, id, text) => {
    prompts.push(text);
    writeFileSync(join(p.root, 'worklist.md'), WORKLIST);
    if (prompts.length === 2) writeFileSync(join(p.root, 'approach.md'), '# Stage two\n');
  };
  await r.initialPlanning();
  assert.equal(prompts.length, 2);
  assert.match(prompts[0], /This project builds on finished work/);
  assert.match(prompts[1], /approach\.md is still the earlier stage's/);
  assert.ok(r.events().some((e) => e.event === 'planned'));
});

test('the planning prompt and the guide speak of earlier work only when there is some', () => {
  const plan = (existing) => prompt('initial-planning', { EXISTING: existing, FRESH: !existing, DISCUSSION: '', RETRY: '', MOBILE: true, ...timeVars(120) });
  assert.match(plan(false), /Plan from these alone[\s\S]*The first task should get\n {3}a minimal page running/);
  assert.doesNotMatch(plan(false), /earlier stage|finished work/);
  assert.match(plan(true), /Protect it\.[\s\S]*Saved data\.[\s\S]*The first task\n {3}protects what is there/);
  assert.doesNotMatch(plan(true), /minimal page|Plan from these alone/);
  const g = (existing) => agentGuide({ file: '/m.md' }, { startupSeconds: 15, maxFrameMs: 16.7, mobile: false }, 360, 4000, null, [], existing);
  assert.match(g(true), /This run started from finished work/);
  assert.doesNotMatch(g(false), /started from finished work|\{\{/);
  assert.match(g(false), /\{"reload": true\}/);
});

test('"reload" is an action of every view, and can only be true', () => {
  const errs = (a, more = {}) => validateChecks({ views: [{ name: 'v', actions: [a], probes: [{ label: 'l', js: '1', min: 1 }], ...more }] });
  assert.deepEqual(errs({ reload: true }), []);
  assert.deepEqual(errs({ reload: true }, { device: 'phone-portrait' }), []);
  assert.match(errs({ reload: 'x=1' })[0], /"reload" must be true/);
});
