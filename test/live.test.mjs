// live.test.mjs - live statistics: counting a session's opencode events, and
// polling a (fake) llama-swap server without ever loading a model.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { SessionStats, ServerPoller, parseMetrics, writeLive, LiveSession } from '../lib/live.mjs';
import { statsLines, statusText, checkTimeLine } from '../lib/runner/report.mjs';

const T0 = Date.parse('2026-12-07T10:00:00Z');
const at = (min) => T0 + min * 60000;
const ev = (type, min, part) => ({ type, timestamp: at(min), part: { type, ...part } });
const finish = (min, input, cached, output) => ev('step_finish', min, { tokens: { input, output, reasoning: 0, cache: { read: cached, write: 0 } } });
const tool = (min, name, input, output = '') => ev('tool_use', min, { tool: name, state: { status: 'completed', input, output } });

test('a session is counted from its events', () => {
  const root = mkdtempSync(join(tmpdir(), 'live-'));
  mkdirSync(join(root, 'tasks', 't001'), { recursive: true });
  writeFileSync(join(root, 'tasks', 't001', 'attempt-log.md'), '# log\n');
  const s = new SessionStats({ root, task: 't001', phase: 'implement-1', model: 'x/y', outputCap: 1000, contextLimit: 200000, now: at(0) });
  const events = [
    ev('step_start', 0, {}),
    tool(0.1, 'read', { filePath: '/p/src/main.js' }),
    finish(1, 30000, 0, 100),
    ev('step_start', 1, {}),
    ev('reasoning', 11, { text: 'x'.repeat(9000) }),
    tool(11, 'write', { filePath: '/p/tasks/t001/attempt-log.md', content: 'y'.repeat(500) }),
    finish(11, 1000, 49000, 1000),             // capped; the longest step (10 min)
    ev('step_start', 11, {}),
    tool(12, 'edit', { filePath: '/p/src/water.js', oldString: 'a', newString: 'b' }),
    tool(12.5, 'bash', { command: 'harness check --view sweep 2>&1 | tail -5' }, '  FAIL: t009-sweep-off region\n  FAIL: wave-close probe\nRESULT: PARTIAL FAIL (only some views ran)'),
    finish(13, 2000, 18000, 500),              // context fell from 50k to 20k: a compaction
    ev('step_start', 13, {}),
    tool(14, 'bash', { command: 'harness check' }, '  Check time: 95 s (12 views and the default view; 13 page loads; up to 3 at a time)\nRESULT: PASS'),
    ev('text', 14, { text: 'z'.repeat(400) }),
    finish(15, 500, 21000, 400),
  ];
  for (const e of events) s.event(e);
  const j = s.toJSON();
  assert.equal(j.steps, 4);
  assert.equal(j.capped, 1);
  assert.equal(j.longestStepSecs, 600);
  assert.deepEqual(j.tools, { read: 1, write: 1, edit: 1, bash: 2 });
  assert.equal(j.outputTokens, 2000);
  assert.equal(j.context, 21500);
  assert.equal(j.contextMax, 50000);
  assert.equal(j.compactions, 1);
  assert.equal(j.firstEditAt, new Date(at(12)).toISOString(), 'the attempt log is not a code edit; water.js is');
  assert.deepEqual(j.checks, { runs: 2, secs: 95, last: { at: new Date(at(14)).toISOString(), result: 'PASS', failing: 0 } });
  assert.ok(j.reasoningShare > 0.8 && j.reasoningShare < 0.95, `reasoning share ${j.reasoningShare}`);
  assert.equal(j.genTps, Math.round((2000 / (15 * 60)) * 10) / 10);
  assert.equal(j.lastEventAt, new Date(at(15)).toISOString());
  assert.ok(j.attemptLogAt);
  const f = Object.fromEntries(s.phaseFields(null).split(';').map((x) => x.split('=')));
  assert.equal(f.steps, '4'); assert.equal(f.tools, '5'); assert.equal(f.ctxMax, '50000'); assert.equal(f.firstEdit, '720'); assert.equal(f.checks, '2'); assert.equal(f.checkSecs, '95');
  assert.ok(!/[\t\n]/.test(s.phaseFields(null)));
});

