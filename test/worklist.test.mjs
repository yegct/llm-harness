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
let r = parseWorklist(good); console.log('good:', r.errors, validateWorklist(r.tasks, ctx), r.tasks.map(t => [t.id, t.estimate, t.deps]));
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

## t005a: Z
Estimate: 1 h
Depends on: none

z
## t001: old
Estimate: 1 h
Depends on: none

x
`;
r = parseWorklist(bad); console.log('bad parse:', r.errors); console.log('bad validate:', validateWorklist(r.tasks, ctx));
console.log(parseWorklist('# Worklist\n').tasks.length, parseWorklist('Worklist').errors);
console.log(diffWorklists(parseWorklist(good).tasks, parseWorklist(good.replace('t003', 't004')).tasks), nextFreeId(['t001', 't014b', 't009']));
