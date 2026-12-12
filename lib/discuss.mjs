// discuss.mjs - interactive opencode sessions in the project, before a run:
//
//   harness discuss [--model <provider/model>] [--machine NAME]
//     discuss DESIGN.md with the model. The model is asked to write
//     discussion.md when you tell it to finish; afterwards the runner keeps
//     only discussion.md and commits it.
//
//   harness design [--model <provider/model>] [--machine NAME]
//     write DESIGN.md with the model, starting from your idea, in an empty
//     folder (git is initialized) or a clean repository without DESIGN.md.
//     The model drafts the design and you steer; it writes DESIGN.md (and
//     project.json, if you agreed on non-default targets) when you tell it
//     to finish, and only those are kept and committed.
//
// Interactive opencode has no model option: it uses the "model" in the
// user's opencode configuration (switch in its model picker if needed).

import { existsSync, writeFileSync, mkdirSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { spawnSync, execFileSync } from 'node:child_process';
import { loadMachine } from './machine.mjs';
import { loadSettings, DEFAULTS } from './project.mjs';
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

function parseArgs(argv) {
  let model = null, machineName;
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === '--model') model = argv[++i];
    else if (argv[i] === '--machine') machineName = argv[++i];
  }
  return { model, machineName };
}

// An interactive opencode session with the prompt prompts/<name>.md: the
// agent guide is written and committed first, and afterwards everything but
// the allowed paths is put back. Returns { ok, git, modelLine }; ok is false
// when the session could not run (the reason is printed). Committing what was
// kept is the caller's.
function interactiveSession(root, { name, vars = {}, allowed, intro, model, machineName }) {
  const git = new Git(root);
  if (!git.isClean()) { console.log('The working tree has uncommitted changes; commit or remove them first.'); return { ok: false }; }
  const machine = loadMachine(machineName);
  const settings = loadSettings(root);
  ensureInbox(root); // the agent guide points to inbox/README.md
  writeFileSync(join(root, 'AGENTS.md'), agentGuide(machine, settings, 360, LESSONS_CAP));
  git.commit('Harness: agent guide');
  const good = git.head();
  const promptFile = `logs/${name}-prompt.md`;
  mkdirSync(join(root, 'logs'), { recursive: true });
  writeFileSync(join(root, promptFile), prompt(name, vars));
  const configured = configuredModel();
  console.log(`
opencode will start in this project and send the model its instructions
(${promptFile}) as the first message. It uses the model in your
opencode configuration${configured ? ` (${configured})` : ''}.${model && configured && model !== configured ? `
NOTE: you asked for ${model}: switch to it in opencode's model picker first.` : ''}

${intro}
`);
  const extra = (process.env.OPENCODE_EXTRA_ARGS || '').split(/\s+/).filter(Boolean);
  const r = spawnSync(process.env.OPENCODE || 'opencode', ['--standalone', '--prompt', `Read the file ${promptFile} and follow its instructions exactly.`, ...extra], { cwd: root, stdio: 'inherit' });
  // The prompt is the harness's own file, not the session's: remove it
  // before the guard, which reports only what the session changed.
  rmSync(join(root, promptFile), { force: true });
  if (r.error) { console.log(`Could not start opencode: ${r.error.message}`); return { ok: false }; }
  const g = enforce(root, good, allowed);
  if (g.reverted.length) console.log(`Discarded other changes: ${g.reverted.join(', ')}`);
  return { ok: true, git, modelLine: `Model: ${model || configured || 'opencode default'}` };
}

export async function discussCommand(argv) {
  const { model, machineName } = parseArgs(argv);
  const root = process.cwd();
  if (!existsSync(join(root, 'DESIGN.md'))) { console.log('DESIGN.md is missing: put the design document at the root of the project first (or write it with "harness design").'); return 1; }
  const s = interactiveSession(root, {
    name: 'discuss', allowed: ['discussion.md'], model, machineName,
    intro: `Discuss the design as long as you like. To finish, ask the model to write
discussion.md, then quit opencode. Only discussion.md is kept.`,
  });
  if (!s.ok) return 1;
  if (!existsSync(join(root, 'discussion.md'))) { console.log('No discussion.md was written; nothing to keep.'); return 0; }
  s.git.commit('Discussion of the design', s.modelLine);
  console.log(`Committed discussion.md (${readFileSync(join(root, 'discussion.md'), 'utf8').split('\n').length} lines). Planning will read it.`);
  return 0;
}

export async function designCommand(argv) {
  const { model, machineName } = parseArgs(argv);
  const root = process.cwd();
  if (existsSync(join(root, 'DESIGN.md'))) { console.log('DESIGN.md already exists: to talk it over with the model, use "harness discuss".'); return 1; }
  if (!existsSync(join(root, '.git'))) {
    if (readdirSync(root).length) { console.log('This folder is not a git repository and not empty: run "harness design" in a new empty folder, or in a git repository without DESIGN.md.'); return 1; }
    execFileSync('git', ['init', '-q', '-b', 'main'], { cwd: root, stdio: ['ignore', 'pipe', 'pipe'] });
    console.log('Initialized a git repository (branch main).');
  }
  const s = interactiveSession(root, {
    name: 'design', vars: { DEFAULTS: JSON.stringify(DEFAULTS) }, allowed: ['DESIGN.md', 'project.json'], model, machineName,
    intro: `Tell the model what you'd like to make; it drafts a design and you steer.
To finish, ask the model to write DESIGN.md, then quit opencode. Only
DESIGN.md (and project.json, if you agreed on targets) is kept.`,
  });
  if (!s.ok) return 1;
  const kept = [];
  if (existsSync(join(root, 'project.json'))) {
    try { loadSettings(root); kept.push('project.json'); } catch (e) { console.log(`Discarded project.json: ${e.message}`); rmSync(join(root, 'project.json'), { force: true }); }
  }
  if (!existsSync(join(root, 'DESIGN.md'))) {
    if (kept.length) rmSync(join(root, 'project.json'), { force: true });
    console.log('No DESIGN.md was written; nothing to keep.');
    return 0;
  }
  kept.unshift('DESIGN.md');
  s.git.commit('Design', s.modelLine);
  console.log(`Committed ${kept.join(' and ')} (DESIGN.md: ${readFileSync(join(root, 'DESIGN.md'), 'utf8').split('\n').length} lines).

Next: read DESIGN.md and change anything you like (commit it), add the
remote and push (see README.md, "Create the repository"), then optionally
"harness discuss", and "harness run".`);
  return 0;
}
