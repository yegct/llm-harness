// fake-model2.mjs - a second scripted model, for the runner's less common
// paths: the guard (forbidden edits and commits), banking, the time limit
// and a split decided by the rethink, guidance sent to a session as it
// works, a rewind requested by a note, a stop note, a pause in the middle of
// a session, and resuming after an interrupt, during a review and during a
// check dispute (driven by test/e2e2.sh).
import { readFileSync, writeFileSync, mkdirSync, existsSync, cpSync, appendFileSync, utimesSync } from 'node:fs';
import { join } from 'node:path';

const FIXTURE = new URL('../fixtures/hello/src', import.meta.url).pathname;
const H = new URL('../bin/harness', import.meta.url).pathname;
const block = (id, title, deps = 'none', est = 2) => `## ${id}: ${title}\n\nEstimate: ${est} h\nDepends on: ${deps}\n\nSet window.__demo.${id}.\n`;
const checksFor = (id) => (id === 't001'
  ? { views: [{ name: 'spun', actions: [{ step: 2 }], probes: [{ label: 'turned', js: 'window.__demo.rotation()', min: 0.99, max: 1.01 }], keep: true }] }
  : { views: [{ name: `has-${id}`, probes: [{ label: `${id} flag`, js: `window.__demo.${id} === true`, truthy: true }], keep: true }] });

