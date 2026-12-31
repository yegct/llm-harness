// watch.test.mjs - what `harness watch` draws, from a small fake project.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, utimesSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { loadData, render, sessionLogLines, inboxLines, wastedWork, clip, visible, paint } from '../lib/watch.mjs';
import { CONTROLS } from '../lib/watch-notes.mjs';

const NOW = Date.parse('2026-12-07T13:10:00Z');
const ago = (min) => new Date(NOW - min * 60000).toISOString();

function project({ live = true, updatedMinAgo = 0.2 } = {}) {
  const root = mkdtempSync(join(tmpdir(), 'watch-'));
  for (const d of ['run', 'logs/t001', 'logs/t002', 'inbox']) mkdirSync(join(root, d), { recursive: true });
  writeFileSync(join(root, 'run', 'state.tsv'), [
    '# time\ttask\tevent\tdetail',
    `${ago(300)}\tt001\tphase\tphase=plan;secs=3600;in=1;out=1000;exit=0`,
    `${ago(200)}\tt001\tphase\tphase=implement-1;secs=7200;in=1;out=5000;exit=0;steps=10;tools=12;ctxMax=40000;compactions=0;reasoning=0.5;tps=20;longestStep=120;checks=3`,
    `${ago(199)}\tt001\tattempt-ended\tn=1;result=timeout;secs=7200`,
    `${ago(100)}\tt001\tphase\tphase=implement-2;secs=3600;in=1;out=2000;exit=0`,
    `${ago(99)}\tt001\tattempt-ended\tn=2;result=pass;secs=3600`,
    `${ago(98)}\tt001\taccepted\tattempt=2`,
    '',
  ].join('\n'));
  writeFileSync(join(root, 'run', 'status.md'), '# Run status\n\n**RUNNING** (updated earlier)\n\n- Tasks: 1 done\n');
  writeFileSync(join(root, 'logs', 'runner.log'), '2026-12-07 06:00:00 MDT  t002 implement-1: session started\n2026-12-07 06:00:00 MDT  ### PAUSED: budget.\n');
  writeFileSync(join(root, 'logs', 't001', 'implement-2.log'), 'old session\n');
  writeFileSync(join(root, 'logs', 't002', 'implement-1.log'), [
    'RUNNER: starting', '(thinking)', 'Let me read the files first.', 'More thought.', '(end of thinking)',
    '[read completed] {"path":"src/main.js"}', '(thinking)', 'Now the water shader', 'still going',
  ].join('\n') + '\n');
  utimesSync(join(root, 'logs', 't001', 'implement-2.log'), new Date(NOW - 3600e3), new Date(NOW - 3600e3));
  writeFileSync(join(root, 'inbox', 'README.md'), 'never counted\n');
  writeFileSync(join(root, 'inbox', 'fog.md'), 'about: general\nMore fog.\n');
  writeFileSync(join(root, 'questions.md'), '# Questions\n\n## Q001: Units\n\nDefault: metres.\n');
  if (live) {
    writeFileSync(join(root, 'run', 'live.json'), JSON.stringify({
      updated: ago(updatedMinAgo), state: 'RUNNING',
      session: { task: 't002', phase: 'implement-1', model: 'x/y', started: ago(75), limitSecs: 21600, log: 'logs/t002/implement-1.log', steps: 5, capped: 1, longestStepSecs: 1800, tools: { read: 3, edit: 1 }, outputTokens: 40000, reasoningShare: 0.9, context: 50000, contextMax: 60000, contextLimit: 200000, compactions: 0, genTps: 14, lastEventAt: ago(12), firstEditAt: null, checks: { runs: 2, last: { at: ago(20), result: 'FAIL', failing: 2 } }, attemptLogAt: null },
      step: { decoded: 8192, context: 58000, outputCap: 32768, tps: 13.5 },
      server: { at: ago(0.3), model: 'y', prefillTps: 380, genTps: 13.4, mtp: { drafted: 1000, accepted: 840 }, gpu: { tempC: 60, utilPct: 98, powerW: 90, memUsed: 5e10, memTotal: 1.2e11 }, memUsed: 5.5e10, memTotal: 1.3e11, load1: 2 },
    }));
  }
  return root;
}

