// guidance.test.mjs - what a task needs next after failed attempts (rethink
// before split), and "guide t014" notes for a task in progress.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, readdirSync, existsSync, utimesSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { Runner, nextStep, kv } from '../lib/runner/main.mjs';
import { parseNote, guideNotes, takeNotes, holdNote } from '../lib/inbox.mjs';
import { cleanNote, noteTemplate } from '../lib/watch-notes.mjs';
import { prompt, timeVars } from '../lib/runner/templates.mjs';
import { allowlist, matches } from '../lib/guard.mjs';

process.env.OPENCODE = new URL('./fake-opencode', import.meta.url).pathname;

const ended = (n, result) => ({ event: 'attempt-ended', detail: `n=${n};result=${result};secs=1` });
const rethought = (d) => ({ event: 'rethink', detail: `decision=${d}` });

test('a failed task gets a rethink before it is split', () => {
  const two = [ended(1, 'fail'), ended(2, 'fail')];
  assert.deepEqual(nextStep([], false), { step: 'attempt', n: 1, of: 2 });
  assert.deepEqual(nextStep(two.slice(0, 1), false), { step: 'attempt', n: 2, of: 2 });
  for (const piece of [false, true]) {
    assert.deepEqual(nextStep(two, piece), { step: 'rethink' });
    assert.deepEqual(nextStep([ended(1, 'timeout')], piece), { step: 'rethink' }, 'at once after the time limit');
    for (const d of ['approach', 'check']) assert.deepEqual(nextStep([...two, rethought(d)], piece), { step: 'attempt', n: 3, of: 3 });
    // Only one more attempt, whatever its result.
    for (const r of ['fail', 'timeout', 'pass']) assert.deepEqual(nextStep([...two, rethought('approach'), ended(3, r)], piece), { step: piece ? 'skip' : 'split' });
    assert.deepEqual(nextStep([...two, rethought('none')], piece), { step: piece ? 'skip' : 'split' });
  }
  assert.deepEqual(nextStep([...two, rethought('split')], false), { step: 'split' });
  assert.deepEqual(nextStep([...two, rethought('skip')], true), { step: 'skip' });
});

test('the rethink prompt offers a whole task a split and a piece a skip', () => {
  const p = (PIECE) => prompt('rethink', { ID: 't014', TITLE: 'T', REASON: 'r', PIECE, WHOLE: !PIECE, GUIDANCE: '', CHECK_ALLOWED: '', ...timeVars(60) });
  assert.match(p(false), /^ {4}Decision: split$/m); assert.doesNotMatch(p(false), /Decision: skip|a piece of a task/);
  assert.match(p(true), /^ {4}Decision: skip$/m); assert.doesNotMatch(p(true), /Decision: split/);
});

test('slow checks are waited for in the foreground, in the guide and the implement prompt', () => {
  const read = (f) => readFileSync(new URL(`../${f}`, import.meta.url), 'utf8').replace(/\s+/g, ' ');
  const guide = read('guide/AGENTS.md'), implement = read('prompts/implement.md');
  assert.match(guide, /run it in the foreground with `timeout: 1800000`/);
  assert.match(guide, /end your turn: reply with a line of text and \*\*no tool call at all\*\*/);
  assert.doesNotMatch(guide, /wait for its output file/);
  assert.match(implement, /`harness check --all` once .{0,90} in the foreground with `timeout: 1800000`/);
  assert.doesNotMatch(implement, /in about a minute/);
});

test('"guide t014" is parsed, and needs a text', () => {
  const n = parseNote('Guide t014a:\n\nDraw it later.\n');
  assert.equal(n.guide, 't014a'); assert.equal(n.text, 'Draw it later.'); assert.equal(n.control, null);
  assert.equal(parseNote('guide the ants home\n').guide, null);
  assert.equal(cleanNote('guide t014\n'), null);
  assert.equal(cleanNote('guide t014\nx\n'), 'guide t014\nx\n');
  assert.match(noteTemplate('note'), /guide t014/);
});

// A project with t014 in progress (or not), and a runner on it.
function project(events) {
  const root = mkdtempSync(join(tmpdir(), 'guide-'));
  const git = (...a) => execFileSync('git', ['-C', root, ...a], { encoding: 'utf8' });
  git('init', '-q', '-b', 'm/run-1'); git('config', 'user.name', 't'); git('config', 'user.email', 't@t');
  for (const d of ['run', 'inbox', 'tasks/t014']) mkdirSync(join(root, d), { recursive: true });
  writeFileSync(join(root, '.gitignore'), 'inbox/\nlogs/\nscratch/\n');
  writeFileSync(join(root, 'run/state.tsv'), events.map((e) => `2026-12-26T00:00:00Z\tt014\t${e}\n`).join(''));
  git('add', '-A'); git('commit', '-qm', 'init');
  const r = new Runner(root, { model: 'x/y', thinkModel: 'x/y' });
  r.branch = 'm/run-1'; r.say = () => {};
  const note = (name, text, ageSecs = 60) => { const f = join(root, 'inbox', name); writeFileSync(f, text); const at = new Date(Date.now() - ageSecs * 1000); utimesSync(f, at, at); };
  return { root, git, r, note, names: (e) => r.events().filter((x) => x.event === e).map((x) => kv(x.detail).file || x.detail) };
}

