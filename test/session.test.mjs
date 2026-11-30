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
console.log(fs.readFileSync('/tmp/sess/logs/ok.log', 'utf8'));
console.log(fs.readFileSync('/tmp/sess/logs/overflow.log', 'utf8').split('\n').slice(-4).join('\n'));
