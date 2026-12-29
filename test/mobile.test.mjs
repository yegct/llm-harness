// Phones and tablets: the check format's devices and touch actions, the
// project's "mobile" setting, the phone pass's layout rules, conditional
// blocks in the prompts and guide, and the runner's descriptions.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { validateChecks, DEVICES } from '../lib/checks/validate.mjs';
import { layoutProblems, MOBILE } from '../lib/checks/mobile.mjs';
import { pinchPoints } from '../lib/checks/touch.mjs';
import { groupViews } from '../lib/checks/run.mjs';
import { viewpoint } from '../lib/checks/command.mjs';
import { loadSettings } from '../lib/project.mjs';
import { fill, agentGuide, prompt } from '../lib/runner/templates.mjs';
import { describeFinalShot, describeView, pickFinalShots, FINAL_SHOTS } from '../lib/runner/main.mjs';
import { mobileLine } from '../lib/runner/report.mjs';

const probe = [{ label: 'p', js: '1', truthy: true }];
const errs = (v) => validateChecks({ views: [{ name: 'v', probes: probe, ...v }] });

test('a view may run as a phone or tablet, with touch actions', () => {
  for (const device of Object.keys(DEVICES)) assert.deepEqual(errs({ device }), []);
  assert.deepEqual(errs({ device: 'phone-portrait', actions: [{ tap: [0.5, 0.5] }, { swipe: [[0.1, 0.5], [0.9, 0.5]] }, { pinch: { at: [0.5, 0.5], scale: 0.5 } }, { rotate: true }, { press: 'Space' }, { step: 1 }] }), []);
});

test('touch actions need a device; device views have no frame timing', () => {
  for (const a of [{ tap: [0.5, 0.5] }, { swipe: [[0, 0], [1, 1]] }, { pinch: { at: [0.5, 0.5], scale: 2 } }, { rotate: true }]) {
    const e = errs({ actions: [a] });
    assert.equal(e.length, 1, JSON.stringify(a));
    assert.match(e[0], /needs the view to set "device"/);
  }
  assert.match(errs({ device: 'phone-portrait', frameTime: true }).join(), /frame-rate target is for the laptop only/);
  assert.match(errs({ device: 'watch' }).join(), /"device" must be one of/);
});

test('malformed touch actions are refused', () => {
  const bad = [{ tap: [2, 0.5] }, { swipe: [0.1, 0.5] }, { pinch: { at: [0.5, 0.5], scale: 1 } }, { pinch: { at: [0.5, 0.5], scale: 9 } }, { pinch: { at: [0.5, 0.5], scale: 2, x: 1 } }, { pinch: [0.5, 0.5] }, { rotate: false }];
  for (const a of bad) assert.equal(errs({ device: 'tablet-landscape', actions: [a] }).length, 1, JSON.stringify(a));
});

test('project.json: mobile is on unless it says false', () => {
  const R = fs.mkdtempSync(join(tmpdir(), 'harness-mobile-test-'));
  try {
    assert.equal(loadSettings(R).mobile, true);
    fs.writeFileSync(join(R, 'project.json'), '{ "mobile": false }');
    assert.equal(loadSettings(R).mobile, false);
    fs.writeFileSync(join(R, 'project.json'), '{ "mobile": "no" }');
    assert.throws(() => loadSettings(R), /mobile must be true or false/);
  } finally { fs.rmSync(R, { recursive: true, force: true }); }
});

// A phone's layout as measureLayout() reports it, with changes.
const good = { vw: 393, vh: 852, sw: 393, sh: 852, sx: 0, sy: 0, zoom: 1, dpr: 3, meta: 'width=device-width, initial-scale=1', canvas: { x: 0, y: 0, w: 393, h: 852, bw: 786, bh: 1704, touchAction: 'none', touchNone: true } };
const lay = (over = {}, canvas = {}) => ({ ...good, ...over, canvas: good.canvas && { ...good.canvas, ...canvas } });
const problems = (L, opts) => layoutProblems(L, 393, 852, opts);

