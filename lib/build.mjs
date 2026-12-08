// build.mjs - bundle a project's src/ into one self-contained HTML file.
//
// Project layout (the agent guide describes it to the model):
//   src/main.js      entry point: an ES module. It may import other files in
//                    src/, 'three', and 'three/addons/<path>'. Nothing else.
//   src/index.html   optional page template containing the marker
//                    <!-- HARNESS:BUNDLE --> exactly once, where the script
//                    goes. Without it, a default full-window page is used.
//   Imports of .glsl, .vert, .frag and .txt files give their text; .png,
//   .jpg, .webp and .gif give data URLs. Everything ends up in one file.
//
// Output: dist/index.html (or opts.outFile). No network access is possible
// from the page: it may not refer to anything outside itself.
//
// With opts.cdn, the page is for sharing a finished demo instead: only the
// project's own code is bundled, and three.js is loaded from a CDN through
// an import map, pinned to the installed release, with an integrity hash
// for every three.js file the bundled build uses (so a browser refuses a
// file that differs from the tested one). The check engine never sees this
// page; cdnCopy() below builds it and smoke-checks it against the bundled
// build, for runner finish() and `harness build`.

import { existsSync, readFileSync, writeFileSync, mkdirSync, statSync, rmSync } from 'node:fs';
import { join, dirname, relative, resolve, isAbsolute } from 'node:path';
import { createHash } from 'node:crypto';
import * as esbuild from 'esbuild';
import { HARNESS_ROOT } from './paths.mjs';

const THREE_DIR = join(HARNESS_ROOT, 'node_modules', 'three');
const MARKER = '<!-- HARNESS:BUNDLE -->';

// Where a CDN build loads three.js from: jsDelivr serves the npm package's
// files unchanged, so their hashes match the installed copy's.
export function threeCdnBase() {
  const { version } = JSON.parse(readFileSync(join(THREE_DIR, 'package.json'), 'utf8'));
  return `https://cdn.jsdelivr.net/npm/three@${version}/`;
}

const DEFAULT_TEMPLATE = `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Demo</title>
<style>html, body { margin: 0; padding: 0; overflow: hidden; background: #000; }</style>
</head>
<body>
${MARKER}
</body>
</html>
`;

// Bare imports the project may use, mapped to files in the pinned three.js.
// Everything else is refused with a message the model can act on.
function resolveBare(spec) {
  if (spec === 'three') return { path: join(THREE_DIR, 'build', 'three.module.js') };
  if (spec === 'three/webgpu' || spec === 'three/tsl' || spec.startsWith('three/src/')) {
    return { error: `"${spec}" is not allowed: this harness uses WebGLRenderer only (no WebGPU renderer, no TSL). Import from 'three' and 'three/addons/...'.` };
  }
  const m = spec.match(/^three\/(?:addons|examples\/jsm)\/(.+)$/);
  if (m) {
    const file = join(THREE_DIR, 'examples', 'jsm', m[1]);
    if (!existsSync(file)) return { error: `"${spec}": there is no addon file examples/jsm/${m[1]} in three.js (see the reference's addons/ folder for what exists).` };
    return { path: file };
  }
  if (spec === 'three/addons') return { error: `import a specific addon file, for example 'three/addons/controls/OrbitControls.js', not the whole "three/addons" index.` };
  return { error: `"${spec}" is not available: the only library is three.js ('three' and 'three/addons/<path>'). There is no network and nothing else is installed.` };
}

