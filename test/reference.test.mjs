// The owner's reference pictures (reference/): which files count, the
// warnings at the start of a run, and the conditional parts of the guide
// and the two reviewers' prompts.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { referenceImages, referenceWarnings, referenceList, imageMime } from '../lib/reference.mjs';
import { agentGuide, prompt, timeVars } from '../lib/runner/templates.mjs';
import { allowlist, matches } from '../lib/guard.mjs';

const project = (files) => {
  const root = fs.mkdtempSync(join(tmpdir(), 'harness-ref-'));
  for (const f of files) {
    fs.mkdirSync(join(root, f.endsWith('/') ? f : join(f, '..')), { recursive: true });
    if (!f.endsWith('/')) fs.writeFileSync(join(root, f), 'x');
  }
  return root;
};

test('referenceImages: pictures sorted, anything else ignored, no folder is no pictures', () => {
  const root = project(['reference/dog-side.JPG', 'reference/b.png', 'reference/a.webp', 'reference/c.jpeg', 'reference/notes.txt', 'reference/.DS_Store', 'reference/more/']);
  assert.deepEqual(referenceImages(root), { images: ['a.webp', 'b.png', 'c.jpeg', 'dog-side.JPG'], ignored: ['more', 'notes.txt'] });
  assert.deepEqual(referenceImages(project(['DESIGN.md'])), { images: [], ignored: [] });
  assert.equal(imageMime('x.JPG'), 'image/jpeg');
  assert.equal(imageMime('x.gif'), null);
  assert.equal(referenceList(['a.jpg', 'b.png']), '`reference/a.jpg`, `reference/b.png`');
});

test('referenceWarnings: ignored files, and pictures DESIGN.md never names', () => {
  const ref = { images: ['dog-side.jpg', 'dog-front.jpg'], ignored: ['notes.txt'] };
  const w = referenceWarnings(ref, 'Match the ears in reference/dog-side.jpg.');
  assert.equal(w.length, 2);
  assert.match(w[0], /ignored.*notes\.txt/);
  assert.match(w[1], /doesn't mention dog-front\.jpg, so nothing says what it shows/);
  assert.deepEqual(referenceWarnings({ images: ['a.jpg'], ignored: [] }, 'see a.jpg'), []);
});

test('no session may change reference/', () => {
  for (const phase of ['initial-planning', 'plan', 'implement', 'dispute', 'replan', 'split', 'reopen', 'rethink', 'showcase']) {
    assert.ok(!allowlist(phase, 't001').some((p) => matches(p, 'reference/dog.jpg')), phase);
  }
});

test('the guide and the reviewers\' prompts mention the pictures only when there are some', () => {
  const g = (ref) => agentGuide({ file: '/m.md' }, { startupSeconds: 15, maxFrameMs: 16.7, mobile: false }, 360, 4000, null, ref);
  assert.match(g(['dog.jpg']), /Pictures from the owner, in `reference\/`: `dog\.jpg`\./);
  assert.doesNotMatch(g([]), /Pictures from the owner|\{\{/);
  assert.match(g([]), /`reference\/`, `AGENTS\.md`/); // never changed, pictures or not

  const fr = (r) => prompt('final-review', { ROUND: 1, ROUNDS: 2, NEXT_ID: 't009', MAX_ADD: 4, LAST_ROUND: '', MOBILE: false, REFERENCE: r, ...timeVars(60) });
  assert.match(fr(true), /reference pictures, attached after the screenshots/);
  assert.match(fr(true), /a clear mismatch[\s\S]*is a visible\ndefect/);
  assert.doesNotMatch(fr(false), /reference/);

  const v = (r) => prompt('verdict', { ID: 't001', TITLE: 'T', SHOTS: '1. default', RETIREMENTS: '', RETIRED: '', REFERENCE: r, ...timeVars(60) });
  assert.match(v('- `reference/`: the pictures;\n'), /check measured, if you need to know;\n- `reference\/`: the pictures;\n- `scratch\/`/);
  assert.doesNotMatch(v(''), /reference/);
});
