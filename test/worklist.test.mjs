// worklist.test.mjs - parsing and validating worklist.md (the runner rolls
// back any edit that fails these), diffs between versions, and new IDs.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseWorklist, validateWorklist, diffWorklists, nextFreeId } from '../lib/worklist.mjs';

const good = `# Worklist

## t002: Sky gradient

Estimate: 1.5 h
Depends on: t001

Draw a gradient sky.

More detail here.

## t003: Ground

Estimate: 3h
Depends on: t002

Ground plane.
`;
const ctx = { accepted: new Set(['t001']), skipped: new Set(['t009']), retired: new Set(['t001', 't009']), splitAllowed: new Set() };

test('a valid worklist parses into tasks with estimates and dependencies', () => {
  const r = parseWorklist(good);
  assert.deepEqual(r.errors, []);
  assert.deepEqual(validateWorklist(r.tasks, ctx), []);
  assert.deepEqual(r.tasks.map((t) => [t.id, t.title, t.estimate, t.deps]), [['t002', 'Sky gradient', 1.5, ['t001']], ['t003', 'Ground', 3, ['t002']]]);
  assert.match(r.tasks[0].description, /Draw a gradient sky\.\n\nMore detail here\./);
  assert.match(r.tasks[0].text, /^## t002: Sky gradient\n/);
});

test('format errors name the line and the problem', () => {
  const bad = `# Worklist
Some preamble
## t2: X
Estimate: 9 h
Depends on: none

desc
## t004: Y

Estimate: 2 h
Depends on: t005, t009, t004

### heading inside
`;
  const errors = parseWorklist(bad).errors;
  assert.equal(errors.length, 4);
  assert.match(errors[0], /^line 2: nothing may come between "# Worklist" and the first task/);
  assert.match(errors[1], /^line 3: "t2" is not a valid task ID/);
  assert.match(errors[2], /^line 3: t2's estimate 9 h is outside 0\.25 to 6 hours/);
  assert.match(errors[3], /^line 8: t004's description contains a heading \("### heading inside"\)/);
  assert.deepEqual(parseWorklist('Worklist').errors, ['the file must start with the line "# Worklist"']);
  assert.deepEqual(parseWorklist('# Worklist\n'), { tasks: [], errors: [] });
});

test('validation catches bad dependencies, unearned split IDs and reused IDs', () => {
  const tasks = parseWorklist(`# Worklist

## t004: Y

Estimate: 2 h
Depends on: t005, t009, t004

y

## t005a: Z

Estimate: 1 h
Depends on: none

z

## t001: Old

Estimate: 1 h
Depends on: none

x
`).tasks;
  const errors = validateWorklist(tasks, ctx);
  assert.equal(errors.length, 5);
  assert.match(errors[0], /^t004 depends on t005, which is neither done nor in the worklist/);
  assert.match(errors[1], /^t004 depends on t009, which was skipped/);
  assert.equal(errors[2], 't004 depends on itself');
  assert.match(errors[3], /^t005a looks like a split piece of t005, but t005 has not been split/);
  assert.match(errors[4], /^t001 was used before .* IDs are never reused/);
  // Once t005 is split, its pieces are allowed (the dependency on the unsplit t005 still isn't).
  const afterSplit = validateWorklist(tasks, { ...ctx, splitAllowed: new Set(['t005']) });
  assert.ok(!afterSplit.some((e) => /t005a looks like a split piece/.test(e)));
});

test('diffs list added and dropped tasks; the next free ID skips every ID used', () => {
  assert.deepEqual(diffWorklists(parseWorklist(good).tasks, parseWorklist(good.replace('t003', 't004')).tasks), { added: ['t004'], dropped: ['t003'] });
  assert.equal(nextFreeId(['t001', 't014b', 't009']), 't015');
});