// cdn: leave 'three' and its addons as imports for the page's import map.
function guardPlugin(srcDir, cdn = false) {
  return {
    name: 'harness-guard',
    setup(b) {
      b.onResolve({ filter: /.*/ }, (args) => {
        if (args.kind === 'entry-point') return undefined;
        const spec = args.path;
        if (/^[a-z][a-z0-9+.-]*:/i.test(spec) || spec.startsWith('//')) {
          return { errors: [{ text: `"${spec}" refers to something outside the project; the page must be self-contained (no network).` }] };
        }
        const fromThree = args.importer.startsWith(THREE_DIR + '/');
        if (spec.startsWith('.') || isAbsolute(spec)) {
          const target = resolve(args.resolveDir, spec);
          if (fromThree) {
            if (!target.startsWith(THREE_DIR + '/')) return { errors: [{ text: `three.js file imports outside the library: ${spec}` }] };
            return { path: target };
          }
          if (!target.startsWith(srcDir + '/')) {
            return { errors: [{ text: `"${spec}" resolves to ${target}, outside src/. Only files in src/ can be imported.` }] };
          }
          return undefined; // let esbuild resolve extensions and loaders
        }
        const r = resolveBare(spec);
        if (r.error) {
          const who = fromThree ? ` (needed by the three.js addon ${relative(THREE_DIR, args.importer)}, so that addon can't be used here)` : '';
          return { errors: [{ text: r.error + who }] };
        }
        if (cdn) return { path: spec.replace(/^three\/examples\/jsm\//, 'three/addons/'), external: true };
        return { path: r.path };
      });
    },
  };
}

// Returns { ok, outFile, bytes, messages[] }. Never throws for project errors.
export async function build(projectDir, opts = {}) {
  const messages = [];
  const fail = (msg) => ({ ok: false, messages: [...messages, msg] });
  const srcDir = resolve(projectDir, 'src');
  const entry = join(srcDir, 'main.js');
  if (!existsSync(entry)) return fail('src/main.js does not exist. It is the entry point of the demo.');

  let template = DEFAULT_TEMPLATE;
  const templatePath = join(srcDir, 'index.html');
  if (existsSync(templatePath)) {
    template = readFileSync(templatePath, 'utf8');
    const n = template.split(MARKER).length - 1;
    if (n !== 1) return fail(`src/index.html must contain ${MARKER} exactly once (found ${n}); the bundled script is placed there.`);
    const ext = template.match(/<(script|link|img|iframe|audio|video|source)\b[^>]*\b(src|href)\s*=/i);
    if (ext) return fail(`src/index.html loads a resource (${ext[0]}...). Put all code in src/main.js and its imports; the page must be self-contained.`);
  }

  const bundle = (cdn) => esbuild.build({
    entryPoints: [entry],
    absWorkingDir: resolve(projectDir),
    bundle: true,
    write: false,
    format: cdn ? 'esm' : 'iife',
    target: 'es2022',
    platform: 'browser',
    minify: false,
    legalComments: 'eof',
    charset: 'utf8',
    metafile: true,
    logLevel: 'silent',
    loader: { '.glsl': 'text', '.vert': 'text', '.frag': 'text', '.txt': 'text', '.png': 'dataurl', '.jpg': 'dataurl', '.jpeg': 'dataurl', '.webp': 'dataurl', '.gif': 'dataurl' },
    plugins: [guardPlugin(srcDir, cdn)],
  });
  // The bundled build always runs: it reports errors exactly as the checks
  // see them, and its inputs say which three.js files a CDN page will load.
  let result;
  try {
    result = await bundle(false);
  } catch (e) {
    const errs = (e.errors || []).slice(0, 10).map((x) => {
      const file = x.location && resolve(projectDir, x.location.file).startsWith(THREE_DIR + '/')
        ? `three.js ${relative(THREE_DIR, resolve(projectDir, x.location.file))}` : x.location && x.location.file;
      const loc = x.location ? `${file}:${x.location.line}:${x.location.column}: ` : '';
      const line = x.location && x.location.lineText ? `\n    ${x.location.lineText.trim()}` : '';
      return `${loc}${x.text}${line}`;
    });
    return fail(errs.length ? errs.join('\n') : `esbuild: ${e.message}`);
  }
  for (const w of result.warnings.slice(0, 10)) {
    const loc = w.location ? `${w.location.file}:${w.location.line}: ` : '';
    messages.push(`warning: ${loc}${w.text}`);
  }

  // A literal "</script" inside the inlined code would end the script element.
  const inline = (code) => code.replace(/<\/script/gi, '<\\/script');
  let page;
  let three = null;
  if (opts.cdn) {
    let cdnResult;
    try { cdnResult = await bundle(true); } catch (e) { return fail(`CDN build: ${(e.errors || [])[0]?.text || e.message}`); }
    const base = opts.cdnBase || threeCdnBase();
    const files = Object.keys(result.metafile.inputs).map((p) => resolve(projectDir, p)).filter((p) => p.startsWith(THREE_DIR + '/')).sort();
    const integrity = {};
    for (const f of files) integrity[base + relative(THREE_DIR, f)] = `sha384-${createHash('sha384').update(readFileSync(f)).digest('base64')}`;
    const importMap = { imports: { three: `${base}build/three.module.js`, 'three/addons/': `${base}examples/jsm/` }, integrity };
    three = { base, files: Object.keys(integrity) };
    page = template.replace(MARKER, () => `<script type="importmap">\n${inline(JSON.stringify(importMap, null, 2))}\n</script>\n<script type="module">\n${inline(cdnResult.outputFiles[0].text)}</script>`);
  } else {
    page = template.replace(MARKER, () => `<script>\n${inline(result.outputFiles[0].text)}</script>`);
  }

  const outFile = resolve(projectDir, opts.outFile || join('dist', 'index.html'));
  mkdirSync(dirname(outFile), { recursive: true });
  writeFileSync(outFile, page);

  const projectInputs = Object.keys(result.metafile.inputs).filter((p) => !resolve(projectDir, p).startsWith(THREE_DIR + '/'));
  const big = [];
  for (const p of projectInputs) {
    const abs = resolve(projectDir, p);
    if (/\.(js|mjs)$/.test(p) && existsSync(abs) && statSync(abs).isFile()) {
      const n = readFileSync(abs, 'utf8').split('\n').length;
      if (n > 400) big.push(`${p} has ${n} lines; consider splitting it`);
    }
  }
  for (const b of big) messages.push(`note: ${b}`);
  return { ok: true, outFile, bytes: Buffer.byteLength(page), projectFiles: projectInputs.length, messages, ...(three ? { three } : {}) };
}

// The CDN copy of a bundled build, for sharing: builds it into dir/index.html
// and smoke-checks it against bundledPath (checks/run.mjs smokeCdn, with its
// screenshots in smokeDir). A copy that fails is removed; one that couldn't
// be checked (CDN unreachable) is kept. Never throws. label: how dir/index.html
// is named in the line. Returns { status, kept, detail, line }: status is
// verified, unverified, failed, build-failed or error; detail is the
// ";key=value" text of the runner's cdn-build event; line says the outcome
// in one sentence.
export async function cdnCopy(projectDir, { bundledPath, dir, smokeDir, machine, label }) {
  rmSync(dir, { recursive: true, force: true });
  const clean = (t) => String(t).replace(/\s*[;\t\n]+\s*/g, ', ').slice(0, 200);
  const result = (status, detail, kept, line) => {
    if (!kept) rmSync(dir, { recursive: true, force: true });
    return { status, kept, detail, line };
  };
  try {
    const b = await build(projectDir, { cdn: true, outFile: join(dir, 'index.html') });
    if (!b.ok) return result('build-failed', `;problem=${clean(b.messages.at(-1))}`, false, `No CDN build: it did not build (${b.messages.at(-1)}).`);
    const { smokeCdn } = await import('./checks/run.mjs');
    const s = await smokeCdn({ bundledPath, cdnPath: b.outFile, cdnBase: b.three.base, outDir: smokeDir, machine });
    const detail = `;bytes=${b.bytes};bundledBytes=${statSync(bundledPath).size};secs=${s.seconds}${s.problems.length ? `;problem=${clean(s.problems[0])}` : ''}${s.notes.length ? `;note=${clean(s.notes[0])}` : ''}`;
    const kb = `${Math.round(b.bytes / 1024)} KB`;
    if (s.status === 'verified') return result('verified', detail, true, `Smaller copy for sharing: ${label} (${kb}; three.js from a CDN, smoke-checked).`);
    if (s.status === 'unverified') return result('unverified', detail, true, `Smaller copy for sharing: ${label} (${kb}; three.js from a CDN), NOT smoke-checked: ${s.problems[0]}.`);
    return result('failed', detail, false, `No CDN build: its smoke check failed (${s.problems[0]}).`);
  } catch (e) {
    return result('error', `;problem=${clean(e.message)}`, false, `No CDN build: ${e.message}`);
  }
}