test('an ended turn with a background command behind it is waiting, until the next step', () => {
  const s = new SessionStats({ phase: 'implement-1', model: 'x/y', now: at(0) });
  const stop = (min) => ev('step_finish', min, { reason: 'stop', tokens: { input: 1, output: 1 } });
  s.event(stop(1));
  assert.equal(s.toJSON().waitingFor, null, 'nothing was started in the background');
  s.event(tool(2, 'shell', { command: 'cd /p && harness check --all 2>&1 | tail -4', background: true }, 'Command moved to the background (shell ID: sh_1).\nPID: 7'));
  s.event(ev('step_finish', 2, { reason: 'tool-calls', tokens: { input: 1, output: 1 } }));
  assert.equal(s.toJSON().waitingFor, null, 'the turn goes on');
  s.event(stop(3));
  assert.equal(s.toJSON().waitingFor, 'harness check --all', 'even when opencode does not report the wait');
  s.event({ type: 'background_wait', timestamp: at(3), jobs: [{ id: 'sh_1', kind: 'shell', title: 'node scratch/sweep.mjs' }] });
  assert.equal(s.toJSON().waitingFor, 'node scratch/sweep.mjs', 'opencode knows best');
  s.event(ev('step_start', 9, {}));
  assert.equal(s.toJSON().waitingFor, null);
  s.event(stop(10)); s.pause(at(11));
  assert.equal(s.toJSON().waitingFor, null, 'a pause stops the command too');
});

test('the last check run keeps its failures when the result line is cut off', () => {
  const s = new SessionStats({ phase: 'implement-1', model: 'x/y', now: at(0) });
  s.event(tool(1, 'bash', { command: 'harness check --view sweep | grep FAIL' }, '  FAIL: one\n  FAIL: two'));
  assert.deepEqual(s.toJSON().checks.last, { at: new Date(at(1)).toISOString(), result: null, failing: 2 });
});

test('Prometheus text is parsed with labels', () => {
  const mx = parseMetrics('# HELP a b\nllamacpp:prompt_tokens_total 61\nllamaswap_load_average{interval="1m"} 0.17\nllamaswap_load_average{interval="5m"} 0.07\n');
  assert.equal(mx['llamacpp:prompt_tokens_total'][0].value, 61);
  assert.deepEqual(mx.llamaswap_load_average[1], { labels: { interval: '5m' }, value: 0.07 });
});

// A fake llama-swap: /running, its own /metrics, and the model's /slots and
// /metrics under /upstream/<model>/. Records every path asked for.
function fakeSwap(state) {
  const seen = [];
  const server = http.createServer((req, res) => {
    seen.push(req.url);
    if (req.headers.authorization !== 'Bearer k') { res.writeHead(401); return res.end('{}'); }
    const send = (body, type = 'application/json') => { res.writeHead(200, { 'content-type': type }); res.end(typeof body === 'string' ? body : JSON.stringify(body)); };
    if (req.url === '/running') return send({ running: state.loaded ? [{ model: 'm', state: 'ready' }] : [] });
    if (req.url === '/metrics') return send('llamaswap_gpu_temperature_celsius{gpu="0",id="0",name="GPU"} 61\nllamaswap_gpu_util_percent{gpu="0",id="0",name="GPU"} 97.4\nllamaswap_gpu_power_draw_watts{gpu="0",id="0",name="GPU"} 88.25\nllamaswap_gpu_memory_used_bytes{gpu="0",id="0",name="GPU"} 5e10\nllamaswap_gpu_memory_total_bytes{gpu="0",id="0",name="GPU"} 1.2e11\nllamaswap_memory_used_bytes 5.5e10\nllamaswap_memory_total_bytes 1.3e11\nllamaswap_load_average{interval="1m"} 2.5\n', 'text/plain');
    if (req.url === '/upstream/m/slots') return send([{ id: 0, is_processing: false }, { id: 1, is_processing: true, id_task: 7, n_prompt_tokens: 90000 + state.decoded, next_token: [{ n_decoded: state.decoded }] }]);
    if (req.url === '/upstream/m/metrics') {
      const c = state.counters;
      return send(`llamacpp:prompt_tokens_total ${c.pt}\nllamacpp:prompt_seconds_total ${c.ps}\nllamacpp:tokens_predicted_total ${c.gt}\nllamacpp:tokens_predicted_seconds_total ${c.gs}\nllamacpp:spec_decode_num_draft_tokens_total ${c.d}\nllamacpp:spec_decode_num_accepted_tokens_total ${c.a}\n`, 'text/plain');
    }
    res.writeHead(404); res.end('404 page not found');
  });
  return new Promise((r) => server.listen(0, '127.0.0.1', () => r({ server, seen, url: `http://127.0.0.1:${server.address().port}/v1` })));
}

