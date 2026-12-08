// Lessons marked (machine), run/lessons-to-add.md, and the 80-column wrapping
// the final banner uses.
import assert from 'node:assert/strict';
import { machineCandidates, lessonsToAddText } from '../lib/runner/report.mjs';
import { wrap } from '../lib/runner/templates.mjs';

// A lesson wrapped over several lines is read whole; it ends at a blank
// line, a heading or the next item.
const lessons = `# Lessons

- (machine) three.js r187 ACESFilmicToneMapping scales color by
  exposure/0.6 before the RRT/ODT fit.
- Not a machine fact,
  over two lines.
- (Machine) One line.
* (machine) A lazy
continuation line.

- (machine) Before a heading
## Later
- (machine) Last, before a numbered item
1. numbered
`;
assert.deepEqual(machineCandidates(lessons), [
  'three.js r187 ACESFilmicToneMapping scales color by exposure/0.6 before the RRT/ODT fit.',
  'One line.',
  'A lazy continuation line.',
  'Before a heading',
  'Last, before a numbered item',
]);
assert.deepEqual(machineCandidates(''), []);
assert.deepEqual(machineCandidates(null), []);

// Wrapping: a line that fits is kept as it is (spaces included); a longer
// one breaks at spaces, its later lines indented; a word too long is cut.
assert.deepEqual(wrap('Report: a   Final: b', 76, '  '), ['Report: a   Final: b']);
const long = 'This run\'s logs and scratch files: archive/qwen3.8-27b-coder-run-1/ (locked: chmod 700 archive to look)';
const w = wrap(long, 76, '  ');
assert.ok(w.length === 2 && w.every((l) => l.length <= 76) && w[1].startsWith('  ') && !w[1].startsWith('   '), JSON.stringify(w));
assert.equal(w.join(' ').replace(/\s+/g, ' '), long);
const cut = wrap('x'.repeat(170), 76, '  ');
assert.ok(cut.every((l) => l.length <= 76) && cut.join('').replace(/ /g, '').length === 170);

// The file: a heading, what to do with it, and the lessons as a list
// wrapped like the machine profile's (76 columns, continuation indented).
const text = lessonsToAddText(machineCandidates(lessons), 'machines/framework13-strix-point.md');
assert.ok(text.startsWith('# Lessons to add to the machine profile\n'));
assert.match(text.replace(/\s+/g, ' '), /`machines\/framework13-strix-point\.md`/);
assert.ok(text.split('\n').every((l) => l.length <= 76), text);
assert.match(text, /\n- three\.js r187 ACESFilmicToneMapping scales color by exposure\/0\.6 before\n  the RRT\/ODT fit\.\n- One line\.\n/);
assert.ok(!text.includes('Not a machine fact'));

console.log('lessons: ok');
