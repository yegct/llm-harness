// opencode-config.mjs - what opencode's configuration says about a model.
//
// The harness reads (never writes) the running user's opencode
// configuration, ~/.config/opencode/opencode.json(c) (HARNESS_OPENCODE_CONFIG
// overrides the path, for tests), to learn a model's context limit, its
// per-step output limit (limit.output: a single step of reasoning and tool
// calls is cut off there) and the model name the server is asked for (an
// entry may point at another server model with "modelID" or "id", which is
// how one server model gets two entries with different output limits).

import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { homedir } from 'node:os';

export const DEFAULT_OUTPUT_CAP = 32000; // used when the configuration doesn't say

function configFiles() {
  if (process.env.HARNESS_OPENCODE_CONFIG) return [process.env.HARNESS_OPENCODE_CONFIG];
  const base = join(process.env.XDG_CONFIG_HOME || join(homedir(), '.config'), 'opencode');
  return ['opencode.json', 'opencode.jsonc', 'config.json'].map((f) => join(base, f));
}

// JSON with comments and trailing commas (opencode accepts both).
export function parseJsonc(text) {
  const noComments = text.replace(/"(?:[^"\\]|\\.)*"|\/\*[\s\S]*?\*\/|\/\/[^\n]*/g, (m) => (m.startsWith('"') ? m : ''));
  return JSON.parse(noComments.replace(/,(\s*[}\]])/g, '$1'));
}

// The configured providers, as [name, models] pairs, from the first readable file.
function configuredProviders() {
  for (const p of configFiles()) {
    if (!existsSync(p)) continue;
    let cfg;
    try { cfg = parseJsonc(readFileSync(p, 'utf8')); } catch { continue; }
    const out = [];
    for (const key of ['provider', 'providers']) {
      for (const [name, prov] of Object.entries(cfg[key] || {})) out.push([name, prov?.models || {}]);
    }
    return { file: p, providers: out };
  }
  return { file: null, providers: [] };
}

// Why a --model value isn't a model reference opencode accepts, or null when
// it is one. opencode wants "provider/model"; a bare model name fails only
// once opencode runs, with "Invalid model reference". When the configuration
// has the model under some provider, the message names the full reference.
export function modelRefProblem(flag, model) {
  if (/^[^/\s]+\/\S+$/.test(model)) return null;
  const { file, providers } = configuredProviders();
  const found = providers.filter(([, models]) => Object.hasOwn(models, model)).map(([name]) => `${name}/${model}`);
  const head = `${flag} ${model}: opencode needs a model reference of the form provider/model`;
  if (found.length) return `${head}; ${file} has ${found.join(' and ')}.`;
  const prov = providers[0]?.[0] || 'aillm';
  return `${head}, such as ${prov}/${model}, where ${prov} is the provider's name in opencode.json${file ? ` (${file})` : ''}.`;
}

// { serverId, context, output, file } for "provider/model", or null when no
// configuration file describes it.
export function opencodeModel(model) {
  const [prov, ...rest] = model.split('/');
  const id = rest.join('/');
  for (const p of configFiles()) {
    if (!existsSync(p)) continue;
    let cfg;
    try { cfg = parseJsonc(readFileSync(p, 'utf8')); } catch { continue; }
    for (const key of ['provider', 'providers']) {
      const m = cfg[key]?.[prov]?.models?.[id];
      if (!m) continue;
      const lim = m.limit || m.limits || {};
      return {
        serverId: m.modelID || m.id || id,
        context: Number(lim.context ?? m.context) || null,
        output: Number(lim.output ?? m.output) || null,
        file: p,
      };
    }
  }
  return null;
}

// The per-step output limit for a model, and whether it came from the
// configuration.
export function outputCap(model) {
  const m = opencodeModel(model);
  return m && m.output ? { cap: m.output, known: true } : { cap: DEFAULT_OUTPUT_CAP, known: false };
}

// Do two model names reach the same server model?
export function sameServerModel(a, b) {
  if (a === b) return true;
  const ma = opencodeModel(a), mb = opencodeModel(b);
  const prov = (x) => x.split('/')[0];
  return Boolean(ma && mb && prov(a) === prov(b) && ma.serverId === mb.serverId);
}

// The model name to ask the server for: HARNESS_LLM_MODEL, else the entry's
// server model in opencode's configuration, else the part after the "/".
export function serverModelName(model) {
  return process.env.HARNESS_LLM_MODEL || opencodeModel(model)?.serverId || model.split('/').slice(1).join('/');
}
