import { enforce, allowlist, matches } from '../lib/guard.mjs';
import { ensureInbox, takeNotes, parseNote, openQuestions } from '../lib/inbox.mjs';
import { execSync } from 'node:child_process';
import fs from 'node:fs';
const R = '/tmp/mech'; fs.rmSync(R, { recursive: true, force: true }); fs.mkdirSync(R + '/src', { recursive: true });
const sh = (c) => execSync(c, { cwd: R, encoding: 'utf8' });
fs.writeFileSync(R + '/DESIGN.md', 'design'); fs.writeFileSync(R + '/src/a.js', 'a'); fs.writeFileSync(R + '/.gitignore', 'scratch/\ninbox/\n');
sh('git init -q && git add -A && git -c user.name=t -c user.email=t@t commit -qm init');
const good = sh('git rev-parse HEAD').trim();
fs.writeFileSync(R + '/DESIGN.md', 'tampered'); fs.writeFileSync(R + '/src/a.js', 'changed'); fs.writeFileSync(R + '/src/b.js', 'new');
fs.mkdirSync(R + '/run'); fs.writeFileSync(R + '/run/state.tsv', 'fake'); fs.mkdirSync(R + '/scratch'); fs.writeFileSync(R + '/scratch/x', 'kept');
sh('git add -A && git -c user.name=t -c user.email=t@t commit -qm sneaky');
fs.writeFileSync(R + '/LESSONS.md', 'lesson');
console.log(enforce(R, good, allowlist('implement', 't001')));
console.log('DESIGN:', fs.readFileSync(R + '/DESIGN.md', 'utf8'), '| a.js:', fs.readFileSync(R + '/src/a.js', 'utf8'), '| b.js exists:', fs.existsSync(R + '/src/b.js'), '| run/state:', fs.existsSync(R + '/run/state.tsv'), '| scratch kept:', fs.existsSync(R + '/scratch/x'), '| HEAD back:', sh('git rev-parse HEAD').trim() === good);
console.log(matches('tasks/*.md', 'tasks/a.md'), matches('tasks/*.md', 'tasks/x/a.md'), matches('src/**', 'src/x/y.js'));
ensureInbox(R);
fs.writeFileSync(R + '/inbox/n1.md', 'redo from t014\nabout: t014\nGo back.'); fs.utimesSync(R + '/inbox/n1.md', new Date(Date.now() - 60000), new Date(Date.now() - 60000));
fs.writeFileSync(R + '/inbox/fresh.md', 'still typing'); fs.writeFileSync(R + '/inbox/.n1.md.swp', 'x');
console.log(takeNotes(R), fs.readdirSync(R + '/inbox'), fs.readdirSync(R + '/feedback'));
console.log(parseNote('continue budget +40h growth 3x\n'), parseNote('\nwrap up'), parseNote('answer: Q003\nUse metres.'));
fs.writeFileSync(R + '/questions.md', '# Questions\n\n## Q001: Units\nDefault: metres\n\n## Q002: Sky\nDefault: blue\nStatus: answered (feedback/001)\n');
console.log(openQuestions(R));

// "harness discuss" creates the inbox in a project with no .gitignore yet: it
// must be ignored locally, so the guard keeps it and the tree stays clean.
{
  const assert = (await import('node:assert/strict')).default;
  const D = R + '-discuss'; fs.rmSync(D, { recursive: true, force: true }); fs.mkdirSync(D);
  const shD = (c) => execSync(c, { cwd: D, encoding: 'utf8' });
  fs.writeFileSync(D + '/DESIGN.md', 'design');
  shD('git init -q && git add -A && git -c user.name=t -c user.email=t@t commit -qm init');
  const goodD = shD('git rev-parse HEAD').trim();
  ensureInbox(D); ensureInbox(D);
  fs.writeFileSync(D + '/discussion.md', 'notes'); fs.writeFileSync(D + '/stray.md', 'x');
  const g = enforce(D, goodD, ['discussion.md']);
  assert.deepEqual(g.reverted, ['stray.md']);
  assert.ok(fs.existsSync(D + '/inbox/README.md'), 'inbox/README.md survives the guard');
  assert.equal(shD('git status --porcelain'), '?? discussion.md\n');
  assert.equal(fs.readFileSync(D + '/.git/info/exclude', 'utf8').split('\n').filter((l) => l === 'inbox/').length, 1);
  console.log('discuss inbox: ok');
}
