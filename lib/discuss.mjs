// discuss.mjs - interactive opencode sessions in the project, before a run:
//
//   harness discuss [--model M | --think-model M] [--machine NAME]
//     discuss DESIGN.md with the model. The model is asked to write
//     discussion.md when you tell it to finish; afterwards the runner keeps
//     only discussion.md and commits it.
//
//   harness design [--model M | --think-model M]
//     write DESIGN.md with the model, starting from your idea, in an empty
//     folder (git is initialized) or a clean repository without DESIGN.md.
//     The model drafts the design and you steer; it writes DESIGN.md (and
//     project.json, if you agreed on non-default targets) when you tell it
//     to finish, and only those are kept and committed. The model gets no
//     agent guide: that is for planning and building, which come later.
//
// The model: --model or --think-model (--think-model wins if both are given).
// Interactive opencode has no model option, so opencode starts without a
// first message: you switch to the model in its model picker, then send the
// line the harness shows you (also copied to the clipboard), which points the
// model to its instructions.

import { existsSync, writeFileSync, mkdirSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { spawnSync, execFileSync } from 'node:child_process';
import { loadMachine } from './machine.mjs';
import { loadSettings, DEFAULTS } from './project.mjs';
import { agentGuide, prompt } from './runner/templates.mjs';
import { enforce } from './guard.mjs';
import { ensureInbox } from './inbox.mjs';
import { referenceImages } from './reference.mjs';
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
  let model = null, thinkModel = null, machineName;
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === '--model') model = argv[++i];
    else if (argv[i] === '--think-model') thinkModel = argv[++i];
    else if (argv[i] === '--machine') machineName = argv[++i];
  }
  return { model: thinkModel || model, machineName };
}

// Put text on the clipboard with the first tool that works; true if one did.
// Their output is ignored: wl-copy and xclip leave a process behind to serve
// the clipboard, which must not hold a pipe open.
function copyToClipboard(text) {
  const tools = [
    ...(process.env.WAYLAND_DISPLAY ? [['wl-copy', []]] : []),
    ...(process.env.DISPLAY ? [['xclip', ['-selection', 'clipboard']], ['xsel', ['--clipboard', '--input']]] : []),
  ];
  for (const [cmd, args] of tools) {
    const r = spawnSync(cmd, args, { input: text, stdio: ['pipe', 'ignore', 'ignore'], timeout: 5000 });
    if (!r.error && r.status === 0) return true;
  }
  return false;
}

// An interactive opencode session with the prompt prompts/<name>.md (which
// may use {{FRAME_RATE}} and {{STARTUP}} besides vars). With guide, the agent
// guide is written and committed first. Without it, the session must not see
// one: opencode reads AGENTS.md by itself, and the guide is for the run's
// unattended sessions, so an existing AGENTS.md is set aside until opencode
// exits. Afterwards everything but the allowed paths is put back. Returns
// { ok, git, modelLine }; ok is false when the session could not run (the
// reason is printed). Committing what was kept is the caller's.
function interactiveSession(root, { name, vars = {}, allowed, intro, model, machineName, guide = true }) {
  const git = new Git(root);
  if (!git.isClean()) { console.log('The working tree has uncommitted changes; commit or remove them first.'); return { ok: false }; }
  const settings = loadSettings(root);
  if (guide) {
    const machine = loadMachine(machineName);
    ensureInbox(root); // the agent guide points to inbox/README.md
    writeFileSync(join(root, 'AGENTS.md'), agentGuide(machine, settings, 360, LESSONS_CAP, null, referenceImages(root).images));
    git.commit('Harness: agent guide');
  }
  if (git.try(['rev-parse', '--verify', '--quiet', 'HEAD']) === null) git.run(['commit', '--quiet', '--allow-empty', '-m', 'Harness: new project']);
  const good = git.head();
  const promptFile = `logs/${name}-prompt.md`;
  const promptText = prompt(name, { FRAME_RATE: settings.frameRate, STARTUP: settings.startupSeconds, ...vars });
  const configured = configuredModel();
  const first = `Read the file ${promptFile} and follow its instructions exactly.`;
  const interactive = Boolean(process.stdin.isTTY);
  const copied = interactive && copyToClipboard(first);
  console.log(`
${intro}

opencode will start in this project without sending anything. Then:

  1. ${model ? `In opencode's model picker, switch to ${model}
     (even if it already looks selected).` : `In opencode's model picker, check the model and switch to the one
     you want${configured ? ` (your configuration's default is ${configured})` : ''}.`}
  2. Send this line${copied ? ' (it is on the clipboard)' : ''}:

     ${first}
`);
  if (interactive) {
    process.stdout.write('Press Enter to start opencode. ');
    spawnSync('sh', ['-c', 'read -r _'], { stdio: 'inherit' });
  }
  // Written only now, so a Ctrl-C at the pause leaves the tree clean.
  mkdirSync(join(root, 'logs'), { recursive: true });
  writeFileSync(join(root, promptFile), promptText);
  const agents = join(root, 'AGENTS.md');
  const setAside = !guide && existsSync(agents) ? readFileSync(agents) : null;
  if (setAside) rmSync(agents);
  const extra = (process.env.OPENCODE_EXTRA_ARGS || '').split(/\s+/).filter(Boolean);
  const r = spawnSync(process.env.OPENCODE || 'opencode', ['--standalone', ...extra], { cwd: root, stdio: 'inherit' });
  // The prompt and AGENTS.md are the harness's own: put them right before
  // the guard, which reports only what the session changed.
  rmSync(join(root, promptFile), { force: true });
  if (setAside) writeFileSync(agents, setAside);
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
  const { model } = parseArgs(argv);
  const root = process.cwd();
  if (existsSync(join(root, 'DESIGN.md'))) { console.log('DESIGN.md already exists: to talk it over with the model, use "harness discuss".'); return 1; }
  if (!existsSync(join(root, '.git'))) {
    if (readdirSync(root).length) { console.log('This folder is not a git repository and not empty: run "harness design" in a new empty folder, or in a git repository without DESIGN.md.'); return 1; }
    execFileSync('git', ['init', '-q', '-b', 'main'], { cwd: root, stdio: ['ignore', 'pipe', 'pipe'] });
    console.log('Initialized a git repository (branch main).');
  }
  const s = interactiveSession(root, {
    name: 'design', vars: { DEFAULTS: JSON.stringify(DEFAULTS) }, allowed: ['DESIGN.md', 'project.json'], model, guide: false,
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
remote and push (see INSTRUCTIONS.md, "Create the repository"), then optionally
"harness discuss", and "harness run".`);
  return 0;
}
