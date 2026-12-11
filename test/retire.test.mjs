// Retiring earlier checks (whole kept views or single measures) and the
// plan-time list of earlier measures that overlap a task's own checks.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { readEvents, retiredViews, retiredDetail, retiredName } from '../lib/state.mjs';
import { readRetire, activeRegressions, withoutRetired } from '../lib/checks/retire.mjs';
import { overlappingMeasures, viewpoint } from '../lib/checks/command.mjs';

const R = fs.mkdtempSync(join(tmpdir(), 'harness-retire-test-'));
process.on('exit', () => fs.rmSync(R, { recursive: true, force: true }));
fs.mkdirSync(`${R}/run`, { recursive: true });
const write = (f, s) => { fs.mkdirSync(`${R}/${f.split('/').slice(0, -1).join('/')}`, { recursive: true }); fs.writeFileSync(`${R}/${f}`, s); };

// t001 keeps a default view with three measures; t002 keeps one more.
const night = {
  name: 'night', query: 'cam=default', actions: [{ js: 'window.__t0 = window.__demo.time()' }, { wait: 100 }], keep: true,
  probes: [{ label: 'fog on', js: 'true', truthy: true }],
  regions: [
    { label: 'stub shadow side; stays dim', x0: 0.47, y0: 0.5, x1: 0.5, y1: 0.58, meanMax: [100, 95, 90] },
    { label: 'wide water band', x0: 0.1, y0: 0.48, x1: 0.9, y1: 0.58, meanMax: [100, 120, 150] },
  ],
};
write('tasks/t001/checks.json', JSON.stringify({ views: [night, { name: 'moon', query: 'cam=moon', keep: true, probes: [{ label: 'moon', js: '1', min: 0 }] }] }));
write('tasks/t002/checks.json', JSON.stringify({ views: [{ name: 'fly', query: 'cam=default', keep: true, actions: [{ down: 'KeyW' }, { step: 2 }, { up: 'KeyW' }], probes: [{ label: 'moved', js: '1', min: 0 }] }] }));
const state = (extra = []) => {
  fs.writeFileSync(`${R}/run/state.tsv`, ['# header', 't\tt001\tlocked\th1', 't\tt001\taccepted\tattempt=1', 't\tt002\tlocked\th2', 't\tt002\taccepted\tattempt=1', 't\tt003\tlocked\th3', ...extra].join('\n') + '\n');
  return readEvents(`${R}/run/state.tsv`);
};

// Event round trip, with a label that has the separator in it.
{
  const r = { view: 't001-night', measure: 'stub shadow side; stays dim' };
  const ev = state([`t\tt003\tretired\t${retiredDetail(r)}`, `t\tt003\tretired\t${retiredDetail({ view: 't001-moon' })}`]);
  assert.deepEqual(retiredViews(ev), [{ by: 't003', ...r }, { by: 't003', view: 't001-moon', measure: null }]);
  assert.equal(retiredName(r), 't001-night "stub shadow side; stays dim"');
}

// What is in force: retirements count once the retiring task is accepted.
{
  let ev = state([`t\tt003\tretired\t${retiredDetail({ view: 't001-night', measure: 'wide water band' })}`]);
  assert.deepEqual([...activeRegressions(R, ev).get('t001-night')], ['fog on', 'stub shadow side; stays dim', 'wide water band']);
  assert.deepEqual([...activeRegressions(R, ev, 't003').get('t001-night')], ['fog on', 'stub shadow side; stays dim']);
  ev = state([`t\tt003\tretired\t${retiredDetail({ view: 't001-night', measure: 'wide water band' })}`, 't\tt003\taccepted\tattempt=1']);
  assert.deepEqual([...activeRegressions(R, ev).get('t001-night')], ['fog on', 'stub shadow side; stays dim']);
}

// withoutRetired drops measures by label, and the view once nothing is left.
{
  const v = withoutRetired(night, new Set(['wide water band']));
  assert.deepEqual(v.regions.map((r) => r.label), ['stub shadow side; stays dim']);
  assert.equal(v.probes.length, 1);
  assert.equal(withoutRetired(night, new Set(['fog on', 'wide water band', 'stub shadow side; stays dim'])), null);
  assert.equal(withoutRetired(night, new Set()), night);
}

