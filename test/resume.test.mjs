// resume.test.mjs - "harness resume": the options a run was last started
// with, read back from its events, and when it refuses.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { runOptions, resumePlan } from '../lib/runner/main.mjs';

const ev = (event, detail = '') => ({ time: '2026-12-09T10:00:00Z', task: '-', event, detail });
const started = ev('run-started', 'model=aillm/coder;think=aillm/coder-brief;machine=vibe;harness=abc;machineOption=vibe;budget=20');
const branch = 'coder+coder-brief/run-2';

test('the options come from the start, or from the latest restart', () => {
  assert.deepEqual(runOptions([started]), { model: 'aillm/coder', thinkModel: 'aillm/coder-brief', machine: 'vibe', budgetHours: 20 });
  const restarted = [started, ev('resumed', 'model=aillm/other;think=aillm/other;harness=abc;budget=30')];
  assert.deepEqual(runOptions(restarted), { model: 'aillm/other', thinkModel: 'aillm/other', machine: null, budgetHours: 30 });
});

test('a pause ending is not a restart', () => {
  const o = runOptions([started, ev('resumed', 'after=note;by=continue;during=implement-1')]);
  assert.equal(o.model, 'aillm/coder');
  assert.equal(o.budgetHours, 20);
});

test('a run started before the options were recorded gives only its models', () => {
  assert.deepEqual(runOptions([ev('run-started', 'model=aillm/coder;think=aillm/coder;machine=vibe;harness=abc')]),
    { model: 'aillm/coder', thinkModel: 'aillm/coder', machine: null, budgetHours: null });
});

test('resume runs the recorded options, then the ones given', () => {
  assert.deepEqual(resumePlan([started], branch, ['--skip-preflight', '--model', 'aillm/x']).args,
    ['--model', 'aillm/coder', '--think-model', 'aillm/coder-brief', '--machine', 'vibe', '--skip-preflight', '--model', 'aillm/x']);
});

test('resume refuses what it cannot continue', () => {
  assert.match(resumePlan([], 'main', []).error, /main isn't a run branch/);
  assert.match(resumePlan([], branch, []).error, /isn't a run branch with a run on it/);
  assert.match(resumePlan([started], branch, ['--new']).error, /doesn't take --new/);
  assert.match(resumePlan([started], branch, ['--branch', 'x']).error, /doesn't take --branch/);
  const finished = [started, ev('finished')];
  assert.match(resumePlan(finished, branch, []).error, /is finished.*resume --reopen/);
  assert.ok(resumePlan(finished, branch, ['--reopen']).args.includes('--reopen'));
  assert.ok(resumePlan([...finished, ev('reopened')], branch, []).args);
});
