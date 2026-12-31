// live.mjs - live statistics while a run goes on, for `harness watch`.
//
// The runner keeps run/live.json up to date (not committed): the current
// session's figures, counted from opencode's events, and, when
// HARNESS_LLM_URL is set, what the model server reports (polled every
// HARNESS_LIVE_POLL_SECONDS, default 30). Between sessions the file holds
// only the run's state. Each session's totals also go into its "phase"
// event in run/state.tsv, so whole-run figures can be added up later.
//
// The server is asked only about the model the session uses, and only once
// llama-swap's /running says it is loaded: asking llama-swap's
// /upstream/<model>/... for a model that isn't loaded would load it,
// possibly unloading the one in use. A plain llama-server (no /running) is
// asked directly. llama-server's /metrics needs --metrics; without it the
// prompt and generation speeds and the MTP figures are simply missing.

import { existsSync, statSync, writeFileSync, renameSync, mkdirSync } from 'node:fs';
import { join, dirname } from 'node:path';

const EDIT_TOOLS = new Set(['edit', 'write', 'patch', 'multiedit', 'apply_patch']);
const SHELL_TOOLS = new Set(['bash', 'shell']);
const COMPACTION_FROM = 20000; // a drop below 60% of a context at least this big is a compaction

const iso = (ms) => new Date(ms).toISOString();
const round = (x, d = 1) => (x === null || x === undefined || !Number.isFinite(x) ? null : Math.round(x * 10 ** d) / 10 ** d);

// A background command in a few words: the harness check in it, or its start.
const shortCommand = (c) => ((String(c).match(/\bharness check[^|;&<>\n]*/) || [])[0]?.replace(/\s+2$/, '') || String(c).split('\n')[0]).trim().slice(0, 60);

// One session's figures, from opencode's JSON events.
export class SessionStats {
  constructor({ root, task = null, phase, model, log = null, limitSecs = null, contextLimit = null, outputCap = null, now = Date.now() }) {
    Object.assign(this, { root, task, phase, model, log, limitSecs, contextLimit, outputCap });
    this.startedMs = now;
    this.steps = 0; this.capped = 0; this.longestStepSecs = 0; this.stepSecs = 0;
    this.tools = {}; this.outputTokens = 0;
    this.reasoningChars = 0; this.otherChars = 0;
    this.context = 0; this.contextMax = 0; this.compactions = 0;
    this.stepStartMs = null; this.lastEventMs = null; this.firstEditMs = null;
    this.checks = { runs: 0, secs: 0, last: null };
    // What an ended turn waits for: opencode resumes the session when its
    // background command finishes. opencode reports a wait only when the number
    // of commands changes, so an ended turn counts as waiting for the last one
    // started; if nothing is running, the session ends at once anyway.
    this.lastBackground = null; this.waitingFor = null;
    // Pauses in the middle of the session: [startMs, endMs] (endMs null while paused).
    this.pauses = [];
  }

  pause(now = Date.now()) { if (!this.pausedAtMs) { this.pauses.push([now, null]); this.stepStartMs = null; this.waitingFor = null; this.lastBackground = null; } }
  resume(now = Date.now()) { const last = this.pauses.at(-1); if (last && last[1] === null) last[1] = now; }
  get pausedAtMs() { const last = this.pauses.at(-1); return last && last[1] === null ? last[0] : null; }
  // Milliseconds spent paused before `until` (finished pauses only).
  pausedMs(until = Infinity) {
    return this.pauses.reduce((s, [a, b]) => (b !== null && b <= until ? s + (b - a) : s), 0);
  }

