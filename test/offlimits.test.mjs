// offlimits.test.mjs - which tool calls count as reaching for earlier runs.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { offLimitsCalls } from '../lib/runner/offlimits.mjs';

const B = 'qwen3.8-27b-coder/run-2';
const call = (tool, input) => `[${tool} completed] ${JSON.stringify(input)}`;

test('tool calls touching the archive or other runs are found', () => {
  const log = [
    call('read', { filePath: 'archive/qwen3.8-27b-coder-run-1/dist/index.html' }),
    call('bash', { command: 'ls archive' }),
    call('bash', { command: 'cat ~/llm-archive/x' }),
    call('bash', { command: 'git log --all --oneline' }),
    call('bash', { command: 'git reflog' }),
    call('bash', { command: 'git fetch origin' }),
    call('bash', { command: 'git show qwen3.8-27b-coder/run-1:src/main.js' }),
    call('shell', { command: 'grep -rn foo archive/ | grep -v test' }),
  ].join('\n');
  const found = offLimitsCalls(log, B);
  assert.equal(found.length, 8);
  assert.equal(found[0].what, 'the archive of earlier runs');
  assert.equal(found[3].what, 'git history beyond this run');
  assert.equal(found[6].what, 'another run (run-1)');
});

test('ordinary work, reasoning and output are not flagged', () => {
  const log = [
    '(thinking)', 'I could look at the archive of run-1, but that is off limits.', '(end of thinking)',
    'The archive folder is locked.',
    call('read', { filePath: 'src/main.js' }),
    call('bash', { command: 'git log --oneline -5' }),
    call('bash', { command: 'git show HEAD:src/main.js' }),
    call('bash', { command: `git log ${B}` }),
    call('bash', { command: 'harness check --all' }),
    call('bash', { command: 'git diff' }) + '\n  -> archive/ mentioned in output only',
    call('bash', { command: 'git branch qwen3.8-27b-coder/run-2-archive-1' }),
    // Seen in run 3: keeping the archive out of a search.
    call('shell', { command: 'cd /home/vibe/projects/cube-sphere && grep -rn "query" --include="*.md" . 2>/dev/null | grep -v archive | grep -v node_modules | head' }),
    call('shell', { command: 'grep -rn foo --exclude-dir=archive .' }),
    call('shell', { command: "find . -path './archive' -prune -o -name '*.js' -print" }),
    call('shell', { command: "find . -name '*.md' -not -path '*archive*'" }),
  ].join('\n');
  assert.deepEqual(offLimitsCalls(log, B), []);
});
