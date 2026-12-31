// check-speed.test.mjs - how a check groups views that share a setup, and
// how many it runs at a time.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { groupViews, parallelViews, SETTINGS } from '../lib/checks/run.mjs';
import { parseProfile } from '../lib/machine.mjs';
import { slowKeptViews, SLOW_KEPT_SECONDS } from '../lib/checks/command.mjs';

test('views with the same query, actions and frame timing share a page', () => {
  const v = (name, extra = {}) => ({ name, probes: [{ label: 'x', js: '1', equals: 1 }], ...extra });
  const views = [
    v('a'),
    v('b', { query: 'cam=top' }),
    v('c', { query: '?cam=top' }),                      // a leading "?" is the same query
    v('d', { actions: [{ step: 1 }] }),
    v('e'),
    v('f', { frameTime: true }),                        // frame timing: a different viewport
    v('g', { query: 'cam=top', actions: [{ step: 1 }] }),
    v('h', { actions: [{ step: 1 }] }),
  ];
  assert.deepEqual(groupViews(views).map((g) => g.map((x) => x.name)), [['a', 'e'], ['b', 'c'], ['d', 'h'], ['f'], ['g']]);
  assert.equal(groupViews(views)[0][1], views[4], 'the views themselves, not copies');
});

test('views run at a time: environment, then machine profile, then the default', () => {
  const saved = process.env.HARNESS_CHECK_PARALLEL;
  try {
    delete process.env.HARNESS_CHECK_PARALLEL;
    const prof = (extra) => parseProfile(`---\nhostnames: x\nchromium_flags: --a\n${extra}---\n# p\n`, 'p');
    assert.equal(parallelViews(prof('')), SETTINGS.parallel);
    assert.equal(parallelViews(prof('check_parallel: 1\n')), 1);
    assert.equal(parallelViews(prof('check_parallel: 20\n')), 8, 'at most 8');
    assert.equal(parallelViews(prof('check_parallel: lots\n')), SETTINGS.parallel, 'nonsense falls back to the default');
    process.env.HARNESS_CHECK_PARALLEL = '2';
    assert.equal(parallelViews(prof('check_parallel: 1\n')), 2);
  } finally {
    if (saved === undefined) delete process.env.HARNESS_CHECK_PARALLEL; else process.env.HARNESS_CHECK_PARALLEL = saved;
  }
});

test('a draft check points out the task\'s own kept views that are slow', () => {
  const views = [
    { name: 'quick', keep: true, actions: [{ step: 2 }] },
    { name: 'long', keep: true, actions: [{ js: '1' }, { step: 120 }, { step: 60 }] },
    { name: 'longest', keep: true, actions: [{ step: 120 }] },
    { name: 'long-unkept', actions: [{ step: 120 }] },
    { name: 't001-earlier', keep: true, regression: true, actions: [{ step: 120 }] }, // not this task's to change
    { name: 't002-gone', keep: true, retired: true, actions: [{ step: 120 }] },
    { name: 'never-ran', keep: true },
  ];
  const slow = { secs: { load: 1, actions: SLOW_KEPT_SECONDS + 10, total: 30 } };
  const results = { quick: { secs: { load: 20, actions: 0.4, total: 21 } }, long: slow, longest: { secs: { actions: 99 } }, 'long-unkept': slow, 't001-earlier': slow, 't002-gone': slow, 'never-ran': {} };
  assert.deepEqual(slowKeptViews(views, results), [
    { name: 'longest', secs: 99, stepped: 120 },
    { name: 'long', secs: SLOW_KEPT_SECONDS + 10, stepped: 180 },
  ]);
  assert.deepEqual(slowKeptViews(views, {}), [], 'a check that stopped early has nothing to say');
});
