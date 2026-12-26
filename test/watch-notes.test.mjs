// watch-notes.test.mjs - notes written from `harness watch`: templates,
// cleaning, the one-step write, finding an editor, and the Inbox screen
// driven in a real terminal (util-linux `script`) with a scripted editor.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn, execFileSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, readdirSync, chmodSync, existsSync, symlinkSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { noteTemplate, cleanNote, noteName, writeNote, findEditor, SCISSORS } from '../lib/watch-notes.mjs';
import { parseNote, takeNotes } from '../lib/inbox.mjs';
import { loadData, render, inboxLines, paint } from '../lib/watch.mjs';

const HARNESS = new URL('../bin/harness', import.meta.url).pathname;
const SCRIPT = execFileSync('sh', ['-c', 'command -v script'], { encoding: 'utf8' }).trim();
const questions = [{ id: 'Q002', title: 'Q002: Units', body: 'Default: metres.' }, { id: 'Q003', title: 'Q003: Ship speed', body: 'Default: 9 u/s.' }];

function project() {
  const root = mkdtempSync(join(tmpdir(), 'notes-'));
  mkdirSync(join(root, 'run'), { recursive: true });
  mkdirSync(join(root, 'inbox'), { recursive: true });
  writeFileSync(join(root, 'run', 'state.tsv'), '# time\ttask\tevent\tdetail\n');
  writeFileSync(join(root, 'run', 'status.md'), '# Run status\n\n**PAUSED (budget)**\n');
  writeFileSync(join(root, 'inbox', 'README.md'), 'never a note\n');
  writeFileSync(join(root, 'worklist.md'), '# Worklist\n\n## t013a: Swells\n\nEstimate: 1 h\n\n## t011: Polish\n');
  writeFileSync(join(root, 'questions.md'), '# Questions\n\n## Q001: Old\n\nStatus: answered\nDefault: x\n\n## Q002: Units\n\nDefault: metres.\n\n## Q003: Ship speed\n\nDefault: 9 u/s.\n');
  return root;
}