test('guidance for the task in progress goes to its folder and its sessions, not to a replanning', async () => {
  const { root, git, r, note, names } = project(['started\tx', 'locked\tx']);
  note('a.md', 'guide t014\nDraw the fog after the water.\n');
  note('b.md', 'about: t014\nAn ordinary note.\n');
  note('c.md', 'pause\n');
  assert.equal(r.guidanceFor('t014', 'implement'), '');
  await r.takeGuidance('t014');
  assert.deepEqual(readdirSync(join(root, 'inbox')).sort(), ['b.md', 'c.md'], 'only the guidance is taken between a task\'s steps');
  assert.match(readFileSync(join(root, 'tasks/t014/guidance.md'), 'utf8'), /^# The owner's guidance for t014\n\nDraw the fog/);
  assert.equal(git('status', '--porcelain'), '', 'committed, so putting the source back after an attempt keeps it');
  for (const n of [1, 2]) assert.match(r.history('t014', n), /owner has given guidance[\s\S]*dispute that check:\n\n[\s\S]* {4}> Draw the fog after the water\./);
  for (const phase of ['verdict', 'rethink', 'split', 'dispute']) assert.match(r.guidanceFor('t014', phase), /\*\*The owner[\s\S]*Draw the fog/);
  assert.deepEqual(r.collectNotes().map((n) => n.text), ['An ordinary note.']);
  assert.deepEqual(names('guidance'), ['001-a.md']);
});

test('guidance for any other task is an ordinary note about it', () => {
  for (const events of [['started\tx'], ['started\tx', 'locked\tx', 'accepted\tx'], ['started\tx', 'locked\tx', 'split\tx']]) {
    const { root, r, note } = project(events);
    note('a.md', 'guide t014\nLate.\n');
    assert.deepEqual(r.collectNotes().map((n) => [n.about, n.text]), [['t014', 'Late.']]);
    assert.ok(!existsSync(join(root, 'tasks/t014/guidance.md')));
  }
});

test('guidance handed over in the middle of a session is held, and filed once', async () => {
  const { root, r, note, names } = project(['started\tx', 'locked\tx']);
  note('a.md', 'guide t014\nDraw it later.\n');
  note('b.md', 'guide t015\nNot this one.\n');
  const message = await r.handOverGuidance('t014', 'implement-1');
  assert.match(message, /sent guidance for this task; follow it from here on[\s\S]*> Draw it later\./);
  assert.doesNotMatch(message, /Not this one/);
  assert.equal(await r.handOverGuidance('t014', 'implement-1'), '', 'not twice');
  assert.deepEqual(names('guided'), ['a.md']);
  assert.match(r.guidanceFor('t014', 'dispute'), /Draw it later/, 'a dispute in the same attempt already sees it');
  // The attempt passes and the task is accepted before the note is filed.
  r.event('t014', 'accepted', 'attempt=1');
  assert.deepEqual(r.collectNotes().map((n) => n.about), ['t015']);
  assert.match(readFileSync(join(root, 'tasks/t014/guidance.md'), 'utf8'), /Draw it later/);
  assert.deepEqual(guideNotes(root, 't014'), []);
});

test('an unfinished guide note is waited for, not taken half-written', () => {
  const { root, note } = project([]);
  note('a.md', 'guide t014\nHalf', 5);
  assert.deepEqual(guideNotes(root, 't014').map((g) => [g.held, g.finished]), [[false, false]]);
  assert.deepEqual(takeNotes(root, Date.now(), { guide: 't014' }), []);
  holdNote(root, 'a.md');
  assert.deepEqual(guideNotes(root, 't014').map((g) => [g.held, g.finished]), [[true, true]]);
});

// The runner's session() with a fake opencode that works step by step.
test('a session being implemented stops after a step and carries on with the guidance', { timeout: 30000 }, async () => {
  const { root, r, note } = project(['started\tx', 'locked\tx']);
  Object.assign(process.env, { FAKE_MODE: 'steps', FAKE_STEPS: '6', FAKE_STEP_MS: '400', HARNESS_PAUSE_PEEK_SECONDS: '0.2' });
  try {
    setTimeout(() => note('a.md', 'guide t014\nDraw it later.\n'), 500);
    const s = await r.session('implement', 't014', 'the prompt', { attempt: 1 });
    assert.equal(s.paused, false); assert.equal(s.code, 0);
    const log = readFileSync(join(root, 'logs/t014/implement-1.log'), 'utf8');
    assert.match(log, /RUNNER: \S+ resuming session (ses_fake\d+)[\s\S]*RUNNER: message: \*\*The owner has sent guidance for this task[\s\S]*Draw it later/);
    assert.ok(!r.events().some((e) => e.event === 'paused'), 'not a pause: nothing to continue');
  } finally { for (const k of ['FAKE_MODE', 'FAKE_STEPS', 'FAKE_STEP_MS', 'HARNESS_PAUSE_PEEK_SECONDS']) delete process.env[k]; }
});

test('no session may change the guidance', () => {
  for (const phase of ['plan', 'implement', 'dispute', 'replan', 'split', 'rethink']) assert.ok(!allowlist(phase, 't014').some((p) => matches(p, 'tasks/t014/guidance.md')), phase);
});