test('phone pass: a full-screen canvas at pixel ratio 2 with touch-action none passes', () => {
  assert.deepEqual(problems(good), { failures: [], notes: [] });
});

test('phone pass: each layout problem is a failure with its fix', () => {
  const one = (L, re, opts) => { const f = problems(L, opts).failures; assert.ok(f.some((m) => re.test(m)), `${re} in ${JSON.stringify(f)}`); };
  one(lay({ vw: 980, vh: 2124, sw: 980, sh: 2124, meta: null }, { w: 980, h: 2124, bw: 1960, bh: 4248 }), /laid out 980 px wide.*viewport/);
  one(lay({ sw: 1280, sh: 852 }, { w: 1280, h: 720, bw: 1280, bh: 720 }), /doesn't fit the 393x852 screen/);
  one(lay({ sw: 1280, sh: 852 }, { w: 1280, h: 720, bw: 1280, bh: 720 }), /larger than the screen/);
  one(lay({}, { bw: 1179, bh: 2556 }), /pixel ratio 3\.00.*setPixelRatio\(Math\.min\(devicePixelRatio, 2\)\)/);
  one(lay({}, { bw: 2556, bh: 1179 }), /stretched.*renderer\.setSize/);
  one(lay({}, { touchAction: 'auto', touchNone: false }), /touch-action: none/);
  one(lay({}, { w: 393, h: 221, bw: 786, bh: 442 }), /covers only 26%/);
  assert.match(problems({ ...good, canvas: null }).failures.join(), /no canvas/);
});

test('phone pass: touch-action is only checked when asked; small gaps are notes', () => {
  assert.deepEqual(problems(lay({}, { touchAction: 'auto', touchNone: false }), { touch: false }).failures, []);
  const r = problems(lay({}, { w: 393, h: 800, bw: 786, bh: 1600 }));
  assert.deepEqual(r.failures, []);
  assert.match(r.notes.join(), /doesn't fill/);
  assert.match(problems(lay({}, { bw: 300, bh: 650 })).notes.join(), /blurry/);
  assert.ok(MOBILE.maxPixelRatio === 2);
});

test('a pinch starts a fifth of the shorter side apart and stays on screen', () => {
  const [from, to] = pinchPoints([196, 426], 2, { width: 393, height: 852 });
  assert.equal(Math.round(from[1][0] - from[0][0]), Math.round(0.2 * 393));
  assert.equal(Math.round(to[1][0] - to[0][0]), Math.round(0.4 * 393));
  const [, wide] = pinchPoints([10, 426], 4, { width: 393, height: 852 });
  assert.ok(wide.every(([x]) => x >= 1 && x <= 392));
});

test('views on different devices neither share a page nor a viewpoint', () => {
  const a = { name: 'a', probes: probe }, b = { name: 'b', probes: probe, device: 'phone-portrait' }, c = { name: 'c', probes: probe, device: 'phone-portrait' };
  assert.deepEqual(groupViews([a, b, c]).map((g) => g.map((v) => v.name)), [['a'], ['b', 'c']]);
  assert.notEqual(viewpoint(a), viewpoint(b));
  assert.equal(viewpoint(b), viewpoint(c));
});

test('conditional blocks in prompts and the guide', () => {
  assert.equal(fill('a{{#M}} b {{X}}{{/M}} c', { M: true, X: 1 }), 'a b 1 c');
  assert.equal(fill('a{{#M}} b{{/M}} c', { M: false }), 'a c');
  assert.equal(fill('a{{#M}} b{{/M}} c', {}), 'a{{#M}} b{{/M}} c');
  const g = (mobile) => agentGuide({ file: '/m.md' }, { startupSeconds: 15, maxFrameMs: 16.7, mobile }, 360, 4000);
  assert.match(g(true), /## Phones and tablets/);
  assert.match(g(true), /"rotate": true/);
  assert.doesNotMatch(g(false), /Phones and tablets|"device"|\{\{/);
  const vars = { RETRY: '', TARGET: '1 h', LIMIT: '2 h', DRAFT: '20 min', ID: 't001', TITLE: 'T', TASK_BLOCK: 'x', CONTEXT: '', DISCUSSION: '', ROUND: 1, ROUNDS: 2, NEXT_ID: 't009', MAX_ADD: 4, LAST_ROUND: '', REFERENCE: false, EXISTING: false, FRESH: true };
  for (const name of ['initial-planning', 'plan', 'final-review']) {
    assert.match(prompt(name, { ...vars, MOBILE: true }), /phone/i, name);
    assert.doesNotMatch(prompt(name, { ...vars, MOBILE: false }), /phone|tablet/i, name);
    assert.throws(() => prompt(name, vars), /no value for \{\{#MOBILE\}\}/, name);
  }
});

test('the final review and the verdict are told what phone screenshots show', () => {
  assert.match(describeFinalShot('mobile-phone-portrait.png'), /phone held upright.*WebKit/);
  assert.match(describeFinalShot('mobile-tablet-turned.png'), /tablet turned upright/);
  assert.match(describeFinalShot('t004-sky.png'), /kept by task t004/);
  assert.match(describeView('tap', [{ name: 'tap', device: 'phone-portrait', actions: [{ tap: [0.5, 0.5] }] }]), /as a phone portrait \(WebKit, touch\)/);
});

test('the report says how the phone pass went', () => {
  assert.match(mobileLine({ mobile: false }, null), /not supported/);
  assert.match(mobileLine({ mobile: true }, { mobile: { failures: [], secs: 4 } }), /no problems/);
  assert.match(mobileLine({ mobile: true }, { mobile: { failures: ['[phone-portrait] x | y'], secs: 4 } }), /1 problem\(s\).*x \/ y/);
  assert.match(mobileLine({ mobile: true }, {}), /did not run/);
});

test('the final review sees the default view, the phone pass and kept views spread across tasks', () => {
  const files = ['default.png', 'default-annotated.png', 'mobile-tablet-turned.png', 'mobile-phone-portrait.png', 'mobile-phone-turned.png', 'mobile-tablet-landscape.png'];
  const order = [];
  for (let i = 1; i <= 10; i++) { const t = `t${String(i).padStart(3, '0')}`; order.push(t); files.push(`${t}-a.png`, `${t}-a-annotated.png`, `${t}-b.png`); }
  const r = pickFinalShots(files, order);
  assert.equal(FINAL_SHOTS, 16);
  assert.equal(r.files.length, 16);
  assert.deepEqual(r.files.slice(0, 5), ['default.png', 'mobile-phone-portrait.png', 'mobile-phone-turned.png', 'mobile-tablet-landscape.png', 'mobile-tablet-turned.png']);
  assert.ok(!r.files.some((f) => f.includes('annotated')));
  // One per task (all ten), then the newest task's second view; listed in task order.
  assert.deepEqual(r.files.slice(5), [...order.map((t) => `${t}-a.png`), 't010-b.png']);
  assert.deepEqual([r.keptShown, r.keptTotal], [11, 20]);
  // Few views: all of them, in task order.
  const few = pickFinalShots(['t002-x.png', 'default.png', 't001-y.png', 't001-z.png'], ['t001', 't002']);
  assert.deepEqual(few.files, ['default.png', 't001-y.png', 't001-z.png', 't002-x.png']);
  assert.deepEqual([few.keptShown, few.keptTotal], [3, 3]);
  // Many tasks: the most recent ones get the slots.
  const many = pickFinalShots(Array.from({ length: 30 }, (_, i) => `t${String(i + 1).padStart(3, '0')}-a.png`), Array.from({ length: 30 }, (_, i) => `t${String(i + 1).padStart(3, '0')}`));
  assert.equal(many.files[0], 't015-a.png');
  assert.equal(many.files.at(-1), 't030-a.png');
});
