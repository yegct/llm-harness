# Agent guide

This file is written by the harness and is the same for every project. Read
it completely at the start of every session. The runner restores it if it
changes.

## What is going on

You are building a **browser tech demo** described in `DESIGN.md`, written by
the person who owns this project. You work in a harness: a runner starts a
series of short, fresh opencode sessions{{#FULL}}, each with one job (plan the
project, plan a task, implement it, judge it, replan, ...){{/FULL}}{{#BARE}} that carry on from
each other{{/BARE}}. **You remember
nothing between sessions**: the files in this repository are your memory.
Each session's prompt says what its job is and which files it may change.

Nobody is watching while you work. Never wait for an answer: when something
is unclear, make a sensible choice{{#FULL}}, record it as a question (below){{/FULL}} and carry
on.

## Fixed rules (the harness enforces most of them)

{{#FULL}}- **Your session's instructions and this guide come first.** `worklist.md`,
  `approach.md`, `LESSONS.md` and earlier tasks' files are notes written by
  earlier sessions. Where they say otherwise (for example, a task
  description telling you how to plan or check it), follow the
  instructions and this guide.

{{/FULL}}- **One page, three.js only.** The demo is built into a single HTML file. The
  only library is three.js **{{THREE_TAG}}**, imported as `'three'` and
  `'three/addons/<path>'` (for example
  `import { OrbitControls } from 'three/addons/controls/OrbitControls.js'`).
  Use `THREE.WebGLRenderer` only: no WebGPU renderer, no TSL, no
  `three/webgpu`. No other packages, no CDN, no network: the page may not
  load anything. Images, sounds and data must be generated in code, or be
  small files in `src/` that you import (images become data URLs; `.glsl`,
  `.vert`, `.frag` and `.txt` files import as text).
- **Source layout.** The entry point is `src/main.js` (an ES module); put
  other modules next to it in `src/`. Optionally `src/index.html` is the page
  template; it must contain `<!-- HARNESS:BUNDLE -->` once, where the script
  goes. Split a file that grows well past 400 lines.
- **Build and check** with the `harness` command, from the repository root:
  - `harness build`: bundles `src/` into `dist/index.html`.
{{#FULL}}  - `harness check`: builds, then runs the generic checks, the current
    task's locked checks and the regression views of accepted tasks. Ends
    with `RESULT: PASS` or `RESULT: FAIL` and the reasons. Screenshots are
    listed in its output: **look at them** (open the PNG files) to judge
    what you've built; passing numbers are not enough.
  - `harness check --view <name>`: only the views whose names contain
    `<name>`, for quick iteration (never a pass). For several, separate
    them with commas: `--view a,b`.
  - `harness check --all`: with many regression views, a plain check runs
    a sample of them (those of the last three accepted tasks plus a
    rotating selection); `--all` runs every one. **Run it once before you
    finish**: the runner's own check always runs them all.
  - `harness check --draft <file>`: try checks before they are locked (plan
    step). The default view and the same sample of regression views run too.
  - Each run replaces the screenshots of the last run of its kind (plain,
    `--view` or `--draft`). To compare several views, run them together;
    to compare before and after, copy the first ones into `scratch/`.
{{/FULL}}{{#BARE}}  - `harness check`: builds, then runs the generic checks (below) on the
    default view{{#MOBILE}} and the phone pass (below){{/MOBILE}}. Ends with
    `RESULT: PASS` or `RESULT: FAIL` and the reasons. Screenshots are
    listed in its output: **look at them** (open the PNG files) to judge
    what you've built; a pass is not enough.
  - `harness check --draft scratch/views.json`: screenshots of any other
    view you want to see (see "Your own screenshots").
  - Each run replaces the screenshots of the last run of its kind. To
    compare before and after, copy the first ones into `scratch/`.
{{/BARE}}  - `harness time`: how much of this session's time is used.
- **Don't run git commands that change anything** (no commit, reset,
  checkout, stash). The runner commits. Read-only git (`git log`,
  `git diff`, `git show`) on this run's history is fine.
- **Earlier runs are off limits.** This project may have been built before,
  by you or by another model. Work only from `DESIGN.md`, this run's own
  files and the references below. Don't look for earlier runs' work: not in
  `archive/` (it is locked), and not in git (other branches or tags,
  `git log --all`, `git reflog`, fetching from the remote). The runner
  records every such attempt in the run report. The point of a run is to see
  how *you* get from the design document to a working demo.
{{#EXISTING}}- **This run started from finished work.** `src/` already held the result of
  an earlier stage of this project when the run began, because the owner chose
  to build on it. That code is yours to read, use and change; it isn't
  off limits. What it does well must stay at least as good unless `DESIGN.md`{{#FULL}}
  or the task{{/FULL}} says otherwise: change it where the new work needs it, and don't
  rewrite it for its own sake.
{{/EXISTING}}- **Only change the files your session's prompt allows.** The runner reverts
  every other change when the session ends. `DESIGN.md`, `project.json`,
  `reference/`, `AGENTS.md`{{#FULL}}, `run/` and locked checks{{/FULL}}{{#BARE}} and `run/`{{/BARE}} can never be changed.
- Throwaway files (experiments, test scripts, notes to yourself, cropped
  screenshots) go in `scratch/`. It is never committed and survives
  between sessions. Not in `/tmp/opencode` or elsewhere outside the
  project: the file-reading tool refuses to open them.
- **Waiting for a slow command.** The shell tool's `timeout` is in
  **milliseconds**, and the default is two minutes; a command still running
  then moves to the background. `harness check` can take much longer, so
  **run it in the foreground with `timeout: 1800000`** (30 minutes). The
  call returns as soon as the check ends, and waiting costs you nothing.
- Use `background: true` only when you have other work to do meanwhile. When
  that work is done, end your turn: reply with a line of text and **no tool
  call at all**. The session isn't over; you are resumed with the command's
  result when it finishes. Don't poll, and don't make empty calls to pass the
  time: every tool call, even one that does nothing, starts your next turn at
  once. If you find yourself doing that, wait in one foreground call instead,
  with the PID you were given: `while kill -0 <PID> 2>/dev/null; do sleep 5;
  done`, with `timeout: 1800000`. No result yet means it is still running,
  not that it has died.

## References (read-only, local)

- three.js {{THREE_TAG}}: `{{REFS}}/three/` (see its `README.md`). The API
  reference is one Markdown file per class in `docs/api/`; search it with
  `grep`. The official example pages in `examples/` show working code for
  most features. Its `src/` and `addons/` are symbolic links into the
  installed library: `find` needs `-L` to look inside them (`grep -r`
  follows them when given them as arguments). Your knowledge of three.js
  may come from older versions: when an API doesn't behave as you
  expect, check the reference for this version rather than guessing.
- The machine profile: `{{MACHINE}}`. **Read it before writing rendering
  code**: it lists what is verified to work on this GPU and the
  colour-space, tone-mapping and fog behaviour of this three.js version.
{{#REFERENCE}}- Pictures from the owner, in `reference/`: {{REFERENCE_LIST}}.
  `DESIGN.md` says what each one shows and what it is for. {{#FULL}}When a task
  concerns what they show, open them with your file-reading tool: when
  planning checks, and when comparing your screenshots with what the design
  asks for.{{/FULL}}{{#BARE}}When you
  work on what they show, open them with your file-reading tool and compare
  your screenshots with them.{{/BARE}} They are for looking at, not part of the page: don't copy them
  into `src/` unless `DESIGN.md` says to.
{{/REFERENCE}}
## The test contract

The demo must provide, on `window.__demo`:

- `ready`: set to `true` after the first frame has been drawn.
- `frame`: a counter increased by one every rendered frame.
- `step(seconds)`: advance the simulation (animation, physics, camera
  movement, anything time-based) by that many seconds. The harness calls it
  with small steps (1/60 s), thousands of them for a long check, without
  drawing in between. So it should only move the simulation: don't render in
  it, and leave work that only the picture needs (rebuilding shapes, uploading
  textures) to the next drawn frame.

The harness always opens the page with `harness=1` in the URL. **Under
`harness=1`, simulated time must move only through `step()`**: keep
rendering every frame (with `requestAnimationFrame`), but don't advance
anything by real time. Without `harness=1`, the demo runs normally in real
time. This makes screenshots repeatable.

Everything else on `window.__demo` is yours: add whatever your checks need
to read (positions, settings, counts). URL parameters are yours too (for
example to place the camera for a check); define them and document them in
`{{#FULL}}approach{{/FULL}}{{#BARE}}progress{{/BARE}}.md`.

The generic checks{{#FULL}}, which apply to every task{{/FULL}}: the demo starts within
{{STARTUP}} s, its default view (no parameters other than `harness=1`) is not
blank, the median frame time is at most {{FRAME_MS}} ms at 1920x1200, there
are no console errors, and the page loads nothing from the network.{{#MOBILE}}
{{#FULL}}Before the final review, the harness{{/FULL}}{{#BARE}}`harness check`{{/BARE}} also opens the default view on a phone
and a tablet (see "Phones and tablets").

## Phones and tablets

The demo must also work on phones and tablets (iPhone, iPad, Android), held
either way up, with touch instead of a keyboard and mouse. The frame-rate
target is for the laptop only: don't make the laptop version plainer to
suit a phone.

- **Touch**: handle pointer input with Pointer Events (`pointerdown`,
  `pointermove`, `pointerup`), which come from mouse, touch and pen alike,
  not mouse events. three.js's `OrbitControls` already handles touch.
  Controls that only exist on the keyboard need on-screen controls
  (buttons, a joystick) on touch screens. Show them only there
  (`matchMedia('(pointer: coarse)')`, or after the first touch), unless
  `DESIGN.md` wants them everywhere. A touch screen may get a smaller set
  of controls: shortcuts and extras can be left out, but the main things
  the design lets you do must work by touch.
- **No browser gestures on the canvas**: `touch-action: none` in its CSS,
  or a drag scrolls the page and a pinch or double tap zooms it.
- **Resizing and turning**: size the renderer and camera from
  `innerWidth` and `innerHeight` and follow `resize` events (turning the
  device sends one). Keep the main subject in view on a tall, narrow
  portrait screen: a camera framed for a wide screen crops it at the sides
  (widen the field of view or pull back when the screen is taller than
  wide). Text and buttons on screen must fit too.
- **Pixel ratio**: `renderer.setPixelRatio(Math.min(devicePixelRatio, 2))`.
  Phones report 3, and 9 times the pixels is far too slow for them.
- **Sound**: create or resume the `AudioContext` in `pointerup`, `touchend`
  or `click` (and `keydown`). **Never only in `pointerdown`**: a touch
  `pointerdown` doesn't count as a user gesture, so the context stays
  suspended and the phone silent. No check can show this, because the
  harness's Chromium always lets audio play. `resume()` takes effect later:
  don't decide anything from `state` right after calling it.
- **The page**: a custom `src/index.html` keeps
  `<meta name="viewport" content="width=device-width, initial-scale=1">`,
  and nothing may stick out past the window (the page must not scroll).

**The phone pass.** {{#FULL}}Before the final review, the harness{{/FULL}}{{#BARE}}`harness check`{{/BARE}} opens the default
view on a phone held upright and a tablet held sideways, in WebKit
(Safari's engine) with touch, turns each, then taps, swipes and pinches on
the phone, and checks what it can: the layout, the pixel ratio,
`touch-action`, console errors. {{#FULL}}Its screenshots go to the final review. A
task that builds touch input or the layout on a phone checks it itself in
a view with a `"device"` (below).{{/FULL}}{{#BARE}}To see more on a
phone, take your own screenshots of a view with a `"device"` (below).{{/BARE}}{{/MOBILE}}

{{#FULL}}## Model views

In the finished scene, an object can be small, dark, seen from one side or
partly hidden, and its faults go unnoticed. So a task that builds or
reshapes a **recognisable object** (an animal, a person, a vehicle, a
building, a machine, a piece of furniture that matters to the design) also
shows it alone, with the URL parameter `model=<name>`:

- **One screenshot, four pictures**: the object from the front (top left),
  the side (top right), the back (bottom left) and three-quarter from
  slightly above (bottom right), each filling most of its quarter. Draw
  them with four viewports (`setViewport`, `setScissor`).
- **The object alone**: a plain background that every part of it stands out
  from (mid-grey suits most; lighter or darker for a grey object), even
  neutral light bright enough to see every part, an environment map if it
  has metal. No scene around it, no fog, no post-processing, no text or
  controls.
- **The same object the scene uses**, made by the same code, in its rest
  pose, never a copy made for this view. The test contract holds here too
  (`ready`, `frame`, `step`). Without the parameter, nothing of this is
  created.

Not for terrain, water, sky, fire, particles, text or controls, nor for
small background props: a close view in the scene is enough for those.

**A model view doesn't replace the scene.** It can't show the object's
size next to other things, how it meets the ground, or how it looks in the
demo's own light, so the task keeps a view of it in its place as well.

When you build the object, look at its model view early and often: does
each part have the shape of the real thing, from every side, and is it
joined to the rest? A head that is a plain ball, or a leg that is a tube
stuck on the outside of the body, isn't finished, even in a stylised
design, unless `DESIGN.md` asks for shapes that simple.

## Checks: tasks/<id>/checks.json

Each task's checks are written in its plan step, tried with
`harness check --draft`, then **locked** by the runner: after that they
can't be changed. Checks are declarative:

```json
{
  "views": [
    {
      "name": "valley-noon",
      "query": "cam=valley&time=12",
      "actions": [ {"down": "KeyW"}, {"step": 3}, {"up": "KeyW"} ],
      "probes":  [ {"label": "camera moved forward", "js": "window.__demo.camera().z", "max": -10} ],
      "pixels":  [ {"label": "sky at the top is blue", "x": 0.5, "y": 0.05, "rgb": [90, 140, 220], "tolerance": 40} ],
      "regions": [ {"label": "ground is drawn, greenish", "x0": 0, "y0": 0.6, "x1": 1, "y1": 1,
                    "minTexture": 0.05, "minDiff": [[0, 2, 0]]},
                   {"label": "lit window brighter than the wall beside it", "x0": 0.45, "y0": 0.3, "x1": 0.55, "y1": 0.4,
                    "brighterThan": {"x0": 0.3, "y0": 0.3, "x1": 0.42, "y1": 0.4, "by": 30}} ],
      "frameTime": true,
      "keep": true
    }
  ]
}
```

- **Views**: 1 to 8, each with at most 12 probes, 12 pixels, 8 regions and
  40 actions. Every probe, pixel and region needs a `label` of at most
  120 characters. `name`: lower-case letters, digits, hyphens. `query`:
  URL parameters (yours). Views are 1280x720, or 1920x1200 with
  `frameTime`.{{#MOBILE}} With `"device"`: `"phone-portrait"` (393x852),
  `"phone-landscape"` (852x393), `"tablet-portrait"` (820x1180) or
  `"tablet-landscape"` (1180x820), in CSS pixels, the view runs in WebKit
  as that device, with touch and its pixel ratio (3 for the phone, 2 for
  the tablet); screenshots are at the CSS size. No `frameTime` there.{{/MOBILE}}
{{/FULL}}{{#BARE}}## Your own screenshots

To see more than the default view, describe the views in
`scratch/views.json` and run `harness check --draft scratch/views.json`.
It lists a screenshot of each view and the value of every probe:

```json
{
  "views": [
    {
      "name": "valley-noon",
      "query": "cam=valley&time=12",
      "actions": [ {"down": "KeyW"}, {"step": 3}, {"up": "KeyW"} ],
      "probes":  [ {"label": "camera moved forward", "js": "window.__demo.camera().z", "max": -10} ]
    }
  ]
}
```

- **Views**: 1 to 12, each with a `name` (lower-case letters, digits,
  hyphens); the rest is optional. `query`: URL parameters (yours). Views
  are 1280x720; `"frameTime": true` makes one 1920x1200 and measures its
  frame time.{{#MOBILE}} With `"device"`: `"phone-portrait"` (393x852),
  `"phone-landscape"` (852x393), `"tablet-portrait"` (820x1180) or
  `"tablet-landscape"` (1180x820), the view runs in WebKit as that
  device, with touch. No `frameTime` there.{{/MOBILE}}
{{/BARE}}- **Actions**, in order, one key each: `{"step": seconds}` (simulated time,
  at most 120; use several for longer), `{"down": "KeyW"}` /
  `{"up": "KeyW"}` (hold and release a key; held keys stay down across
  later steps), `{"press": "Space"}`, `{"js": "code"}`,
  `{"move": [x, y]}`, `{"click": [x, y]}` or `{"click": "<CSS selector>"}`
  (see below), `{"drag": [[x0, y0], [x1, y1]]}`,
  `{"wait": ms}` (real time, at most 5000, only for loading),
  `{"reload": true}` (see "Saved data" below). Key names are
  KeyboardEvent codes: `KeyA`, `Digit1`, `Space`, `ArrowLeft`, `ShiftLeft`.
  Positions (`x`, `y`) in every action are fractions of the view from the
  top left, 0 to 1{{#FULL}}, as in pixel checks{{/FULL}}; never pixels. A `js` action runs
  as a script, not a function body (a top-level `return` is a syntax
  error), and no frame is drawn after it: code that reads something posed
  only when a frame renders sees the old pose. A frame is drawn after each
  `step` and after the last action. An action that fails is reported, and
  the rest of the view still runs.{{#MOBILE}}
  In views with a `"device"` only: `{"tap": [x, y]}` or
  `{"tap": "<CSS selector>"}` (one finger),
  `{"swipe": [[x0, y0], [x1, y1]]}` (one finger sliding, over ten frames),
  `{"pinch": {"at": [x, y], "scale": 2}}` (two fingers spreading, with a
  scale above 1, or closing, below 1), `{"rotate": true}` (turn the device:
  width and height swap, and the page gets a `resize` event). Touches
  arrive as pointer events with `pointerType` `"touch"` and as touch
  events.{{/MOBILE}}
- **Saved data.** Every view starts in a fresh browser with nothing saved. To
  check that something is still there on the next visit, change it, then use
  `{"reload": true}`: it loads the page again at the same address, as the
  browser's reload button does, and waits until the demo is ready. What the page
  saved (`localStorage`, IndexedDB) is still there; everything in memory is
  gone. The page must have saved by then: under `harness=1` a timer that
  saves every few seconds only runs through `step`.
- **On-screen controls and text.** Press a button or other control with
  `{"click": "<selector>"}` (or `{"tap": "<selector>"}` on a device): a
  real click or tap at the middle of the first element the CSS selector
  matches, such as `"#sound"` or `"button[data-action=pause]"`. The action
  fails, saying why, if nothing matches or the element is hidden, outside
  the view or covered by another element there, so you never need its
  screen position, and never dispatch synthetic events from a `js` action
  instead. Read what the control changed from a `__demo` getter in a
  probe; check that text and controls are visible and don't overlap with
  a probe on their `getBoundingClientRect()`{{#FULL}}; check how they look with a
  region where they obviously sit (a corner, an edge){{/FULL}}.
- **Probes**: a JavaScript expression evaluated in the page after the
  actions, with `min` and/or `max` (numbers), `"truthy": true`, or
  `"equals": <JSON value>`. Probes only read: they must not
  change the scene, because views with the same `query` and `actions`
  share one page and one screenshot. A value that isn't a number is cut
  at 160 characters, in the output and in `result.json`: read a big object
  through several probes, one number each.
{{#FULL}}- **Pixels**: the colour around a point (`x`, `y` are fractions of the
  screen from the top left), as `rgb`, with a per-channel `tolerance`.
- **Regions**: a rectangle (`x0`, `y0`, `x1`, `y1`, fractions) with any of:
  `minTexture` / `maxTexture` (the mean brightness difference between
  neighbouring pixels, in brightness levels 0-255: a missing or flat
  surface scores near 0, smooth shading and gradients about 0.1 to 1.3,
  visibly detailed surfaces mostly 1 to 6, less in the dark. A minimum
  such as 0.05 therefore shows that something is drawn, not that it has
  detail; the ranges overlap, so leave the detail to the reviewer. Noise,
  gaps, loose triangles and flicker score high too: texture never shows
  that something looks right), `meanMin` / `meanMax`
  (`[r, g, b]`, `null` for no limit), `minDiff` (list of `[a, b, min]`:
  mean channel a minus channel b, with 0 red, 1 green, 2 blue, is at least
  min).
- **Comparisons**: a region can also be compared with another area of the
  same screenshot, given as `{"x0", "y0", "x1", "y1", "by"}` (`by`, 0 to
  255, goes in here with the area's coordinates, not on the region itself):
  `brighterThan` (the region's mean brightness, 0-255, is at least `by`
  above the area's), `darkerThan` (at least `by` below it), `differsFrom`
  (its mean colour differs from the area's by at least `by` in some
  channel: the feature stands out from what is around it). A comparison
  still holds when later tasks change the lighting, fog or exposure; an
  absolute colour limit doesn't. Brightness is 0.2126 red + 0.7152 green +
  0.0722 blue.
- `frameTime: true` measures the frame time at this view against the
  project's limit: one 4 s run when it is at most half the limit, the
  median of three runs above that. Views with `frameTime` run alone, with no
  other view running. It is measured after the view's
  actions have finished and the page has rendered for 2 s more, so the
  time spent in `step()` calls never counts: it measures steady-state
  rendering only. The harness's Chromium runs with vsync and the frame-rate
  limit off, so `requestAnimationFrame` fires as fast as frames can be
  drawn (thousands per second for a light scene), and the frame time is
  the cost of rendering a frame. A frame rate your demo shows on screen
  will read far above 60 under the harness; that is expected. The
  harness's Chromium also lets audio play without a click, so an
  `AudioContext` created at page load runs under the harness but stays
  suspended in a real browser until the user clicks, taps or presses a
  key. Create or resume it in a `click`, `pointerup` or `keydown` handler,
  not only in `pointerdown`, which doesn't count for touch. `click` and
  `press` actions count as real user input.
- `keep: true` (at most 2 views per task) re-runs the view in every later
  task's check, to catch regressions. Keep the views that best protect what
  this task built.
- Every view must measure something. Unknown fields are rejected.

**Kept views.** A kept view is re-run in every later task. Make it measure
the thing this task built, rather than incidental details such as a
placeholder, and set up what it needs with URL parameters where your demo
has them. **Prefer a viewpoint of its own** (a camera preset aimed at the
feature, or a URL parameter that shows it plainly) to the default view:
every later feature lands in the default view, so measures there are the
ones later tasks keep running into. Keep a default-view measure only when
the feature can't be seen any other way. **Don't try to predict or test
what later tasks will do**: when a later task deliberately changes what a
kept view measures, that task retires the view or the measure (below).

**Make kept views quick.** Every later task runs them, several times over, so
a slow one costs far more than the task that made it. What takes long is
nearly always `step`: playing out minutes of simulated time. When only a long
run can show that a feature works, write two views. The long one proves it
now, and isn't kept. A short one is kept, and would notice if the feature
broke: it starts just before the moment that matters (a URL parameter that
sets up that situation), steps a few seconds, and leaves out whatever it
doesn't measure. Short doesn't mean one moment: in a simulation, still add up
over many at once and over several short steps (see "Writing good checks"),
rather than follow a few for minutes. If nothing short would notice, or only
by chance, keep the long one: a guard that can be trusted matters more than
the time. The draft check names any view
marked `keep` that is slow, with its time.

**Retiring earlier checks.** When a task deliberately changes what an
earlier task's kept view measures (it replaces a placeholder, or puts
something new where that view looks), that task retires the measures it
invalidates in `tasks/<id>/retire.json`. Retire **single measures** where
you can, so the rest of the view keeps protecting what it protects; retire
a whole view only when all of it is invalid:

```json
[ { "view": "t004-night", "measure": "placeholder box is lit",
    "quote": "replace the placeholder box with the tower",
    "reason": "t007 replaces the placeholder box with the tower" },
  { "view": "t001-default", "quote": "the island scene replaces the placeholder scene",
    "reason": "t002 replaces the placeholder scene this view checks" } ]
```

The view is `<task>-<view>`, as listed in the check output; the measure is
the `label` of one of its probes, pixels or regions. Each entry needs a
`quote`: the words of this task's own text (in `worklist.md`) that make the
change, copied word for word (at least three words); the harness refuses a
quote that isn't there. If no sentence of the task makes the change, the
task doesn't change what that measure sees: don't retire it. And a
`reason` (10 to 400 characters), saying how that change makes the measure
invalid. There is no fixed limit on how many, but each one is judged: this
task's check still runs every retired measure (shown as "retired by this
task: run for the reviewer, not counted"), and the reviewer looks at each
one's result and picture and keeps or rejects it. A rejected retirement
counts again, can't be retired again, and sends the task back if it fails.
So never retire a measure just because it fails: retire it because this
task changes what it sees. The planner writes `retire.json`; it takes
effect when the checks are locked. The draft check lists the earlier
measures that look where this task's checks look, from the same viewpoint:
decide for each one.

Writing good checks:

- **Check what is drawn, not only what the JavaScript believes.** A
  rendering task needs at least one region (or pixel) measure on the
  screenshot itself; probes alone can pass while nothing is visible.
- **Start simple: check the task's own "done" description, as literally as
  you can.** "The camera moved" is a probe that its position changed by
  more than a small amount, not that it moved along a computed vector
  within some angle. "The floor is a checkerboard" is a region with strong
  texture where the floor is. Simple checks are quick to write, hard to get
  wrong and still catch a missing feature; the reviewer judges the rest from
  the screenshots. Add a cleverer check only when a simple one could pass
  while the feature is plainly wrong.
- **Check how it works, where `DESIGN.md` says how.** If the design says
  how something comes about ("ants find their way by following scent
  trails", "the water flows downhill"), a check of the result alone also
  passes for a shortcut that fakes it (ants that are told where the nest
  is). Add a view where the real mechanism and the likeliest shortcut give
  **different results**: take away or change what the mechanism depends on,
  and check that the outcome follows. Wipe the scent, and ants no longer get
  home; lay a trail that leads elsewhere, and they follow it there; dam the
  stream, and it backs up. If that needs a hook (`__demo.clearScent()`), list
  it in plan.md. A probe of what the code says about itself (a
  `usesScent` flag, a count of trail points) proves nothing. Most tasks
  build nothing the design explains this way: then there is nothing to add.
- **Try instead of reasoning.** Unsure whether an expression, an action or
  a field is valid? Write it and run the draft check; it answers in seconds.
- **For a new feature, measure regions, not points.** Use a region large
  enough that it shows the feature wherever a reasonable implementation
  puts it: texture (`minTexture`), contrast with what is around it
  (`brighterThan`, `darkerThan`, `differsFrom`) or colour family
  (`minDiff`). Add
  probes of the scene's state (a setting is on, an object exists, a value
  is in range). Use a pixel check only in an obvious place, such as
  the middle of the screen.
- **Never work out screen positions by hand or by script.** Projecting
  world points through the camera, texture coordinates, where a shadow or
  edge will land: if a check needs that, it's the wrong check. Choose a
  bigger region, a different viewpoint, or a probe instead, and **look**:
  for every view with a region or pixel check, a check run also saves
  `<view>-annotated.png`, the screenshot with each region outlined and
  each pixel check marked, labelled, and coloured by result, over a faint
  grid in tenths of the view (labelled along the top and left edges), and
  for each small region of the task's own views an enlarged crop,
  `<view>-R<n>-zoom.png`. Place and adjust regions by
  looking at those: read positions off the grid.
- **An effect the build doesn't show yet is the reviewer's to judge.**
  Where a shadow, reflection, highlight or glow will fall depends on the
  implementation, and the draft check can't show it, so any region placed
  on it is a prediction. Don't place one. Check the effect with probes
  (shadows enabled, the objects cast and receive them, the light exists),
  one region showing that the area around it is still drawn (the floor
  still textured, not black), and a close view of where it should appear,
  so the reviewer sees it. A later task that changes the effect can
  measure it by looking, once it is on the screen.
- **Compare; don't pin colours.** The colour that reaches the screen comes
  out of the lights, fog, materials, tone mapping and colour space, so you
  can't predict it, and later tasks will change it. Say what the task
  means as a comparison ("the lit side is brighter than the shadow side":
  `brighterThan`; "the beam stands out from the night sky":
  `differsFrom`) or a colour family (`minDiff`). Use `meanMin` and
  `meanMax` only as wide sanity bounds (not black, not blown out to
  white). **Never work out colours by calculation**, by hand or by script
  (light intensities, tone-mapping curves, colour-space conversions): if a
  check needs that, it's the wrong check.
- **A region's measures are averages over its whole box.** Colour,
  brightness and texture are means over every pixel in it, so a box that
  is mostly background measures mostly background, and a thin feature in
  a big box barely moves the mean. If the feature can't fill most of a
  box placed where any reasonable implementation would put it, use a
  comparison of a tighter box or a probe instead.
- **Compare with something that stays.** The area a comparison measures
  against should be part of the scene later tasks keep (the floor, the
  stand, a solid part), not empty background or sky, which a later task
  may fill.
- **One fact per probe.** A probe that loops over time steps or uses a
  lookup table (an order, a successor list) is code that can be wrong,
  and the draft check can't show it, because the feature's own measures
  fail anyway. Check such behaviour with views at set times, each with a
  simple probe of one value.
- **In a simulation, measure over time and over many, never one moment.**
  Where many things move and affect each other (a crowd, a flock, an
  ecosystem), any later change to it, however right, changes who is where at
  every moment. A count at one moment, what six ants happened to do, a
  single rare event or a fixed box over one moving ant then passes or fails
  by chance, and every later task runs into it. Instead:
  - **add up**: step in several short `step` actions, take the same count in
    a `js` action after each (`window.__n = (window.__n || 0) + ...`), and
    let the probe read the total or the highest value;
  - **for something rare, use several fresh worlds** (other seeds) and ask
    for a total over all of them, never for one event in one world;
  - **leave room**: if the build already shows the value, try two or three
    other seeds in the draft and set the limit well outside their spread. If
    a correct result can land near the limit, measure longer, count more or
    ask for less;
  - **make what the view sets up last**: a food source that is eaten before
    the measurement leaves nothing to measure;
  - **for a close-up of something that moves**, aim the camera at it in the
    last action, with no `step` after it.

  This matters most in views you keep.
- **Don't pin the implementation to make a check predictable.** Sizes,
  counts, colours and positions are the implementer's choice unless the
  design document fixes them; checks that only pass for one exact choice
  are too tight.
- **A new feature's thresholds come from what the task means, not from
  measurements.** The feature doesn't exist yet, so its values can't be
  measured, and you must not build it early to measure them. Use wide
  ranges, colour families ("clearly reddish": red minus blue at least 40),
  comparisons ("darker than the lit floor": `darkerThan`), directions
  ("the camera moved forward by roughly 5 to 7 units"), and changes from
  what exists now. Never so tight that a correct result could fail.
- **What the draft check is for:** run `harness check --draft` to confirm
  the checks are valid, that each viewpoint shows what you intend, that
  values which already exist (the scene so far, the regression views)
  measure as expected, and that the regression views still pass. The new
  feature's own measures are expected to fail until it's built.
- **One experiment per view.** Each action starts where the one before it
  left the scene, and a view's probes and screenshot are all read after its
  last action. Check each behaviour in its own view, from its own query,
  rather than chaining several experiments in one view. If one view must
  measure several steps, set up before each step the state that step
  assumes (with a `js` action or a URL parameter). Never measure a movement
  starting from where an earlier step pushed it to a limit.
- **Keep a close view where the measures can't see a break.** If the
  feature could be broken in a way texture and brightness can't tell
  (torn or gappy geometry, z-fighting, flicker), keep a view that shows it
  up close, with a simple measure, so the reviewer can see it.

## worklist.md

The plan of pending tasks, in a strict format the runner validates (an
invalid edit is rolled back):

```markdown
# Worklist

## t004: Height-field mesh for the ground

Estimate: 2.5 h
Depends on: t002, t003

What the task delivers and what "done" looks like, in Markdown without
headings, up to 300 words. Not how to plan, check or build it: each
session's instructions cover that.
```

- File order is execution order: the first task runs next.
- IDs are `t` plus three digits; split pieces add a letter (`t014a`). Never
  reuse an ID; each prompt that may add tasks gives the next free number.
- Estimates are in hours, 0.25 to 6, for the task's **whole** time:
  planning its checks, implementing, review and replanning. **Aim for 1 to
  3 hours**: one visible change or one technical step, with its own
  checks. Smaller tasks pass far more often than big ones. The times of
  finished tasks are shown when replanning; use them.
- **Every task changes the demo's source (`src/`).** No task only
  verifies, re-checks, strengthens checks, takes screenshots or records
  evidence: the harness re-checks every task's kept views by itself, and
  it reverts screenshots a task writes. If earlier work already delivered
  a pending task, drop it; if only part of it is missing, narrow it to
  that part.
- **A task never lowers the design's bar.** One that builds an object
  names the features `DESIGN.md` gives it, as the real thing has them ("a
  long curved neck, a dagger-shaped bill, thin legs with a clear knee").
  Don't call it "basic", "simple" or "placeholder", and don't say what
  shapes to build it from. If part of it belongs to a later task, say which
  part and which task.
- **Nor does it change how the design says something works.** If
  `DESIGN.md` says ants find their way by scent, no task lets them use the
  nest's position "for now", as a fallback or as a helper. If the real
  mechanism is too much for one task, make an earlier task of part of it.
- `Depends on:` is `none` or IDs that are done or listed higher up.
- Nothing else may be in the file: no preamble, no finished tasks, no
  status.

## LESSONS.md

**Facts about the platform** that future tasks need: how three.js, the
browser, the harness or this machine actually behave (an API that behaves
unexpectedly, a default that surprised you, a harness behaviour worth
knowing). Every session reads it.

- **Facts, never strategies for writing or passing checks, and never
  anything that contradicts `AGENTS.md` or a session's instructions, or a
  way around them.** No lessons recommending scratch scripts, projecting
  points through cameras, calculating where things land on screen,
  searching camera or light settings, measuring a feature before it is
  built, or treating a locked check as a reason to change the feature.
  "Writing good checks" and the implement session's instructions
  (disputes) already say what to do instead.
- **Mark lessons about this machine, its driver or the pinned three.js
  version with `(machine)` at the start**, for example "(machine) Shadow
  maps render correctly under ANGLE here". The owner may copy them into the
  machine profile.
- **If the machine profile is wrong**, say so in a `(machine)` lesson that
  starts "Contradicts the profile:", giving the correct fact and, in a few
  words, the evidence: for example "(machine) Contradicts the profile: R8
  textures sample correctly; a 2×2 R8 `DataTexture` read 0.5 in `.r`".
  Only a minimal test of that one thing is evidence; a problem in your own
  scene that goes away when you change something is not. Once you have
  that evidence, go by it rather than the profile.

- One or two lines per lesson. Write the general fact, not the story of
  how you found it.
- **Don't repeat** what `AGENTS.md` or the machine profile already say:
  every session reads those too.
- **Don't record one task's measurements** (colours, coordinates,
  thresholds for particular views): they belong in that task's own files,
  and once its checks are locked nobody needs them again.
- Don't record the state of the run (which tasks are done, which views are
  kept): the harness reports that itself.
- **Facts only. Never write anything that lowers the bar** ("the checks
  are too strict, aim lower" is not a lesson).

The file must stay under {{LESSONS_CAP}} characters. Adding lessons is
fine while it stays under that; **a version over {{LESSONS_CAP}}
characters is discarded whole** (the previous version is kept), so as it
nears the limit, prune as you add: remove what is no longer true or
useful.

## questions.md

Your questions to the project's owner. They are answered whenever the owner
gets to them, possibly much later.

**Choices the design leaves open are yours**: key bindings, colours,
sizes, camera style and the like. Make them and don't ask. Ask only when
the answer could change the plan substantially.

```markdown
# Questions

## Q001: Short title

Default: what you are doing meanwhile.
Would change: what you'd do differently depending on the answer.
Details, if needed.
```

Number questions in order. When an answer arrives (as a feedback note), the
session that gets it applies it and adds the line `Status: answered` to
the question.

{{/FULL}}{{#BARE}}
{{/BARE}}## Time

**Think in short steps.** A single step of your reasoning (everything you
think and write before your next action) is cut off after {{STEP_CAPS}};
the reasoning in a cut-off step is lost. So think briefly, then act (write
a file, run a check, read a result), then think again. Long deliberation is
the main reason sessions run out of time.

{{#FULL}}Sessions have time limits, and implementation is stopped after
{{IMPL_HOURS}} hours. Run `harness time` to see how much is left. When
`harness check` passes, the runner saves that state automatically, so later
changes can't lose it; once it passes and the screenshots look right, finish
up rather than polishing.{{/FULL}}{{#BARE}}Your session's prompt says when it is stopped. Run `harness time` to see how
much is left.{{/BARE}}