  event(ev) {
    if (!ev || typeof ev !== 'object') return;
    const p = ev.part || {};
    const t = Number(ev.timestamp) || Date.now();
    this.lastEventMs = t;
    if (ev.type === 'background_wait') {
      this.waitingFor = (ev.jobs || []).map((j) => shortCommand(j.title || j.kind || '?')).join(', ') || null;
      return;
    }
    if (ev.type === 'step_start') { this.stepStartMs = t; this.waitingFor = null; return; }
    if (ev.type === 'step_finish') {
      const tok = p.tokens || {};
      const out = Number(tok.output) || 0;
      if (p.reason === 'stop') this.waitingFor = this.lastBackground;
      this.steps++;
      this.outputTokens += out;
      if (this.outputCap && out >= this.outputCap) this.capped++;
      if (this.stepStartMs !== null) {
        const secs = Math.max(0, (t - this.stepStartMs) / 1000);
        this.stepSecs += secs;
        this.longestStepSecs = Math.max(this.longestStepSecs, Math.round(secs));
        this.stepStartMs = null;
      }
      const ctx = (Number(tok.input) || 0) + (Number(tok.cache?.read) || 0);
      if (ctx) {
        if (this.context >= COMPACTION_FROM && ctx < this.context * 0.6) this.compactions++;
        this.context = ctx;
        this.contextMax = Math.max(this.contextMax, ctx);
      }
      return;
    }
    if (typeof p.text === 'string') {
      if (ev.type === 'reasoning' || /reason|think/i.test(`${ev.type} ${p.type || ''}`)) this.reasoningChars += p.text.length;
      else this.otherChars += p.text.length;
    }
    const tool = p.tool;
    if (!tool) return;
    this.tools[tool] = (this.tools[tool] || 0) + 1;
    const st = p.state || {};
    const input = st.input || {};
    try { this.otherChars += JSON.stringify(input).length; } catch {}
    const path = String(input.filePath || input.path || input.file_path || '');
    if (this.firstEditMs === null && EDIT_TOOLS.has(tool) && /(^|\/)src\//.test(path)) this.firstEditMs = t;
    const cmd = String(input.command || '');
    if (SHELL_TOOLS.has(tool) && /^Command moved to the background/m.test(String(st.output || ''))) this.lastBackground = shortCommand(cmd);
    if (SHELL_TOOLS.has(tool) && /\bharness\s+check\b/.test(cmd)) {
      const out = typeof st.output === 'string' ? st.output : '';
      const m = out.match(/RESULT: (PARTIAL (?:PASS|FAIL)|PASS|FAIL|DRAFT|VIEWS|INVALID|DONE)/);
      this.checks.runs++;
      // The check prints its own time (a run cut short by a tool timeout doesn't).
      this.checks.secs += Number((out.match(/Check time: (\d+) s/) || [])[1] || 0);
      this.checks.last = { at: iso(t), result: m ? m[1] : null, failing: (out.match(/^\s*FAIL: /gm) || []).length };
    }
  }

  get reasoningShare() {
    const all = this.reasoningChars + this.otherChars;
    return all ? round(this.reasoningChars / all, 2) : null;
  }
  get genTps() { return this.stepSecs > 0 ? round(this.outputTokens / this.stepSecs) : null; }

  attemptLogAt() {
    if (!this.root || !this.task) return null;
    const f = join(this.root, 'tasks', this.task, 'attempt-log.md');
    try { return existsSync(f) ? statSync(f).mtime.toISOString() : null; } catch { return null; }
  }

  toJSON() {
    return {
      task: this.task, phase: this.phase, model: this.model,
      started: iso(this.startedMs), limitSecs: this.limitSecs, log: this.log,
      pausedSecs: Math.round(this.pausedMs() / 1000), pausedAt: this.pausedAtMs === null ? null : iso(this.pausedAtMs),
      steps: this.steps, capped: this.capped, longestStepSecs: this.longestStepSecs,
      tools: { ...this.tools }, outputTokens: this.outputTokens, reasoningShare: this.reasoningShare,
      context: this.context, contextMax: this.contextMax, contextLimit: this.contextLimit, compactions: this.compactions,
      genTps: this.genTps,
      waitingFor: this.waitingFor,
      lastEventAt: this.lastEventMs === null ? null : iso(this.lastEventMs),
      firstEditAt: this.firstEditMs === null ? null : iso(this.firstEditMs),
      firstEditSecs: this.firstEditMs === null ? null : Math.round((this.firstEditMs - this.startedMs - this.pausedMs(this.firstEditMs)) / 1000),
      checks: { runs: this.checks.runs, secs: this.checks.secs, last: this.checks.last && { ...this.checks.last } },
      attemptLogAt: this.attemptLogAt(),
    };
  }

  // key=value pairs for the session's "phase" event (no tabs, newlines or ;).
  phaseFields(server) {
    const f = {
      steps: this.steps,
      tools: Object.values(this.tools).reduce((a, b) => a + b, 0),
      ctxMax: this.contextMax,
      compactions: this.compactions,
      reasoning: this.reasoningShare,
      tps: this.genTps,
      longestStep: this.longestStepSecs,
      firstEdit: this.firstEditMs === null ? null : Math.round((this.firstEditMs - this.startedMs - this.pausedMs(this.firstEditMs)) / 1000),
      paused: this.pauses.length ? Math.round(this.pausedMs() / 1000) : null,
      checks: this.checks.runs,
      checkSecs: this.checks.runs ? this.checks.secs : null,
    };
    if (server) Object.assign(f, server.sessionFields());
    return Object.entries(f).filter(([, v]) => v !== null && v !== undefined).map(([k, v]) => `${k}=${v}`).join(';');
  }
}

// Prometheus text format: { name: [{ labels, value }] }.
export function parseMetrics(text) {
  const out = {};
  for (const line of String(text).split('\n')) {
    const m = line.match(/^([a-zA-Z_:][\w:]*)(\{[^}]*\})?\s+(\S+)/);
    if (!m) continue;
    const labels = {};
    for (const l of (m[2] || '').matchAll(/(\w+)="((?:[^"\\]|\\.)*)"/g)) labels[l[1]] = l[2];
    (out[m[1]] ||= []).push({ labels, value: Number(m[3]) });
  }
  return out;
}

