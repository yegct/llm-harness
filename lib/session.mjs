// session.mjs - run one opencode session non-interactively.
//
//   opencode run --standalone --archived --auto --title "<id> <phase>"
//     --format json -m <model> [-f <png> ...] "<short message>"
//
// The full prompt is written to a file; the message only points to it.
// JSON events go to <log>.jsonl; a readable rendering goes to <log>.log as the
// session runs (for tail -f). Watchdogs: a time limit, and repeated
// "context size exceeded" errors. A session that fails within 60 seconds on
// its own is reported as a setup error (wrong model name, server down).
//
// Environment: OPENCODE (the command, default "opencode"),
// OPENCODE_EXTRA_ARGS (extra arguments, space-separated), HARNESS_RECORD_THINKING=0
// (don't log the model's reasoning; logged by default).

import { spawn, execFileSync } from 'node:child_process';
import { createWriteStream, mkdirSync, writeFileSync, readFileSync, existsSync, rmSync } from 'node:fs';
import { dirname, join } from 'node:path';

export const OUTPUT_CAP = 32000; // opencode's per-step output limit, unless the caller knows better

export const OVERFLOW_RE = /context size has been exceeded|context (?:length|window|size) (?:exceeded|is exceeded)|exceeds? the (?:available )?context/i;
export const SETUP_SECONDS = 60;

let current = null; // the running child, for stopCurrent()

function killGroup(child, signal) {
  try { process.kill(-child.pid, signal); } catch { try { child.kill(signal); } catch {} }
}

export async function stopCurrent() {
  const c = current;
  if (!c) return;
  killGroup(c, 'SIGTERM');
  await new Promise((r) => setTimeout(r, 5000));
  killGroup(c, 'SIGKILL');
}

// The clock the model sees: harness commands read scratch/.session.
export function writeSessionClock(root, info) {
  mkdirSync(join(root, 'scratch'), { recursive: true });
  writeFileSync(join(root, 'scratch', '.session'), JSON.stringify(info) + '\n');
}
// opencode's version, or null when it doesn't say.
export function opencodeVersion() {
  try { return (execFileSync(process.env.OPENCODE || 'opencode', ['--version'], { encoding: 'utf8', timeout: 20000, stdio: ['ignore', 'pipe', 'ignore'] }).match(/\d+(\.\d+)+\S*/) || [])[0] || null; } catch { return null; }
}
export function readSessionClock(root) {
  try { return JSON.parse(readFileSync(join(root, 'scratch', '.session'), 'utf8')); } catch { return null; }
}
export function clearSessionClock(root) { rmSync(join(root, 'scratch', '.session'), { force: true }); }
export function clockLine(root) {
  const c = readSessionClock(root);
  if (!c) return null;
  const used = (Date.now() - Date.parse(c.started)) / 1000;
  const fmt = (s) => (s >= 3600 ? `${Math.floor(s / 3600)} h ${Math.round((s % 3600) / 60)} min` : `${Math.round(s / 60)} min`);
  return `Session clock: ${fmt(used)} used of ${fmt(c.limitSeconds)} (${c.phase} of ${c.task}); about ${fmt(Math.max(0, c.limitSeconds - used))} left.`;
}

