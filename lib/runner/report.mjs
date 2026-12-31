// report.mjs - the status summary (run/status.md, at every boundary and
// pause) and the run report (run/report.md, at the end).

import { existsSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { openQuestions } from '../inbox.mjs';
import { minutes, localStamp, wrap } from './templates.mjs';
import { retiredViews, retiredName, isBareRun } from '../state.mjs';
import { bareStatus, bareOutcome, bareSessionTable } from './bare.mjs';

function kv(detail) {
  const o = {};
  for (const part of (detail || '').split(';')) { const i = part.indexOf('='); if (i > 0) o[part.slice(0, i)] = part.slice(i + 1); }
  return o;
}

// Lessons marked "(machine)", without the mark, each as one line: a lesson
// goes on until a blank line, a heading or the next item of the list.
export function machineCandidates(lessons) {
  const out = [];
  let cur = null;
  for (const line of (lessons || '').split('\n')) {
    const m = line.match(/^\s*[-*+]\s*\(machine\)\s*(.*)$/i);
    if (m) out.push(cur = [m[1]]);
    else if (cur && line.trim() && !/^\s{0,1}([-*+]|\d+[.)])\s|^\s*#/.test(line)) cur.push(line.trim());
    else cur = null;
  }
  return out.map((parts) => parts.join(' ').replace(/\s+/g, ' ').trim()).filter(Boolean);
}

export const LESSONS_TO_ADD = 'run/lessons-to-add.md';

// run/lessons-to-add.md: the (machine) lessons as a list, wrapped like the
// machine profile's, to paste into it. profile: how to name the profile file.
export function lessonsToAddText(candidates, profile) {
  return [
    '# Lessons to add to the machine profile', '',
    ...wrap(`The model marked these lessons \`(machine)\` in \`LESSONS.md\`: facts about this machine, its driver or the pinned three.js version. Check each one; paste those that hold into the machine profile, \`${profile}\`, under the section that fits, and leave out the others (see "Promoting machine facts" in the harness INSTRUCTIONS.md).`, 76),
    '',
    ...candidates.flatMap((l) => wrap(`- ${l}`, 76, '  ')),
    '',
  ].join('\n');
}

// A reopened run: each segment's own figures, so the original run stays
// comparable with other runs.
function segmentLines(ev, rows) {
  const cuts = ev.map((e, i) => (e.event === 'reopened' ? i : -1)).filter((i) => i >= 0);
  if (!cuts.length) return [];
  const bounds = [0, ...cuts, ev.length];
  const lines = ['## Segments', '', 'This run was reopened for tweaks. Each segment on its own:', '',
    '| Segment | Started | Finished | Model time | Tasks accepted | Tasks skipped | Harness versions |', '|---|---|---|---|---|---|---|'];
  for (let s = 0; s + 1 < bounds.length; s++) {
    const seg = ev.slice(bounds[s], bounds[s + 1]);
    const secs = seg.filter((e) => e.event === 'phase').reduce((t, e) => t + (Number(kv(e.detail).secs) || 0), 0);
    const fin = seg.filter((e) => e.event === 'finished').pop();
    const versions = [...new Set(seg.filter((e) => /^(run-started|resumed|reopened)$/.test(e.event)).map((e) => kv(e.detail).harness).filter(Boolean))];
    lines.push(`| ${s === 0 ? 'original run' : `reopened (${s + 1})`} | ${seg[0] ? localStamp(seg[0].time, false) : ''} | ${fin ? localStamp(fin.time, false) : 'not yet'} | ${minutes(secs)} | ${seg.filter((e) => e.event === 'accepted').length} | ${seg.filter((e) => e.event === 'skipped').length} | ${versions.join(', ')} |`);
  }
  lines.push('');
  return lines;
}

function capFmt(c) { return c ? `${c.cap.toLocaleString('en-CA')} tokens${c.known ? '' : ' (assumed; not in the configuration)'}` : '?'; }

// One row per task that was started.
export function taskRows(events) {
  const rows = new Map();
  const row = (id) => {
    if (!rows.has(id)) rows.set(id, { id, title: '', outcome: 'pending', est: null, secs: 0, total: 0, attempts: 0, sendBacks: 0, notes: [] });
    return rows.get(id);
  };
  for (const e of events) {
    if (!e.task || e.task === '-') continue;
    const d = kv(e.detail);
    if (e.event === 'started') { const r = row(e.task); r.title = d.title || ''; r.est = Number(d.est); r.outcome = 'in progress'; }
    if (!rows.has(e.task)) continue;
    const r = rows.get(e.task);
    if (e.event === 'phase') r.total += Number(d.secs || 0);
    if (e.event === 'attempt-ended') { r.attempts++; r.secs += Number(d.secs || 0); if (d.result === 'timeout') r.notes.push(`attempt ${d.n} timed out`); if (d.banked === '1') r.notes.push(`attempt ${d.n} saved by banking`); }
    if (e.event === 'verdict' && d.result === 'send-back') r.sendBacks++;
    if (e.event === 'verdict' && d.result === 'none') r.notes.push('no valid verdict');
    if (e.event === 'accepted') r.outcome = 'done';
    if (e.event === 'skipped') { r.outcome = 'skipped'; r.notes.push(d.reason || ''); }
    if (e.event === 'split') { r.outcome = 'split'; r.notes.push(`into ${d.pieces}`); }
    if (e.event === 'rethink') r.notes.push(`rethink: ${d.decision}`);
    if (e.event === 'relocked') r.notes.push('check corrected');
    if (e.event === 'guidance') r.notes.push('guided by the owner');
    if (e.event === 'plan-salvaged') r.notes.push('plan salvaged (checks only)');
  }
  return [...rows.values()];
}

export function statusText(runner, state) {
  const ev = runner.events();
  if (isBareRun(ev)) return bareStatus(runner, state);
  const rows = taskRows(ev);
  const count = (o) => rows.filter((r) => r.outcome === o).length;
  const lim = runner.currentLimits();
  const q = openQuestions(runner.root);
  const cur = rows.find((r) => r.outcome === 'in progress');
  // The worklist keeps a task until it is accepted: the one being worked on
  // is shown as the current task, not as pending.
  const tasks = runner.worklist().tasks;
  const curTask = cur && tasks.find((t) => t.id === cur.id);
  const pending = tasks.filter((t) => t.id !== cur?.id);
  const skipped = rows.filter((r) => r.outcome === 'skipped');
  const lines = [
    '# Run status', '',
    `**${state}** (updated ${localStamp(new Date(), false)})`, '',
    `- Models: \`${runner.o.model}\` (implementation), \`${runner.o.thinkModel}\` (everything else); branch \`${runner.branch}\``,
    `- Tasks: ${count('done')} done, ${count('skipped')} skipped, ${count('split')} split, ${pending.length} pending`,
    ...(cur ? [`- Current task: ${cur.id} ${curTask?.title || cur.title}${curTask ? ` (${curTask.estimate} h estimated)` : ''}`] : []),
    `- Time used: ${lim.budget.usedHours.toFixed(1)} h${Number.isFinite(lim.budget.limitHours) ? ` of a ${lim.budget.limitHours.toFixed(1)} h budget` : ''}`,
    `- Growth: ${lim.growth.total} tasks planned in all, against ${lim.growth.initial} initially (pause above ${lim.growth.limit}: ${lim.growth.factor}x, and at least 6 more)`,
    `- Open questions: ${q.length ? '' : 'none'}`,
    ...q.map((x) => `  - ${x}`),
    '',
    'Next pending tasks:', '',
    ...(pending.length ? pending.slice(0, 8).map((t) => `- ${t.id}: ${t.title} (${t.estimate} h)`) : ['- (none)']),
    ...(skipped.length ? ['', 'Skipped tasks (see `tasks/<id>/skipped.md`):', '', ...skipped.map((r) => `- ${r.id}: ${r.title || '(untitled)'} (${r.notes.filter(Boolean).join('; ') || 'no reason recorded'})`)] : []),
    '',
    'To steer the run, add a note in `inbox/` (see `inbox/README.md`).',
  ];
  return `${lines.join('\n')}\n`;
}

// The CDN copy of the final build (runner cdnBuild()), from this segment's
// last cdn-build event.
function cdnLines(ev) {
  const e = ev.filter((x) => x.event === 'cdn-build').pop();
  if (!e) return [];
  const d = kv(e.detail);
  const size = d.bytes ? `${Math.round(Number(d.bytes) / 1024)} KB instead of ${(Number(d.bundledBytes) / 1048576).toFixed(1)} MB` : '';
  const link = '[`build/cdn/index.html`](../build/cdn/index.html)';
  const note = d.note ? ` Note: ${d.note}.` : '';
  if (d.status === 'verified') return [`- Smaller copy for sharing, loading three.js from a CDN: ${link} (${size}; smoke-checked against the final build in ${d.secs} s).${note}`];
  if (d.status === 'unverified') return [`- Smaller copy for sharing, loading three.js from a CDN: ${link} (${size}). **Not smoke-checked**: ${d.problem}.`];
  if (d.status === 'failed') return [`- No CDN copy: its smoke check failed (${d.problem}), so it was removed. The check's screenshots are in this run's archived \`scratch/checks/cdn-smoke/\`.`];
  if (d.status === 'skipped') return [`- No CDN copy: skipped (${d.problem}).`];
  return [`- No CDN copy: ${d.problem || d.status}.`];
}

// The phone pass of the final build's check (no frame-rate target there).
export function mobileLine(settings, finalResult) {
  if (!settings.mobile) return '- Phones and tablets: not supported (project.json: "mobile": false)';
  const m = finalResult?.mobile;
  if (!m) return '- Phones and tablets: the phone pass did not run in the final check';
  const shots = '`scratch/checks/final-build/shots/mobile-*.png` (in this run\'s archive)';
  if (!m.failures.length) return `- Phones and tablets: the phone pass found no problems (a phone upright and turned, a tablet sideways and turned, touch input; WebKit, ${m.secs} s); screenshots in ${shots}`;
  return `- Phones and tablets: **${m.failures.length} problem(s) in the phone pass**; first: ${m.failures[0].replace(/\|/g, '/')}; screenshots in ${shots}`;
}

export function writeReport(runner, finalResult) {
  const ev = runner.events();
  const bare = isBareRun(ev);
  const rows = taskRows(ev);
  const count = (o) => rows.filter((r) => r.outcome === o).length;
  const started = ev.find((e) => e.event === 'run-started');
  const pre = ev.filter((e) => e.event === 'preflight').pop();
  const planned = ev.find((e) => e.event === 'planned');
  const lim = runner.currentLimits();
  const phases = {};
  let tokIn = 0, tokOut = 0;
  for (const e of ev.filter((x) => x.event === 'phase')) {
    const d = kv(e.detail);
    const p = d.phase.replace(/(-\d+)+$/, '');
    phases[p] = phases[p] || { n: 0, secs: 0, in: 0, out: 0, timeouts: 0, overflows: 0, capped: 0 };
    phases[p].n++; phases[p].secs += Number(d.secs || 0); phases[p].in += Number(d.in || 0); phases[p].out += Number(d.out || 0);
    if (d.timeout) phases[p].timeouts++;
    if (d.overflow) phases[p].overflows++;
    phases[p].capped += Number(d.capped || 0);
    tokIn += Number(d.in || 0); tokOut += Number(d.out || 0);
  }
  const done = rows.filter((r) => r.outcome === 'done');
  const estDone = done.reduce((s, r) => s + (r.est || 0), 0);
  const actDone = done.reduce((s, r) => s + r.secs, 0) / 3600;
  const totDone = done.reduce((s, r) => s + r.total, 0) / 3600;
  // Every harness version the run used, from its start and each restart.
  const versions = [];
  for (const e of ev.filter((x) => x.event === 'run-started' || x.event === 'resumed')) {
    const v = kv(e.detail).harness;
    if (v && (!versions.length || versions[versions.length - 1].v !== v)) versions.push({ v, at: e.time });
  }
  // Every model pair the run used (from its start and each restart).
  const pairs = [];
  for (const e of ev.filter((x) => x.event === 'run-started' || x.event === 'resumed')) {
    const d = kv(e.detail);
    if (!d.model) continue;
    const p = { model: d.model, think: d.think || d.model, at: pairs.length ? e.time : null };
    if (!pairs.length || pairs[pairs.length - 1].model !== p.model || pairs[pairs.length - 1].think !== p.think) pairs.push(p);
  }
  const finals = ev.filter((e) => e.event === 'final-review').map((e) => kv(e.detail));
  const reverted = ev.filter((e) => e.event === 'reverted').length;
  const lessons = existsSync(join(runner.root, 'LESSONS.md')) ? readFileSync(join(runner.root, 'LESSONS.md'), 'utf8').trim() : '(none)';
  const q = openQuestions(runner.root);
  const shots = existsSync(join(runner.root, 'showcase', 'shots')) ? readdirSync(join(runner.root, 'showcase', 'shots')).filter((f) => f.endsWith('.png')) : [];
  const pd = pre ? kv(pre.detail) : {};

  const out = [
    '# Run report', '',
    ...(bare ? ['- Mode: `--bare`: fresh sessions that each did what seemed most valuable next; no plan, tasks, locked checks or reviews'] : []),
    `- Models: ${bare ? 'every session' : 'implementation'} \`${runner.o.model}\` (per-step output limit ${capFmt(runner.caps.model)}); ${bare ? 'showcase' : 'every other session'} \`${runner.o.thinkModel}\` (${capFmt(runner.caps.think)})${pairs.length > 1 ? `; the run used these pairs: ${pairs.map((x) => `${x.model} + ${x.think}${x.at ? ` (from ${localStamp(x.at, false)})` : ''}`).join(', ')}` : ''}`,
    `- Branch \`${runner.branch}\`; machine profile \`${runner.machine.name}\``,
    `- Harness: ${versions.length ? versions.map((x, i) => (i === 0 ? `${x.v} (from the start)` : `${x.v} (from ${localStamp(x.at, false)})`)).join(', ') : 'unknown'}${kv(started?.detail).opencode ? `; opencode ${kv(started.detail).opencode} (at the start)` : ''}`,
    `- Started ${started ? localStamp(started.time, false) : '?'}; finished ${localStamp(new Date(), false)}`,
    `- Preflight: ${pre ? Object.entries(pd).map(([k, v]) => `${k} ${v}`).join(', ') : 'not run'}`,
    `- Model time (sessions): ${lim.budget.usedHours.toFixed(1)} h${Number.isFinite(lim.budget.limitHours) ? `; budget ${lim.budget.limitHours.toFixed(1)} h` : ''}`,
    `- Tokens: ${tokIn.toLocaleString('en-CA')} in, ${tokOut.toLocaleString('en-CA')} out`,
    '',
    '## Outcome', '',
    ...(bare ? [...bareOutcome(ev), `- Changes reverted by the guard: ${reverted}`] : [
    `- Initial plan: ${planned ? `${kv(planned.detail).tasks} tasks, ${kv(planned.detail).hours} h estimated` : '?'}`,
    `- Tasks: ${count('done')} done, ${count('skipped')} skipped, ${count('split')} split; ${lim.growth.added} added after planning (growth to ${(lim.growth.total / Math.max(1, lim.growth.initial)).toFixed(2)}x)`,
    `- Done tasks: ${estDone.toFixed(1)} h estimated, ${totDone.toFixed(1)} h actual in all sessions (ratio ${estDone ? (totDone / estDone).toFixed(2) : '?'}), of which ${actDone.toFixed(1)} h implementation`,
    `- Send-backs by the reviewer: ${rows.reduce((s, r) => s + r.sendBacks, 0)}; rethinks: ${ev.filter((e) => e.event === 'rethink').length}; checks corrected: ${ev.filter((e) => e.event === 'relocked').length}; changes reverted by the guard: ${reverted}`,
    `- Earlier checks retired: ${retiredViews(ev).map((r) => `${retiredName(r)} (by ${r.by})`).join(', ') || 'none'}`,
    ...(ev.some((e) => e.event === 'unretired') ? [`- Retirements the reviewer rejected: ${ev.filter((e) => e.event === 'unretired').map((e) => `${retiredName(retiredViews([{ ...e, event: 'retired' }])[0] || { view: e.detail })} (by ${e.task})`).join(', ')}`] : []),
    ]),
    `- Reaching for earlier runs' work (archive, other runs' git history): ${ev.filter((e) => e.event === 'off-limits').map((e) => `${e.task === '-' ? '' : `${e.task} `}${kv(e.detail).phase} (${kv(e.detail).count}x: ${kv(e.detail).what})`).join('; ') || 'none seen'}`,
    ...(bare ? [] : [
    `- Rewinds requested by notes: ${ev.filter((e) => e.event === 'rewound').map((e) => `redo from ${e.task} (abandoned work on ${kv(e.detail).archive})`).join('; ') || 'none'}`,
    `- Final reviews: ${finals.length ? finals.map((f) => `round ${f.round}: ${f.result}`).join('; ') : 'none'}`,
    ]),
    ...[checkTimeLine(ev)].filter(Boolean),
    mobileLine(runner.settings, finalResult),
    `- Final build: frame time ${finalResult?.frame?.medianMs ?? '?'} ms median at ${finalResult?.frame?.viewport ?? '?'} (limit ${runner.settings.maxFrameMs} ms); startup ${finalResult?.startupSeconds ?? '?'} s (limit ${runner.settings.startupSeconds} s); ${finalResult ? (finalResult.pass ? (bare ? 'its checks pass' : 'all regression views pass') : `${finalResult.failures.length} problem(s) in the final ${bare ? 'check' : 'views'}`) : 'final check not available'}`,
    '',
    ...(bare ? bareSessionTable(ev) : [
    '## Tasks', '',
    '| Task | Title | Outcome | Estimate | Actual, all sessions | Implementation | Attempts | Send-backs | Notes |',
    '|---|---|---|---|---|---|---|---|---|',
    ...rows.map((r) => `| ${r.id} | ${r.title} | ${r.outcome} | ${r.est ?? ''} h | ${minutes(r.total)} | ${minutes(r.secs)} | ${r.attempts} | ${r.sendBacks} | ${r.notes.filter(Boolean).join('; ').replace(/\|/g, '/')} |`),
    '',
    ]),
    '## Sessions by phase', '',
    '| Phase | Sessions | Time | Tokens in | Tokens out | Timeouts | Overflows | Capped steps |',
    '|---|---|---|---|---|---|---|---|',
    ...Object.entries(phases).map(([p, v]) => `| ${p} | ${v.n} | ${minutes(v.secs)} | ${v.in.toLocaleString('en-CA')} | ${v.out.toLocaleString('en-CA')} | ${v.timeouts} | ${v.overflows} | ${v.capped} |`),
    '',
    `"Capped steps" hit the model's per-step output limit (opencode's \`limit.output\`: ${capFmt(runner.caps.model)} ${bare ? 'in general' : 'for implementation'}, ${capFmt(runner.caps.think)} for ${bare ? 'the showcase' : 'every other session'}): one long stretch of reasoning cut off before any action.`,
    '',
    ...statsLines(ev),
    ...segmentLines(ev, rows),
    ...(bare ? [] : [
    '## Open questions', '',
    ...(q.length ? q.map((x) => `- ${x}`) : ['None.']),
    '',
    '## Final LESSONS.md', '',
    lessons.split('\n').map((l) => `> ${l}`).join('\n'),
    '',
    ]),
    ...machineCandidates(lessons).length ? ['## Candidates for the machine profile', '', `Lessons the model marked \`(machine)\`: facts about this machine, its driver or the pinned three.js version. They are also in [\`${LESSONS_TO_ADD}\`](lessons-to-add.md), ready to paste: copy the ones that hold into the machine profile by hand (see "Promoting machine facts" in the harness INSTRUCTIONS.md).`, '', ...machineCandidates(lessons).map((l) => `- ${l}`), ''] : [],
    '## Files', '',
    '- Final build: [`build/index.html`](../build/index.html)',
    ...cdnLines(runner.segmentEvents()),
    `- Showcase: [\`showcase/notes.md\`](../showcase/notes.md)${shots.length ? `; ${shots.map((f) => `[${f}](../showcase/shots/${f})`).join(', ')}` : ''}`,
    ...(bare ? ['- The model\'s notes from session to session: [`progress.md`](../progress.md)'] : [
    `- Final reviews: ${finals.map((f) => `[round ${f.round}](final-review-${f.round}.md)`).join(', ') || 'none'}`,
    '- Per-task files (plans, checks, attempt logs, patches, verdicts, screenshots): `tasks/<id>/`',
    ]),
    '',
  ];
  writeFileSync(join(runner.root, 'run', 'report.md'), out.join('\n'));
}

// Time spent in "harness check": the sessions' own checks (from their
// "phase" events) and the runner's (its "check" events).
export function checkTimeLine(ev) {
  const sess = ev.filter((e) => e.event === 'phase').map((e) => kv(e.detail)).filter((d) => d.checkSecs !== undefined);
  const runner = ev.filter((e) => e.event === 'check').map((e) => ({ task: e.task, ...kv(e.detail) }));
  if (!sess.length && !runner.length) return null;
  const sSecs = sess.reduce((s, d) => s + Number(d.checkSecs || 0), 0);
  const sRuns = sess.reduce((s, d) => s + Number(d.checks || 0), 0);
  const rSecs = runner.reduce((s, d) => s + Number(d.secs || 0), 0);
  const long = runner.reduce((a, d) => (!a || Number(d.secs) > Number(a.secs) ? d : a), null);
  return `- Time in checks: ${minutes(sSecs + rSecs)} in all: ${minutes(sSecs)} in sessions (${sRuns} run${sRuns === 1 ? '' : 's'}), ${minutes(rSecs)} by the runner (${runner.length} run${runner.length === 1 ? '' : 's'})${long ? `; the runner's longest ${minutes(Number(long.secs))} (${long.kind}${long.task !== '-' ? ` of ${long.task}` : ''}${long.views ? `, ${long.views} views` : ''})` : ''}`;
}

// Whole-run statistics from the figures each session's "phase" event carries
// (sessions from before the harness recorded them are left out).
export function statsLines(ev) {
  const ds = ev.filter((e) => e.event === 'phase').map((e) => kv(e.detail)).filter((d) => d.steps !== undefined);
  if (!ds.length) return [];
  const num = (d, k) => (d[k] === undefined ? null : Number(d[k]));
  const sum = (k) => ds.reduce((s, d) => s + (num(d, k) || 0), 0);
  const median = (xs) => { const v = xs.filter((x) => x !== null && Number.isFinite(x)).sort((a, b) => a - b); return v.length ? (v.length % 2 ? v[(v.length - 1) / 2] : (v[v.length / 2 - 1] + v[v.length / 2]) / 2) : null; };
  const out = Object.fromEntries(ds.map((d, i) => [i, num(d, 'out') || 0]));
  const lines = [];
  lines.push(`- Sessions with statistics: ${ds.length}; model requests (steps): ${sum('steps').toLocaleString('en-CA')}; tool calls: ${sum('tools').toLocaleString('en-CA')}; check runs: ${sum('checks').toLocaleString('en-CA')}`);
  const withR = ds.map((d, i) => [num(d, 'reasoning'), out[i]]).filter(([r]) => r !== null);
  const wOut = withR.reduce((s, [, o]) => s + o, 0);
  if (wOut) lines.push(`- Reasoning: about ${Math.round((withR.reduce((s, [r, o]) => s + r * o, 0) / wOut) * 100)}% of the output (by characters)`);
  const ctx = Math.max(...ds.map((d) => num(d, 'ctxMax') || 0));
  if (ctx) lines.push(`- Largest context: ${ctx.toLocaleString('en-CA')} tokens; compactions: ${sum('compactions')}; longest single step: ${minutes(Math.max(...ds.map((d) => num(d, 'longestStep') || 0)))}`);
  // The median of an even number of sessions is the mean of the middle two:
  // exact at one more decimal than the sessions' figures (23.95 from 23.9
  // and 24, not 23.950000000000003).
  const round = (x, d) => (x === null ? null : Math.round(x * 10 ** d) / 10 ** d);
  const tps = round(median(ds.map((d) => num(d, 'tps'))), 2);
  const srv = round(median(ds.map((d) => num(d, 'srvTps'))), 2);
  const pp = round(median(ds.map((d) => num(d, 'ppTps'))), 1);
  if (tps !== null || srv !== null) lines.push(`- Generation speed, median of sessions: ${srv !== null ? `${srv} tokens/s as the server measured it` : ''}${srv !== null && tps !== null ? '; ' : ''}${tps !== null ? `${tps} tokens/s of step time` : ''}${pp !== null ? `; prompt processing ${pp} tokens/s` : ''}`);
  const drafted = sum('drafted');
  if (drafted) lines.push(`- Speculative decoding (MTP): ${Math.round((sum('accepted') / drafted) * 100)}% of ${drafted.toLocaleString('en-CA')} drafted tokens accepted`);
  const fe = median(ds.filter((d) => /^(implement|bare)/.test(d.phase || '')).map((d) => num(d, 'firstEdit')));
  if (fe !== null) lines.push(`- Implementation sessions: median time to the first code edit ${minutes(fe)}`);
  return ['## Session statistics', '', ...lines, ''];
}