const first = (mx, name, labels = {}) => {
  const e = (mx[name] || []).find((x) => Object.entries(labels).every(([k, v]) => x.labels[k] === v));
  return e && Number.isFinite(e.value) ? e.value : null;
};

const COUNTERS = {
  promptTokens: 'llamacpp:prompt_tokens_total',
  promptSecs: 'llamacpp:prompt_seconds_total',
  genTokens: 'llamacpp:tokens_predicted_total',
  genSecs: 'llamacpp:tokens_predicted_seconds_total',
  drafted: 'llamacpp:spec_decode_num_draft_tokens_total',
  accepted: 'llamacpp:spec_decode_num_accepted_tokens_total',
};

// Polls the model server for one session's model.
export class ServerPoller {
  constructor({ url, key = null, name, outputCap = null, fetchImpl = globalThis.fetch, timeoutMs = 5000 }) {
    this.base = url.replace(/\/$/, '').replace(/\/v1$/, '');
    this.name = name;
    this.outputCap = outputCap;
    this.fetch = fetchImpl;
    this.timeoutMs = timeoutMs;
    this.headers = key ? { authorization: `Bearer ${key}` } : {};
    this.prev = null;                       // counters at the last poll
    this.total = Object.fromEntries(Object.keys(COUNTERS).map((k) => [k, 0])); // this session
    this.counted = false;                   // any llama.cpp counters seen this session
    this.lastSlot = null;                   // { task, decoded, ms }
  }

  async get(path) {
    try {
      const r = await this.fetch(`${this.base}${path}`, { headers: this.headers, signal: AbortSignal.timeout(this.timeoutMs) });
      return { status: r.status, text: r.ok ? await r.text() : '' };
    } catch (e) { return { status: 0, error: e.message || String(e) }; }
  }

  // { server, step }. Never throws; problems go into server.error.
  async poll(now = Date.now()) {
    const server = { at: iso(now), model: this.name };
    let step = null;
    let prefix = null, machine = null;
    const running = await this.get('/running');
    if (running.status === 401 || running.status === 403) {
      server.error = `the server refused the credentials (HTTP ${running.status}); check HARNESS_LLM_KEY`;
      return { server, step };
    }
    if (running.status === 0) { server.error = `could not reach the server: ${running.error}`; return { server, step }; }
    let list = null;
    if (running.status === 200) { try { list = JSON.parse(running.text).running; } catch {} }
    if (Array.isArray(list)) {
      // llama-swap: its own /metrics describes the machine.
      const m = await this.get('/metrics');
      if (m.status === 200) machine = parseMetrics(m.text);
      const entry = list.find((x) => x.model === this.name);
      if (entry && (!entry.state || entry.state === 'ready')) prefix = `/upstream/${encodeURIComponent(this.name)}`;
      else server.error = `${this.name} is not loaded on the server`;
    } else prefix = ''; // a plain llama-server

    if (machine) {
      const g = (n) => first(machine, `llamaswap_${n}`);
      if (machine.llamaswap_gpu_temperature_celsius || machine.llamaswap_gpu_util_percent) {
        server.gpu = { tempC: g('gpu_temperature_celsius'), utilPct: round(g('gpu_util_percent'), 0), powerW: round(g('gpu_power_draw_watts')), memUsed: g('gpu_memory_used_bytes'), memTotal: g('gpu_memory_total_bytes') };
      }
      server.memUsed = g('memory_used_bytes'); server.memTotal = g('memory_total_bytes');
      server.load1 = first(machine, 'llamaswap_load_average', { interval: '1m' });
    }
    if (prefix === null) { this.lastSlot = null; return { server, step }; }

    const [slots, metrics] = await Promise.all([this.get(`${prefix}/slots`), this.get(`${prefix}/metrics`)]);
    if (metrics.status === 200) {
      const mx = parseMetrics(metrics.text);
      const cur = Object.fromEntries(Object.entries(COUNTERS).map(([k, n]) => [k, first(mx, n)]));
      if (cur.genTokens !== null) {
        const d = {};
        for (const k of Object.keys(COUNTERS)) {
          const c = cur[k], p = this.prev?.[k];
          // A counter that went down was reset (the model was reloaded).
          d[k] = c === null || p === undefined || p === null ? 0 : c >= p ? c - p : c;
          this.total[k] += d[k];
        }
        if (this.prev) {
          server.prefillTps = d.promptSecs > 0 ? round(d.promptTokens / d.promptSecs, 0) : null;
          server.genTps = d.genSecs > 0 ? round(d.genTokens / d.genSecs) : null;
        }
        this.prev = cur;
        this.counted = true;
        if (cur.drafted !== null) server.mtp = { drafted: this.total.drafted, accepted: this.total.accepted };
      }
    } else if (metrics.status === 501) server.metricsMissing = 'llama-server was started without --metrics';

    if (slots.status === 200) {
      let arr = null;
      try { arr = JSON.parse(slots.text); } catch {}
      const s = Array.isArray(arr) ? arr.find((x) => x.is_processing) : null;
      if (s) {
        const nt = Array.isArray(s.next_token) ? s.next_token[0] : s.next_token;
        const decoded = Number(nt?.n_decoded) || 0;
        const task = s.id_task ?? null;
        const prev = this.lastSlot;
        const tps = prev && prev.task === task && now > prev.ms && decoded >= prev.decoded ? round((decoded - prev.decoded) / ((now - prev.ms) / 1000)) : null;
        step = { decoded, context: Number(s.n_prompt_tokens) || null, outputCap: this.outputCap, tps };
        this.lastSlot = { task, decoded, ms: now };
      } else this.lastSlot = null;
    }
    return { server, step };
  }

