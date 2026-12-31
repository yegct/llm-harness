// watch.mjs - what `harness watch` shows: the project's files read into one
// snapshot (loadData), and each screen drawn as lines of text (render). The
// terminal side is in watch-tui.mjs. Nothing here writes to the project.
//
// Screens: 1 Status (run/status.md), 2 Session (the active session's log,
// thinking collapsed), 3 Runner (logs/runner.log), 4 Metrics (run/live.json
// and run/state.tsv), 5 Inbox (open questions and their answers' progress,
// notes not yet taken; the keys that write notes are in watch-tui.mjs).

import { existsSync, readFileSync, readdirSync, statSync, openSync, readSync, closeSync } from 'node:fs';
import { join, basename } from 'node:path';
import { readEvents, isBareRun } from './state.mjs';
import { openQuestionBlocks, pendingNotes, parseNote } from './inbox.mjs';
import { pendingTaskIds } from './watch-notes.mjs';
import { minutes } from './runner/templates.mjs';
import { statsLines } from './runner/report.mjs';

export const SCREENS = ['Status', 'Runner', 'Session', 'Metrics', 'Inbox'];
const TAIL_BYTES = 1024 * 1024;
const STALE_SECS = 180; // live.json older than this, mid-session: the runner may be gone

// ---------- reading ----------

// The end of a file (at most `bytes`), starting at a line boundary.
// Text from the project's files, safe to draw: control characters (a BEL in
// binary output a session printed beeps, an escape sequence redraws the
// screen) become \ufffd, tabs a space; carriage returns are dropped. Only
// the line breaks stay. The screens add their own colours after this.
export function printable(s) {
  return s.replace(/\r/g, '').replace(/\t/g, ' ').replace(/[\x00-\x09\x0b-\x1f\x7f-\x9f]/g, '\ufffd');
}

// Answers to questions that are still open in questions.md, by question:
// { Q003: { file, where } }. where: 'inbox' (not taken yet), 'waiting' (taken
// into feedback/, no replanning has had it yet) or 'given' (a replanning had
// it but didn't mark the question answered). The latest answer wins.
export function answerStatus(root, events, notes) {
  const given = new Set(events.filter((e) => e.event === 'replanned').flatMap((e) => (kv(e.detail).notes || '').split(',').filter(Boolean)));
  const out = {};
  for (const e of events.filter((x) => x.event === 'note')) {
    let text;
    try { text = readFileSync(join(root, 'feedback', e.detail), 'utf8'); } catch { continue; }
    const q = parseNote(text).answer;
    if (q) out[q] = { file: `feedback/${e.detail}`, where: given.has(e.detail) ? 'given' : 'waiting' };
  }
  for (const n of notes) {
    const q = parseNote(n.text).answer;
    if (q) out[q] = { file: `inbox/${printable(n.name)}`, where: 'inbox' };
  }
  return out;
}

// The task in progress that a "guide" note can reach (its checks are locked
// and it hasn't ended: the runner's inProgress()), with what became of the
// guidance sent for it: { task, title, items: [{ file, where, at, during }] },
// or null. where: 'inbox' (not taken yet), 'given' (handed over in the middle
// of the session `during`) or 'taken' (for the task's sessions from then on).
export function guidanceStatus(events, notes) {
  const started = events.filter((e) => e.event === 'started').pop();
  if (!started) return null;
  const ev = events.filter((e) => e.task === started.task);
  if (!ev.some((e) => e.event === 'locked') || ev.some((e) => ['accepted', 'skipped', 'split'].includes(e.event))) return null;
  // A note handed over is also filed later, under feedback/'s name for it.
  const filed = (name) => `${name.replace(/[^A-Za-z0-9._-]/g, '-').replace(/\.(txt|md)$/i, '')}.md`;
  const given = ev.filter((e) => e.event === 'guided').map((e) => ({ file: kv(e.detail).file, where: 'given', at: e.time, during: kv(e.detail).during }));
  const names = new Set(given.map((g) => filed(g.file)));
  const taken = ev.filter((e) => e.event === 'guidance').map((e) => ({ file: kv(e.detail).file, where: 'taken', at: e.time }))
    .filter((g) => !names.has(g.file.replace(/^\d+-/, '')));
  const waiting = notes.filter((n) => parseNote(n.text).guide === started.task).map((n) => ({ file: printable(n.name), where: 'inbox', at: new Date(n.mtimeMs).toISOString() }));
  return { task: started.task, title: printable(kv(started.detail).title || ''), items: [...given, ...taken].sort((a, b) => (a.at < b.at ? -1 : 1)).concat(waiting) };
}

