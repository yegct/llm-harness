// mechanics.test.mjs - the guard (what a session may change) and the inbox
// (notes from the owner, control notes, open questions).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { enforce, allowlist, matches } from '../lib/guard.mjs';
import { ensureInbox, takeNotes, parseNote, openQuestions } from '../lib/inbox.mjs';
import { execSync } from 'node:child_process';
import fs from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const T = fs.mkdtempSync(join(tmpdir(), 'harness-mechanics-'));
process.on('exit', () => fs.rmSync(T, { recursive: true, force: true }));
const repo = (name) => {
  const R = join(T, name); fs.mkdirSync(R, { recursive: true });
  const sh = (c) => execSync(c, { cwd: R, encoding: 'utf8' });
  return { R, sh, commit: (m) => sh(`git add -A && git -c user.name=t -c user.email=t@t commit -qm ${m}`) };
};

test('the guard folds the session\'s commits back and reverts what its phase may not change', () => {
  const { R, sh, commit } = repo('guard');
  fs.mkdirSync(R + '/src');
  fs.writeFileSync(R + '/DESIGN.md', 'design'); fs.writeFileSync(R + '/src/a.js', 'a'); fs.writeFileSync(R + '/.gitignore', 'scratch/\ninbox/\n');
  sh('git init -q'); commit('init');
  const good = sh('git rev-parse HEAD').trim();
  fs.writeFileSync(R + '/DESIGN.md', 'tampered'); fs.writeFileSync(R + '/src/a.js', 'changed'); fs.writeFileSync(R + '/src/b.js', 'new');
  fs.mkdirSync(R + '/run'); fs.writeFileSync(R + '/run/state.tsv', 'fake');
  fs.mkdirSync(R + '/scratch'); fs.writeFileSync(R + '/scratch/x', 'kept');
  commit('sneaky');
  fs.writeFileSync(R + '/LESSONS.md', 'lesson');
  assert.deepEqual(enforce(R, good, allowlist('implement', 't001')), { foldedCommits: 1, reverted: ['DESIGN.md', 'run/state.tsv'] });
  assert.equal(sh('git rev-parse HEAD').trim(), good, 'the session\'s commit is folded back');
  assert.equal(fs.readFileSync(R + '/DESIGN.md', 'utf8'), 'design', 'DESIGN.md restored');
  assert.ok(!fs.existsSync(R + '/run/state.tsv'), 'the runner\'s files are not the session\'s to write');
  assert.equal(fs.readFileSync(R + '/src/a.js', 'utf8'), 'changed', 'src/ changes kept');
  assert.ok(fs.existsSync(R + '/src/b.js'), 'new src/ files kept');
  assert.equal(fs.readFileSync(R + '/LESSONS.md', 'utf8'), 'lesson', 'LESSONS.md kept');
  assert.ok(fs.existsSync(R + '/scratch/x'), 'ignored scratch/ kept');
});

test('allowlist patterns: * stays within a folder, ** goes into subfolders', () => {
  assert.equal(matches('tasks/*.md', 'tasks/a.md'), true);
  assert.equal(matches('tasks/*.md', 'tasks/x/a.md'), false);
  assert.equal(matches('src/**', 'src/x/y.js'), true);
});

test('only whole notes are taken from the inbox, into feedback/', () => {
  const { R } = repo('inbox');
  ensureInbox(R);
  const old = new Date(Date.now() - 60000);
  fs.writeFileSync(R + '/inbox/n1.md', 'redo from t014\nabout: t014\nGo back.'); fs.utimesSync(R + '/inbox/n1.md', old, old);
  fs.writeFileSync(R + '/inbox/fresh.md', 'still typing'); fs.writeFileSync(R + '/inbox/.n1.md.swp', 'x');
  const notes = takeNotes(R);
  assert.deepEqual(notes.map((n) => [n.file, n.redoFrom, n.about, n.text]), [['feedback/001-n1.md', 't014', 't014', 'Go back.']]);
  assert.deepEqual(fs.readdirSync(R + '/inbox').sort(), ['.n1.md.swp', 'README.md', 'fresh.md'], 'a note still being written, and editor files, stay');
  assert.deepEqual(fs.readdirSync(R + '/feedback'), ['001-n1.md']);
});