const view = (screen) => ({ screen, scroll: [0, 1, 2, 3, 4].map((i) => ({ top: 0, follow: i === 1 || i === 2 })), expand: false });
const draw = (d, screen, w = 100, h = 30) => render(d, typeof screen === 'number' ? view(screen) : screen, w, h, NOW, false).lines;

test('the top lines say where the session stands and what needs attention', () => {
  const d = loadData(project());
  const top = draw(d, 0).slice(0, 3).join('\n');
  assert.match(top, /RUNNING · t002 implement-1 · 1 h 15 min of 6 h/);
  assert.match(top, /step 8,192 tok \(25%\) 13\.5 t\/s/);
  assert.match(top, /ctx 58k\/200k/);
  assert.match(top, /check FAIL \(2\)/);
  assert.match(top, /quiet 12 min/);
  assert.match(top, /1 open question · 1 note waiting/);
  assert.doesNotMatch(top, /no update/);
});

test('a session waiting for a background command says so, instead of quiet', () => {
  const root = project();
  const f = join(root, 'run', 'live.json');
  const live = JSON.parse(readFileSync(f, 'utf8'));
  live.session.waitingFor = 'harness check --all';
  writeFileSync(f, JSON.stringify(live));
  const d = loadData(root);
  const top = draw(d, 0).slice(0, 4).join('\n');
  assert.match(top, /waiting for harness check --all \(12 min\)/);
  assert.doesNotMatch(top, /quiet/);
  assert.match(draw(d, 3).join('\n'), /Waiting for +harness check --all/);
});

test('paused mid-session: the time paused is not counted, and c continues', () => {
  const root = project();
  const f = join(root, 'run', 'live.json');
  const live = JSON.parse(readFileSync(f, 'utf8'));
  live.state = 'PAUSED (mid-session: t002 implement-1)';
  Object.assign(live.session, { pausedSecs: 600, pausedAt: ago(15), lastEventAt: ago(16) });
  live.step = null;
  writeFileSync(f, JSON.stringify(live));
  const d = loadData(root);
  const top = draw(d, 0).slice(0, 4).join('\n');
  assert.match(top, /PAUSED \(mid-session: t002 implement-1\) · t002 implement-1 · 50 min of 6 h/);
  assert.match(top, /paused: c on the Inbox screen continues/);
  assert.doesNotMatch(top, /quiet|no update/);
  assert.match(draw(d, 3).join('\n'), /Time\s+50 min of 6 h; paused for 15 min/);
  assert.match(draw(d, 4).join('\n'), /p pause · c continue/);
});

test('the screens, in order: status, runner log, session log, metrics, inbox', () => {
  const d = loadData(project());
  assert.match(draw(d, 0)[2], / 1 Status  2 Runner  3 Session  4 Metrics  5 Inbox /);
  assert.ok(draw(d, 1).join('\n').includes('PAUSED: budget'));
  assert.ok(draw(d, 2).join('\n').includes('▸ thinking'));
});

test('a live.json that stopped changing mid-session is flagged', () => {
  const d = loadData(project({ updatedMinAgo: 10 }));
  assert.match(draw(d, 0).slice(0, 4).join('\n'), /no update for 10 min: runner stopped\?/);
});

test('every line fits the terminal, and the screen is exactly its height', () => {
  const d = loadData(project());
  for (const s of [0, 1, 2, 3, 4]) for (const [w, h] of [[60, 20], [100, 30], [160, 50]]) {
    const lines = render(d, view(s), w, h, NOW, true).lines;
    assert.equal(lines.length, h, `screen ${s + 1} at ${w}x${h}`);
    for (const l of lines) assert.ok(visible(l) <= w, `screen ${s + 1} at ${w}: ${JSON.stringify(l)}`);
  }
});

