// The CDN build (build --cdn): only the project's code, three.js through a
// pinned import map with an integrity hash per file. No network needed.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync, rmSync, mkdirSync, writeFileSync, cpSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { build, threeCdnBase } from '../lib/build.mjs';
import { HARNESS_ROOT } from '../lib/paths.mjs';

const R = mkdtempSync(join(tmpdir(), 'harness-build-test-'));
process.on('exit', () => rmSync(R, { recursive: true, force: true }));
cpSync(join(HARNESS_ROOT, 'fixtures', 'hello', 'src'), join(R, 'src'), { recursive: true });
// Also import an addon by its long name: it must reach the page as three/addons/.
const main = join(R, 'src', 'main.js');
writeFileSync(main, readFileSync(main, 'utf8').replace("'three/addons/controls/OrbitControls.js'", "'three/examples/jsm/controls/OrbitControls.js'"));

const THREE = join(HARNESS_ROOT, 'node_modules', 'three');
const version = JSON.parse(readFileSync(join(THREE, 'package.json'), 'utf8')).version;
const base = threeCdnBase();
assert.equal(base, `https://cdn.jsdelivr.net/npm/three@${version}/`);

const bundled = await build(R);
const cdn = await build(R, { cdn: true, outFile: join(R, 'build', 'cdn', 'index.html') });
assert.ok(bundled.ok && cdn.ok, JSON.stringify([bundled.messages, cdn.messages]));
const page = readFileSync(cdn.outFile, 'utf8');

// Small: the project's code only, no three.js inside.
assert.ok(cdn.bytes < 20_000, `CDN page is ${cdn.bytes} bytes`);
assert.ok(bundled.bytes > 50 * cdn.bytes);
assert.ok(!page.includes('Three.js Authors'), 'three.js code (its license header) is not in the page');

// The import map comes first, then one module script.
const map = JSON.parse(page.match(/<script type="importmap">\n([\s\S]*?)\n<\/script>/)[1]);
assert.ok(page.indexOf('type="importmap"') < page.indexOf('type="module"'));
assert.deepEqual(map.imports, { three: `${base}build/three.module.js`, 'three/addons/': `${base}examples/jsm/` });
assert.match(page, /from "three\/addons\/controls\/OrbitControls\.js"/);
assert.doesNotMatch(page, /three\/examples\/jsm/);

// One integrity hash per three.js file the bundled build uses, matching the installed files.
assert.deepEqual(Object.keys(map.integrity).sort(), [
  `${base}build/three.core.js`, `${base}build/three.module.js`, `${base}examples/jsm/controls/OrbitControls.js`,
]);
for (const [url, hash] of Object.entries(map.integrity)) {
  const local = readFileSync(join(THREE, url.slice(base.length)));
  assert.equal(hash, `sha384-${createHash('sha384').update(local).digest('base64')}`, url);
}
assert.deepEqual(cdn.three.files, Object.keys(map.integrity));

// "</script" inside the project's code is still escaped (cube.frag has one).
assert.match(page, /<\\\/script>/);

// Errors are the bundled build's, word for word.
writeFileSync(main, "import 'lodash';\n");
const a = await build(R);
const b = await build(R, { cdn: true });
assert.ok(!a.ok && !b.ok);
assert.deepEqual(a.messages, b.messages);

console.log('build --cdn: ok');