test('the poller never asks about a model that is not loaded', async () => {
  const state = { loaded: false, decoded: 0, counters: { pt: 0, ps: 0, gt: 0, gs: 0, d: 0, a: 0 } };
  const { server, seen, url } = await fakeSwap(state);
  try {
    const p = new ServerPoller({ url, key: 'k', name: 'm', outputCap: 32000 });
    const r = await p.poll(at(0));
    assert.match(r.server.error, /not loaded/);
    assert.equal(r.step, null);
    assert.equal(r.server.gpu.tempC, 61, 'the machine figures come from llama-swap itself');
    assert.ok(!seen.some((u) => u.startsWith('/upstream/')), `asked: ${seen.join(', ')}`);
  } finally { server.close(); }
});

test('the poller reports speeds since the last poll, the step in progress and this session\'s MTP figures', async () => {
  const state = { loaded: true, decoded: 1000, counters: { pt: 5000, ps: 10, gt: 2000, gs: 100, d: 900, a: 800 } };
  const { server, url } = await fakeSwap(state);
  try {
    const p = new ServerPoller({ url, key: 'k', name: 'm', outputCap: 32000 });
    let r = await p.poll(at(0));
    assert.equal(r.server.error, undefined);
    assert.equal(r.server.prefillTps, undefined, 'no speed until there is a previous poll');
    assert.deepEqual(r.server.mtp, { drafted: 0, accepted: 0 });
    assert.deepEqual(r.step, { decoded: 1000, context: 91000, outputCap: 32000, tps: null });
    assert.deepEqual(r.server.gpu, { tempC: 61, utilPct: 97, powerW: 88.3, memUsed: 5e10, memTotal: 1.2e11 });
    assert.equal(r.server.load1, 2.5);

    Object.assign(state, { decoded: 1450 });
    Object.assign(state.counters, { pt: 9000, ps: 20, gt: 2450, gs: 130, d: 1300, a: 1100 });
    r = await p.poll(at(0.5));
    assert.equal(r.server.prefillTps, 400);
    assert.equal(r.server.genTps, 15);
    assert.deepEqual(r.server.mtp, { drafted: 400, accepted: 300 });
    assert.equal(r.step.tps, 15);

    // The model was reloaded: its counters start again from zero.
    Object.assign(state.counters, { pt: 1000, ps: 2, gt: 100, gs: 10, d: 100, a: 90 });
    r = await p.poll(at(1));
    assert.deepEqual(r.server.mtp, { drafted: 500, accepted: 390 });
    assert.deepEqual(p.sessionFields(), { ppTps: 417, srvTps: 13.8, drafted: 500, accepted: 390 });
  } finally { server.close(); }
});

test('refused credentials and an unreachable server are reported, not thrown', async () => {
  const { server, url } = await fakeSwap({ loaded: true });
  try {
    const r = await new ServerPoller({ url, key: 'wrong', name: 'm' }).poll();
    assert.match(r.server.error, /refused the credentials/);
  } finally { server.close(); }
  const r = await new ServerPoller({ url: 'http://127.0.0.1:9/v1', name: 'm', timeoutMs: 2000 }).poll();
  assert.match(r.server.error, /could not reach/);
});

test('run/live.json is replaced whole, and a session without a server says why', async () => {
  const root = mkdtempSync(join(tmpdir(), 'live-'));
  writeLive(root, { state: 'RUNNING' });
  assert.equal(JSON.parse(readFileSync(join(root, 'run', 'live.json'), 'utf8')).state, 'RUNNING');
  let state = 'RUNNING';
  const live = new LiveSession({ root, state: () => state, stats: new SessionStats({ root, task: 't001', phase: 'plan', model: 'x/y' }) });
  live.event(ev('step_start', 0, {}));
  live.event(finish(1, 100, 0, 10));
  state = 'STOPPED (interrupted)';
  const fields = await live.stop();
  const j = JSON.parse(readFileSync(join(root, 'run', 'live.json'), 'utf8'));
  assert.equal(j.state, 'STOPPED (interrupted)');
  assert.equal(j.session.steps, 1);
  assert.match(j.server.error, /HARNESS_LLM_URL is not set/);
  assert.match(fields, /^steps=1;/);
});