test('nothing at the top or bottom is cut off: questions, messages, alerts and keys wrap', () => {
  const d = loadData(project({ updatedMinAgo: 10 }));
  const words = (s) => s.replace(/\s+/g, ' ').trim();
  for (const w of [60, 80, 100]) {
    for (const c of Object.values(CONTROLS)) {
      const lines = render(d, { ...view(4), confirm: { line: c.line, text: c.ask } }, w, 24, NOW, false).lines;
      assert.equal(lines.length, 24);
      assert.ok(words(lines.join(' ')).includes(words(c.ask)), `"${c.line}" at ${w}`);
      assert.ok(lines.every((l) => !l.includes('…')), `nothing clipped at ${w}`);
    }
    const msg = 'Wrote inbox/20261207-153000-stop.md: the runner takes it at the next task boundary (a paused run: within about a minute and a half).';
    assert.ok(words(render(d, { ...view(4), message: msg }, w, 24, NOW, false).lines.join(' ')).includes(msg), `message at ${w}`);
    const all = draw(d, 4, w, 24).join(' ');
    for (const part of ['no update for 10 min: runner stopped?', '1 open question', '1 note waiting', 'check FAIL (2)', 'quiet 12 min', 's stop', 'q quit']) {
      assert.ok(all.includes(part), `"${part}" at ${w}`);
    }
  }
});

test('the session log follows the live session and collapses thinking', () => {
  const d = loadData(project());
  assert.equal(d.logRel, 'logs/t002/implement-1.log');
  const p = paint(false);
  const lines = sessionLogLines(d, p);
  assert.deepEqual(lines.slice(1), [
    'RUNNER: starting',
    '▸ thinking, 43 characters: Let me read the files first.',
    '[read completed] {"path":"src/main.js"}',
    '▸ thinking, 33 characters so far: Now the water shader',
  ]);
  const open = sessionLogLines(d, p, true);
  assert.ok(open.includes('More thought.') && open.includes('still going'));
});

