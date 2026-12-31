// bare.mjs - "harness run --bare": the same model, design and rules with
// almost no structure, to find out what the structure is worth.
//
// A loop of fresh sessions, all with the same prompt (prompts/bare.md): look
// at what exists, do the most valuable thing next, leave notes in
// progress.md, stop. No plan, worklist, tasks, locked checks, reviews or
// replanning. The runner still commits after every session, checks the demo
// (the generic checks and the phone pass) and records the outcome, and ends
// the run like any other: showcase, final build, report.
//
// The run ends when its hour budget is used up (it doesn't pause then), when
// two sessions in a row say the demo is finished and the second one had
// nothing to change in src/, or by a "wrap up" note.
//
// Events: "bare-session" after each session (n, secs, commit, check,
// starts, changed: it changed src/, idle: it changed nothing at all, done:
// it says the demo is finished), "bare-restored" and "bare-ended".

import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { changedPaths } from '../guard.mjs';
import { Fatal } from './errors.mjs';
import { prompt, minutes, timeVars, localStamp } from './templates.mjs';

export const MIN_SESSION_MINUTES = 10; // no session is started with less budget left
const IDLE_SESSIONS = 3; // this many in a row that change nothing: something is wrong

function kv(detail) {
  const o = {};
  for (const part of (detail || '').split(';')) { const i = part.indexOf('='); if (i > 0) o[part.slice(0, i)] = part.slice(i + 1); }
  return o;
}

export function bareSessions(events) {
  return events.filter((e) => e.event === 'bare-session').map((e) => {
    const d = kv(e.detail);
    return { n: Number(d.n), time: e.time, secs: Number(d.secs), commit: d.commit, check: d.check, starts: d.starts === '1', changed: d.changed === '1', idle: d.idle === '1', done: d.done === '1', timedOut: d.timeout === '1' };
  });
}

