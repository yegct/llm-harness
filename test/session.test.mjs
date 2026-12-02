import { runSession } from '../lib/session.mjs';
import fs from 'node:fs';
process.env.OPENCODE = new URL('./fake-opencode', import.meta.url).pathname;
fs.mkdirSync('/tmp/sess', { recursive: true }); fs.writeFileSync('/tmp/sess/PROMPT.md', 'hello prompt');
const base = { cwd: '/tmp/sess', model: 'x/y', message: 'Read PROMPT.md and follow its instructions.', title: 't001 test', timeoutSeconds: 5, files: ['/dev/null'] };
for (const [mode, extra] of [['ok', {}], ['fail', {}], ['sleep', {}], ['overflow', { timeoutSeconds: 60 }]]) {
  process.env.FAKE_MODE = mode;
  const r = await runSession({ ...base, ...extra, logBase: `/tmp/sess/logs/${mode}` });
  console.log(mode, { code: r.code, signal: r.signal, s: r.seconds, timedOut: r.timedOut, overflowed: r.overflowed, setupError: r.setupError, tokens: r.tokens.input });
}
process.env.FAKE_MODE = 'ok'; process.env.FAKE_STEP_OUTPUT = '32000';
const capped = await runSession({ ...base, logBase: '/tmp/sess/logs/capped' });
delete process.env.FAKE_STEP_OUTPUT;
console.log('capped steps (expect 1):', capped.tokens.capped);
if (capped.tokens.capped !== 1) { console.error('FAIL: output-cap steps not counted'); process.exitCode = 1; }
console.log(fs.readFileSync('/tmp/sess/logs/ok.log', 'utf8'));
console.log(fs.readFileSync('/tmp/sess/logs/overflow.log', 'utf8').split('\n').slice(-4).join('\n'));
