// shape.mjs - the reviewer's part-by-part judgement of an object's shape.
//
// The verdict session writes shape.md before it reads the change summary:
//
//   Object: the heron
//   Reads as: a duck on stilts
//   Match: no
//   Broken: one foot floats below the leg
//   Part: body: shaped
//   Part: legs: bare
//   Part: bill: bare, later t012 "a long dagger-shaped bill"
//   Part: feet: can't tell
//
// or just "Object: none" when the task builds no recognisable object. The
// runner, not the reviewer, draws the conclusion: a reviewer that sees bare
// parts tends to argue them away in its overall verdict. An excuse quotes the
// later task that will build the part, as a retirement quotes its task.

import { quoteIn } from '../checks/retire.mjs';

const clean = (l) => l.replace(/[*`]/g, '').replace(/^[\s>-]+/, '').replace(/[\u2018\u2019]/g, "'").trim();
// The excuse after a "no", "bare" or "stuck on": { id, quote }, or null.
function later(rest) {
  const id = rest.match(/\bt\d{3}[a-e]?\b/i);
  const quote = rest.match(/["\u201c]([^"\u201d]+)["\u201d]/);
  return id ? { id: id[0].toLowerCase(), quote: quote ? quote[1].trim() : null } : null;
}

// { object, readsAs, match: { ok, later }, broken (what, or null for "no"),
// parts: [{ name, is, later }] }; object is null for "none". Returns null when the text isn't complete.
export function parseShape(text) {
  const s = { object: undefined, readsAs: null, match: null, broken: undefined, parts: [] };
  for (const l of String(text || '').split('\n').map(clean)) {
    let m;
    if ((m = l.match(/^object\s*:\s*(.+)$/i))) s.object ??= /^none\b/i.test(m[1]) ? null : m[1];
    else if ((m = l.match(/^reads as\s*:\s*(.+)$/i))) s.readsAs ??= m[1];
    else if ((m = l.match(/^match\s*:\s*(yes|no)\b(.*)$/i))) s.match ??= { ok: m[1].toLowerCase() === 'yes', later: later(m[2]) };
    else if ((m = l.match(/^broken\s*:\s*(.+)$/i))) { if (s.broken === undefined) s.broken = /^(no|none|nothing)\b/i.test(m[1]) ? null : m[1]; }
    else if ((m = l.match(/^part\s*:\s*(.+?)\s*:\s*(shaped|bare|stuck[ -]?on|can'?t tell)\b(.*)$/i))) {
      const is = m[2].toLowerCase();
      s.parts.push({ name: m[1], is: is.startsWith('stuck') ? 'stuck on' : is.startsWith('can') ? "can't tell" : is, later: later(m[3]) });
    }
  }
  if (s.object === null) return s;
  return s.object && s.match && s.broken !== undefined && s.parts.length ? s : null;
}

// What sends the task back (problems), what is weak but doesn't (notes), and
// what a later task excuses, one line each. An object that isn't what the
// design describes, or is broken, goes back with everything wrong with it;
// otherwise it goes back for two or more weak parts, since a single one isn't
// worth an attempt. Nothing excuses a broken object.
// tasks: the tasks still in the worklist, [{ id, text }]. An excuse holds only
// if it names one of them and quotes at least three words of it. "Can't tell"
// is never a problem.
export function shapeProblems(shape, tasks) {
  const mismatch = [], weak = [], excused = [];
  if (!shape || shape.object === null) return { problems: [], notes: [], excused };
  const flaw = (x) => {
    const t = tasks.find((w) => w.id === x.id);
    if (!t) return `${x.id}, named as the excuse, is not a later task`;
    if (!x.quote) return `the excuse quotes no words of ${x.id}`;
    if (x.quote.split(/\s+/).length < 3) return `the excuse quotes fewer than three words of ${x.id}`;
    return quoteIn(x.quote, t.text) ? null : `${x.id} doesn't say "${x.quote}"`;
  };
  const add = (list, line, excuse) => {
    const why = excuse && flaw(excuse);
    if (excuse && !why) excused.push(`${line} (left to ${excuse.id}: "${excuse.quote}")`);
    else list.push(`${line}${why ? ` (${why})` : ''}`);
  };
  if (!shape.match.ok) add(mismatch, `${shape.object}: not recognisable as what DESIGN.md describes${shape.readsAs ? `; it reads as ${shape.readsAs.replace(/\.$/, '')}` : ''}`, shape.match.later);
  if (shape.broken) mismatch.push(`${shape.object}: broken: ${shape.broken}`);
  for (const p of shape.parts) {
    if (p.is === 'bare') add(weak, `${p.name}: still a bare ball, tube or box; give it the shape of the real thing`, p.later);
    else if (p.is === 'stuck on') add(weak, `${p.name}: looks stuck on; join it to the rest`, p.later);
  }
  const back = mismatch.length > 0 || weak.length > 1;
  return { problems: back ? [...mismatch, ...weak] : [], notes: back ? [] : weak, excused };
}
