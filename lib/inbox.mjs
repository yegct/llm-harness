// inbox.mjs - notes from the person to the model, and the model's questions.
//
// The person drops one new file per note into inbox/ (ignored by git). At
// each task boundary the runner takes the finished notes, moves them into
// feedback/ (tracked) and hands them to the replanning session. A note is
// "finished" when it hasn't changed for 30 seconds (so a half-saved file
// isn't taken), and editor leftovers are ignored. The exception is a
// "guide t014" note, for the implementer of a task in progress: the runner
// takes it before that task's next step, or hands it over mid-session.

import { readdirSync, readFileSync, writeFileSync, mkdirSync, statSync, renameSync, existsSync } from 'node:fs';
import { join } from 'node:path';

export const INBOX_README = `# Inbox: notes for the model

Put **one new file per note** in this folder (any name ending in \`.md\` or
\`.txt\`). The runner picks up finished notes at the next task boundary
(never in the middle of a task, except a \`guide\` note: see below), moves
them into \`feedback/\` in the repository and commits them. Don't edit a note
once it has been picked up; write a new one. This README is never picked up.

## A note about the project

From the project folder, write the note in one go (the name is up to you;
make it new each time):

\`\`\`bash
cat > inbox/sky.md <<'EOF'
about: t014
The sky is too dark near the horizon; it should fade to a pale haze.
EOF
\`\`\`

The runner waits until a note has been unchanged for 30 seconds before
taking it, so writing it in an editor works too. Or use \`harness watch\`
from the project folder: its Inbox screen (5) writes notes, answers and
guidance for you.

- \`about:\` names the task the note is about (\`about: t014\`), or
  \`about: general\`. To answer one of the model's questions (in
  \`questions.md\`), write \`answer: Q003\` instead.
- Notes are **forward only**: the model adds, changes or drops pending tasks.
  It never undoes finished work because of a note, unless you ask:

\`\`\`bash
cat > inbox/redo-terrain.md <<'EOF'
redo from t014
about: t014
The terrain approach isn't working; go back to before t014 and try
a height map instead.
EOF
\`\`\`

  \`redo from t014\` as the **first line** lets the model roll the project
  back to just before t014 and replan from there. The abandoned work is kept
  on an archive branch.

## Guiding the task in progress

A task whose checks are locked doesn't see ordinary notes: they wait until
it ends. When it is going about things the wrong way, write to whoever is
implementing it, with \`guide\` and the task as the **first line**:

\`\`\`bash
cat > inbox/guide-fog.md <<'EOF'
guide t014
Stop tuning the fog density: the fog is drawn before the water, so no
value can work. Draw it in a pass after the water instead.
EOF
\`\`\`

- If the model is implementing the task, it gets the note once the step it
  is on is done, and carries on in the same session. Otherwise the note
  waits for the task's next step (a rethink, a split or the next attempt).
  Every later attempt gets it too (\`tasks/t014/guidance.md\`).
- The locked checks still count. If one contradicts your guidance, the
  model is told to dispute it, and a separate session can correct it.
- It is for the task in progress only. For any other task it is treated as
  an ordinary note about that task.

## Controlling the run

A note whose first line is one of these controls the runner, for example
\`echo continue > inbox/go.md\` (a paused run checks the inbox once a
minute):

- \`continue\`: resume a paused run. It may add limits on the same line:
  \`continue budget +40h\` (more hours), \`continue growth 3x\` (allow the
  worklist to grow to 3 times the initial plan), or both.
- \`budget +24h\`: give the run more hours; \`growth 3x\` allows a longer
  worklist, and one line may hold both. Neither needs the run to be paused:
  the runner counts them at the next task boundary. A run that is paused
  because it reached that limit carries on by itself once the new limit is
  high enough; any other pause goes on. Text below the line is passed on to
  the model as an ordinary note.
- \`wrap up\`: finish only what's needed for a coherent ending, then do the
  final build and report.
- \`pause\`: pause now, in the middle of a task. The model finishes the
  step it is on (one request to the model and its tool calls, usually a
  few minutes at most), then the session is stopped with its work kept as
  it is. \`continue\` resumes the same session where it left off (checked
  every few seconds); \`stop\` ends the run there, and the interrupted work
  is set aside when it restarts, as after Ctrl-C. Between sessions,
  \`pause\` pauses at the next task boundary. A pause lasts as long as the
  runner keeps running.
- \`stop\`: stop at the next task boundary, after committing what's done.
  (Ctrl-C in the runner's terminal also stops it, at once.)

A run started with \`--bare\` has no plan or tasks: it acts on these control
notes (a session is its "task") and only files any other note.
`;