  // This session's server-side totals, for its "phase" event.
  sessionFields() {
    if (!this.counted) return {};
    const t = this.total;
    const f = {};
    if (t.promptSecs > 0) f.ppTps = round(t.promptTokens / t.promptSecs, 0);
    if (t.genSecs > 0) f.srvTps = round(t.genTokens / t.genSecs);
    if (t.drafted > 0) { f.drafted = t.drafted; f.accepted = t.accepted; }
    return f;
  }
}

// Replace run/live.json in one step, so a reader never sees half of it.
export function writeLive(root, data) {
  const f = join(root, 'run', 'live.json');
  mkdirSync(dirname(f), { recursive: true });
  const tmp = `${f}.tmp`;
  writeFileSync(tmp, `${JSON.stringify({ updated: new Date().toISOString(), ...data }, null, 2)}\n`);
  renameSync(tmp, f);
}

// Keeps run/live.json current during one session: on opencode's events (at
// most every 2 s) and on each server poll (or, with no server, on the same
// timer). stop() returns the totals for the
// session's "phase" event.
export class LiveSession {
  constructor({ root, state, stats, poller = null, pollSeconds = Number(process.env.HARNESS_LIVE_POLL_SECONDS) || 30 }) {
    Object.assign(this, { root, state, stats, poller });
    this.server = poller ? null : { error: 'HARNESS_LLM_URL is not set, so the server is not asked' };
    this.step = null;
    this.timer = null; this.pending = null; this.inflight = null;
    this.write();
    // Without a server to ask, the file is still rewritten on every tick, so
    // its time shows the runner is alive through a long stretch of thinking.
    const tick = () => { if (poller) this.inflight = this.poll(); else this.write(); };
    if (poller) this.first = setTimeout(tick, 2000);
    this.interval = setInterval(tick, pollSeconds * 1000);
  }

  async poll() {
    try {
      const r = await this.poller.poll();
      this.server = r.server; this.step = r.step;
      this.write();
    } catch (e) { this.server = { error: e.message }; }
  }

  event(ev) {
    this.stats.event(ev);
    if (!this.pending) this.pending = setTimeout(() => { this.pending = null; this.write(); }, 2000);
  }

  write() {
    const state = typeof this.state === 'function' ? this.state() : this.state;
    try { writeLive(this.root, { state, session: this.stats.toJSON(), step: this.step, server: this.server }); } catch { /* never stop a run for this */ }
  }

  async stop() {
    clearTimeout(this.first); clearInterval(this.interval); clearTimeout(this.pending);
    if (this.inflight) await this.inflight.catch(() => {});
    this.step = null;
    this.write();
    return this.stats.phaseFields(this.poller);
  }
}
