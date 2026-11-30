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

import { existsSync, readFileSync, writeFileSync, mkdirSync, statSync } from 'node:fs';
import { join, dirname, relative, resolve, isAbsolute } from 'node:path';
import * as esbuild from 'esbuild';
import { HARNESS_ROOT } from './paths.mjs';

const THREE_DIR = join(HARNESS_ROOT, 'node_modules', 'three');
const MARKER = '<!-- HARNESS:BUNDLE -->';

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

function guardPlugin(srcDir) {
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

  let result;
  try {
    result = await esbuild.build({
      entryPoints: [entry],
      absWorkingDir: resolve(projectDir),
      bundle: true,
      write: false,
      format: 'iife',
      target: 'es2022',
      platform: 'browser',
      minify: false,
      legalComments: 'eof',
      charset: 'utf8',
      metafile: true,
      logLevel: 'silent',
      loader: { '.glsl': 'text', '.vert': 'text', '.frag': 'text', '.txt': 'text', '.png': 'dataurl', '.jpg': 'dataurl', '.jpeg': 'dataurl', '.webp': 'dataurl', '.gif': 'dataurl' },
      plugins: [guardPlugin(srcDir)],
    });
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

  let js = result.outputFiles[0].text;
  // A literal "</script" inside the inlined code would end the script element.
  js = js.replace(/<\/script/gi, '<\\/script');
  const page = template.replace(MARKER, () => `<script>\n${js}</script>`);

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
  return { ok: true, outFile, bytes: Buffer.byteLength(page), projectFiles: projectInputs.length, messages };
}
