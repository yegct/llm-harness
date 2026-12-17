// check-speed.test.mjs - how a check groups views that share a setup, and
// how many it runs at a time.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { groupViews, parallelViews, SETTINGS } from '../lib/checks/run.mjs';
import { parseProfile } from '../lib/machine.mjs';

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
