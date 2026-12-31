// state.mjs - the runner's append-only event log, run/state.tsv.
//
// One event per line, tab-separated, no prose:
//   <ISO time> <task or -> <event> <detail>
// The runner is the only writer (it restores the file after every session).
// This module reads it; appendEvent is used by the runner.

import { existsSync, readFileSync, appendFileSync, mkdirSync } from 'node:fs';
import { dirname } from 'node:path';

// Events after which a task is no longer the one being worked on.
const TERMINAL = new Set(['accepted', 'skipped', 'split', 'dropped', 'abandoned']);

export function readEvents(file) {
  if (!existsSync(file)) return [];
  return readFileSync(file, 'utf8').split('\n').filter((l) => l && !l.startsWith('#')).map((l) => {
    const [time, task, event, ...rest] = l.split('\t');
    return { time, task, event, detail: rest.join('\t') };
  });
}

export function appendEvent(file, task, event, detail = '') {
  if (/[\t\n]/.test(`${task}${event}${detail}`)) throw new Error('state events may not contain tabs or newlines');
  mkdirSync(dirname(file), { recursive: true });
  appendFileSync(file, `${new Date().toISOString()}\t${task || '-'}\t${event}\t${detail}\n`);
}

// Whether this is a "harness run --bare" run (see runner/bare.mjs): decided
// when it starts, and the same for the whole run.
export function isBareRun(events) {
  return events.some((e) => e.event === 'run-started' && /(^|;)bare=1(;|$)/.test(e.detail));
}

// The task whose checks are locked and which hasn't finished, if any.
export function currentTask(events) {
  for (let i = events.length - 1; i >= 0; i--) {
    const e = events[i];
    if (e.task === '-' ) continue;
    if (TERMINAL.has(e.event)) return null;
    if (e.event === 'locked') return e.task;
  }
  return null;
}

// Accepted tasks in the order they were accepted, each with its lock hash.
export function acceptedTasks(events) {
  const locks = new Map();
  const out = [];
  for (const e of events) {
    if (e.event === 'locked' || e.event === 'relocked') locks.set(e.task, e.detail);
    if (e.event === 'accepted' && !out.some((x) => x.id === e.task)) out.push({ id: e.task, lock: locks.get(e.task) || null });
  }
  return out;
}

export function lockOf(events, task) {
  let lock = null;
  for (const e of events) if (e.task === task && (e.event === 'locked' || e.event === 'relocked')) lock = e.detail;
  return lock;
}

// Kept views (or single measures of them) retired by tasks:
// [{ by, view, measure }], measure null for the whole view. A retirement
// counts for the task that made it (while it is being worked on) and, once
// that task is accepted, for everyone. A retirement the reviewer rejected
// (an "unretired" event) no longer counts.
const retirementOf = (e) => {
  const m = (e.detail.match(/(?:^|;)measure=([^;]*)/) || [])[1];
  return { by: e.task, view: (e.detail.match(/(?:^|;)view=([^;]*)/) || [])[1], measure: m ? decodeURIComponent(m) : null };
};
export function retiredViews(events) {
  const out = [];
  for (const e of events) {
    if (e.event !== 'retired' && e.event !== 'unretired') continue;
    const r = retirementOf(e);
    if (!r.view) continue;
    const i = out.findIndex((x) => x.by === r.by && retiredKey(x) === retiredKey(r));
    if (i >= 0) out.splice(i, 1);
    if (e.event === 'retired') out.push(r);
  }
  return out;
}

// The retirements of `task` that the reviewer rejected: Set of retiredKey.
export function rejectedRetirements(events, task) {
  return new Set(events.filter((e) => e.event === 'unretired' && e.task === task).map(retirementOf).filter((r) => r.view).map(retiredKey));
}

// The event detail for a retirement, and how people read one.
export function retiredDetail(r) { return `view=${r.view}${r.measure ? `;measure=${encodeURIComponent(r.measure)}` : ''}`; }
export function retiredName(r) { return r.measure ? `${r.view} "${r.measure}"` : r.view; }
export function retiredKey(r) { return r.measure ? `${r.view}\u0000${r.measure}` : r.view; }