// "Status: done" on the first line of progress.md (after any blank ones).
export function saysDone(progress) {
  const first = (progress || '').split('\n').find((l) => l.trim()) || '';
  return /^[\s#*_`>-]*status[\s*_`]*:[\s*_`]*done\b/i.test(first);
}

// What the run does next: { step: 'session', n, minutes, left, lastDone },
// { step: 'finish', why: 'done' | 'budget' | 'wrap-up' } or { step: 'stuck' }.
// limitMinutes: the time limit of one session.
export function bareNext(events, { usedHours, limitHours, limitMinutes, wrapUp = false }) {
  const all = bareSessions(events);
  const [prev, last] = [all.at(-2), all.at(-1)];
  if (last?.done && !last.changed && prev?.done) return { step: 'finish', why: 'done' };
  if (wrapUp) return { step: 'finish', why: 'wrap-up' };
  const left = (limitHours - usedHours) * 60;
  if (left < MIN_SESSION_MINUTES) return { step: 'finish', why: 'budget' };
  // Counted anew once the owner has resumed the run.
  const recent = bareSessions(events.slice(events.findLastIndex((e) => e.event === 'resumed') + 1)).slice(-IDLE_SESSIONS);
  if (recent.length === IDLE_SESSIONS && recent.every((s) => s.idle)) return { step: 'stuck' };
  return { step: 'session', n: (last?.n || 0) + 1, minutes: Math.min(limitMinutes, left), left, lastDone: Boolean(last?.done) };
}

// ---------- the loop ----------
export async function runBare(r) {
  for (;;) {
    await r.controls();
    const next = bareNext(r.events(), { ...r.currentLimits().budget, limitMinutes: r.limits.bare, wrapUp: r.isWrappingUp() });
    if (next.step === 'finish') return finishBare(r, next.why);
    if (next.step === 'stuck') { await r.pause('idle', `${IDLE_SESSIONS} sessions in a row changed nothing at all; see their logs in logs/run/`); continue; }
    r.writeStatus('RUNNING');
    await bareSession(r, next);
  }
}

async function bareSession(r, next) {
  const { n } = next;
  const good = r.git.head();
  const text = prompt('bare', { N: n, DONE: next.lastDone, LEFT: minutes(next.left * 60), ...timeVars(next.minutes) });
  const s = await r.session('bare', null, text, { attempt: n, limitMinutes: next.minutes });
  r.guardAfter(good, 'bare');
  // What a session that was cut off left is kept too, but not its word that
  // the demo is finished: that line may be the last session's.
  const changed = changedPaths(r.root, good).filter((p) => !p.startsWith('run/'));
  const done = s.code === 0 && !s.timedOut && !s.overflowed && saysDone(r.read('progress.md'));
  r.commit(`Session ${n}${done ? ': says the demo is finished' : ''}`);
  const commit = r.git.head();
  r.push();
  const v = await r.check(['--no-bank', '--out', 'scratch/checks/after-session'], 'after-session');
  const check = v.code === 0 ? 'pass' : v.code === 2 ? 'error' : 'fail';
  // The check prints the startup time only when the build worked and the demo got ready.
  const starts = /^ {2}Startup \(page load to ready\)/m.test(v.output);
  const src = changed.some((p) => p.startsWith('src/'));
  r.event('-', 'bare-session', `n=${n};secs=${s.seconds};commit=${commit};check=${check};starts=${starts ? 1 : 0};changed=${src ? 1 : 0};idle=${changed.length ? 0 : 1};done=${done ? 1 : 0}${s.timedOut ? ';timeout=1' : ''}`);
  r.commit(`Session ${n}: check ${check === 'pass' ? 'passed' : 'failed'}`);
  r.push();
  if (check === 'error') throw new Fatal(`the harness could not check the demo after session ${n} (a harness problem, not the model's):\n${v.output.trimEnd().split('\n').slice(-8).join('\n')}`);
  r.say(`Session ${n}: check ${check === 'pass' ? 'PASSED' : 'FAILED'}${starts ? '' : ' (the demo does not build or start)'}${src ? '' : '; it changed nothing in src/'}${done ? '; it says the demo is finished' : ''}`);
}

async function finishBare(r, why) {
  const { usedHours, limitHours } = r.currentLimits().budget;
  r.event('-', 'bare-ended', `why=${why};hours=${usedHours.toFixed(2)};budget=${limitHours.toFixed(2)}`);
  r.say(`No more sessions: ${endedText(why)}, after ${usedHours.toFixed(1)} h of ${limitHours.toFixed(1)} h.`);
  // If the last session left something that doesn't start, the final build
  // comes from the last one that did.
  const ev = r.events();
  const sessions = bareSessions(ev);
  const works = sessions.filter((s) => s.starts).pop();
  if (works && !sessions.at(-1).starts && !ev.slice(ev.findLastIndex((e) => e.event === 'bare-session')).some((e) => e.event === 'bare-restored')) {
    r.git.run(['rm', '-rq', '--ignore-unmatch', '--', 'src']);
    r.git.run(['checkout', works.commit, '--', 'src']);
    r.event('-', 'bare-restored', `n=${works.n};commit=${works.commit}`);
    r.commit(`Restore src/ from session ${works.n}, the last whose demo starts`);
    r.push();
    r.say(`The demo does not start after session ${sessions.at(-1).n}: going back to session ${works.n}'s src/ for the final build.`);
  }
  if (works) await r.showcase();
  else r.say('No session left a demo that starts, so there is no showcase.');
  await r.finish();
}

const endedText = (why) => ({ done: 'two sessions in a row say the demo is finished', budget: 'the budget is used up', 'wrap-up': 'a "wrap up" note asked for it' }[why] || why);

// ---------- status and report ----------
const outcome = (s) => `check ${s.check === 'pass' ? 'passed' : s.check === 'error' ? 'could not run' : s.starts ? 'failed' : 'failed (the demo does not start)'}`;

export function bareStatus(r, state) {
  const all = bareSessions(r.events());
  const { usedHours, limitHours } = r.currentLimits().budget;
  const last = all.at(-1);
  return `${[
    '# Run status', '',
    `**${state}** (updated ${localStamp(new Date(), false)})`, '',
    '- Mode: `--bare` (no plan, tasks, locked checks or reviews)',
    `- Models: \`${r.o.model}\`, \`${r.o.thinkModel}\` (the showcase only); branch \`${r.branch}\``,
    `- Sessions finished: ${all.length}${last ? `; the last took ${minutes(last.secs)}, ${outcome(last)}${last.done ? '; it says the demo is finished' : ''}` : ''}`,
    `- Time used: ${usedHours.toFixed(1)} h of a ${limitHours.toFixed(1)} h budget; the run finishes when it is used up`,
    ...(existsSync(join(r.root, 'progress.md')) ? ['- What is done and what comes next, in the model\'s words: `progress.md`'] : []),
    '',
    'Notes in `inbox/`: `pause`, `continue`, `stop`, `wrap up` and `budget +10h`',
    'work as in any run. This mode doesn\'t use any other note.',
  ].join('\n')}\n`;
}

export function bareOutcome(ev) {
  const all = bareSessions(ev);
  const end = kv(ev.filter((e) => e.event === 'bare-ended').pop()?.detail);
  const back = kv(ev.filter((e) => e.event === 'bare-restored').pop()?.detail);
  const firstDone = all.find((s) => s.done);
  // Model time up to and including session n, from the "phase" events.
  const hoursTo = (n) => all.filter((s) => s.n <= n).reduce((t, s) => t + s.secs, 0) / 3600;
  return [
    `- Ended: ${end.why ? `${endedText(end.why)}, after ${Number(end.hours).toFixed(1)} h of ${Number(end.budget).toFixed(1)} h` : '?'}`,
    `- Sessions: ${all.length}; the runner's check passed after ${all.filter((s) => s.check === 'pass').length}; ${all.filter((s) => s.timedOut).length} hit the time limit`,
    `- First said to be finished: ${firstDone ? `by session ${firstDone.n}, after ${hoursTo(firstDone.n).toFixed(1)} h` : 'never'}`,
    ...(back.n ? [`- **The last session left a demo that does not start**: the final build is session ${back.n}'s (\`${back.commit.slice(0, 10)}\`)`] : []),
    ...(all.length && !all.some((s) => s.starts) ? ['- **No session left a demo that starts**'] : []),
  ];
}

export function bareSessionTable(ev) {
  const yes = (b) => (b ? 'yes' : '');
  return [
    '## Sessions', '',
    '| Session | Ended | Time | Check after it | Changed src/ | Says finished | Commit |', '|---|---|---|---|---|---|---|',
    ...bareSessions(ev).map((s) => `| ${s.n} | ${localStamp(s.time, false)} | ${minutes(s.secs)}${s.timedOut ? ' (timed out)' : ''} | ${outcome(s).replace(/^check /, '')} | ${yes(s.changed)} | ${yes(s.done)} | \`${(s.commit || '').slice(0, 10)}\` |`),
    '',
  ];
}
