// preflight.mjs - checks before a run: headless Chromium renders on the GPU;
// opencode reaches the model and gets an answer; image input works (an
// orange circle on blue, attached to an opencode message); optionally, the
// model server's speed and context size, asked directly.
//
// Direct server checks need HARNESS_LLM_URL (the OpenAI-compatible base URL,
// e.g. http://strix:8080/v1) and HARNESS_LLM_KEY (if the server needs one);
// HARNESS_LLM_MODEL overrides the server-side model name (default: the
// entry's "modelID" in opencode's configuration, else the part of --model
// after the "/"). Without HARNESS_LLM_URL those are skipped.
//
//   harness preflight --model <provider/model> [--machine NAME]

import { mkdirSync, writeFileSync, readFileSync, existsSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { runSession } from './session.mjs';
import { loadMachine } from './machine.mjs';
import { opencodeModel, serverModelName, modelRefProblem } from './opencode-config.mjs';

function textOf(logBase) {
  if (!existsSync(`${logBase}.jsonl`)) return '';
  return readFileSync(`${logBase}.jsonl`, 'utf8').split('\n').map((l) => { try { const e = JSON.parse(l); return e.type === 'text' ? e.part.text : ''; } catch { return ''; } }).join(' ');
}

async function gpuAndImage(machine, pngPath) {
  const { chromium } = await import('playwright');
  const launch = { headless: true, args: machine.chromiumFlags };
  if (process.env.HARNESS_CHROME_PATH) launch.executablePath = process.env.HARNESS_CHROME_PATH;
  else launch.channel = 'chromium';
  const browser = await chromium.launch(launch);
  try {
    const page = await browser.newPage();
    const gpu = await page.evaluate(() => {
      const gl = document.createElement('canvas').getContext('webgl2');
      if (!gl) return 'NO WEBGL2';
      const d = gl.getExtension('WEBGL_debug_renderer_info');
      return d ? gl.getParameter(d.UNMASKED_RENDERER_WEBGL) : gl.getParameter(gl.RENDERER);
    });
    const b64 = await page.evaluate(() => {
      const c = document.createElement('canvas'); c.width = 256; c.height = 256;
      const x = c.getContext('2d');
      x.fillStyle = 'rgb(30, 70, 200)'; x.fillRect(0, 0, 256, 256);
      x.fillStyle = 'rgb(240, 130, 20)'; x.beginPath(); x.arc(128, 128, 70, 0, Math.PI * 2); x.fill();
      return c.toDataURL('image/png').split(',')[1];
    });
    writeFileSync(pngPath, Buffer.from(b64, 'base64'));
    return gpu;
  } finally { await browser.close(); }
}

async function serverChecks(model, say) {
  const url = process.env.HARNESS_LLM_URL;
  if (!url) { say('Server speed and context size: not checked (HARNESS_LLM_URL is not set).'); return {}; }
  const name = serverModelName(model);
  const headers = { 'content-type': 'application/json', ...(process.env.HARNESS_LLM_KEY ? { authorization: `Bearer ${process.env.HARNESS_LLM_KEY}` } : {}) };
  const out = {};
  try {
    // A unique start, so the server's prompt cache can't reuse an earlier
    // preflight's prompt (that would make the prompt speed meaningless).
    const nonce = `Preflight ${new Date().toISOString()} ${Math.random().toString(36).slice(2)}.`;
    const body = { model: name, max_tokens: 300, temperature: 0, messages: [{ role: 'user', content: `${nonce}\nWrite the numbers from 1 to 120, separated by spaces, and nothing else.\n\n${'Context padding. '.repeat(300)}` }] };
    const t0 = Date.now();
    const r = await fetch(`${url.replace(/\/$/, '')}/chat/completions`, { method: 'POST', headers, body: JSON.stringify(body), signal: AbortSignal.timeout(600000) });
    if (r.status === 401 || r.status === 403) return { problem: `the model server refused the credentials (HTTP ${r.status}); check HARNESS_LLM_KEY` };
    if (!r.ok) return { problem: `the model server answered HTTP ${r.status}: ${(await r.text()).slice(0, 200)}` };
    const j = await r.json();
    if (j.timings) {
      out.tgTps = Math.round(j.timings.predicted_per_second * 10) / 10;
      // Too few prompt tokens processed means the prompt came from the cache.
      if (j.timings.prompt_n === undefined || j.timings.prompt_n >= 200) out.ppTps = Math.round(j.timings.prompt_per_second);
      else say(`Prompt speed not measured: only ${j.timings.prompt_n} prompt tokens were processed (the rest came from the server's cache).`);
      if (j.timings.prompt_n !== undefined) out.ppTokens = j.timings.prompt_n;
    }
    else if (j.usage?.completion_tokens) out.tgTps = Math.round((j.usage.completion_tokens / ((Date.now() - t0) / 1000)) * 10) / 10;
    say(`Server speed: ${out.ppTps ?? '?'} prompt tokens/s, ${out.tgTps ?? '?'} generated tokens/s.`);
  } catch (e) { return { problem: `could not reach the model server at ${url}: ${e.message}` }; }
  for (const p of [`${url.replace(/\/v1\/?$/, '')}/upstream/${name}/props`, `${url.replace(/\/v1\/?$/, '')}/props`]) {
    try {
      const r = await fetch(p, { headers, signal: AbortSignal.timeout(30000) });
      if (!r.ok) continue;
      const j = await r.json();
      const n = j.default_generation_settings?.n_ctx ?? j.n_ctx;
      if (n) { out.nCtx = Number(n); break; }
    } catch { /* not llama.cpp, or not exposed */ }
  }
  return out;
}

// Returns { ok, problem?, record: {...} }.
// gpu: false skips the GPU check (for a second model in the same run).
export async function preflight({ root, model, machine, say, gpu: checkGpu = true, label = '' }) {
  const dir = join(root, 'scratch', 'preflight');
  rmSync(dir, { recursive: true, force: true });
  mkdirSync(dir, { recursive: true });
  const record = {};
  const png = join(dir, 'circle.png');

  // 1. GPU (and the test image).
  let gpu;
  try { gpu = await gpuAndImage(machine, png); } catch (e) { return { ok: false, problem: `could not launch headless Chromium: ${e.message.split('\n')[0]}`, record }; }
  if (checkGpu) {
    if (/swiftshader|llvmpipe|software|NO WEBGL2/i.test(gpu) && process.env.HARNESS_ALLOW_SOFTWARE !== '1') {
      return { ok: false, problem: `headless Chromium is not rendering on the GPU (renderer: ${gpu}); check the machine profile's chromium_flags`, record };
    }
    say(`GPU: ${gpu}`);
    record.gpu = gpu.replace(/[;=\t]/g, ',').slice(0, 120);
  }

  // 2. opencode answers.
  const logs = join(root, 'logs', 'preflight');
  let s = await runSession({ cwd: dir, model, message: 'Reply with exactly one word: READY', title: 'preflight text', timeoutSeconds: 600, logBase: join(logs, `${label}text`) });
  if (!/READY/.test(textOf(join(logs, `${label}text`)))) {
    return { ok: false, problem: `opencode did not answer "READY" (exit ${s.code ?? s.signal} after ${s.seconds} s). Last output:\n${s.tail.slice(-10).join('\n')}\nSee logs/preflight/${label}text.log.`, record };
  }
  say(`opencode answers (${s.seconds} s).`);
  record.text = 'ok';

  // 3. Image input through opencode.
  s = await runSession({ cwd: dir, model, files: [png], message: 'Look at the attached image. What colour is the circle, and what colour is the background? Answer in exactly this form: circle=<colour>, background=<colour>', title: 'preflight image', timeoutSeconds: 600, logBase: join(logs, `${label}image`) });
  const ans = textOf(join(logs, `${label}image`)).toLowerCase();
  if (!/circle\s*=\s*\**\s*orange/.test(ans) || !/blue/.test(ans)) {
    return { ok: false, problem: `image input doesn't work: asked about an orange circle on blue, the model answered "${ans.slice(0, 200)}". Check that the model's input capabilities include images in opencode's configuration. See logs/preflight/${label}image.log.`, record };
  }
  say('Image input works (orange circle on blue).');
  record.image = 'ok';
  if (s.tokens.output && s.seconds) record.ocSecs = s.seconds;

  // 4. Server speed and context size (optional).
  const sv = await serverChecks(model, say);
  if (sv.problem) return { ok: false, problem: sv.problem, record };
  Object.assign(record, sv);
  const ocm = opencodeModel(model);
  const oc = ocm?.context || null;
  if (ocm?.output) { record.ocOutput = ocm.output; say(`Output limit per step (opencode's limit.output): ${ocm.output}.`); }
  else say(`Output limit per step: not set in opencode's configuration for ${model} (assuming ${32000}).`);
  if (oc) record.ocContext = oc;
  if (oc && sv.nCtx) {
    say(`Context: opencode limit ${oc}, server ${sv.nCtx}.`);
    if (oc > sv.nCtx) return { ok: false, problem: `opencode's context limit for ${model} (${oc}) is larger than the server's context (${sv.nCtx}); sessions would overflow. Lower it in opencode's configuration (run 1 used 150000 with a 262144 server).`, record };
    if (oc > 0.75 * sv.nCtx) say(`Warning: opencode's context limit is ${Math.round((100 * oc) / sv.nCtx)}% of the server's; screenshots are undercounted, so keep it well below (run 1: 150000 of 262144).`);
  } else say(`Context: opencode limit ${oc ?? 'unknown'}, server ${sv.nCtx ?? 'unknown'} (not compared).`);
  return { ok: true, record };
}

export async function preflightCommand(argv) {
  let model = null, machineName;
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === '--model') model = argv[++i];
    else if (argv[i] === '--machine') machineName = argv[++i];
  }
  if (!model) { console.log('usage: harness preflight --model <provider/model> [--machine NAME]'); return 2; }
  const refProblem = modelRefProblem('--model', model);
  if (refProblem) { console.log(refProblem); return 2; }
  let machine;
  try { machine = loadMachine(machineName); } catch (e) { console.log(`PREFLIGHT FAILED: ${e.message}`); return 1; }
  const r = await preflight({ root: process.cwd(), model, machine, say: (m) => console.log(m) });
  if (!r.ok) { console.log(`PREFLIGHT FAILED: ${r.problem}`); return 1; }
  console.log(`PREFLIGHT PASSED: ${Object.entries(r.record).map(([k, v]) => `${k}=${v}`).join(', ')}`);
  return 0;
}
