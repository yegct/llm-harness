// fake-model.mjs - a scripted stand-in for the model, for end-to-end tests
// of the runner (used through test/fake-opencode with FAKE_SCRIPT).
//
// Scenario:
//   planning: t001 (cube page), t002, t003.
//   The owner's note, sent during the pause after planning, goes to a
//   replanning before t001 is planned; it runs out of time, so the note is
//   handed to t001's replanning, which adds t004. t004's plan locks a wrong check; the implementer disputes it, the
//   dispute is upheld (its first correction is invalid, so the judge is asked again) and the corrected check passes.
//   t002 passes but is sent back once, then accepted.
//   t003 fails twice, the rethink changes approach, it fails again and is
//   split into t003a and t003b; t003a passes; t003b goes the same way, but
//   as a piece it is skipped in the end.
//   Final review round 1 adds t005; round 2 says done. Showcase: two views.
//   Reopened for a tweak (t006): its final review says done at once.
import { readFileSync, writeFileSync, mkdirSync, existsSync, cpSync, appendFileSync } from 'node:fs';
import { join, basename } from 'node:path';

const FIXTURE = new URL('../fixtures/hello/src', import.meta.url).pathname;
const H = new URL('../bin/harness', import.meta.url).pathname;

function block(id, title, deps = 'none', est = 2, extra = '') {
  return `## ${id}: ${title}\n\nEstimate: ${est} h\nDepends on: ${deps}\n\nMake window.__demo.${id} true and keep everything else working.${extra}\n`;
}
function checksFor(id) {
  if (id === 't001') {
    return { views: [{ name: 'spun', actions: [{ step: 2 }], probes: [{ label: 'cube turned 1 radian', js: 'window.__demo.rotation()', min: 0.99, max: 1.01 }],
      regions: [{ label: 'cube drawn', x0: 0.45, y0: 0.4, x1: 0.55, y1: 0.6, meanMin: [60, null, null] }], keep: true }] };
  }
  return { views: [{ name: `has-${id}`, probes: [{ label: `${id} flag`, js: `window.__demo.${id} === true`, truthy: true }], keep: true }] };
}

