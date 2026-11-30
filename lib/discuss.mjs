// discuss.mjs - "harness discuss": an interactive opencode session in the
// project to discuss DESIGN.md with the model before planning. The model is
// asked to write discussion.md when you tell it to finish; afterwards the
// runner keeps only discussion.md and commits it.
//
//   harness discuss --model <provider/model> [--machine NAME]

import { existsSync, writeFileSync, mkdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { loadMachine } from './machine.mjs';
import { loadSettings } from './project.mjs';
import { agentGuide, prompt } from './runner/templates.mjs';
import { enforce } from './guard.mjs';
import { Git } from './runner/git.mjs';
import { LESSONS_CAP } from './runner/main.mjs';

export async function discussCommand(argv) {
  let model = null, machineName;
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === '--model') model = argv[++i];
    else if (argv[i] === '--machine') machineName = argv[++i];
  }
  if (!model) { console.log('usage: harness discuss --model <provider/model>'); return 2; }
  const root = process.cwd();
  if (!existsSync(join(root, 'DESIGN.md'))) { console.log('DESIGN.md is missing: put the design document at the root of the project first.'); return 1; }
  const git = new Git(root);
  if (!git.isClean()) { console.log('The working tree has uncommitted changes; commit or remove them first.'); return 1; }
  const machine = loadMachine(machineName);
  const settings = loadSettings(root);
  writeFileSync(join(root, 'AGENTS.md'), agentGuide(machine, settings, 360, LESSONS_CAP));
  git.commit('Harness: agent guide');
  const good = git.head();
  mkdirSync(join(root, 'logs'), { recursive: true });
  writeFileSync(join(root, 'logs', 'discuss-prompt.md'), prompt('discuss', {}));
  console.log(`
opencode will start in this project. Paste this as your first message:

    Read logs/discuss-prompt.md and follow it.

Discuss the design as long as you like. To finish, ask the model to write
discussion.md, then quit opencode. Only discussion.md is kept.
`);
  const extra = (process.env.OPENCODE_EXTRA_ARGS || '').split(/\s+/).filter(Boolean);
  const r = spawnSync(process.env.OPENCODE || 'opencode', ['-m', model, ...extra], { cwd: root, stdio: 'inherit' });
  if (r.error) { console.log(`Could not start opencode: ${r.error.message}`); return 1; }
  const g = enforce(root, good, ['discussion.md']);
  if (g.reverted.length) console.log(`Discarded other changes: ${g.reverted.join(', ')}`);
  if (!existsSync(join(root, 'discussion.md'))) { console.log('No discussion.md was written; nothing to keep.'); return 0; }
  git.commit('Discussion of the design', `Model: ${model}`);
  console.log(`Committed discussion.md (${readFileSync(join(root, 'discussion.md'), 'utf8').split('\n').length} lines). Planning will read it.`);
  return 0;
}