// retire.json validation.
{
  const ev = state();
  const check = (doc) => { write('tasks/t003/retire.json', JSON.stringify(doc)); return readRetire(R, 't003', ev); };
  const why = 't003 replaces the stub this measures';
  let r = check([{ view: 't001-night', measure: 'stub shadow side; stays dim', reason: why }, { view: 't001-moon', reason: why }]);
  assert.deepEqual(r.errors, []);
  assert.deepEqual(r.items, [{ view: 't001-night', measure: 'stub shadow side; stays dim', reason: why }, { view: 't001-moon', measure: null, reason: why }]);
  r = check([{ view: 't001-night', measure: 'no such label', reason: why }]);
  assert.match(r.errors[0], /"no such label" is not a measure in force in t001-night; its measures are: "fog on"/);
  r = check([{ view: 't001-night', reason: why }, { view: 't001-night', measure: 'fog on', reason: why }]);
  assert.match(r.errors[0], /retired whole, so don't also retire its measure "fog on"/);
  r = check([{ view: 't001-night', measure: 'fog on', reason: why }, { view: 't001-night', measure: 'fog on', reason: why }]);
  assert.match(r.errors[0], /listed twice/);
  r = check([{ view: 't001-night', measure: 'fog on', reason: 'short' }]);
  assert.match(r.errors[0], /"reason" must say .* the measure invalid/);
  r = check([{ view: 't001-night', measure: 3, reason: why }]);
  assert.equal(r.errors.length, 1);
  // At most 3 whole views, 6 entries in all.
  const ev4 = state(); write('tasks/t002/checks.json', JSON.stringify({ views: ['a', 'b', 'c'].map((n) => ({ name: n, keep: true, probes: [{ label: 'p', js: '1', min: 0 }] })) }));
  write('tasks/t003/retire.json', JSON.stringify(['t001-night', 't001-moon', 't002-a', 't002-b'].map((view) => ({ view, reason: why }))));
  assert.match(readRetire(R, 't003', ev4).errors[0], /at most 3 whole views/);
  write('tasks/t003/retire.json', JSON.stringify([...['fog on', 'wide water band', 'stub shadow side; stays dim'].map((measure) => ({ view: 't001-night', measure, reason: why })), ...['t001-moon', 't002-a', 't002-b', 't002-c'].map((view) => ({ view, reason: why }))]));
  assert.match(readRetire(R, 't003', ev4).errors[0], /at most 6 entries/);
}

// Viewpoints: waits, time with no key held and recording scripts don't count.
{
  assert.equal(viewpoint(night), viewpoint({ query: 'cam=default' }));
  assert.equal(viewpoint({ query: 'cam=default', actions: [{ step: 2 }] }), viewpoint({ query: '?cam=default' }));
  assert.notEqual(viewpoint({ query: 'cam=default', actions: [{ down: 'KeyW' }, { step: 2 }, { up: 'KeyW' }] }), viewpoint({ query: 'cam=default' }));
  assert.notEqual(viewpoint({ query: 'cam=default', actions: [{ js: 'window.__demo.setCamera(1, 2, 3)' }] }), viewpoint({ query: 'cam=default' }));
  assert.notEqual(viewpoint({ query: 'cam=moon' }), viewpoint({ query: 'cam=default' }));
}

// Overlaps: only earlier pixel and region measures from the same viewpoint,
// and only when this task's checks cover a good share of them.
{
  const views = [
    { ...night, name: 't001-night', regression: true },
    { name: 't002-moon', query: 'cam=moon', regression: true, regions: [{ label: 'moon bright', x0: 0.45, y0: 0.45, x1: 0.55, y1: 0.55, meanMin: [50, 50, 50] }] },
    { name: 'tower', query: 'cam=default', regions: [{ label: 'tower is red', x0: 0.455, y0: 0.44, x1: 0.545, y1: 0.55, minDiff: [[0, 2, 40]] }] },
  ];
  const o = overlappingMeasures(views);
  assert.deepEqual(o.map((x) => [x.view, x.label, x.own, x.ownLabel]), [['t001-night', 'stub shadow side; stays dim', 'tower', 'tower is red']]);
  assert.ok(o[0].share > 0.6 && o[0].share < 0.7);
  // A pixel inside the tower's region counts in full.
  views[0].pixels = [{ label: 'stub centre', x: 0.5, y: 0.5, rgb: [200, 200, 200], tolerance: 40 }];
  assert.deepEqual(overlappingMeasures(views).map((x) => x.label), ['stub centre', 'stub shadow side; stays dim']);
}

console.log('retire tests passed');
