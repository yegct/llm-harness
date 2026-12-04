// discuss.mjs - "harness discuss": an interactive opencode session in the
// project to discuss DESIGN.md with the model before planning. The model is
// asked to write discussion.md when you tell it to finish; afterwards the
// runner keeps only discussion.md and commits it.
//
//   harness discuss [--model <provider/model>] [--machine NAME]
//
// Interactive opencode has no model option: it uses the "model" in the
// user's opencode configuration (switch in its model picker if needed).

import { existsSync, writeFileSync, mkdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { loadMachine } from './machine.mjs';
import { loadSettings } from './project.mjs';
import { agentGuide, prompt } from './runner/templates.mjs';
import { enforce } from './guard.mjs';
import { ensureInbox } from './inbox.mjs';
import { Git } from './runner/git.mjs';
import { LESSONS_CAP } from './runner/main.mjs';
import { homedir } from 'node:os';

// The default model in the user's opencode configuration, if readable.
function configuredModel() {
  for (const f of ['opencode.json', 'opencode.jsonc']) {
    try {
      const text = readFileSync(join(homedir(), '.config', 'opencode', f), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');
      const m = JSON.parse(text).model;
      if (m) return m;
    } catch { /* not there or not readable */ }
  }
  return null;
}

export async function discussCommand(argv) {
  let model = null, machineName;
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === '--model') model = argv[++i];
    else if (argv[i] === '--machine') machineName = argv[++i];
  }
  const root = process.cwd();
  if (!existsSync(join(root, 'DESIGN.md'))) { console.log('DESIGN.md is missing: put the design document at the root of the project first.'); return 1; }
  const git = new Git(root);
  if (!git.isClean()) { console.log('The working tree has uncommitted changes; commit or remove them first.'); return 1; }
  const machine = loadMachine(machineName);
  const settings = loadSettings(root);
  ensureInbox(root); // the agent guide points to inbox/README.md
  writeFileSync(join(root, 'AGENTS.md'), agentGuide(machine, settings, 360, LESSONS_CAP));
  git.commit('Harness: agent guide');
  const good = git.head();
  mkdirSync(join(root, 'logs'), { recursive: true });
  writeFileSync(join(root, 'logs', 'discuss-prompt.md'), prompt('discuss', {}));
  const configured = configuredModel();
  console.log(`
opencode will start in this project and send the model its instructions
(logs/discuss-prompt.md) as the first message. It uses the model in your
opencode configuration${configured ? ` (${configured})` : ''}.${model && configured && model !== configured ? `
NOTE: you asked for ${model}: switch to it in opencode's model picker first.` : ''}

Discuss the design as long as you like. To finish, ask the model to write
discussion.md, then quit opencode. Only discussion.md is kept.
`);
  const extra = (process.env.OPENCODE_EXTRA_ARGS || '').split(/\s+/).filter(Boolean);
  const r = spawnSync(process.env.OPENCODE || 'opencode', ['--standalone', '--prompt', 'Read the file logs/discuss-prompt.md and follow its instructions exactly.', ...extra], { cwd: root, stdio: 'inherit' });
  if (r.error) { console.log(`Could not start opencode: ${r.error.message}`); return 1; }
  const g = enforce(root, good, ['discussion.md']);
  if (g.reverted.length) console.log(`Discarded other changes: ${g.reverted.join(', ')}`);
  if (!existsSync(join(root, 'discussion.md'))) { console.log('No discussion.md was written; nothing to keep.'); return 0; }
  git.commit('Discussion of the design', `Model: ${model || configured || 'opencode default'}`);
  console.log(`Committed discussion.md (${readFileSync(join(root, 'discussion.md'), 'utf8').split('\n').length} lines). Planning will read it.`);
  return 0;
}