// A control note the runner has already acted on in the middle of a session
// is renamed .held-<name>: hidden from everything but takeNotes, which files
// it at the next task boundary marked held, so it isn't acted on again.
const HELD = '.held-';
const isHeld = (name) => name.startsWith(HELD);
const IGNORED = (name) => name === 'README.md' || name.startsWith('.') || name.endsWith('~') || /\.(swp|swo|tmp|part)$/i.test(name) || name.startsWith('#');

// Create inbox/ with its README, ignored locally (.git/info/exclude) even
// before .gitignore lists it, so the guard and resets never remove it.
export function ensureInbox(root) {
  const exclude = join(root, '.git', 'info', 'exclude');
  if (existsSync(join(root, '.git'))) {
    const cur = existsSync(exclude) ? readFileSync(exclude, 'utf8') : '';
    if (!cur.split('\n').includes('inbox/')) {
      mkdirSync(join(exclude, '..'), { recursive: true });
      writeFileSync(exclude, `${cur}${cur && !cur.endsWith('\n') ? '\n' : ''}inbox/\n`);
    }
  }
  const dir = join(root, 'inbox');
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, 'README.md'), INBOX_README);
}

// "budget +24h", "growth 3x" or both, and nothing else on the line, so that a
// note such as "budget the food better" stays an ordinary one.
const BUDGET = 'budget \\+?\\d+(?:\\.\\d+)? ?h(?:(?:ou)?rs?)?';
const GROWTH = 'growth \\d+(?:\\.\\d+)? ?x';
const LIMITS = new RegExp(`^(?:${BUDGET}(?:(?:,| and)? ${GROWTH})?|${GROWTH}(?:(?:,| and)? ${BUDGET})?)\\.?$`);

// Parse a note's text. control is 'stop', 'pause', 'wrap-up', 'continue',
// 'limits' (more hours or growth, without resuming anything) or null.
// Returns { control, budgetAddHours, growthFactor, redoFrom, guide, about, answer, text }.
export function parseNote(text) {
  const lines = text.replace(/\r\n/g, '\n').split('\n');
  while (lines.length && lines[0].trim() === '') lines.shift();
  const note = { control: null, budgetAddHours: null, growthFactor: null, redoFrom: null, guide: null, about: null, answer: null };
  const first = (lines[0] || '').trim().toLowerCase();
  if (/^stop\.?$/.test(first)) { note.control = 'stop'; lines.shift(); }
  else if (/^pause\.?$/.test(first)) { note.control = 'pause'; lines.shift(); }
  else if (/^wrap[ -]?up\.?$/.test(first)) { note.control = 'wrap-up'; lines.shift(); }
  else if (/^continue\b/.test(first) || LIMITS.test(first)) {
    note.control = first.startsWith('continue') ? 'continue' : 'limits';
    const b = first.match(/budget \+?(\d+(?:\.\d+)?) ?h/); if (b) note.budgetAddHours = Number(b[1]);
    const g = first.match(/growth (\d+(?:\.\d+)?) ?x/); if (g) note.growthFactor = Number(g[1]);
    lines.shift();
  } else {
    const r = first.match(/^redo from (t\d{3}[a-e]?)\b/);
    if (r) { note.redoFrom = r[1]; lines.shift(); }
    const g = first.match(/^guide (t\d{3}[a-e]?)[.:]?$/);
    if (g) { note.guide = g[1]; lines.shift(); }
  }
  while (lines.length && lines[0].trim() === '') lines.shift();
  const a = (lines[0] || '').trim().match(/^(about|answer):\s*(\S+)/i);
  if (a) { note[a[1].toLowerCase()] = a[2]; lines.shift(); }
  // "about: Q003" is an answer too.
  if (note.about && /^Q\d+$/i.test(note.about)) { note.answer = note.about.toUpperCase(); note.about = null; }
  note.text = lines.join('\n').trim();
  return note;
}