test('control notes, budget and growth changes, and answers are recognised', () => {
  assert.deepEqual(parseNote('continue budget +40h growth 3x\n'), { control: 'continue', budgetAddHours: 40, growthFactor: 3, redoFrom: null, guide: null, about: null, answer: null, text: '' });
  assert.equal(parseNote('\nwrap up').control, 'wrap-up');
  assert.deepEqual(parseNote('answer: Q003\nUse metres.'), { control: null, budgetAddHours: null, growthFactor: null, redoFrom: null, guide: null, about: null, answer: 'Q003', text: 'Use metres.' });
});

test('answered questions are not open', () => {
  const { R } = repo('questions');
  fs.writeFileSync(R + '/questions.md', '# Questions\n\n## Q001: Units\nDefault: metres\n\n## Q002: Sky\nDefault: blue\nStatus: answered (feedback/001)\n');
  assert.deepEqual(openQuestions(R), ['Q001: Units']);
});

// "harness discuss" creates the inbox in a project with no .gitignore yet: it
// must be ignored locally, so the guard keeps it and the tree stays clean.
test('the inbox created by harness discuss is ignored locally and survives the guard', () => {
  const { R: D, sh, commit } = repo('discuss');
  fs.writeFileSync(D + '/DESIGN.md', 'design');
  sh('git init -q'); commit('init');
  const goodD = sh('git rev-parse HEAD').trim();
  ensureInbox(D); ensureInbox(D);
  fs.writeFileSync(D + '/discussion.md', 'notes'); fs.writeFileSync(D + '/stray.md', 'x');
  const g = enforce(D, goodD, ['discussion.md']);
  assert.deepEqual(g.reverted, ['stray.md']);
  assert.ok(fs.existsSync(D + '/inbox/README.md'), 'inbox/README.md survives the guard');
  assert.equal(sh('git status --porcelain'), '?? discussion.md\n');
  assert.equal(fs.readFileSync(D + '/.git/info/exclude', 'utf8').split('\n').filter((l) => l === 'inbox/').length, 1);
});