export function tailFile(file, bytes = TAIL_BYTES) {
  if (!existsSync(file)) return { text: null, cut: false };
  const size = statSync(file).size;
  if (size <= bytes) return { text: readFileSync(file, 'utf8'), cut: false };
  const fd = openSync(file, 'r');
  try {
    const buf = Buffer.alloc(bytes);
    readSync(fd, buf, 0, bytes, size - bytes);
    const text = buf.toString('utf8');
    return { text: text.slice(text.indexOf('\n') + 1), cut: true };
  } finally { closeSync(fd); }
}

const kv = (d) => Object.fromEntries(String(d || '').split(';').filter(Boolean).map((x) => { const i = x.indexOf('='); return i < 0 ? [x, ''] : [x.slice(0, i), x.slice(i + 1)]; }));

// The log of the session in progress, else the session log written last
// (an interrupted session has no "phase" event, so look at the files).
export function sessionLogPath(root, live) {
  if (live?.session?.log) return live.session.log;
  let best = null;
  try {
    for (const dir of readdirSync(join(root, 'logs'), { withFileTypes: true })) {
      if (!dir.isDirectory()) continue;
      for (const f of readdirSync(join(root, 'logs', dir.name))) {
        if (!f.endsWith('.log')) continue;
        const rel = join('logs', dir.name, f);
        const m = statSync(join(root, rel)).mtimeMs;
        if (!best || m > best.m) best = { rel, m };
      }
    }
  } catch {}
  return best && best.rel;
}

export function loadData(root) {
  const read = (rel) => { try { return readFileSync(join(root, rel), 'utf8'); } catch { return null; } };
  const tail = (rel) => { const t = tailFile(join(root, rel)); return { ...t, text: t.text === null ? null : printable(t.text) }; };
  let live = null;
  try { live = JSON.parse(read('run/live.json')); } catch {}
  const events = readEvents(join(root, 'run', 'state.tsv'));
  const logRel = sessionLogPath(root, live);
  const sessionLog = logRel ? tail(logRel) : { text: null, cut: false };
  const notes = pendingNotes(root);
  return {
    project: basename(root),
    live, events,
    status: ((t) => t && printable(t))(read('run/status.md')),
    runnerLog: tail(join('logs', 'runner.log')),
    logRel, sessionLog,
    notes: notes.map((n) => ({ ...n, name: printable(n.name), text: printable(n.text) })),
    questions: openQuestionBlocks(root).map((q) => ({ ...q, title: printable(q.title), body: printable(q.body) })),
    answers: answerStatus(root, events, notes),
    guidance: guidanceStatus(events, notes),
    tasks: pendingTaskIds(root),
  };
}

// ---------- formatting ----------