// Take finished notes: move them to feedback/NNN-<name> and return them parsed.
// guide: take only the "guide" notes for this task, and leave the rest.
export function takeNotes(root, now = Date.now(), { guide = null } = {}) {
  const dir = join(root, 'inbox');
  if (!existsSync(dir)) return [];
  const fb = join(root, 'feedback');
  const names = readdirSync(dir).filter((n) => (isHeld(n) || !IGNORED(n)) && statSync(join(dir, n)).isFile()).sort();
  const out = [];
  for (const n of names) {
    const st = statSync(join(dir, n));
    const held = isHeld(n);
    if (!held && now - st.mtimeMs < 30000) continue;
    if (guide && parseNote(readFileSync(join(dir, n), 'utf8')).guide !== guide) continue;
    mkdirSync(fb, { recursive: true });
    const seq = readdirSync(fb).filter((f) => /^\d{3}-/.test(f)).length + 1;
    const safe = (held ? n.slice(HELD.length) : n).replace(/[^A-Za-z0-9._-]/g, '-').replace(/\.(txt|md)$/i, '');
    const dest = `feedback/${String(seq).padStart(3, '0')}-${safe}.md`;
    const text = readFileSync(join(dir, n), 'utf8');
    renameSync(join(dir, n), join(root, dest));
    out.push({ file: dest, ...parseNote(text), ...(held ? { held: true } : {}) });
  }
  return out;
}

// In the middle of a session: the first finished note in inbox/ whose control
// is one of `controls`, left where it is: { name, ...parsed note }, or null.
// A control note is finished once it ends with a line break (harness watch
// writes notes whole) or has been unchanged for 30 seconds.
export function peekControl(root, controls, now = Date.now()) {
  const dir = join(root, 'inbox');
  if (!existsSync(dir)) return null;
  for (const name of readdirSync(dir).filter((n) => !IGNORED(n)).sort()) {
    let st, text;
    try { st = statSync(join(dir, name)); if (!st.isFile()) continue; text = readFileSync(join(dir, name), 'utf8'); } catch { continue; }
    const note = parseNote(text);
    if (!controls.includes(note.control)) continue;
    if (text.endsWith('\n') || now - st.mtimeMs >= 30000) return { name, ...note };
  }
  return null;
}

// The "guide" notes for a task still in inbox/, left where they are:
// [{ name, text, held, finished }]. held: already handed to the implementer in
// the middle of its session. finished: unchanged for 30 seconds.
export function guideNotes(root, id, now = Date.now()) {
  const dir = join(root, 'inbox');
  if (!existsSync(dir)) return [];
  const out = [];
  for (const name of readdirSync(dir).filter((n) => isHeld(n) || !IGNORED(n)).sort()) {
    let st, note;
    try { st = statSync(join(dir, name)); if (!st.isFile()) continue; note = parseNote(readFileSync(join(dir, name), 'utf8')); } catch { continue; }
    if (note.guide === id) out.push({ name, text: note.text, held: isHeld(name), finished: isHeld(name) || now - st.mtimeMs >= 30000 });
  }
  return out;
}

// Mark a peeked note as acted on (see HELD).
export function holdNote(root, name) {
  renameSync(join(root, 'inbox', name), join(root, 'inbox', `${HELD}${name}`));
}

// questions.md: blocks "## Q003: title" with "Default:" and optional
// "Status: answered". Lenient: the runner only counts what's open.
export function openQuestions(root) {
  return openQuestionBlocks(root).map((q) => q.title);
}

// The open questions in full: [{ id: 'Q003', title: 'Q003: ...', body }].
export function openQuestionBlocks(root) {
  const f = join(root, 'questions.md');
  if (!existsSync(f)) return [];
  const text = readFileSync(f, 'utf8');
  const blocks = text.split(/^(?=## Q\d+)/m).filter((b) => /^## Q\d+/.test(b));
  return blocks.filter((b) => !/^Status:\s*answered/im.test(b)).map((b) => {
    const [head, ...rest] = b.split('\n');
    const title = head.replace(/^## /, '').trim();
    return { id: title.match(/^Q\d+/)[0], title, body: rest.join('\n').trim() };
  });
}

// Notes in inbox/ the runner hasn't taken yet: [{ name, mtimeMs, text }].
export function pendingNotes(root) {
  const dir = join(root, 'inbox');
  if (!existsSync(dir)) return [];
  return readdirSync(dir).filter((n) => !IGNORED(n) && statSync(join(dir, n)).isFile()).sort().map((name) => {
    const st = statSync(join(dir, name));
    let text = '';
    try { text = readFileSync(join(dir, name), 'utf8'); } catch {}
    return { name, mtimeMs: st.mtimeMs, text };
  });
}