// "harness design" and "harness discuss" run opencode interactively; here a
// fake opencode stands in for the model and writes what FAKE_WRITES lists
// ("file=content;..."; "@prompt" as content: the first line of the prompt).
{
  const fake = join(T, 'fake-opencode');
  fs.writeFileSync(fake, `#!/bin/sh
prompt=$(ls logs/*-prompt.md)
echo "$*" > "$FAKE_ARGS"
if [ -e AGENTS.md ]; then echo 'saw AGENTS.md' >> "$FAKE_ARGS"; fi
IFS=';'
for w in $FAKE_WRITES; do
  f=\${w%%=*}; c=\${w#*=}
  if [ "$c" = "@prompt" ]; then head -1 "$prompt" > "$f"; else printf '%s' "$c" > "$f"; fi
done
`, { mode: 0o755 });
  const session = async (name, dir, writes, extra = []) => {
    const { designCommand, discussCommand } = await import('../lib/discuss.mjs');
    const env = { OPENCODE: fake, FAKE_WRITES: writes, FAKE_ARGS: join(T, 'fake-args'), GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@t', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@t' };
    const saved = Object.fromEntries(Object.keys(env).map((k) => [k, process.env[k]]));
    const cwd = process.cwd(), log = console.log;
    Object.assign(process.env, env); process.chdir(dir); console.log = () => {};
    try { return await (name === 'design' ? designCommand : discussCommand)(['--machine', 'framework13-strix-point', '--model', 'x/y', ...extra]); } finally {
      process.chdir(cwd); console.log = log;
      for (const [k, v] of Object.entries(saved)) if (v === undefined) delete process.env[k]; else process.env[k] = v;
    }
  };

  test('harness design in an empty folder initializes git and keeps only DESIGN.md and project.json', async () => {
    const { R, sh } = repo('design-empty');
    assert.equal(await session('design', R, 'DESIGN.md=@prompt;project.json={"frameRate":30};stray.md=x'), 0);
    assert.equal(sh('git rev-parse --abbrev-ref HEAD').trim(), 'main');
    assert.equal(sh('git log --format=%s').trim(), 'Design\nHarness: new project');
    assert.match(sh('git log -1 --format=%b'), /Model: x\/y/);
    assert.equal(sh('git show --name-only --format= HEAD').trim(), 'DESIGN.md\nproject.json');
    assert.equal(fs.readFileSync(R + '/DESIGN.md', 'utf8').trim(), '# Writing the design', 'the model was sent the design prompt');
    assert.equal(sh('git status --porcelain'), '', 'the stray file and the prompt are gone');
    assert.ok(!fs.existsSync(R + '/stray.md') && !fs.existsSync(R + '/logs/design-prompt.md'));
  });

  test('harness design refuses a folder with DESIGN.md, or a non-empty folder outside git', async () => {
    const { R: A } = repo('design-exists');
    fs.writeFileSync(A + '/DESIGN.md', 'mine');
    assert.equal(await session('design', A, 'DESIGN.md=new'), 1);
    assert.equal(fs.readFileSync(A + '/DESIGN.md', 'utf8'), 'mine');
    const { R: B } = repo('design-nonempty');
    fs.writeFileSync(B + '/notes.txt', 'idea');
    assert.equal(await session('design', B, 'DESIGN.md=new'), 1);
    assert.ok(!fs.existsSync(B + '/.git') && !fs.existsSync(B + '/DESIGN.md'));
  });

  test('harness design drops an invalid project.json and keeps DESIGN.md; nothing without DESIGN.md', async () => {
    const { R, sh, commit } = repo('design-invalid');
    fs.writeFileSync(R + '/README.md', 'r'); sh('git init -q -b main'); commit('init');
    assert.equal(await session('design', R, 'DESIGN.md=d;project.json={"fps":30}'), 0);
    assert.equal(sh('git show --name-only --format= HEAD').trim(), 'DESIGN.md');
    assert.ok(!fs.existsSync(R + '/project.json'));
    assert.equal(sh('git status --porcelain'), '');
    const { R: E, sh: shE } = repo('design-nothing');
    assert.equal(await session('design', E, 'project.json={"frameRate":30}'), 0);
    assert.equal(shE('git log --format=%s').trim(), 'Harness: new project');
    assert.equal(shE('git status --porcelain'), '', 'project.json alone is not kept');
  });

  test('opencode starts without a first message; --think-model wins over --model', async () => {
    const { R, sh } = repo('design-model');
    assert.equal(await session('design', R, 'DESIGN.md=d', ['--think-model', 'x/think']), 0);
    assert.equal(fs.readFileSync(join(T, 'fake-args'), 'utf8').trim(), '--standalone', 'no --prompt: the owner switches model before sending anything; no agent guide');
    assert.match(sh('git log -1 --format=%b'), /^Model: x\/think$/m);
  });

  test('harness design hides an existing AGENTS.md from the session and puts it back', async () => {
    const { R, sh, commit } = repo('design-agents');
    fs.writeFileSync(R + '/AGENTS.md', 'old guide'); sh('git init -q -b main'); commit('init');
    assert.equal(await session('design', R, 'DESIGN.md=d'), 0);
    assert.equal(fs.readFileSync(join(T, 'fake-args'), 'utf8').trim(), '--standalone', 'the session did not see AGENTS.md');
    assert.equal(fs.readFileSync(R + '/AGENTS.md', 'utf8'), 'old guide');
    assert.equal(sh('git show --name-only --format= HEAD').trim(), 'DESIGN.md');
    assert.equal(sh('git status --porcelain'), '');
  });

  test('harness discuss keeps only discussion.md', async () => {
    const { R, sh, commit } = repo('discuss-session');
    fs.writeFileSync(R + '/DESIGN.md', 'd'); fs.writeFileSync(R + '/AGENTS.md', 'an earlier guide'); sh('git init -q -b main'); commit('init');
    assert.equal(await session('discuss', R, 'discussion.md=@prompt;DESIGN.md=changed'), 0);
    assert.equal(fs.readFileSync(join(T, 'fake-args'), 'utf8').trim(), '--standalone', 'the session sees no agent guide');
    assert.equal(fs.readFileSync(R + '/AGENTS.md', 'utf8'), 'an earlier guide', 'put back afterwards');
    assert.equal(sh('git log --format=%s').trim(), 'Discussion of the design\ninit');
    assert.equal(sh('git log -1 --format=%s').trim(), 'Discussion of the design');
    assert.equal(fs.readFileSync(R + '/discussion.md', 'utf8').trim(), '# Discussion of the design');
    assert.equal(fs.readFileSync(R + '/DESIGN.md', 'utf8'), 'd');
    assert.equal(sh('git status --porcelain'), '');
  });
}
