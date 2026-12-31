// templates.mjs - fill the prompt templates in prompts/ and the agent guide.

import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { HARNESS_ROOT, REFS_DIR } from '../paths.mjs';

// {{NAME}} is replaced by vars.NAME; {{#NAME}}text{{/NAME}} keeps the text
// only when vars.NAME is truthy. Names not in vars are left as they are.
// Conditionals don't nest, except for FULL and BARE in the agent guide (see
// guide()).
export function fill(text, vars) {
  return text
    .replace(/\{\{#([A-Z_]+)\}\}([\s\S]*?)\{\{\/\1\}\}/g, (m, k, inner) => (k in vars ? (vars[k] ? inner : '') : m))
    .replace(/\{\{([A-Z_]+)\}\}/g, (m, k) => (k in vars ? String(vars[k] ?? '') : m));
}

export function prompt(name, vars) {
  const text = fill(readFileSync(join(HARNESS_ROOT, 'prompts', `${name}.md`), 'utf8'), vars);
  const left = text.match(/\{\{[#/]?[A-Z_]+\}\}/);
  if (left) throw new Error(`prompt ${name}: no value for ${left[0]}`);
  return text.replace(/\n{3,}/g, '\n\n');
}

// {{#FULL}}text{{/FULL}} is only for ordinary runs, {{#BARE}}text{{/BARE}}
// only for --bare ones. They are settled first, so they may hold other
// conditionals or be inside one.
export function guide({ BARE = false, ...vars }) {
  const text = readFileSync(join(HARNESS_ROOT, 'guide', 'AGENTS.md'), 'utf8')
    .replace(/\{\{#(FULL|BARE)\}\}([\s\S]*?)\{\{\/\1\}\}/g, (m, k, inner) => ((k === 'BARE') === BARE ? inner : ''));
  return fill(text, vars).replace(/\n{3,}/g, '\n\n');
}

export function minutes(seconds) {
  const m = Math.round(seconds / 60);
  return m >= 60 ? `${Math.floor(m / 60)} h${m % 60 ? ` ${m % 60} min` : ''}` : `${m} min`;
}

// A session's time, for its prompt: the hard limit, a target of a quarter to
// a half of it (so the limit reads as a safety margin, not a budget to fill),
// and a time for a first complete draft (about a sixth of it).
export function timeVars(limitMinutes) {
  const at = (m) => minutes(60 * (m >= 10 ? Math.round(m / 5) * 5 : Math.max(1, Math.round(m))));
  const lo = at(limitMinutes / 4), hi = at(limitMinutes / 2);
  return { LIMIT: minutes(limitMinutes * 60), TARGET: lo === hi ? lo : /^\d+ min$/.test(lo) && /^\d+ min$/.test(hi) ? `${lo.slice(0, -4)} to ${hi}` : `${lo} to ${hi}`, DRAFT: at(limitMinutes / 6) };
}

// AGENTS.md for a project: the agent guide with this install's paths and the project's limits.
// reference: the owner's pictures in reference/ (file names), if any.
// existing: the run started from an earlier stage's code in src/.
// bare: a --bare run (see bare.mjs), which has no tasks or locked checks.
export function agentGuide(machine, settings, implMinutes, lessonsCap, caps = null, reference = [], existing = false, bare = false) {
  const threeTag = (readFileSync(join(HARNESS_ROOT, 'three.lock'), 'utf8').match(/^THREE_TAG=(.+)$/m) || [])[1];
  return guide({
    THREE_TAG: threeTag, REFS: REFS_DIR, MACHINE: machine.file, STARTUP: settings.startupSeconds,
    FRAME_MS: settings.maxFrameMs, LESSONS_CAP: lessonsCap, IMPL_HOURS: implMinutes / 60,
    BARE: bare, STEP_CAPS: stepCaps(bare && caps ? { model: caps.model, think: caps.model } : caps), MOBILE: settings.mobile,
    EXISTING: existing, REFERENCE: reference.length > 0, REFERENCE_LIST: reference.map((f) => `\`${f}\``).join(', '),
  });
}

// "about 32,000 tokens in implementation and about 12,000 in every other session"
function stepCaps(caps) {
  const f = (n) => `about ${n.toLocaleString('en-CA')} tokens`;
  if (!caps) return 'a fixed number of tokens';
  if (caps.model.cap === caps.think.cap) return f(caps.model.cap);
  return `${f(caps.model.cap)} in implementation and ${f(caps.think.cap).replace(' tokens', '')} in every other session`;
}

// Local time for people: "2026-12-01 04:14:07 MST" (seconds optional).
// Text wrapped into lines of at most width characters, at spaces; the
// lines after the first start with indent (counted in the width). A word
// longer than a line is cut. Text that fits is returned as it is.
export function wrap(text, width, indent = '') {
  if (String(text).length <= width) return [String(text)];
  const lines = [];
  let line = '';
  for (let word of String(text).split(/\s+/).filter(Boolean)) {
    for (;;) {
      const prefix = lines.length ? indent : '';
      const room = width - prefix.length - (line ? line.length + 1 : 0);
      if (word.length <= room) { line = line ? `${line} ${word}` : word; break; }
      if (line) { lines.push(prefix + line); line = ''; continue; }
      lines.push(prefix + word.slice(0, room)); word = word.slice(room);
    }
  }
  if (line || !lines.length) lines.push((lines.length ? indent : '') + line);
  return lines;
}

export function localStamp(date = new Date(), seconds = true) {
  const d = new Date(date);
  const p = (n) => String(n).padStart(2, '0');
  const zone = (new Intl.DateTimeFormat('en-CA', { timeZoneName: 'short' }).formatToParts(d).find((x) => x.type === 'timeZoneName') || {}).value || '';
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}${seconds ? `:${p(d.getSeconds())}` : ''}${zone ? ` ${zone}` : ''}`;
}

// ---------- the project's README.md ----------
// Written by the runner for the owner (and anyone cloning the project): what
// the project is, this run, how to look at the demo, how the source is put
// together, and a map of the files. Descriptive only; the model's rules are
// in AGENTS.md. Only a README that is missing or starts with README_MARK is
// ever written, so an owner's own README is left alone.
export const README_MARK = '<!-- Written by llm-harness: rewritten at each run start and finish; edits are lost. -->';
export const HARNESS_URL = 'https://github.com/yegct/llm-harness';

export function projectReadme({ title, branch, model, thinkModel, harness, finished, startedAt, cdn = false, mobile = false, bare = false }) {
  const state = finished
    ? `**Finished** ${finished}. The demo is \`build/index.html\`: open it in a browser.${cdn ? ' To share it, \`build/cdn/index.html\` is a much smaller copy that loads three.js from a CDN (so it needs an internet connection).' : ''}${mobile ? ' It also works on phones and tablets, with touch: to open it on one, serve the folder over your network (for example \`python3 -m http.server -d build\`, then open \`http://<this computer>:8000/\` on the phone).' : ''} The run report is \`run/report.md\`; the model's chosen views are in \`showcase/\`.`
    : `**In progress** (started ${startedAt}). \`run/status.md\` shows where it stands. To look at the demo as it is now: \`harness build && xdg-open dist/index.html\`.`;
  return `${README_MARK}
# ${title}

A browser tech demo built entirely by a local language model from the
owner's design document (\`DESIGN.md\`), with
[llm-harness](${HARNESS_URL}) orchestrating the work: ${bare
    ? 'in one fresh session\nafter another, the model did what seemed most valuable next (a `--bare`\nrun: no plan, tasks, locked checks or reviews).'
    : 'the model planned\nit, wrote its own checks, implemented, reviewed and replanned, task by\ntask.'}

## This run

- Branch \`${branch}\`; ${bare ? 'model' : 'implementation model'} \`${model}\`, ${bare ? 'showcase' : 'every other session'} \`${thinkModel}\`; harness ${harness}.
- ${state}

## How the source is put together

- \`src/main.js\` is the entry point. The build follows its imports (and
  three.js) and bundles everything into one self-contained HTML file.
- \`src/index.html\` is only a template: the page skeleton, with the marker
  \`<!-- HARNESS:BUNDLE -->\` where the bundled script goes. It rarely
  changes, and it never lists the scripts itself.
- \`harness build\` writes \`dist/index.html\` (not committed), and a copy
  that loads three.js from a CDN instead to \`dist/cdn/index.html\`. At the
  end of a run the final build is copied to \`build/index.html\`, and its
  CDN copy written to \`build/cdn/index.html\`.

## Where things are

| Path | What it is |
|---|---|
| \`DESIGN.md\` | The owner's design document (the model may not change it). |
${bare ? '| \`progress.md\` | The model\'s notes from session to session: what is done, and what comes next. |' : `| \`approach.md\` | The model's technical approach and its definition of "done". |
| \`worklist.md\` | The pending tasks (done tasks are not listed). |
| \`tasks/<id>/\` | Everything about one task: plan, locked checks, attempt logs and patches, check disputes, verdicts, screenshots. |`}
| \`run/state.tsv\` | The runner's event log: what happened when. |
| \`run/status.md\`, \`run/report.md\` | Where the run stands; the report at each pause and at the end. |
${bare ? '' : `| \`run/lessons-to-add.md\` | Lessons the model marked as facts about the machine, for the harness's machine profile (only when there are any). |
`}| \`run/live.json\` | Live statistics of the session in progress (not committed). |
${bare ? '' : `| \`questions.md\` | The model's questions to the owner, each with the default it is going with. |
| \`LESSONS.md\` | Platform facts the model learnt during the run. |
`}| \`feedback/\` | The owner's notes, once the runner has picked them up from \`inbox/\`. |
| \`inbox/\` | Where the owner leaves notes (not committed; see \`inbox/README.md\`). |
| \`showcase/\`, \`build/\` | The model's chosen views, and the final build (with its CDN copy in \`build/cdn/\`). |
| \`AGENTS.md\` | The rules every model session follows (written by the harness). |
| \`logs/\`, \`scratch/\`, \`dist/\`, \`archive/\` | Not committed: session logs, throwaway files, builds; earlier runs' copies in \`archive/\`, one \`<run>.tar.xz\` each (locked: \`chmod 700 archive\` to look). |

The harness's own
[INSTRUCTIONS.md](${HARNESS_URL}/blob/main/INSTRUCTIONS.md) is its
operating manual: starting runs, notes, pauses, reopening a finished run
for tweaks, and how git is used.
`;
}
