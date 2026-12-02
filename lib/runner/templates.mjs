// templates.mjs - fill the prompt templates in prompts/ and the agent guide.

import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { HARNESS_ROOT, REFS_DIR } from '../paths.mjs';

export function fill(text, vars) {
  return text.replace(/\{\{([A-Z_]+)\}\}/g, (m, k) => (k in vars ? String(vars[k] ?? '') : m));
}

export function prompt(name, vars) {
  const text = fill(readFileSync(join(HARNESS_ROOT, 'prompts', `${name}.md`), 'utf8'), vars);
  const left = text.match(/\{\{[A-Z_]+\}\}/);
  if (left) throw new Error(`prompt ${name}: no value for ${left[0]}`);
  return text.replace(/\n{3,}/g, '\n\n');
}

export function guide(vars) {
  return fill(readFileSync(join(HARNESS_ROOT, 'guide', 'AGENTS.md'), 'utf8'), vars);
}

export function minutes(seconds) {
  const m = Math.round(seconds / 60);
  return m >= 60 ? `${Math.floor(m / 60)} h${m % 60 ? ` ${m % 60} min` : ''}` : `${m} min`;
}

// AGENTS.md for a project: the agent guide with this install's paths and the project's limits.
export function agentGuide(machine, settings, implMinutes, lessonsCap, caps = null) {
  const threeTag = (readFileSync(join(HARNESS_ROOT, 'three.lock'), 'utf8').match(/^THREE_TAG=(.+)$/m) || [])[1];
  return guide({
    THREE_TAG: threeTag, REFS: REFS_DIR, MACHINE: machine.file, STARTUP: settings.startupSeconds,
    FRAME_MS: settings.maxFrameMs, LESSONS_CAP: lessonsCap, IMPL_HOURS: implMinutes / 60,
    STEP_CAPS: stepCaps(caps),
  });
}

// "about 32,000 tokens in implementation and about 12,000 in every other session"
function stepCaps(caps) {
  const f = (n) => `about ${n.toLocaleString('en-CA')} tokens`;
  if (!caps) return 'a fixed number of tokens';
  if (caps.model.cap === caps.think.cap) return f(caps.model.cap);
  return `${f(caps.model.cap)} in implementation and ${f(caps.think.cap).replace(' tokens', '')} in every other session`;
}

// Local time for people: "2026-12-01 04:14:07 MST" (seconds optional).
export function localStamp(date = new Date(), seconds = true) {
  const d = new Date(date);
  const p = (n) => String(n).padStart(2, '0');
  const zone = (new Intl.DateTimeFormat('en-CA', { timeZoneName: 'short' }).formatToParts(d).find((x) => x.type === 'timeZoneName') || {}).value || '';
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}${seconds ? `:${p(d.getSeconds())}` : ''}${zone ? ` ${zone}` : ''}`;
}