test('the report adds up the sessions that carry statistics', () => {
  const evs = [
    { event: 'phase', detail: 'phase=plan;secs=60;in=1;out=100;exit=0' }, // from before statistics: left out
    { event: 'phase', detail: 'phase=plan;secs=600;in=1;out=1000;exit=0;steps=10;tools=12;ctxMax=40000;compactions=0;reasoning=0.5;tps=20;longestStep=120;checks=3;srvTps=21;ppTps=380;drafted=1000;accepted=800' },
    { event: 'phase', detail: 'phase=implement-1;secs=6000;in=1;out=3000;exit=0;steps=70;tools=80;ctxMax=127000;compactions=2;reasoning=0.9;tps=14;longestStep=2448;firstEdit=9480;checks=14;srvTps=13;ppTps=360;drafted=3000;accepted=2700' },
  ];
  const text = statsLines(evs).join('\n');
  assert.match(text, /Sessions with statistics: 2; model requests \(steps\): 80; tool calls: 92; check runs: 17/);
  assert.match(text, /Reasoning: about 80% of the output/);
  assert.match(text, /Largest context: 127,000 tokens; compactions: 2; longest single step: 41 min/);
  assert.match(text, /17 tokens\/s as the server measured it; 17 tokens\/s of step time; prompt processing 370 tokens\/s/);
  assert.match(text, /88% of 4,000 drafted tokens accepted/);
  assert.match(text, /median time to the first code edit 2 h 38 min/);
  assert.deepEqual(statsLines([{ event: 'phase', detail: 'phase=plan;secs=1;out=1' }]), []);
});

test('the report adds up the time spent in checks, the sessions\' and the runner\'s', () => {
  const evs = [
    { task: 't001', event: 'phase', detail: 'phase=implement-1;secs=6000;steps=70;checks=14;checkSecs=1500' },
    { task: 't001', event: 'check', detail: 'kind=verify;secs=300;views=40;code=0' },
    { task: '-', event: 'check', detail: 'kind=final-build;secs=420;views=52;code=0' },
  ];
  assert.equal(checkTimeLine(evs), '- Time in checks: 37 min in all: 25 min in sessions (14 runs), 12 min by the runner (2 runs); the runner\'s longest 7 min (final-build, 52 views)');
  assert.equal(checkTimeLine([{ event: 'phase', detail: 'phase=plan;secs=1;steps=1' }]), null, 'nothing to say from before check times were recorded');
});

test('median speeds of an even number of sessions show the exact mean of the middle two', () => {
  const ev = (tps, srv, pp) => ({ event: 'phase', detail: `phase=plan;secs=60;in=1;out=100;exit=0;steps=1;tps=${tps};srvTps=${srv};ppTps=${pp}` });
  const text = statsLines([ev(23.2, 23.8, 457), ev(23.3, 24.1, 458)]).join('\n');
  assert.match(text, /Generation speed, median of sessions: 23\.95 tokens\/s as the server measured it; 23\.25 tokens\/s of step time; prompt processing 457\.5 tokens\/s$/m);
});

test('status shows the task being worked on as current, not as pending', () => {
  const root = mkdtempSync(join(tmpdir(), 'status-'));
  const tasks = [
    { id: 't002', title: 'Second', estimate: 2 },
    { id: 't003', title: 'Third', estimate: 1 },
  ];
  let events = [
    { task: 't001', event: 'started', detail: 'title=First;est=1' },
    { task: 't001', event: 'accepted', detail: '' },
    { task: 't002', event: 'started', detail: 'title=Second;est=2' },
  ];
  const runner = {
    root, branch: 'm/run-1', o: { model: 'a', thinkModel: 'b' },
    events: () => events,
    worklist: () => ({ tasks }),
    currentLimits: () => ({ budget: { usedHours: 1, limitHours: Infinity }, growth: { total: 3, initial: 3, limit: 9, factor: 3 } }),
  };
  let text = statusText(runner, 'RUNNING');
  assert.match(text, /1 done, 0 skipped, 0 split, 1 pending\n- Current task: t002 Second \(2 h estimated\)\n/);
  assert.match(text, /Next pending tasks:\n\n- t003: Third \(1 h\)\n\n/);
  assert.doesNotMatch(text, /- t002:/);

  // Between tasks there is no current task, and every task left is pending.
  events = events.slice(0, 2);
  text = statusText(runner, 'RUNNING');
  assert.match(text, /2 pending\n- Time used/);
  assert.match(text, /- t002: Second \(2 h\)\n- t003: Third \(1 h\)/);
});
