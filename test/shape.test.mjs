// The reviewer's part-by-part shape judgement, and what the runner makes of it.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { parseShape, shapeProblems } from '../lib/runner/shape.mjs';

const heron = `Object: the heron
Reads as: a duck on stilts.
Match: no
Broken: no
Part: body: shaped
- **Part: legs: bare**
Part: bill: bare, later t012 “a long dagger-shaped bill”
Part: wings: stuck on
Part: feet: can\u2019t tell
`;
const t012 = { id: 't012', text: '## t012: The head\n\nBuild **a long\ndagger-shaped bill** and the crest.' };

test('shape lines parse, with Markdown and curly quotes around them', () => {
  const s = parseShape(heron);
  assert.equal(s.object, 'the heron');
  assert.deepEqual(s.match, { ok: false, later: null });
  assert.deepEqual(s.parts.map((p) => [p.name, p.is, p.later]), [['body', 'shaped', null], ['legs', 'bare', null], ['bill', 'bare', { id: 't012', quote: 'a long dagger-shaped bill' }], ['wings', 'stuck on', null], ['feet', "can't tell", null]]);
});

test('unexcused bare or stuck-on parts and a failed match are problems; "can\'t tell" is not', () => {
  const { problems: p, excused } = shapeProblems(parseShape(heron), [t012]);
  assert.equal(p.length, 3);
  assert.match(p[0], /not recognisable.*reads as a duck on stilts$/);
  assert.match(p[1], /^legs: still a bare/);
  assert.match(p[2], /^wings: looks stuck on/);
  assert.equal(excused.length, 1);
  assert.match(excused[0], /^bill: .*left to t012/);
});

test('an excuse needs a later task and three or more of its own words', () => {
  const bill = (excuse, tasks = [t012]) => shapeProblems(parseShape(`Object: x\nMatch: yes\nBroken: no\nPart: bill: bare, later ${excuse}`), tasks).notes;
  assert.deepEqual(bill('t012 "a long dagger-shaped bill"'), []);
  assert.match(bill('t012 "a long dagger-shaped bill"', [])[0], /t012, named as the excuse, is not a later task/);
  assert.match(bill('t012')[0], /quotes no words of t012/);
  assert.match(bill('t012 "the crest"')[0], /fewer than three words/);
  assert.match(bill('t012 "reshape the whole bill"')[0], /t012 doesn't say "reshape the whole bill"/);
});

test('one weak part on an object that matches the design is only a note', () => {
  const judge = (match, ...parts) => shapeProblems(parseShape(`Object: x\nMatch: ${match}\nBroken: no\n${parts.map((p, i) => `Part: p${i}: ${p}`).join('\n')}`), [t012]);
  assert.deepEqual([judge('yes', 'bare', 'shaped').problems.length, judge('yes', 'bare', 'shaped').notes.length], [0, 1]);
  assert.equal(judge('yes', 'bare', 'stuck on').problems.length, 2);
  assert.equal(judge('no', 'bare', 'shaped').problems.length, 2);
  assert.equal(judge('no', 'shaped').problems.length, 1);
  assert.equal(judge('no, later t012 "and the crest."', 'bare', "can't tell").problems.length, 0);
});

test('"Object: none" is complete and has no problems; missing lines are incomplete', () => {
  assert.deepEqual(shapeProblems(parseShape('Object: none (it builds the sky)'), []), { problems: [], notes: [], excused: [] });
  assert.equal(parseShape(''), null);
  assert.equal(parseShape('Object: the heron\nMatch: yes'), null);
  assert.equal(parseShape('Object: the heron\nBroken: no\nPart: legs: shaped'), null);
  assert.equal(parseShape('Object: the heron\nMatch: yes\nPart: legs: shaped'), null);
});

test('a broken object goes back whatever else is right', () => {
  const { problems } = shapeProblems(parseShape('Object: the rocks\nMatch: yes\nBroken: loose triangles float beside the main rock\nPart: main rock: shaped'), [t012]);
  assert.deepEqual(problems, ['the rocks: broken: loose triangles float beside the main rock']);
});