function render(ev) {
  const p = ev.part || {};
  switch (ev.type) {
    case 'text': return p.text ? `${p.text}\n` : '';
    case 'reasoning': return p.text ? `(thinking)\n${p.text}\n(end of thinking)\n` : '';
    case 'step_start': return '';
    case 'step_finish': {
      const t = p.tokens || {};
      return `[step done: ${t.input ?? '?'} in, ${t.output ?? '?'} out${t.cache && t.cache.read ? `, ${t.cache.read} cached` : ''}]\n`;
    }
    case 'background_wait': return `[waiting for a background command] ${(ev.jobs || []).map((j) => j.title || j.kind || '?').join('; ')}\n`;
    case 'error': return `ERROR: ${JSON.stringify(ev.error || p || ev).slice(0, 1000)}\n`;
    default: {
      // Tool calls and anything else: show the gist.
      const tool = p.tool || ev.tool || p.name;
      if (tool) {
        const st = p.state || {};
        const input = st.input ? JSON.stringify(st.input).slice(0, 300) : '';
        const out = typeof st.output === 'string' ? `\n  -> ${st.output.slice(0, 600).replace(/\n/g, '\n     ')}` : '';
        return `[${tool}${st.status ? ` ${st.status}` : ''}] ${input}${out}\n`;
      }
      // Reasoning may arrive under another event name: show any text in full.
      if (typeof p.text === 'string' && p.text) return /reason|think/i.test(`${ev.type} ${p.type}`) ? `(thinking)\n${p.text}\n(end of thinking)\n` : `[${ev.type}] ${p.text}\n`;
      return `[${ev.type}] ${JSON.stringify(p).slice(0, 300)}\n`;
    }
  }
}

// How long a pause waits for the current step to finish before stopping the
// session anyway (that step is then redone when it resumes).
export const PAUSE_GRACE_SECONDS = 15 * 60;

