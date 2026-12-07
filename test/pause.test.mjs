// pause.test.mjs - "pause" in the middle of a session: the note, stopping
// after a finished step, resuming the same opencode session, and the time
// spent paused left out of the session's time.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, readdirSync, utimesSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { parseNote, peekControl, holdNote, takeNotes, pendingNotes } from '../lib/inbox.mjs';
import { runSession } from '../lib/session.mjs';
import { SessionStats } from '../lib/live.mjs';

process.env.OPENCODE = new URL('./fake-opencode', import.meta.url).pathname;

function inbox() {
  const root = mkdtempSync(join(tmpdir(), 'pause-'));
  mkdirSync(join(root, 'inbox'));
  writeFileSync(join(root, 'inbox', 'README.md'), 'never a note\n');
  return root;
}

test('"pause" is a control note', () => {
  assert.equal(parseNote('pause\n').control, 'pause');
  assert.equal(parseNote('Pause.\n').control, 'pause');
  assert.equal(parseNote('pause the music please\n').control, null);
});

test('a control note is seen at once mid-session when whole, and a held note is filed but not acted on', () => {
  const root = inbox();
  writeFileSync(join(root, 'inbox', 'a-fog.md'), 'about: general\nMore fog.\n');
  writeFileSync(join(root, 'inbox', 'b-half.md'), 'pause');
  assert.equal(peekControl(root, ['pause']), null, 'a fresh note without its line break may still be being written');
  utimesSync(join(root, 'inbox', 'b-half.md'), new Date(Date.now() - 60000), new Date(Date.now() - 60000));
  assert.equal(peekControl(root, ['pause'])?.name, 'b-half.md', 'unchanged for 30 s, it is finished');
  writeFileSync(join(root, 'inbox', 'b-half.md'), 'continue\n');
  writeFileSync(join(root, 'inbox', 'c-pause.md'), 'pause\n');
  const p = peekControl(root, ['pause']);
  assert.equal(p.name, 'c-pause.md');
  assert.equal(peekControl(root, ['continue', 'stop']).name, 'b-half.md');
  holdNote(root, p.name);
  assert.equal(peekControl(root, ['pause']), null);
  assert.deepEqual(pendingNotes(root).map((n) => n.name), ['a-fog.md', 'b-half.md'], 'watch no longer lists a held note');
  // At the boundary: the held note is filed at once, marked held; the fresh ones wait their 30 s.
  const taken = takeNotes(root);
  assert.deepEqual(taken.map((n) => [n.file.replace(/^feedback\/\d{3}-/, ''), n.control, n.held || false]), [['c-pause.md', 'pause', true]]);
  assert.deepEqual(readdirSync(join(root, 'inbox')).sort(), ['README.md', 'a-fog.md', 'b-half.md']);
});

const base = (dir) => ({ cwd: dir, model: 'x/y', message: 'Read PROMPT.md and follow its instructions.', title: 't001 implement-1', timeoutSeconds: 60, files: [], logBase: join(dir, 'logs', 'implement-1') });

test('a pause stops the session right after a finished step; resuming continues the same session in the same logs', { timeout: 30000 }, async () => {
  const dir = mkdtempSync(join(tmpdir(), 'pause-sess-'));
  Object.assign(process.env, { FAKE_MODE: 'steps', FAKE_STEPS: '6', FAKE_STEP_MS: '400' });
  let finished = 0;
  const first = await runSession({ ...base(dir), onEvent: (ev) => { if (ev.type === 'step_finish') finished++; }, pauseRequested: () => finished >= 2 });
  assert.equal(first.paused, true);
  assert.equal(first.setupError, false);
  assert.equal(first.tokens.steps, 2, 'stopped after the step during which the pause was asked for');
  assert.match(first.sessionId, /^ses_fake\d+$/);
  const log1 = readFileSync(`${base(dir).logBase}.log`, 'utf8');
  assert.match(log1, /RUNNER: paused by a note, after a finished step; stopping the session/);
  assert.match(log1, /session paused after/);

  const again = await runSession({ ...base(dir), message: 'You were paused; carry on.', resume: first.sessionId });
  assert.equal(again.paused, false);
  assert.equal(again.code, 0);
  assert.equal(again.sessionId, first.sessionId);
  assert.equal(again.tokens.steps, 6);
  const log = readFileSync(`${base(dir).logBase}.log`, 'utf8');
  assert.ok(log.startsWith(log1), 'the first part of the log is kept');
  assert.match(log, new RegExp(`resuming session ${first.sessionId}: \\S+ run .*--session ${first.sessionId}`));
  assert.match(log, /step 1 of session ses_fake\d+ \(resumed\): You were paused/);
  const ids = new Set(readFileSync(`${base(dir).logBase}.jsonl`, 'utf8').trim().split('\n').map((l) => JSON.parse(l).sessionID));
  assert.deepEqual([...ids], [first.sessionId]);
  for (const k of ['FAKE_MODE', 'FAKE_STEPS', 'FAKE_STEP_MS']) delete process.env[k];
});

test('a step that runs on long after the pause is stopped anyway', { timeout: 30000 }, async () => {
  const dir = mkdtempSync(join(tmpdir(), 'pause-grace-'));
  Object.assign(process.env, { FAKE_MODE: 'sleep', FAKE_SLEEP: '60', HARNESS_PAUSE_GRACE_SECONDS: '1' });
  const t0 = Date.now();
  // Asked for once the fake model's one quick step is done and its long one has begun.
  const r = await runSession({ ...base(dir), pauseRequested: () => Date.now() - t0 > 700 });
  assert.equal(r.paused, true);
  assert.ok(Date.now() - t0 < 15000, 'stopped within seconds, not at the time limit');
  assert.match(readFileSync(`${base(dir).logBase}.log`, 'utf8'), /the current step ran on .* so it is stopped and will be redone/);
  for (const k of ['FAKE_MODE', 'FAKE_SLEEP', 'HARNESS_PAUSE_GRACE_SECONDS']) delete process.env[k];
});

test('time spent paused counts neither as session time nor before the first edit', () => {
  const t0 = Date.parse('2026-12-07T12:00:00Z');
  const s = new SessionStats({ root: '/nonexistent', phase: 'implement-1', model: 'x/y', now: t0 });
  s.pause(t0 + 10 * 60e3);
  assert.equal(s.toJSON().pausedAt, '2026-12-07T12:10:00.000Z');
  s.resume(t0 + 40 * 60e3);
  s.event({ type: 'tool_use', timestamp: t0 + 45 * 60e3, part: { tool: 'write', state: { status: 'completed', input: { filePath: 'src/main.js' } } } });
  const j = s.toJSON();
  assert.equal(j.pausedAt, null);
  assert.equal(j.pausedSecs, 1800);
  assert.equal(j.firstEditSecs, 15 * 60);
  assert.match(s.phaseFields(null), /firstEdit=900;.*paused=1800/);
});
