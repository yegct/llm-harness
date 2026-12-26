// watch-notes.mjs - writing inbox notes from `harness watch`.
//
// A note is written in the person's editor ($EDITOR, else nano; with
// neither, harness watch refuses), in a temporary file outside the project,
// from a template whose instructions sit below a scissors line and are
// removed. The finished note goes into inbox/ in one step (a hidden .tmp
// file renamed into place), so the runner never sees half of one. The
// format is the one inbox/README.md describes (lib/inbox.mjs parses it).

import { writeFileSync, readFileSync, renameSync, mkdirSync, mkdtempSync, rmSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { spawnSync } from 'node:child_process';
import { parseNote } from './inbox.mjs';

export const SCISSORS = '# ------------------------ >8 ------------------------';

const comment = (text) => text.split('\n').map((l) => (l ? `# ${l}` : '#')).join('\n');

// The text the editor opens with. kind: 'answer', 'guide' (for guidance.task,
// the task in progress) or 'note'.
export function noteTemplate(kind, { questions = [], tasks = [], guidance = null } = {}) {
  if (kind === 'guide') {
    return [
      `guide ${guidance.task}`, '', '', SCISSORS,
      '# Everything from the line above down is removed.',
      '# Write your guidance above, below the first line, which names the',
      `# task in progress: ${guidance.task}${guidance.title ? `, ${guidance.title}` : ''}.`,
      '# If the model is implementing it, it gets this once its current step',
      '# is done, and carries on in the same session; otherwise the task\'s',
      '# next session gets it. So does every later attempt.',
      '# The locked checks still count; the model is told to dispute one that',
      '# contradicts your guidance.',
      '',
    ].join('\n');
  }
  if (kind === 'answer') {
    const q = questions[0];
    const others = questions.slice(1).map((x) => x.id);
    return [
      `answer: ${q ? q.id : 'Q001'}`, '', '', SCISSORS,
      '# Everything from the line above down is removed.',
      '# Write your answer above, below the first line, which says which',
      `# question it answers${others.length ? ` (change the number to answer another: ${others.join(', ')})` : ''}.`,
      '# The runner takes the note at the next task boundary.',
      ...questions.flatMap((x) => ['#', comment(`${x.title}\n\n${x.body}`)]),
      '',
    ].join('\n');
  }
  return [
    'about: general', '', '', SCISSORS,
    '# Everything from the line above down is removed.',
    '# Write your note above. Its first line says what it is about:',
    '#   about: general      the whole project',
    `#   about: t014         one task${tasks.length ? ` (pending: ${tasks.join(', ')})` : ''}`,
    '# To go back to just before a task and replan from there, put',
    '# "redo from t014" as the very first line, above "about:".',
    '# To guide whoever is implementing a task right now, make the first line',
    '# "guide t014" (instead of "about:"): it gets the note once its current',
    '# step is done, and later attempts get it too.',
    '# To resume a paused run with more room, the first line can be',
    '# "continue budget +10h", "continue growth 3x" or both.',
    '# The runner takes any other note at the next task boundary (never in',
    '# the middle of a task); a paused run looks once a minute.',
    '',
  ].join('\n');
}

// What the person wrote: the text above the scissors line, trimmed; null
// when that says nothing (no text, no control, no redo).
export function cleanNote(text) {
  const i = text.indexOf(SCISSORS);
  const kept = (i >= 0 ? text.slice(0, i) : text).replace(/\r\n/g, '\n').replace(/[ \t]+$/gm, '').trim();
  if (!kept) return null;
  const n = parseNote(kept);
  if (!n.control && !n.redoFrom && !n.text) return null;
  return `${kept}\n`;
}

// A new name each time: 20261207-131000-answer-q003.md.
export function noteName(label, now = new Date()) {
  const p = (x) => String(x).padStart(2, '0');
  const stamp = `${now.getFullYear()}${p(now.getMonth() + 1)}${p(now.getDate())}-${p(now.getHours())}${p(now.getMinutes())}${p(now.getSeconds())}`;
  return `${stamp}-${label.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '')}.md`;
}

// Put a note into inbox/ in one step. Returns its path, relative to root.
export function writeNote(root, name, text) {
  const dir = join(root, 'inbox');
  mkdirSync(dir, { recursive: true });
  let final = name, n = 2;
  while (existsSync(join(dir, final))) final = name.replace(/\.md$/, `-${n++}.md`);
  const tmp = join(dir, `.${final}.tmp`);
  writeFileSync(tmp, text);
  renameSync(tmp, join(dir, final));
  return join('inbox', final);
}

// The editor to use: $EDITOR, else nano if it is installed. { cmd } or { error }.
export function findEditor(env = process.env) {
  if (env.EDITOR && env.EDITOR.trim()) return { cmd: env.EDITOR.trim() };
  const r = spawnSync('sh', ['-c', 'command -v nano'], { encoding: 'utf8', env });
  if (r.status === 0 && r.stdout.trim()) return { cmd: 'nano' };
  return { error: '$EDITOR is not set and nano is not installed, so no note can be written here. Set EDITOR (for example in ~/.bashrc) and start harness watch again.' };
}

// Open the template in the editor (which takes over the terminal) and
// return what was saved, or { error }.
export function editInEditor(editor, template) {
  const dir = mkdtempSync(join(tmpdir(), 'harness-note-'));
  const file = join(dir, 'note.md');
  try {
    writeFileSync(file, template);
    // Through sh, so an EDITOR with arguments ("code --wait") works.
    const r = spawnSync('sh', ['-c', `${editor} "$1"`, 'sh', file], { stdio: 'inherit' });
    if (r.error) return { error: `could not start the editor: ${r.error.message}` };
    if (r.status !== 0) return { error: `the editor (${editor}) exited with status ${r.status}; nothing was written` };
    return { text: readFileSync(file, 'utf8') };
  } finally { rmSync(dir, { recursive: true, force: true }); }
}

// The pending task ids in worklist.md, for the note template.
export function pendingTaskIds(root) {
  try { return [...readFileSync(join(root, 'worklist.md'), 'utf8').matchAll(/^## (t\d{3}[a-e]?):/gm)].map((m) => m[1]); } catch { return []; }
}

export const CONTROLS = {
  continue: { line: 'continue', ask: 'Send "continue"? y sends it, any other key cancels. A run paused mid-session resumes within seconds; one paused at a task boundary within about a minute and a half.' },
  pause: { line: 'pause', ask: 'Send "pause"? y sends it, any other key cancels. The run pauses once the model\'s current step is done (usually within a few minutes), keeping its work; c continues it.' },
  'wrap up': { line: 'wrap up', ask: 'Send "wrap up"? y sends it, any other key cancels. The run finishes only what a coherent ending needs, then builds and reports.' },
  stop: { line: 'stop', ask: 'Send "stop"? y sends it, any other key cancels. The run stops at the next task boundary, after committing what is done.' },
};