test('an answer template answers the first open question and lists the others', () => {
  const t = noteTemplate('answer', { questions });
  assert.match(t, /^answer: Q002\n\n\n# -+ >8 -+\n/);
  assert.match(t, /change the number to answer another: Q003/);
  assert.match(t, /# Q003: Ship speed\n#\n# Default: 9 u\/s\./);
  assert.match(noteTemplate('note', { tasks: ['t013a', 't011'] }), /^about: general\n[\s\S]*pending: t013a, t011/);
});

test('only what is above the scissors line is sent, and an empty note is not', () => {
  const t = noteTemplate('answer', { questions });
  assert.equal(cleanNote(t), null, 'the untouched template says nothing');
  assert.equal(cleanNote(t.replace('answer: Q002\n\n', 'answer: Q003\n\nFaster: 12 u/s.  \n')), 'answer: Q003\n\nFaster: 12 u/s.\n');
  assert.equal(cleanNote(noteTemplate('note')), null);
  assert.equal(cleanNote(`continue budget +10h\n\n${SCISSORS}\n# x\n`), 'continue budget +10h\n', 'a control line alone is a note');
  assert.equal(cleanNote('redo from t014\nabout: t014\n'), 'redo from t014\nabout: t014\n');
  const n = parseNote(cleanNote(t.replace('answer: Q002\n\n', 'answer: Q002\n\nKilometres.\n')));
  assert.equal(n.answer, 'Q002'); assert.equal(n.text, 'Kilometres.');
});

test('notes get a new name each time and arrive whole', () => {
  const root = project();
  const at = new Date(2026, 11, 7, 13, 10, 5);
  assert.equal(noteName('answer-Q003', at), '20261207-131005-answer-q003.md');
  const a = writeNote(root, noteName('stop', at), 'stop\n');
  const b = writeNote(root, noteName('stop', at), 'stop\n');
  assert.deepEqual([a, b], ['inbox/20261207-131005-stop.md', 'inbox/20261207-131005-stop-2.md']);
  assert.deepEqual(readdirSync(join(root, 'inbox')).sort(), ['20261207-131005-stop-2.md', '20261207-131005-stop.md', 'README.md'], 'no .tmp file left behind');
  // The runner takes them as written (once 30 s old).
  const taken = takeNotes(root, Date.now() + 60000);
  assert.deepEqual(taken.map((t) => t.control), ['stop', 'stop']);
});

test('the editor is $EDITOR, else nano; with neither, no note is written', () => {
  assert.deepEqual(findEditor({ EDITOR: 'code --wait', PATH: process.env.PATH }), { cmd: 'code --wait' });
  const r = findEditor({ EDITOR: '', PATH: '/nonexistent' });
  assert.match(r.error, /\$EDITOR is not set and nano is not installed/);
  const empty = mkdtempSync(join(tmpdir(), 'path-'));
  writeFileSync(join(empty, 'nano'), '#!/bin/sh\n'); chmodSync(join(empty, 'nano'), 0o755);
  assert.deepEqual(findEditor({ PATH: `${empty}:/usr/bin:/bin` }), { cmd: 'nano' });
});

test('the Inbox screen lists open questions in full and waiting notes', () => {
  const root = project();
  writeFileSync(join(root, 'inbox', 'fog.md'), 'about: general\nMore fog, please.\n');
  writeFileSync(join(root, 'inbox', '.half.md.tmp'), 'not yet');
  const d = loadData(root);
  const view = { screen: 4, scroll: [0, 1, 2, 3, 4].map(() => ({ top: 0, follow: false })), expand: false };
  const text = render(d, view, 100, 40, Date.now(), false).lines.join('\n');
  assert.match(text, /Q002: Units\n {4}Default: metres\./);
  assert.match(text, /Q003: Ship speed/);
  assert.doesNotMatch(text, /Q001/);
  assert.match(text, /fog\.md {2}\d+ s old {2}about: general/);
  assert.doesNotMatch(text, /half/);
  assert.match(text, /a answer · n note · g guide · p pause · c continue · w wrap up · s stop/);
  assert.match(text, /2 open questions · 1 note waiting/);
});

// Drive `harness watch` in a pseudo-terminal: keys go in through `script`.
function runWatch(root, env, keys) {
  return new Promise((resolve) => {
    const child = spawn(SCRIPT, ['-qfec', `${HARNESS} watch`, '/dev/null'], { cwd: root, env: { ...process.env, ...env, TERM: 'xterm' }, stdio: ['pipe', 'pipe', 'pipe'] });
    let out = '';
    child.stdout.on('data', (d) => { out += d; });
    const kill = setTimeout(() => child.kill('SIGKILL'), 20000);
    child.on('close', (code) => { clearTimeout(kill); resolve({ code, out }); });
    let t = 1500;
    for (const k of keys) { setTimeout(() => child.stdin.write(k), t); t += 700; }
    setTimeout(() => child.stdin.end(), t + 500);
  });
}

test('in a terminal: answer a question in the editor, then send stop after a y', { timeout: 30000 }, async () => {
  const root = project();
  const bin = mkdtempSync(join(tmpdir(), 'editor-'));
  const editor = join(bin, 'fake-editor');
  // Writes the answer on the empty line under "answer: Q002".
  writeFileSync(editor, '#!/bin/sh\nsed -i "2s/^$/Kilometres, please./" "$1"\n');
  chmodSync(editor, 0o755);
  const r = await runWatch(root, { EDITOR: editor }, ['5', 'a', 's', 'n', 's', 'y', 'q']);
  assert.equal(r.code, 0, r.out.slice(-2000));
  const notes = readdirSync(join(root, 'inbox')).filter((f) => f !== 'README.md').sort();
  assert.equal(notes.length, 2, `notes: ${notes.join(', ')}`);
  const answer = notes.find((f) => f.endsWith('-answer-q002.md'));
  const stop = notes.find((f) => f.endsWith('-stop.md'));
  assert.ok(answer && stop, `notes: ${notes.join(', ')}`);
  assert.equal(readFileSync(join(root, 'inbox', answer), 'utf8'), 'answer: Q002\nKilometres, please.\n');
  assert.equal(readFileSync(join(root, 'inbox', stop), 'utf8'), 'stop\n');
  assert.match(r.out, /Nothing sent\./, 'the first s was answered n');
  assert.match(r.out, /Wrote inbox\/\S+-stop\.md/);
});

// t013a in progress, with these further events.
function guided(root, ...events) {
  writeFileSync(join(root, 'run', 'state.tsv'), ['started\test=1;title=Swells', 'locked\tx', ...events].map((e) => `2026-12-26T10:00:00Z\tt013a\t${e}\n`).join(''));
}

test('the Inbox screen shows what became of guidance for the task in progress', () => {
  const root = project();
  const inbox = () => inboxLines(loadData(root), paint(false), Date.parse('2026-12-26T10:05:00Z')).join('\n');
  assert.equal(loadData(root).guidance, null);
  assert.match(inbox(), /g {2}guide the task in progress \(none now/);
  guided(root, 'guided\tduring=implement-1;file=my fog.md', 'guidance\tfile=001-my-fog.md', 'guidance\tfile=002-later.md');
  writeFileSync(join(root, 'inbox', 'new.md'), 'guide t013a\nCalmer.\n');
  writeFileSync(join(root, 'inbox', 'sky.md'), 'about: general\nGrey.\n');
  const text = inbox();
  assert.match(text, /guidance for t013a, the task in progress/);
  assert.match(text, /my fog\.md {2}given to the model 5 min ago, during implement-1/);
  assert.doesNotMatch(text, /001-my-fog/, 'the same note, filed: not listed twice');
  assert.match(text, /002-later\.md {2}taken 5 min ago, for every session of t013a/);
  assert.match(text, /new\.md {2}waiting: goes to the model after its current step/);
  assert.match(text, /Other notes waiting[^\n]*\n {2}sky\.md [^\n]*\n\n/, 'listed once');
  // Not once it has ended, nor while its checks are being planned.
  guided(root, 'accepted\tattempt=1');
  assert.equal(loadData(root).guidance, null);
  writeFileSync(join(root, 'run', 'state.tsv'), '2026-12-26T10:00:00Z\tt013a\tstarted\tx\n');
  assert.equal(loadData(root).guidance, null);
});

test('in a terminal: g guides the task in progress, and is refused when there is none', { timeout: 30000 }, async () => {
  const bin = mkdtempSync(join(tmpdir(), 'editor-'));
  const editor = join(bin, 'fake-editor');
  writeFileSync(editor, '#!/bin/sh\nsed -i "2s/^$/Calmer swells./" "$1"\n');
  chmodSync(editor, 0o755);
  const root = project(), none = project();
  guided(root);
  const [r, r0] = await Promise.all([root, none].map((x) => runWatch(x, { EDITOR: editor }, ['5', 'g', 'q'])));
  const notes = readdirSync(join(root, 'inbox')).filter((f) => f !== 'README.md');
  assert.equal(notes.length, 1); assert.match(notes[0], /-guide-t013a\.md$/);
  const text = readFileSync(join(root, 'inbox', notes[0]), 'utf8');
  assert.equal(text, 'guide t013a\nCalmer swells.\n');
  assert.equal(parseNote(text).guide, 't013a');
  assert.match(r.out, /t013a gets it after the/);
  assert.deepEqual(readdirSync(join(none, 'inbox')), ['README.md']);
  assert.match(r0.out, /No task can be guided right now/);
});

test('in a terminal: p sends pause after a y', { timeout: 30000 }, async () => {
  const root = project();
  const r = await runWatch(root, {}, ['5', 'p', 'y', 'q']);
  assert.equal(r.code, 0, r.out.slice(-2000));
  assert.match(r.out, /Send "pause"\? y sends it/);
  const notes = readdirSync(join(root, 'inbox')).filter((f) => f.endsWith('-pause.md'));
  assert.equal(notes.length, 1, `notes: ${readdirSync(join(root, 'inbox')).join(', ')}`);
  assert.equal(readFileSync(join(root, 'inbox', notes[0]), 'utf8'), 'pause\n');
});

test('in a terminal: with no editor at all, writing a note is refused', { timeout: 30000 }, async () => {
  const root = project();
  // A PATH with only sh and node: no nano.
  const bin = mkdtempSync(join(tmpdir(), 'bin-'));
  symlinkSync(process.execPath, join(bin, 'node'));
  symlinkSync(execFileSync('sh', ['-c', 'command -v sh'], { encoding: 'utf8' }).trim(), join(bin, 'sh'));
  const r = await runWatch(root, { EDITOR: '', PATH: bin }, ['5', 'n', 'q']);
  assert.equal(r.code, 0, r.out.slice(-2000));
  assert.match(r.out.replace(/\x1b\[[0-9;?]*[A-Za-z]/g, ''), /\$EDITOR is not set and nano is not installed/);
  assert.ok(!existsSync(join(root, 'inbox', 'note.md')));
  assert.deepEqual(readdirSync(join(root, 'inbox')), ['README.md']);
});
