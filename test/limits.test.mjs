// limits.test.mjs - "budget +24h" and "growth 3x" notes: counted whenever
// the runner takes them, and ending only the pause their limit caused.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, utimesSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { execFileSync } from 'node:child_process';
import { parseNote } from '../lib/inbox.mjs';
import { cleanNote, noteTemplate } from '../lib/watch-notes.mjs';
import { Runner } from '../lib/runner/main.mjs';

process.env.HARNESS_PAUSE_POLL_SECONDS = '0.02';

test('"budget +24h", "growth 3x" or both are a limits note; a sentence is not', () => {
  const p = (t) => { const n = parseNote(t); return [n.control, n.budgetAddHours, n.growthFactor]; };
  assert.deepEqual(p('budget +24h\n'), ['limits', 24, null]);
  assert.deepEqual(p('Budget +1.5 hours.\n'), ['limits', 1.5, null]);
  assert.deepEqual(p('growth 3x\n'), ['limits', null, 3]);
  assert.deepEqual(p('budget +24h growth 3x\n'), ['limits', 24, 3]);
  assert.deepEqual(p('growth 3x, budget +24h\n'), ['limits', 24, 3]);
  assert.deepEqual(p('continue budget +24h\n'), ['continue', 24, null]);
  for (const t of ['budget the food better\n', 'budget +24h of food per colony\n', 'growth 3x faster please\n', 'budget\n']) assert.deepEqual(p(t), [null, null, null], t);
  assert.equal(cleanNote('budget +24h\n'), 'budget +24h\n');
  assert.match(noteTemplate('note'), /"budget \+10h"/);
});

// A run with 10 h of budget (twice the planned 5 h), `used` hours of it used,
// and `added` tasks beyond the one planned.
function project({ used = 9, added = 0 } = {}) {
  const root = mkdtempSync(join(tmpdir(), 'limits-'));
  const git = (...a) => execFileSync('git', ['-C', root, ...a], { encoding: 'utf8' });
  git('init', '-q', '-b', 'm/run-1'); git('config', 'user.name', 't'); git('config', 'user.email', 't@t');
  for (const d of ['run', 'inbox']) mkdirSync(join(root, d), { recursive: true });
  writeFileSync(join(root, '.gitignore'), 'inbox/\nlogs/\nscratch/\n');
  const ev = ['-\tplanned\ttasks=1;hours=5', `-\tphase\tphase=plan;secs=${used * 3600}`, ...Array.from({ length: added }, (_, i) => `t${String(i + 2).padStart(3, '0')}\tadded\tsource=replan`)];
  writeFileSync(join(root, 'run/state.tsv'), ev.map((e) => `2026-12-30T00:00:00Z\t${e}\n`).join(''));
  git('add', '-A'); git('commit', '-qm', 'init');
  const r = new Runner(root, { model: 'x/y', thinkModel: 'x/y' });
  const said = [];
  r.branch = 'm/run-1'; r.settings = {}; r.say = (m) => said.push(m); r.banner = () => {}; r.push = () => {};
  const note = (name, text) => { const f = join(root, 'inbox', name); writeFileSync(f, text); const at = new Date(Date.now() - 60000); utimesSync(f, at, at); };
  const has = (e, detail) => r.events().some((x) => x.event === e && x.detail === detail);
  return { root, git, r, said, note, has, hours: () => r.currentLimits().budget.limitHours };
}
const soon = (p) => Promise.race([p.then(() => 'resumed'), new Promise((r) => setTimeout(() => r('paused'), 700))]);

for (const line of ['budget +24h', 'continue budget +24h']) {
  test(`"${line}" counts while the run is going, once`, () => {
    const { root, git, r, said, note, hours } = project();
    note('a.md', `${line}\n`);
    r.takeInbox(); r.takeInbox();
    assert.equal(hours(), 34);
    assert.match(said.join('\n'), /budget \+24 h, now 34\.0 h \(9\.0 h used\)/);
    assert.equal(git('status', '--porcelain'), '', 'committed');
    assert.deepEqual(r.collectNotes(), [], 'not a note for the model');
    assert.ok(readFileSync(join(root, 'run/state.tsv'), 'utf8').includes('budgetAdd=24'));
  });
}

test('text below the limits goes to the model', () => {
  const { r, note } = project();
  note('a.md', 'budget +24h\nabout: t014\nTake your time over this one.\n');
  assert.deepEqual(r.collectNotes().map((n) => [n.about, n.text]), [['t014', 'Take your time over this one.']]);
});

test('a budget note ends a budget pause, once the limit is high enough', async () => {
  const { r, said, note, has, hours } = project({ used: 12 });
  note('a.md', 'budget +1h\n');
  const p = r.pause('budget', 'x');
  assert.equal(await soon(p), 'paused');
  assert.match(said.join('\n'), /Still paused/);
  note('b.md', 'budget +24h\n');
  await p;
  assert.equal(hours(), 35);
  assert.ok(has('resumed', 'after=budget;by=limits'));
});

test('any other pause goes on after a budget note, until "continue"', async () => {
  const { r, note, has, hours } = project();
  note('a.md', 'budget +24h\n');
  const p = r.pause('note', 'x');
  assert.equal(await soon(p), 'paused');
  note('b.md', 'continue\n');
  await p;
  assert.equal(hours(), 34);
  assert.ok(has('resumed', 'after=note;by=continue'));
});

test('"continue" counts its own hours once, and extends the limit by itself only when needed', async () => {
  const own = project({ used: 12 });
  own.note('a.md', 'continue budget +24h\n');
  await own.r.pause('budget', 'x');
  assert.equal(own.hours(), 34);
  const both = project({ used: 12 });
  both.note('a.md', 'budget +24h\n'); both.note('b.md', 'continue\n');
  await both.r.pause('budget', 'x');
  assert.equal(both.hours(), 34, 'no 20% on top');
  const bare = project({ used: 12 });
  bare.note('a.md', 'continue\n');
  await bare.r.pause('budget', 'x');
  assert.equal(bare.hours(), 12, '20% of the 10 h');
});

test('"growth 3x" ends a growth pause', async () => {
  const { r, note, has } = project({ added: 8 });
  assert.equal(r.currentLimits().growth.over, true);
  note('a.md', 'growth 10x\n');
  await r.pause('growth', 'x');
  assert.equal(r.currentLimits().growth.limit, 10);
  assert.ok(has('resumed', 'after=growth;by=limits'));
});

test('hours given since then survive "redo from"', async () => {
  const { root, git, r, note, hours } = project();
  const base = git('rev-parse', 'HEAD').trim();
  r.event('t001', 'started', `base=${base}`); r.commit('start');
  note('a.md', 'budget +24h\n');
  r.takeInbox();
  await r.rewind('t001', []);
  assert.equal(hours(), 34);
  assert.equal(readFileSync(join(root, 'run/state.tsv'), 'utf8').match(/budgetAdd/g).length, 1);
});