// opts: { cwd, model, message, files: [], title, timeoutSeconds, logBase (path without extension), overflowLimit, outputCap,
//         onEvent (called with each parsed JSON event, for live statistics),
//         pauseRequested (a function: true once the session should pause; it is
//           stopped right after its current step finishes),
//         resume (an opencode session id to continue; the logs are appended to),
//         append (append to the logs, for a session started again after a pause) }
// Returns { code, signal, seconds, timedOut, overflowed, setupError, paused, sessionId, tokens, tail }.
export function runSession(opts) {
  const { cwd, model, message, files = [], title, timeoutSeconds, logBase, overflowLimit = 3, outputCap = OUTPUT_CAP, onEvent = null, pauseRequested = null, resume = null, append = false } = opts;
  const graceSeconds = Number(process.env.HARNESS_PAUSE_GRACE_SECONDS) || PAUSE_GRACE_SECONDS;
  mkdirSync(dirname(logBase), { recursive: true });
  const flags = resume || append ? 'a' : 'w';
  const jsonl = createWriteStream(`${logBase}.jsonl`, { flags });
  const log = createWriteStream(`${logBase}.log`, { flags });
  // The model's reasoning is logged unless HARNESS_RECORD_THINKING=0 (it doesn't
  // change how the model thinks, only whether opencode reports it).
  const args = ['run', '--standalone', '--archived', '--auto', ...(process.env.HARNESS_RECORD_THINKING === '0' ? [] : ['--thinking']), '--title', title, '--format', 'json', '-m', model];
  if (resume) args.push('--session', resume);
  for (const f of files) args.push('-f', f);
  if (process.env.OPENCODE_EXTRA_ARGS) args.push(...process.env.OPENCODE_EXTRA_ARGS.split(/\s+/).filter(Boolean));
  args.push(message);
  const cmd = process.env.OPENCODE || 'opencode';
  log.write(`${resume || append ? '\n' : ''}RUNNER: ${new Date().toISOString()} ${resume ? `resuming session ${resume}` : 'starting'}: ${cmd} ${args.slice(0, -1).join(' ')} "<message>"\nRUNNER: message: ${message}\nRUNNER: limit ${Math.round(timeoutSeconds / 60)} min${resume ? ' (what is left)' : ''}\n\n`);

  const t0 = Date.now();
  // capped: steps that hit opencode's per-step output cap (limit.output),
  // a sign of runaway deliberation.
  const tokens = { input: 0, output: 0, reasoning: 0, cacheRead: 0, steps: 0, capped: 0 };
  const tail = [];
  let overflows = 0, timedOut = false, overflowed = false, killedByUs = false;
  let paused = false, pauseSeen = null, sessionId = resume;
  const note = (line) => { tail.push(line); if (tail.length > 30) tail.shift(); if (OVERFLOW_RE.test(line)) overflows++; };

  return new Promise((resolve) => {
    // The last log line written, and both logs flushed to disk, before the
    // result: whoever reads the logs next (the runner, a test) sees them whole.
    const finish = (lastLine, result) => {
      let open = 2;
      const closed = () => { if (--open === 0) resolve(result); };
      log.end(lastLine, closed);
      jsonl.end(closed);
    };
    let child;
    try {
      child = spawn(cmd, args, { cwd, stdio: ['ignore', 'pipe', 'pipe'], detached: true, env: process.env });
    } catch (e) {
      return finish(`RUNNER: could not start ${cmd}: ${e.message}\n`, { code: 127, signal: null, seconds: 0, timedOut: false, overflowed: false, setupError: true, tokens, tail: [e.message] });
    }
    current = child;
    let buf = '';
    child.stdout.on('data', (d) => {
      jsonl.write(d);
      buf += d.toString('utf8');
      let nl;
      while ((nl = buf.indexOf('\n')) >= 0) {
        const line = buf.slice(0, nl); buf = buf.slice(nl + 1);
        if (!line.trim()) continue;
        let ev;
        try { ev = JSON.parse(line); } catch { log.write(`${line}\n`); note(line); continue; }
        if (!sessionId && ev.sessionID) sessionId = ev.sessionID;
        if (ev.type === 'step_finish' && ev.part && ev.part.tokens) {
          const t = ev.part.tokens;
          tokens.input += t.input || 0; tokens.output += t.output || 0; tokens.reasoning += t.reasoning || 0;
          tokens.cacheRead += (t.cache && t.cache.read) || 0; tokens.steps++;
          if ((t.output || 0) >= outputCap) tokens.capped++;
        }
        if (onEvent) { try { onEvent(ev); } catch { /* statistics never stop a session */ } }
        const text = render(ev);
        if (text) { log.write(text); for (const l of text.split('\n')) if (l) note(l); }
        // A pause takes effect between steps: this step's request and tool
        // calls are done, and the next request has at most just begun.
        if (ev.type === 'step_finish' && askedToPause()) { paused = true; stopFor('paused by a note, after a finished step'); }
      }
    });
    child.stderr.on('data', (d) => {
      const s = d.toString('utf8');
      log.write(s);
      for (const l of s.split('\n')) if (l) note(l);
    });

    const askedToPause = () => {
      if (!pauseRequested || killedByUs) return false;
      try { return Boolean(pauseRequested()); } catch { return false; }
    };
    const stopFor = (why) => {
      if (killedByUs) return;
      killedByUs = true;
      log.write(`\nRUNNER: ${why}; stopping the session.\n`);
      killGroup(child, 'SIGTERM');
      setTimeout(() => killGroup(child, 'SIGKILL'), 10000).unref();
    };
    const timer = setTimeout(() => { timedOut = true; stopFor(`time limit of ${Math.round(timeoutSeconds / 60)} min reached`); }, timeoutSeconds * 1000);
    const watch = setInterval(() => {
      if (overflows >= overflowLimit) { overflowed = true; stopFor(`"context size exceeded" appeared ${overflows} times`); }
      if (askedToPause()) {
        pauseSeen ??= Date.now();
        if (Date.now() - pauseSeen >= graceSeconds * 1000) { paused = true; stopFor(`paused by a note; the current step ran on for ${Math.round(graceSeconds / 60)} min after it, so it is stopped and will be redone`); }
      }
    }, 2000);

    child.on('close', (code, signal) => {
      clearTimeout(timer); clearInterval(watch);
      if (current === child) current = null;
      const seconds = Math.round((Date.now() - t0) / 1000);
      const setupError = !killedByUs && code !== 0 && seconds < SETUP_SECONDS;
      finish(`\nRUNNER: ${new Date().toISOString()} session ${paused ? 'paused' : 'ended'} after ${seconds} s (exit ${code ?? signal})${timedOut ? ', timed out' : ''}${overflowed ? ', stopped: repeated context overflow' : ''}; tokens ${tokens.input} in, ${tokens.output} out\n`, { code, signal, seconds, timedOut, overflowed, setupError, paused, sessionId, tokens, tail });
    });
  });
}

export const logExists = existsSync;
