// Retiring earlier checks (whole kept views or single measures) and the
// plan-time list of earlier measures that overlap a task's own checks.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { readEvents, retiredViews, retiredDetail, retiredName, rejectedRetirements } from '../lib/state.mjs';
import { readRetire, activeRegressions, withoutRetired, onlyRetired, quoteIn } from '../lib/checks/retire.mjs';
import { retirementOutcomes, parseRetirementRulings, retirementSteps, misquoted } from '../lib/runner/main.mjs';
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

// A rejected retirement ("unretired") no longer counts, and is remembered.
{
  const r = { view: 't001-night', measure: 'wide water band' };
  const ev = state([`t\tt003\tretired\t${retiredDetail(r)}`, `t\tt003\tretired\t${retiredDetail({ view: 't001-moon' })}`, `t\tt003\tunretired\t${retiredDetail(r)}`]);
  assert.deepEqual(retiredViews(ev), [{ by: 't003', view: 't001-moon', measure: null }]);
  assert.deepEqual([...rejectedRetirements(ev, 't003')], ['t001-night\u0000wide water band']);
  assert.deepEqual([...activeRegressions(R, ev, 't003').get('t001-night')], ['fog on', 'stub shadow side; stays dim', 'wide water band']);
}

// withoutRetired drops measures by label, and the view once nothing is left;
// onlyRetired keeps just them (all of it for a whole view), without frame timing.
{
  const v = withoutRetired(night, new Set(['wide water band']));
  assert.deepEqual(v.regions.map((r) => r.label), ['stub shadow side; stays dim']);
  assert.equal(v.probes.length, 1);
  assert.equal(withoutRetired(night, new Set(['fog on', 'wide water band', 'stub shadow side; stays dim'])), null);
  assert.equal(withoutRetired(night, new Set()), night);
  const only = onlyRetired({ ...night, frameTime: true }, new Set(['wide water band']));
  assert.deepEqual([only.probes.length, only.regions.map((r) => r.label), only.frameTime], [0, ['wide water band'], undefined]);
  assert.equal(onlyRetired(night, null).regions.length, 2);
  assert.equal(onlyRetired(night, new Set(['no such'])), null);
}