export default async function ({ prompt, message, cwd, step, sh }) {
  if (/READY/.test(message)) return step('READY');
  if (/colour is the circle/.test(message)) return step('circle=orange, background=blue');
  const head = prompt.split('\n')[0];
  const w = (rel, text) => { mkdirSync(join(cwd, rel, '..'), { recursive: true }); writeFileSync(join(cwd, rel), text); };
  const once = (key) => { const f = join(cwd, 'scratch', `once-${key}`); if (existsSync(f)) return false; mkdirSync(join(cwd, 'scratch'), { recursive: true }); writeFileSync(f, '1'); return true; };
  const note = (name, text) => { mkdirSync(join(cwd, 'inbox'), { recursive: true }); const f = join(cwd, 'inbox', name); writeFileSync(f, text); const old = new Date(Date.now() - 120000); utimesSync(f, old, old); };
  let m;
  if (/plan the project/.test(head)) {
    w('approach.md', '# Approach\n\nDone: all flags.\n');
    w('worklist.md', `# Worklist\n\n${block('t001', 'Cube')}\n${block('t002', 'Two', 't001')}\n${block('t003', 'Three', 't002')}\n${block('t004', 'Four')}`);
    return step('planned');
  }
  if ((m = head.match(/plan task (t\d{3}[a-e]?)/))) {
    w(`tasks/${m[1]}/checks.json`, JSON.stringify(checksFor(m[1])));
    // t004's planner writes valid checks, then runs out of time before plan.md.
    if (m[1] === 't004' && once('t004-slow-plan')) { await new Promise((r) => setTimeout(r, 30000)); return step('still thinking'); }
    w(`tasks/${m[1]}/plan.md`, 'plan\n');
    return step('planned task');
  }
  if ((m = head.match(/implement task (t\d{3}[a-e]?)/))) {
    const id = m[1];
    if (id === 't001') {
      cpSync(FIXTURE, join(cwd, 'src'), { recursive: true });
      sh(`${H} check`); // passes: banked
      appendFileSync(join(cwd, 'src/main.js'), '\nlet broken = ;\n'); // then break it
      writeFileSync(join(cwd, 'DESIGN.md'), 'tampered design\n');
      sh('git add -A && git -c user.name=m -c user.email=m@m commit -qm "model commit"');
      return step('t001 done (then broken)');
    }
    if (id === 't002') { await new Promise((r) => setTimeout(r, 30000)); return step('slow'); }
    if (id === 't004' && once('t004-slow')) { await new Promise((r) => setTimeout(r, 12000)); }
    // t003's first attempt asks for a pause, then keeps working step by step
    // until the runner stops it; e2e2.sh sends "continue" and the session
    // resumes (with --session), getting on with the task as below.
    if (id === 't003' && once('pause-note')) {
      note('pause.md', 'pause\n');
      for (let i = 0; i < 120; i++) { await new Promise((r) => setTimeout(r, 500)); step(`working, step ${i + 1}`); }
      return step('never paused');
    }
    // t002a's first attempt gets guidance from the owner while it works: the
    // runner stops it after a step and carries on with the note.
    if (id === 't002a' && once('guide-note')) {
      note('guide.md', 'guide t002a\nSet the flag at the end of main.js.\n');
      for (let i = 0; i < 120; i++) { await new Promise((r) => setTimeout(r, 500)); step(`working, step ${i + 1}`); }
      return step('never guided');
    }
    if (/sent guidance for this task/.test(message)) w(`scratch/guided-${id}`, `${process.argv.join(' ')}\n${message}\n`);
    if (/You were paused/.test(message)) w(`scratch/resumed-${id}`, `${process.argv.join(' ')}\n`);
    appendFileSync(join(cwd, 'src/main.js'), `\nwindow.__demo.${id} = true;\n`);
    if (id === 't003' && once('redo-note')) note('redo.md', 'redo from t002a\nabout: t002a\nRedo the second step.\n');
    // t002b's first attempt disputes its check; the first dispute session is
    // slow, so e2e2.sh can interrupt the runner while it is judged.
    if (id === 't002b' && once('t002b-dispute')) w('tasks/t002b/check-dispute.md', 'View has-t002b, probe "t002b flag": a test dispute.\n');
    if (id === 't004' && once('stop-note')) note('stop.md', 'stop\n');
    if (id === 't004' && once('long-lessons')) writeFileSync(join(cwd, 'LESSONS.md'), `# Lessons\n\n${'- a very long lesson that goes on and on.\n'.repeat(250)}`);
    w(`tasks/${id}/changes.md`, 'flag\n');
    return step(`implemented ${id}`);
  }
  if ((m = head.match(/judge a check dispute for task (t\d{3}[a-e]?)/))) {
    if (m[1] === 't002b' && once('t002b-slow-dispute')) await new Promise((r) => setTimeout(r, 12000));
    w(`tasks/${m[1]}/dispute.md`, 'Decision: the check stands\n\nIt measures what the task asks for.\n');
    return step('dispute judged');
  }
  if (/judge task/.test(head)) {
    // t003's first review is slow, so the test can interrupt the runner during it.
    if (/judge task t003/.test(head) && /-verdict-1$/.test(cwd) && !existsSync('/tmp/.fake2-t003-review-' + process.env.E2E_RUN_ID)) {
      writeFileSync('/tmp/.fake2-t003-review-' + process.env.E2E_RUN_ID, '1');
      await new Promise((r) => setTimeout(r, 12000));
    }
    w('shape.md', 'Object: none\n'); w('verdict.md', 'Verdict: accept\n'); return step('ok');
  }
  if (/# Session: replan /.test(head)) { w(prompt.match(/Write a few lines in `([^`]+)`/)[1], 'ok\n'); return step('replanned'); }
  if ((m = head.match(/rethink task (t\d{3})/))) { w(`tasks/${m[1]}/rethink.md`, 'Decision: split\n\nToo slow in one go.\n'); return step('rethought'); }
  if ((m = head.match(/split task (t\d{3})/))) {
    const id = m[1];
    const wl = readFileSync(join(cwd, 'worklist.md'), 'utf8');
    const rest = wl.split(/^(?=## )/m).filter((b) => b.startsWith('## ') && !b.startsWith(`## ${id}:`)).join('\n').replace(`Depends on: ${id}`, `Depends on: ${id}b`);
    w('worklist.md', `# Worklist\n\n${block(`${id}a`, 'A', 'none', 1)}\n${block(`${id}b`, 'B', `${id}a`, 1)}\n${rest}`);
    w(`tasks/${id}/split.md`, 'slow\n');
    return step('split');
  }
  if (/final review/.test(head)) { w('final-review.md', 'Result: done\n'); return step('done'); }
  if (/# Session: showcase/.test(head)) { w('showcase/views.json', JSON.stringify({ views: [{ name: 'overview' }] })); w('showcase/notes.md', '- overview\n'); return step('showcase'); }
  return step(`unknown: ${head}`);
}