test('binary output in a log, a note or a question reaches the screen with no control characters', () => {
  const root = project();
  const png = '\x89PNG\r\n\x1a\n\x00\x00\x00\rIHDR\x07\x07\x1b[2J\x9b\x7f';
  writeFileSync(join(root, 'logs', 't002', 'implement-1.log'), `[bash completed] {"command":"cat a.png"}\n  -> ${png}\tend\r\n`);
  writeFileSync(join(root, 'questions.md'), '# Questions\n\n## Q001: Units\x07\n\nDefault: metres\x1b[31m.\n');
  writeFileSync(join(root, 'inbox', 'fog.md'), 'about: general\nMore fog.\x07\n');
  const d = loadData(root);
  const all = [...[0, 1, 2, 3, 4].flatMap((sc) => draw(d, sc)), ...sessionLogLines(d, paint(false))].join('\n');
  assert.doesNotMatch(all, /[\x00-\x09\x0b-\x1f\x7f-\x9f]/);
  assert.ok(sessionLogLines(d, paint(false)).includes('  -> \ufffdPNG'), 'a line still shows what it was');
  assert.match(d.sessionLog.text, /IHDR\ufffd\ufffd\ufffd\[2J\ufffd\ufffd end\n/);
});

test('an answered question says where its answer is, and is no longer counted as open', () => {
  const root = project();
  mkdirSync(join(root, 'feedback'));
  writeFileSync(join(root, 'questions.md'), ['# Questions', '', '## Q001: Units', '', 'Default: metres.', '', '## Q002: Sky', '', 'Default: blue.', '', '## Q003: Fog', '', 'Default: none.', '', '## Q004: Sun', '', 'Default: noon.', ''].join('\n'));
  writeFileSync(join(root, 'feedback', '001-units.md'), 'answer: Q001\nFeet.\n');
  writeFileSync(join(root, 'feedback', '002-fog.md'), 'about: Q003\nLight fog.\n');
  writeFileSync(join(root, 'inbox', 'sky.md'), 'answer: Q002\nGrey.\n');
  writeFileSync(join(root, 'run', 'state.tsv'), readFileSync(join(root, 'run', 'state.tsv'), 'utf8') + [
    `${ago(50)}\t-\tnote\t001-units.md`,
    `${ago(49)}\t-\tnote\t002-fog.md`,
    `${ago(40)}\tt001\treplanned\tadded=0;dropped=0;notes=002-fog.md`,
    '',
  ].join('\n'));
  const d = loadData(root);
  const lines = inboxLines(d, paint(false), NOW).join('\n');
  assert.match(lines, /Q001: Units\n    Answered \(feedback\/001-units\.md\), waiting for a replanning\./);
  assert.match(lines, /Q002: Sky\n    Answered \(inbox\/sky\.md\), not taken yet\./);
  assert.match(lines, /Q003: Fog\n    Answered \(feedback\/002-fog\.md\); a replanning had it but left this open\./);
  assert.match(lines, /Q004: Sun\n    Default: noon\./);
  assert.match(draw(d, 0).join('\n'), /1 open question(?!s)/);
});

test('without live.json the session log is the one written last', () => {
  const d = loadData(project({ live: false }));
  assert.equal(d.logRel, 'logs/t002/implement-1.log');
  assert.match(draw(d, 0)[0], /lighthouse|watch-|RUNNING/);
});

test('the metrics screen shows the session, the step, the server and the run', () => {
  const text = draw(loadData(project()), 3, 120, 60).join('\n');
  assert.match(text, /Steps +5, 1 hit the output limit; longest 30 min/);
  assert.match(text, /Tool calls +4: read 3, edit 1/);
  assert.match(text, /Output +40,000 tokens, 90% reasoning; 14 tokens\/s of step time/);
  assert.match(text, /First code edit +none yet, after 1 h 15 min/);
  assert.match(text, /Generated +8,192 tokens of 32,768 \(25%\); 13\.5 tokens\/s/);
  assert.match(text, /MTP +84% of 1,000 drafted tokens accepted/);
  assert.match(text, /GPU +60 °C, 98% busy, 90 W, 50\.0 of 120\.0 GB/);
  assert.match(text, /Sessions +3; 4\.0 h; 8k tokens out/);
  assert.match(text, /Thrown away +2\.0 h \(50%\), 5k tokens/);
  assert.match(text, /model requests \(steps\): 10/);
});

test('thrown-away work: failed attempts and tasks that were split', () => {
  const ev = (task, event, detail) => ({ task, event, detail });
  const w = wastedWork([
    ev('t1', 'phase', 'phase=plan;secs=100;out=10'), ev('t1', 'phase', 'phase=implement-1;secs=1000;out=100'),
    ev('t1', 'attempt-ended', 'n=1;result=timeout'), ev('t1', 'split', 'pieces=t1a'),
    ev('t2', 'phase', 'phase=implement-1;secs=500;out=50'), ev('t2', 'attempt-ended', 'n=1;result=pass'),
  ]);
  assert.deepEqual(w, { secs: 1100, out: 110, allSecs: 1600, allOut: 160 });
});

test('scrolling: a followed log shows its end; the top is kept within range', () => {
  const d = loadData(project());
  const v = view(1);
  let lines = render(d, v, 80, 6, NOW, false).lines;
  assert.match(lines[lines.length - 2], /PAUSED: budget/);
  v.scroll[1] = { top: 999, follow: false };
  render(d, v, 80, 6, NOW, false);
  assert.ok(v.scroll[1].top <= 1);
  assert.equal(clip('abcdefghij', 5), 'abcd…');
});
