// session.test.mjs - runSession against the fake opencode: a normal session,
// a setup error, a timeout, repeated context overflow, and capped steps.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { runSession } from '../lib/session.mjs';
import fs from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

process.env.OPENCODE = new URL('./fake-opencode', import.meta.url).pathname;
const T = fs.mkdtempSync(join(tmpdir(), 'harness-session-'));
process.on('exit', () => fs.rmSync(T, { recursive: true, force: true }));
fs.writeFileSync(join(T, 'PROMPT.md'), 'hello prompt');
const base = { cwd: T, model: 'x/y', message: 'Read PROMPT.md and follow its instructions.', title: 't001 test', timeoutSeconds: 5, files: ['/dev/null'] };
const run = async (mode, extra = {}, env = {}) => {
  process.env.FAKE_MODE = mode;
  Object.assign(process.env, env);
  try { return await runSession({ ...base, ...extra, logBase: join(T, 'logs', mode) }); }
  finally { for (const k of Object.keys(env)) delete process.env[k]; process.env.FAKE_MODE = 'ok'; }
};
const log = (mode) => fs.readFileSync(join(T, 'logs', `${mode}.log`), 'utf8');

test('a normal session ends with exit 0 and counts its tokens', async () => {
  const r = await run('ok');
  assert.equal(r.code, 0);
  assert.deepEqual([r.timedOut, r.overflowed, r.setupError], [false, false, false]);
  assert.equal(r.tokens.input, 1000);
  assert.match(log('ok'), /RUNNER: .* session ended after \d+ s \(exit 0\); tokens 1000 in, 50 out/);
});

test('an immediate failure (like a wrong model name) is a setup error', async () => {
  const r = await run('fail');
  assert.equal(r.code, 1);
  assert.equal(r.setupError, true);
  assert.equal(r.tokens.input, 0);
});

test('a session past its time limit is stopped and marked timed out', async () => {
  const r = await run('sleep', { timeoutSeconds: 2 });
  assert.equal(r.signal, 'SIGTERM');
  assert.equal(r.timedOut, true);
  assert.equal(r.setupError, false, 'a timeout is not a setup error');
  assert.match(log('sleep'), /, timed out;/);
});

test('repeated context overflow stops the session', async () => {
  const r = await run('overflow', { timeoutSeconds: 60 });
  assert.equal(r.overflowed, true);
  assert.equal(r.timedOut, false);
  assert.match(log('overflow'), /stopped: repeated context overflow/);
});

test('a step that reaches the output limit is counted as capped', async () => {
  const r = await run('ok', {}, { FAKE_STEP_OUTPUT: '32000' });
  assert.equal(r.tokens.capped, 1);
});
