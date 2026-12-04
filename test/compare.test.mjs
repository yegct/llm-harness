// Comparison measures (brighterThan, darkerThan, differsFrom): validation,
// and the comparison area counting in the plan-time overlap list.
import assert from 'node:assert/strict';
import { validateChecks } from '../lib/checks/validate.mjs';
import { overlappingMeasures } from '../lib/checks/command.mjs';

const region = (extra) => validateChecks({ views: [{ name: 'a', regions: [{ label: 'lamp', x0: 0.4, y0: 0.4, x1: 0.5, y1: 0.5, ...extra }] }] });
const area = { x0: 0.1, y0: 0.1, x1: 0.3, y1: 0.3 };

for (const k of ['brighterThan', 'darkerThan', 'differsFrom']) assert.deepEqual(region({ [k]: { ...area, by: 20 } }), []);
// A comparison alone is a measure.
assert.deepEqual(region({ brighterThan: { ...area, by: 0 } }), []);
assert.match(region({ brighterThan: { ...area } })[0], /"by" must be a number from 0 to 255/);
assert.match(region({ darkerThan: { ...area, by: 10, extra: 1 } })[0], /unknown field "extra"/);
assert.match(region({ differsFrom: { x0: 0.3, y0: 0.1, x1: 0.2, y1: 0.3, by: 10 } })[0], /x1 > x0/);
assert.match(region({ differsFrom: { x0: 0.1, y0: 0.1, x1: 1.3, y1: 0.3, by: 10 } })[0], /fractions from 0 to 1/);
assert.match(region({ brighterThan: [0.1, 0.1, 0.3, 0.3] })[0], /must be an object like/);
assert.match(region({ brighterThan: { ...area, by: 256 } })[0], /"by"/);

// An earlier measure whose comparison area this task's checks cover is listed.
const views = [
  { name: 't001-lit', query: 'cam=a', regression: true, regions: [{ label: 'lit side brighter than the far wall', x0: 0.6, y0: 0.6, x1: 0.7, y1: 0.7, brighterThan: { x0: 0.1, y0: 0.1, x1: 0.2, y1: 0.2, by: 20 } }] },
  { name: 'mural', query: 'cam=a', regions: [{ label: 'mural on the far wall', x0: 0.05, y0: 0.05, x1: 0.25, y1: 0.25, minTexture: 0.2 }] },
];
assert.deepEqual(overlappingMeasures(views).map((x) => [x.view, x.label, x.share]), [['t001-lit', 'lit side brighter than the far wall', 1]]);

console.log('compare tests passed');