export default async function ({ prompt, message, cwd, step, sh, files }) {
  if (/READY/.test(message)) return step('READY');
  if (/colour is the circle/.test(message)) return step(files.length ? 'circle=orange, background=blue' : 'I see no image');
  const head = prompt.split('\n')[0];
  const w = (rel, text) => { mkdirSync(join(cwd, rel, '..'), { recursive: true }); writeFileSync(join(cwd, rel), text); };
  const count = (key) => { const f = join(cwd, 'scratch', `fake-${key}`); const n = existsSync(f) ? Number(readFileSync(f, 'utf8')) + 1 : 1; mkdirSync(join(cwd, 'scratch'), { recursive: true }); writeFileSync(f, String(n)); return n; };
  let m;
  if (/plan the project/.test(head)) {
    w('approach.md', '# Approach\n\nA cube. Done means: every flag is set.\n');
    w('worklist.md', `# Worklist\n\n${block('t001', 'Cube page')}\n${block('t002', 'Flag two', 't001')}\n${block('t003', 'Flag three', 't002', 4)}`);
    w('questions.md', '# Questions\n\n## Q001: Cube colour\n\nDefault: normal colours.\nWould change: the material.\n');
    return step('planned');
  }
  if ((m = head.match(/plan task (t\d{3}[a-e]?)/))) {
    const id = m[1];
    w(`tasks/${id}/plan.md`, `Plan for ${id}.\n`);
    w(`tasks/${id}/checks.json`, JSON.stringify(checksFor(id), null, 2));
    // The follow-up task deliberately slows the cube, which invalidates t001's kept view: retire it.
    if (id === 't004') w(`tasks/${id}/retire.json`, JSON.stringify([{ view: 't001-spun', quote: 'halve the rotation speed', reason: 't004 deliberately halves the rotation speed that this view measures' }]));
    // ... and a wrong check, which no correct implementation can pass.
    if (id === 't004') w(`tasks/${id}/checks.json`, JSON.stringify({ views: [{ name: 'has-t004', probes: [{ label: 't004 flag', js: 'window.__demo.t004 === false', truthy: true }], keep: true }] }, null, 2));
    // One draft check from inside a session is enough; each costs seconds.
    if (id === 't001') sh(`${H} check --draft tasks/${id}/checks.json || true`);
    return step(`planned ${id}`);
  }
  if ((m = head.match(/implement task (t\d{3}[a-e]?) \(attempt (\d+)/))) {
    const [, id, n] = m;
    appendFileSync(join(cwd, `tasks/${id}/attempt-log.md`), `- attempt ${n}: started\n`);
    const fail = (id === 't003') || (id === 't003b');
    if (id === 't001') { cpSync(FIXTURE, join(cwd, 'src'), { recursive: true }); }
    else if (!fail) appendFileSync(join(cwd, 'src/main.js'), `\nwindow.__demo.${id} = true;\n`);
    if (id === 't004') writeFileSync(join(cwd, 'src/main.js'), readFileSync(join(cwd, 'src/main.js'), 'utf8').replace('simTime * 0.5', 'simTime * 0.25'));
    else appendFileSync(join(cwd, 'src/main.js'), `\n// ${id} attempt ${n}: not working\n`);
    // The runner checks every attempt itself; one in-session check is enough.
    const out = id === 't001' ? sh(`${H} check || true`) : '';
    if (!fail) w(`tasks/${id}/changes.md`, `Set the ${id} flag.\n`);
    if (id === 't004' && n === '1') w(`tasks/${id}/check-dispute.md`, 'View has-t004, probe "t004 flag": it demands the flag be false, but the task is to set it true.\n');
    if (id === 't002' && n === '2') writeFileSync(join(cwd, 'LESSONS.md'), '# Lessons\n\n- Flags live on window.__demo.\n- (machine) The fake GPU draws flags\n  in fake colours.\n- Another lesson.\n');
    return step(`implemented ${id}: ${out.split('\n').filter((l) => l.startsWith('RESULT')).join(' ')}`);
  }
  if ((m = head.match(/judge task (t\d{3}[a-e]?)/))) {
    const id = m[1];
    const sendBack = id === 't002' && /-verdict-1$/.test(cwd);
    // One "Retirement N: keep" line per retirement the runner lists.
    const retired = existsSync(join(cwd, 'retired.md')) ? [...readFileSync(join(cwd, 'retired.md'), 'utf8').matchAll(/^## Retirement (\d+)/gm)].map((x) => `Retirement ${x[1]}: keep\n`).join('') : '';
    w('shape.md', 'Object: none\n');
    w('verdict.md', sendBack ? 'Verdict: send back\n\nThe flag is set but the cube looks too small.\n' : `Verdict: accept\n\nLooks right (${files.length} screenshots).\nAttached: ${files.map((f) => basename(f)).join(', ')}\n${retired}`);
    return step('judged');
  }
  if (/reopen the finished run/.test(head)) {
    const next = prompt.match(/The next free ID is \*\*(t\d{3})\*\*/)[1];
    w('worklist.md', `# Worklist\n\n${block(next, 'Tweak flag', 'none', 1)}`);
    w('run/reopen-2.md', `The tweak note became ${next}.\n`);
    return step('reopened');
  }
  if ((m = head.match(/judge a check dispute for task (t\d{3}[a-e]?)/))) {
    const id = m[1];
    // The first ruling's correction is invalid; asked again, it is fixed.
    if (!/the correction can't be applied/.test(prompt)) w(`tasks/${id}/checks-proposed.json`, '{"views": "not a list"}\n');
    else w(`tasks/${id}/checks-proposed.json`, JSON.stringify(checksFor(id), null, 2));
    w(`tasks/${id}/dispute.md`, 'Decision: correct the check\n\nThe probe asked for the opposite of the task.\n');
    return step('dispute judged');
  }
  if (/# Session: replan /.test(head)) {
    const record = prompt.match(/Write a few lines in `([^`]+)`/)[1];
    const next = prompt.match(/the next free ID is\s+\*\*(t\d{3})\*\*/)[1];
    // The first replanning with the owner's note (the one at the boundary
    // before t001) runs out of time.
    if (/keep the background dark/.test(prompt) && !/handed over again/.test(prompt)) { await new Promise((r) => setTimeout(r, 40000)); return step('too slow'); }
    if (/\(handed over again\)/.test(prompt)) {
      const wl = readFileSync(join(cwd, 'worklist.md'), 'utf8');
      w('worklist.md', `${wl.trimEnd()}\n\n${block(next, 'Follow-up flag', 'none', 1, ' Also halve the rotation speed of the cube.')}`);
    }
    w(record, 'Replanned.\n');
    return step('replanned');
  }
  if ((m = head.match(/split task (t\d{3})/))) {
    const id = m[1];
    const wl = readFileSync(join(cwd, 'worklist.md'), 'utf8');
    const rest = wl.split(/^(?=## )/m).filter((b) => b.startsWith('## ') && !b.startsWith(`## ${id}:`)).join('\n');
    w('worklist.md', `# Worklist\n\n${block(`${id}a`, 'Piece a', 'none', 1)}\n${block(`${id}b`, 'Piece b', `${id}a`, 1)}\n${rest}`);
    w(`tasks/${id}/split.md`, 'Too big.\n');
    return step('split');
  }
  if ((m = head.match(/rethink task (t\d{3}[a-e]?)/))) {
    w(`tasks/${m[1]}/rethink.md`, 'Decision: change approach\n\nTry harder.\n');
    return step('rethought');
  }
  if ((m = head.match(/final review \(round (\d)/))) {
    const round = m[1];
    const next = prompt.match(/starting at ID\s+\*\*(t\d{3})\*\*/)[1];
    // The reopened segment (its tweak task is in progress.md) is done at once:
    // the original run already covered a round that asks for more work.
    const reopened = existsSync(join(cwd, 'progress.md')) && /Tweak flag/.test(readFileSync(join(cwd, 'progress.md'), 'utf8'));
    // The attachments' names, so the e2e test can see what was attached.
    const attached = `\nAttached: ${files.map((f) => basename(f)).join(', ')}\n`;
    if (round === '1' && !reopened) {
      w('final-review.md', `Result: more work\n\nOne more flag.\n${attached}`);
      w('worklist.md', `# Worklist\n\n${block(next, 'Last flag', 'none', 1)}`);
    } else w('final-review.md', `Result: done\n\nAll there.\n${attached}`);
    return step(`final review ${round}`);
  }
  if (/# Session: showcase/.test(head)) {
    w('showcase/views.json', JSON.stringify({ views: [{ name: 'overview' }, { name: 'turned', actions: [{ step: 1 }] }] }));
    w('showcase/notes.md', '- overview: the cube\n- turned: after a second\n');
    return step('showcase');
  }
  return step(`fake model: unknown session: ${head}`);
}
