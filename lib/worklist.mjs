// worklist.mjs - parse and validate worklist.md, the model's plan of pending
// tasks, in its strict format:
//
//   # Worklist
//
//   ## t004: Height-field mesh for the ground
//
//   Estimate: 2.5 h
//   Depends on: t002, t003
//
//   Free description (Markdown, no headings), up to about 300 words.
//
// File order is execution order. IDs are t + three digits, plus a letter for
// split pieces (t014a). Nothing else is allowed in the file.

export const ID_RE = /^t\d{3}[a-e]?$/;
export const MAX_WORDS = 300;
export const MIN_ESTIMATE = 0.25, MAX_ESTIMATE = 6;

export const parentOf = (id) => (/[a-e]$/.test(id) ? id.slice(0, -1) : null);

// Returns { tasks, errors }. Each task: { id, title, estimate, deps, description, text }.
export function parseWorklist(text) {
  const errors = [];
  const tasks = [];
  const lines = text.replace(/\r\n/g, '\n').split('\n');
  let i = 0;
  while (i < lines.length && lines[i].trim() === '') i++;
  if (lines[i] !== '# Worklist') {
    return { tasks, errors: ['the file must start with the line "# Worklist"'] };
  }
  i++;
  for (; i < lines.length && !lines[i].startsWith('## '); i++) {
    if (lines[i].trim() !== '') { errors.push(`line ${i + 1}: nothing may come between "# Worklist" and the first task ("## tNNN: Title")`); break; }
  }
  // Split into blocks at "## ".
  const blocks = [];
  for (; i < lines.length; i++) {
    if (lines[i].startsWith('## ')) blocks.push({ start: i + 1, lines: [lines[i]] });
    else if (blocks.length) blocks[blocks.length - 1].lines.push(lines[i]);
  }
  for (const b of blocks) {
    const where = `line ${b.start}`;
    const h = b.lines[0].match(/^## (\S+): (.+)$/);
    if (!h) { errors.push(`${where}: a task heading must look like "## t004: Short title"`); continue; }
    const [, id, rawTitle] = h;
    const title = rawTitle.trim();
    if (!ID_RE.test(id)) errors.push(`${where}: "${id}" is not a valid task ID (t plus three digits, e.g. t004; split pieces add a letter a-e, e.g. t014a)`);
    if (title.length > 100) errors.push(`${where}: the title of ${id} is longer than 100 characters`);
    const body = b.lines.slice(1);
    let j = 0;
    while (j < body.length && body[j].trim() === '') j++;
    const est = (body[j] || '').match(/^Estimate: (\d+(?:\.\d+)?) ?h$/);
    if (!est) { errors.push(`${where}: ${id} needs an "Estimate: N h" line after the heading (for example "Estimate: 2.5 h")`); continue; }
    const estimate = Number(est[1]);
    if (estimate < MIN_ESTIMATE || estimate > MAX_ESTIMATE) errors.push(`${where}: ${id}'s estimate ${estimate} h is outside ${MIN_ESTIMATE} to ${MAX_ESTIMATE} hours; aim for 2 to 3 hours, and split larger work into several tasks`);
    j++;
    const dep = (body[j] || '').match(/^Depends on: (.+)$/);
    if (!dep) { errors.push(`${where}: ${id} needs a "Depends on: none" or "Depends on: t001, t002" line after the estimate`); continue; }
    let deps = [];
    if (dep[1].trim() !== 'none') {
      deps = dep[1].split(',').map((s) => s.trim());
      for (const d of deps) if (!ID_RE.test(d)) errors.push(`${where}: ${id} depends on "${d}", which is not a task ID (write "none" for no dependencies)`);
    }
    j++;
    const descLines = body.slice(j);
    while (descLines.length && descLines[descLines.length - 1].trim() === '') descLines.pop();
    while (descLines.length && descLines[0].trim() === '') descLines.shift();
    const description = descLines.join('\n');
    if (!description.trim()) errors.push(`${where}: ${id} has no description; say what the task does and how to tell it's done`);
    const heading = descLines.findIndex((l) => /^#/.test(l));
    if (heading >= 0) errors.push(`${where}: ${id}'s description contains a heading ("${descLines[heading].slice(0, 40)}"); headings are not allowed inside a task`);
    const words = description.split(/\s+/).filter(Boolean).length;
    if (words > MAX_WORDS) errors.push(`${where}: ${id}'s description has ${words} words; the limit is ${MAX_WORDS}`);
    tasks.push({ id, title, estimate, deps, description, text: b.lines.join('\n').trimEnd() });
  }
  return { tasks, errors };
}

// ctx: { accepted: Set, skipped: Set, retired: Set (IDs that may never appear
// again: accepted, skipped, dropped, split parents), splitAllowed: Set of
// parent IDs whose pieces may appear }
export function validateWorklist(tasks, ctx) {
  const errors = [];
  const seen = new Set();
  for (const t of tasks) {
    if (seen.has(t.id)) errors.push(`${t.id} appears more than once`);
    if (ctx.retired.has(t.id)) errors.push(`${t.id} was used before (done, skipped, dropped or split); IDs are never reused: give this task a new ID`);
    const parent = parentOf(t.id);
    if (parent && !ctx.splitAllowed.has(parent)) errors.push(`${t.id} looks like a split piece of ${parent}, but ${parent} has not been split; new tasks get plain IDs like t017`);
    for (const d of t.deps) {
      if (d === t.id) errors.push(`${t.id} depends on itself`);
      else if (ctx.skipped.has(d)) errors.push(`${t.id} depends on ${d}, which was skipped; drop the dependency, or plan new work that provides what ${d} would have`);
      else if (!ctx.accepted.has(d) && !seen.has(d)) {
        errors.push(tasks.some((x) => x.id === d)
          ? `${t.id} depends on ${d}, which comes later in the file; move ${d} above ${t.id} (file order is the order tasks run in)`
          : `${t.id} depends on ${d}, which is neither done nor in the worklist`);
      }
    }
    seen.add(t.id);
  }
  return errors;
}

export function diffWorklists(before, after) {
  const b = new Set(before.map((t) => t.id)), a = new Set(after.map((t) => t.id));
  return { added: after.filter((t) => !b.has(t.id)).map((t) => t.id), dropped: before.filter((t) => !a.has(t.id)).map((t) => t.id) };
}

// The next unused plain ID, given every ID ever used.
export function nextFreeId(used) {
  let max = 0;
  for (const id of used) { const m = id.match(/^t(\d{3})/); if (m) max = Math.max(max, Number(m[1])); }
  return `t${String(max + 1).padStart(3, '0')}`;
}

export function formatWorklist(tasks) {
  return `# Worklist\n${tasks.map((t) => `\n${t.text}\n`).join('')}`;
}