export const paint = (on) => {
  const c = (code) => (s) => (on ? `\x1b[${code}m${s}\x1b[0m` : String(s));
  return { bold: c('1'), dim: c('2'), red: c('31'), green: c('32'), yellow: c('33'), cyan: c('36'), inverse: c('7') };
};
const ANSI = /\x1b\[[0-9;]*m/g;
export const visible = (s) => s.replace(ANSI, '').length;

// Cut a line to `width` visible characters (keeping colour codes intact).
export function clip(s, width) {
  if (visible(s) <= width) return s;
  let out = '', n = 0;
  for (const part of s.split(/(\x1b\[[0-9;]*m)/)) {
    if (/^\x1b\[/.test(part)) { out += part; continue; }
    const room = width - 1 - n;
    if (room <= 0) continue;
    out += part.slice(0, room); n += Math.min(part.length, room);
  }
  return `${out}…${s.includes('\x1b[') ? '\x1b[0m' : ''}`;
}

// Wrap plain text to `width`, at a space where there is one.
export function wrap(line, width, indent = '') {
  if (width < 10 || line.length <= width) return [line];
  const out = [];
  let rest = line;
  let first = true;
  while (rest.length > 0) {
    const w = first ? width : width - indent.length;
    if (rest.length <= w) { out.push(first ? rest : indent + rest); break; }
    let cut = rest.lastIndexOf(' ', w);
    if (cut < w * 0.5) cut = w;
    out.push((first ? '' : indent) + rest.slice(0, cut).trimEnd());
    rest = rest.slice(cut).replace(/^ /, '');
    first = false;
  }
  return out;
}

const k = (n) => (n === null || n === undefined ? '?' : n >= 1e6 ? `${(n / 1e6).toFixed(2)}M` : n >= 1000 ? `${(n / 1000).toFixed(1).replace(/\.0$/, '')}k` : String(n));
const num = (n) => (n === null || n === undefined ? '?' : Number(n).toLocaleString('en-CA'));
const gb = (b) => (b ? (b / 1e9).toFixed(1) : '?');
const since = (iso, now) => (iso ? Math.max(0, (now - Date.parse(iso)) / 1000) : null);
const dur = (secs) => (secs === null ? '?' : secs < 60 ? `${Math.round(secs)} s` : minutes(secs));

// The time a session has run: time spent paused doesn't count against its limit.
const sessionSecs = (s, now) => Math.max(0, since(s.started, now) - (s.pausedSecs || 0) - (since(s.pausedAt, now) || 0));

// ---------- the two top lines ----------

export function topLines(d, width, screen, now = Date.now(), color = true) {
  const p = paint(color);
  const live = d.live || {};
  const s = live.session;
  const state = live.state || (d.status?.match(/^\*\*([^*]+)\*\*/m) || [])[1] || '?';
  const parts = [p.bold(d.project), state.startsWith('RUNNING') ? p.green(state) : p.yellow(state)];
  if (s) {
    parts.push(`${s.task ? `${s.task} ` : ''}${s.phase}`);
    parts.push(`${dur(sessionSecs(s, now))} of ${dur(s.limitSecs)}`);
    const st = live.step;
    if (st) parts.push(`step ${num(st.decoded)} tok${st.outputCap ? ` (${Math.round((st.decoded / st.outputCap) * 100)}%)` : ''}${st.tps ? ` ${st.tps} t/s` : ''}`);
    if (s.context) parts.push(`ctx ${k(st?.context || s.context)}${s.contextLimit ? `/${k(s.contextLimit)}` : ''}`);
    const last = s.checks?.last;
    if (last) {
      const r = last.result || '?';
      parts.push(`check ${/PASS/.test(r) && !/FAIL/.test(r) ? p.green(r) : /FAIL/.test(r) ? p.red(`${r}${last.failing ? ` (${last.failing})` : ''}`) : r}`);
    }
    const quiet = since(s.lastEventAt || s.started, now);
    if (s.waitingFor && !s.pausedAt) parts.push(`waiting for ${s.waitingFor} (${dur(quiet)})`);
    else if (quiet !== null && quiet >= 60 && !s.pausedAt) parts.push(p.yellow(`quiet ${dur(quiet)}`));
  }
  const alerts = [];
  if (state.startsWith('PAUSED')) alerts.push(p.yellow('paused: c on the Inbox screen continues'));
  if (s && /^(RUNNING|PAUSING)/.test(state)) {
    const age = since(live.updated, now);
    if (age !== null && age > STALE_SECS) alerts.push(p.red(`no update for ${dur(age)}: runner stopped?`));
  }
  // Questions you have answered aren't waiting on you.
  const unanswered = d.questions.filter((q) => !(d.answers || {})[q.id]).length;
  if (unanswered) alerts.push(p.yellow(`${unanswered} open question${unanswered > 1 ? 's' : ''}`));
  if (d.notes.length) alerts.push(p.yellow(`${d.notes.length} note${d.notes.length > 1 ? 's' : ''} waiting`));
  const tabs = SCREENS.map((n, i) => (i === screen ? p.inverse(` ${i + 1} ${n} `) : ` ${i + 1} ${n} `)).join('');
  // Nothing here is cut off: the facts take as many lines as the width
  // needs, and the alerts go on their own line when they don't fit by the tabs.
  const facts = pack(parts, width, ' · ');
  const tabLine = `${tabs}${alerts.length ? `  ${alerts.join(' · ')}` : ''}`;
  const rest = visible(tabLine) <= width ? [tabLine] : [tabs, ...pack(alerts, width, ' · ')];
  return [...facts, ...rest].map((l) => clip(l, width));
}

// Puts parts side by side, separated by sep, starting a new line rather than
// cutting a part in two (a part wider than the whole line is still cut).
export function pack(parts, width, sep) {
  const lines = [''];
  for (const part of parts) {
    const cur = lines[lines.length - 1];
    if (cur && visible(cur) + visible(sep) + visible(part) > width) lines.push(part);
    else lines[lines.length - 1] = cur ? `${cur}${sep}${part}` : part;
  }
  return lines;
}

// ---------- the screens' contents (unwrapped lines) ----------

function statusLines(d, p) {
  if (!d.status) return [p.dim('No run/status.md yet.')];
  return d.status.replace(/\n+$/, '').split('\n').map((l) => {
    if (/^#+ /.test(l)) return p.bold(l.replace(/^#+ /, ''));
    return l.replace(/\*\*([^*]+)\*\*/g, (_, x) => p.bold(x)).replace(/`([^`]+)`/g, '$1');
  });
}

// The session log, each stretch of thinking shown as one line unless
// expanded.
export function sessionLogLines(d, p, expand = false) {
  if (!d.logRel) return [p.dim('No session has run yet.')];
  if (d.sessionLog.text === null) return [p.dim(`${d.logRel} does not exist yet.`)];
  const out = [p.dim(`${d.logRel}${d.sessionLog.cut ? ' (only its last megabyte)' : ''}`)];
  const lines = d.sessionLog.text.replace(/\n$/, '').split('\n');
  for (let i = 0; i < lines.length; i++) {
    if (lines[i] !== '(thinking)') { out.push(lines[i]); continue; }
    let j = i + 1;
    while (j < lines.length && lines[j] !== '(end of thinking)') j++;
    const body = lines.slice(i + 1, j);
    const chars = body.reduce((s, l) => s + l.length + 1, 0);
    const open = j >= lines.length; // still thinking (or cut off)
    if (expand) { out.push(p.dim('(thinking)'), ...body.map((l) => p.dim(l))); if (!open) out.push(p.dim('(end of thinking)')); }
    else out.push(p.dim(`▸ thinking, ${num(chars)} characters${open ? ' so far' : ''}: ${(body.find((l) => l.trim()) || '').trim()}`));
    i = j;
  }
  return out;
}

function runnerLogLines(d, p) {
  if (d.runnerLog.text === null) return [p.dim('No logs/runner.log yet.')];
  const lines = d.runnerLog.text.replace(/\n$/, '').split('\n');
  return [...(d.runnerLog.cut ? [p.dim('(only the last megabyte)')] : []), ...lines.map((l) => (/ ### /.test(l) ? p.bold(l) : /FAIL|ERROR|STOPPED|OFF LIMITS/.test(l) ? p.red(l) : l))];
}

// Time and tokens spent on work that was thrown away: every session of a
// task later split, skipped or abandoned, and implementation attempts that
// didn't pass.
export function wastedWork(events) {
  const gone = new Set(events.filter((e) => ['split', 'skipped', 'abandoned', 'dropped'].includes(e.event)).map((e) => e.task));
  const failed = new Set(events.filter((e) => e.event === 'attempt-ended' && kv(e.detail).result !== 'pass').map((e) => `${e.task}/implement-${kv(e.detail).n}`));
  let secs = 0, out = 0, allSecs = 0, allOut = 0;
  for (const e of events.filter((x) => x.event === 'phase')) {
    const f = kv(e.detail);
    const s = Number(f.secs) || 0, o = Number(f.out) || 0;
    allSecs += s; allOut += o;
    if (gone.has(e.task) || failed.has(`${e.task}/${f.phase}`)) { secs += s; out += o; }
  }
  return { secs, out, allSecs, allOut };
}

export function metricsLines(d, p, now = Date.now()) {
  const live = d.live || {};
  const s = live.session, st = live.step, sv = live.server;
  const row = (label, value) => `  ${label.padEnd(16)}${value}`;
  const out = [];
  if (s) {
    out.push(p.bold(`Session: ${s.task ? `${s.task} ` : ''}${s.phase}`) + p.dim(`  (${s.model})`));
    out.push(row('Time', `${dur(sessionSecs(s, now))} of ${dur(s.limitSecs)}${s.pausedAt ? p.yellow(`; paused for ${dur(since(s.pausedAt, now))}`) : s.pausedSecs ? `; ${dur(s.pausedSecs)} paused, not counted` : ''}`));
    out.push(row('Steps', `${num(s.steps)}${s.capped ? `, ${p.yellow(`${s.capped} hit the output limit`)}` : ''}; longest ${dur(s.longestStepSecs)}`));
    const tools = Object.entries(s.tools || {}).sort((a, b) => b[1] - a[1]);
    out.push(row('Tool calls', `${num(tools.reduce((a, [, n]) => a + n, 0))}${tools.length ? `: ${tools.map(([t, n]) => `${t} ${n}`).join(', ')}` : ''}`));
    out.push(row('Output', `${num(s.outputTokens)} tokens${s.reasoningShare !== null && s.reasoningShare !== undefined ? `, ${Math.round(s.reasoningShare * 100)}% reasoning` : ''}${s.genTps ? `; ${s.genTps} tokens/s of step time` : ''}`));
    out.push(row('Context', `${k(s.context)} now, ${k(s.contextMax)} largest${s.contextLimit ? ` of ${k(s.contextLimit)}` : ''}; ${s.compactions} compaction${s.compactions === 1 ? '' : 's'}`));
    if (/^(implement|bare)/.test(s.phase)) out.push(row('First code edit', s.firstEditAt ? `after ${dur(s.firstEditSecs ?? (Date.parse(s.firstEditAt) - Date.parse(s.started)) / 1000)}` : p.yellow(`none yet, after ${dur(sessionSecs(s, now))}`)));
    const last = s.checks?.last;
    out.push(row('Checks', `${num(s.checks?.runs || 0)} run${s.checks?.runs === 1 ? '' : 's'}${s.checks?.secs ? ` (${dur(s.checks.secs)} in all)` : ''}${last ? `; last ${last.result || 'result not shown'}${last.failing ? `, ${last.failing} failing` : ''} (${dur(since(last.at, now))} ago)` : ''}`));
    if (s.attemptLogAt !== undefined && /^implement/.test(s.phase)) out.push(row('Attempt log', s.attemptLogAt ? `updated ${dur(since(s.attemptLogAt, now))} ago` : 'not written yet'));
    if (s.waitingFor) out.push(row('Waiting for', s.waitingFor));
    out.push(row('Last output', `${dur(since(s.lastEventAt || s.started, now))} ago`));
    out.push('');
  } else out.push(p.dim('No session in progress.'), '');

  if (st) {
    out.push(p.bold('Current step') + p.dim('  (from the server)'));
    out.push(row('Generated', `${num(st.decoded)} tokens${st.outputCap ? ` of ${num(st.outputCap)} (${Math.round((st.decoded / st.outputCap) * 100)}%)` : ''}${st.tps ? `; ${st.tps} tokens/s` : ''}`));
    if (st.context) out.push(row('Context', k(st.context)));
    out.push('');
  }

  if (sv) {
    out.push(p.bold(`Server${sv.model ? `: ${sv.model}` : ''}`) + (sv.at ? p.dim(`  (asked ${dur(since(sv.at, now))} ago)`) : ''));
    if (sv.error) out.push(`  ${p.yellow(sv.error)}`);
    if (sv.metricsMissing) out.push(`  ${p.yellow(sv.metricsMissing)}`);
    if (sv.prefillTps || sv.genTps) out.push(row('Speed', `prompt ${sv.prefillTps ?? '?'} tokens/s, generation ${sv.genTps ?? '?'} tokens/s (since the last poll)`));
    if (sv.mtp) out.push(row('MTP', sv.mtp.drafted ? `${Math.round((sv.mtp.accepted / sv.mtp.drafted) * 100)}% of ${num(sv.mtp.drafted)} drafted tokens accepted (this session)` : 'no drafts yet this session'));
    if (sv.gpu) out.push(row('GPU', `${sv.gpu.tempC ?? '?'} °C, ${sv.gpu.utilPct ?? '?'}% busy, ${sv.gpu.powerW ?? '?'} W, ${gb(sv.gpu.memUsed)} of ${gb(sv.gpu.memTotal)} GB`));
    if (sv.memTotal) out.push(row('Memory', `${gb(sv.memUsed)} of ${gb(sv.memTotal)} GB${sv.load1 !== null && sv.load1 !== undefined ? `; load ${sv.load1}` : ''}`));
    out.push('');
  }

  const w = wastedWork(d.events);
  const sessions = d.events.filter((e) => e.event === 'phase').length;
  out.push(p.bold('Run') + p.dim('  (all sessions, from run/state.tsv)'));
  out.push(row('Sessions', `${num(sessions)}; ${(w.allSecs / 3600).toFixed(1)} h; ${k(w.allOut)} tokens out`));
  if (w.allSecs) out.push(row('Thrown away', `${(w.secs / 3600).toFixed(1)} h (${Math.round((w.secs / w.allSecs) * 100)}%), ${k(w.out)} tokens: failed attempts, and tasks later split or skipped`));
  const more = statsLines(d.events).slice(2).filter(Boolean);
  for (const l of more) out.push(`  ${l.replace(/^- /, '')}`);
  return out;
}

export function inboxLines(d, p, now = Date.now()) {
  const out = [p.bold('Questions from the model') + p.dim('  (a: answer one)')];
  if (!d.questions.length) out.push(p.dim('  None open.'));
  for (const q of d.questions) {
    out.push('', `  ${p.bold(q.title)}`);
    const a = (d.answers || {})[q.id];
    if (a) {
      out.push(`    ${p.green(a.where === 'inbox' ? `Answered (${a.file}), not taken yet.`
        : a.where === 'waiting' ? `Answered (${a.file}), waiting for a replanning.`
          : `Answered (${a.file}); a replanning had it but left this open.`)}`);
    }
    for (const l of q.body.split('\n')) out.push(`    ${l}`);
  }
  const g = d.guidance;
  if (g) {
    const ago = (at) => `${dur((now - Date.parse(at)) / 1000)} ago`;
    out.push('', p.bold(`Your guidance for ${g.task}, the task in progress`) + p.dim('  (g: write some)'));
    if (!g.items.length) out.push(p.dim('  None.'));
    for (const i of g.items) {
      out.push(`  ${i.file}  ${i.where === 'inbox' ? p.yellow('waiting: goes to the model after its current step, or to the task\'s next session')
        : i.where === 'given' ? p.green(`given to the model ${ago(i.at)}, during ${i.during}`)
          : p.green(`taken ${ago(i.at)}, for every session of ${g.task} from then on`)}`);
    }
  }
  // Guidance for the task in progress is listed above.
  const others = d.notes.filter((n) => !g || !g.items.some((i) => i.where === 'inbox' && i.file === n.name));
  out.push('', p.bold(`${others.length < d.notes.length ? 'Other notes' : 'Notes'} waiting in inbox/`) + p.dim('  (taken at the next task boundary once unchanged for 30 s)'));
  if (!others.length) out.push(p.dim('  None.'));
  for (const n of others) {
    const first = (n.text.split('\n').find((l) => l.trim()) || '(empty)').trim();
    out.push(`  ${n.name}  ${p.dim(`${dur((now - n.mtimeMs) / 1000)} old`)}  ${first}`);
  }
  if (isBareRun(d.events)) out.push('', p.yellow('  A --bare run: only pause, continue, wrap up, stop and "budget +10h" do anything; other notes are only filed.'));
  out.push('', p.bold('Write to the run'),
    '  a  answer a question            n  a note about the project or a task',
    `  g  guide the task in progress${g ? ` (${g.task})` : ' (none now that can be guided)'}`,
    '  p  pause now (after the current step; the session is kept)',
    '  c  continue (a paused run)      w  wrap up      s  stop at the next task boundary',
    p.dim('  Notes open in $EDITOR (else nano); a note left empty is not sent.'));
  return out;
}

// ---------- the whole screen ----------

// view: { screen, scroll: [{ top, follow }], expand }. Returns { lines, total, top }.
export function render(d, view, width, height, now = Date.now(), color = true) {
  const p = paint(color);
  const head = topLines(d, width, view.screen, now, color);
  // The bottom lines: a question waiting for y, a message, or the keys.
  // They wrap, so a question's end ("y sends it") is never cut off.
  const keys = SCREENS[view.screen] === 'Inbox'
    ? ['1-5 screens', 'a answer', 'n note', 'g guide', 'p pause', 'c continue', 'w wrap up', 's stop', 'q quit']
    : ['1-5 screens', '↑↓ PgUp PgDn Home End scroll', ...(SCREENS[view.screen] === 'Session' ? ['t thinking'] : []), 'q quit'];
  const keyLines = pack(keys, width, ' · ');
  const foot = view.confirm ? wrap(view.confirm.text, width).map((l) => p.yellow(l))
    : view.message ? wrap(view.message, width)
      : null;
  const bodyH = Math.max(1, height - head.length - (foot || keyLines).length);
  const lineFns = {
    Status: statusLines, Runner: runnerLogLines, Session: (dd, pp) => sessionLogLines(dd, pp, view.expand),
    Metrics: (dd, pp) => metricsLines(dd, pp, now), Inbox: (dd, pp) => inboxLines(dd, pp, now),
  };
  const raw = lineFns[SCREENS[view.screen]](d, p);
  const body = [];
  for (const l of raw) {
    if (/\x1b\[/.test(l)) { for (const w of wrapColored(l, width)) body.push(w); }
    else for (const w of wrap(l, width, '  ')) body.push(w);
  }
  const sc = view.scroll[view.screen];
  const maxTop = Math.max(0, body.length - bodyH);
  if (sc.follow) sc.top = maxTop;
  sc.top = Math.min(Math.max(0, sc.top), maxTop);
  const shown = body.slice(sc.top, sc.top + bodyH);
  while (shown.length < bodyH) shown.push('');
  const pos = body.length > bodyH ? `lines ${sc.top + 1}-${Math.min(body.length, sc.top + bodyH)} of ${body.length}${sc.follow ? ', following' : ''}` : '';
  // The scroll position follows the keys when there is room for it.
  if (pos && visible(keyLines.at(-1)) + 3 + pos.length <= width) keyLines[keyLines.length - 1] += `   ${pos}`;
  const bottom = foot || keyLines.map((l) => p.dim(l));
  return { lines: [...head, ...shown.map((l) => clip(l, width)), ...bottom.map((l) => clip(l, width))], total: body.length, bodyH };
}

// A coloured line is wrapped on its visible text and keeps one colour for
// all its pieces (the screens colour whole lines or short spans only).
function wrapColored(line, width) {
  const plain = line.replace(ANSI, '');
  if (plain.length <= width) return [line];
  const m = line.match(/^(\x1b\[[0-9;]*m)/);
  const pieces = wrap(plain, width, '  ');
  return m ? pieces.map((x) => `${m[1]}${x}\x1b[0m`) : pieces;
}
