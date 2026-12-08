// opencode-config.test.mjs - reading model limits from opencode's configuration,
// and naming runs after their models.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { writeFileSync, mkdtempSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';

const dir = mkdtempSync(join(tmpdir(), 'occfg-'));
const file = join(dir, 'opencode.json');
writeFileSync(file, `{
  // a comment, as opencode allows
  "providers": {
    "aillm": {
      "models": {
        "qwen3.8-27b-coder": { "name": "Qwen", "limit": { "context": 150000, "output": 32000 } },
        "qwen3.8-27b-coder-brief": { "name": "Qwen brief", "modelID": "qwen3.8-27b-coder", "limit": { "context": 150000, "output": 12000 }, },
        "other": { "name": "Other", "limit": { "context": 100000 } }
      }
    }
  }
}
`);
process.env.HARNESS_OPENCODE_CONFIG = file;
const { opencodeModel, outputCap, sameServerModel, modelRefProblem } = await import('../lib/opencode-config.mjs');
const { runSlug } = await import('../lib/runner/main.mjs');

test('limits and server model names come from the configuration', () => {
  assert.deepEqual(opencodeModel('aillm/qwen3.8-27b-coder-brief'), { serverId: 'qwen3.8-27b-coder', context: 150000, output: 12000, file });
  assert.equal(opencodeModel('aillm/qwen3.8-27b-coder').serverId, 'qwen3.8-27b-coder');
  assert.deepEqual(outputCap('aillm/qwen3.8-27b-coder-brief'), { cap: 12000, known: true });
  assert.deepEqual(outputCap('aillm/other'), { cap: 32000, known: false });
  assert.deepEqual(outputCap('nope/missing'), { cap: 32000, known: false });
});

test('runs are named after both models only when they differ on the server', () => {
  assert.ok(sameServerModel('aillm/qwen3.8-27b-coder', 'aillm/qwen3.8-27b-coder-brief'));
  assert.equal(runSlug('aillm/qwen3.8-27b-coder', 'aillm/qwen3.8-27b-coder-brief'), 'qwen3.8-27b-coder');
  assert.equal(runSlug('aillm/qwen3.8-27b-coder', 'aillm/qwen3.8-27b-coder'), 'qwen3.8-27b-coder');
  assert.equal(runSlug('aillm/qwen3.8-27b-coder', 'aillm/other'), 'qwen3.8-27b-coder+other');
});

test('a model without its provider is caught before opencode runs', () => {
  assert.equal(modelRefProblem('--model', 'aillm/qwen3.8-27b-coder'), null);
  assert.equal(modelRefProblem('--model', 'aillm/not-configured'), null); // opencode's preflight decides
  assert.equal(modelRefProblem('--think-model', 'qwen3.8-27b-coder-brief'),
    `--think-model qwen3.8-27b-coder-brief: opencode needs a model reference of the form provider/model; ${file} has aillm/qwen3.8-27b-coder-brief.`);
  assert.equal(modelRefProblem('--model', 'inkling2-mini'),
    `--model inkling2-mini: opencode needs a model reference of the form provider/model, such as aillm/inkling2-mini, where aillm is the provider's name in opencode.json (${file}).`);
  assert.match(modelRefProblem('--model', 'aillm/'), /provider\/model/);
});