// retire.json validation.
{
  const ev = state();
  const taskText = '## t003: Lighthouse\n\nReplace the *stub* with the lighthouse,\nwhose bands light the water.\n';
  const check = (doc, o = {}) => { write('tasks/t003/retire.json', JSON.stringify(doc)); return readRetire(R, 't003', ev, { taskText, ...o }); };
  const why = 't003 replaces the stub this measures';
  const quote = 'replace the stub with the lighthouse';
  let r = check([{ view: 't001-night', measure: 'stub shadow side; stays dim', quote, reason: why }, { view: 't001-moon', quote: 'whose bands light', reason: why }]);
  assert.deepEqual(r.errors, []);
  assert.deepEqual(r.items, [{ view: 't001-night', measure: 'stub shadow side; stays dim', quote, reason: why }, { view: 't001-moon', measure: null, quote: 'whose bands light', reason: why }]);
  r = check([{ view: 't001-night', measure: 'no such label', quote, reason: why }]);
  assert.match(r.errors[0], /"no such label" is not a measure in force in t001-night; its measures are: "fog on"/);
  r = check([{ view: 't001-night', quote, reason: why }, { view: 't001-night', measure: 'fog on', quote, reason: why }]);
  assert.match(r.errors[0], /retired whole, so don't also retire its measure "fog on"/);
  r = check([{ view: 't001-night', measure: 'fog on', quote, reason: why }, { view: 't001-night', measure: 'fog on', quote, reason: why }]);
  assert.match(r.errors[0], /listed twice/);
  r = check([{ view: 't001-night', measure: 'fog on', quote, reason: 'short' }]);
  assert.match(r.errors[0], /"reason" must say .* the measure invalid/);
  r = check([{ view: 't001-night', measure: 'fog on', quote, reason: 'x'.repeat(401) }]);
  assert.match(r.errors[0], /10-400 characters; it has 401\)/);
  r = check([{ view: 't001-night', measure: 3, quote, reason: why }]);
  assert.equal(r.errors.length, 1);
  // The quote: required, at least three words, and in the task's text.
  r = check([{ view: 't001-night', measure: 'fog on', reason: why }]);
  assert.match(r.errors[0], /"quote" must copy, word for word/);
  r = check([{ view: 't001-night', measure: 'fog on', quote: 'the stub', reason: why }]);
  assert.match(r.errors[0], /at least 3/);
  r = check([{ view: 't001-night', measure: 'fog on', quote: 'the fog is turned off', reason: why }]);
  assert.match(r.errors[0], /is not in the task's text/);
  assert.ok(quoteIn('Lighthouse, whose  bands', 'the *lighthouse*,\nwhose bands'));
  // Entries already in force need no quote; rejected ones can't come back.
  r = check([{ view: 't001-night', measure: 'fog on', reason: why }], { known: new Set(['t001-night\u0000fog on']) });
  assert.deepEqual(r.errors, []);
  r = check([{ view: 't001-moon', quote, reason: why }], { rejected: new Set(['t001-moon']) });
  assert.match(r.errors[0], /the reviewer rejected retiring "t001-moon"/);
  // No fixed limit on how many.
  const many = { views: ['a', 'b'].map((n) => ({ name: n, keep: true, probes: [{ label: 'p', js: '1', min: 0 }] })) };
  write('tasks/t002/checks.json', JSON.stringify(many)); write('tasks/t000/checks.json', JSON.stringify(many));
  const ev5 = state(['t\tt000\tlocked\th0', 't\tt000\taccepted\tattempt=1']);
  write('tasks/t003/retire.json', JSON.stringify([...['fog on', 'wide water band', 'stub shadow side; stays dim'].map((measure) => ({ view: 't001-night', measure, quote, reason: why })), ...['t001-moon', 't002-a', 't002-b', 't000-a', 't000-b'].map((view) => ({ view, quote, reason: why }))]));
  r = readRetire(R, 't003', ev5, { taskText });
  assert.deepEqual([r.errors, r.items.length], [[], 8]);
}

// What the reviewer gets for each retirement, and its rulings.
{
  const result = {
    views: { 't001-night~retired': { ready: true, screenshot: 'shots/t001-night~retired.png', annotated: 'shots/t001-night~retired-annotated.png' }, 't001-moon': { ready: true, stuck: 'action 1 (step 60): timed out' } },
    retiredFailures: ['[t001-night~retired] region "wide water band" (1, 2)-(3, 4): too bright', '[t001-night~retired] 1 console error(s); first: x'],
  };
  const o = retirementOutcomes([{ view: 't001-night', measure: 'wide water band' }, { view: 't001-night', measure: 'fog on' }, { view: 't001-moon', measure: null }, { view: 't002-a', measure: null }],
    [{ view: 't001-night', measure: 'wide water band', quote: 'q q q', reason: 'r' }], result);
  assert.deepEqual(o.map((x) => [x.n, x.status, x.shot, x.quote]), [[1, 'fails', 't001-night~retired-annotated.png', 'q q q'], [2, 'passes', 't001-night~retired-annotated.png', null], [3, 'not measured', null, null], [4, 'not measured', null, null]]);
  assert.deepEqual(o[0].lines, ['region "wide water band" (1, 2)-(3, 4): too bright']);
  assert.match(o[2].lines[0], /got stuck/);
  assert.deepEqual(parseRetirementRulings('Verdict: accept\n\nRetirement 1: keep\n- **Retirement 2**: reject: still holds\nretirement 3: KEEP\nRetirement 3: reject\n', 4), { reject: [2, 3], keep: [1], missing: [4], quotes: new Map() });
  // A wrong quote alone: kept, with the reviewer's words, which must be the task's.
  const ruled = parseRetirementRulings('Retirement 1: keep, quoting "the lighthouse, whose bands"\n- **Retirement 2**: keep, quoting “turns the fog off”\nRetirement 3: keep: quoting is fine\nRetirement 4: keep, quoting "the lighthouse, whose bands"\nRetirement 4: reject: broken\nRetirement 9: keep, quoting "the lighthouse, whose bands"\n', 5);
  assert.deepEqual(ruled, { reject: [4], keep: [1, 2, 3], missing: [5], quotes: new Map([[1, 'the lighthouse, whose bands'], [2, 'turns the fog off']]) });
  assert.deepEqual(misquoted(ruled, 'Build the *lighthouse*,\nwhose bands glow.'), [2]);
  assert.deepEqual(misquoted({ quotes: new Map([[1, 'the lighthouse']]) }, 'the lighthouse'), [1]);
  assert.match(retirementSteps(o), /Retirement 2: keep, quoting/);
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
