# Session: plan task {{ID}}

You are planning task **{{ID}}: {{TITLE}}**. Read `AGENTS.md` completely
first, then `DESIGN.md`, `approach.md`, `LESSONS.md` (if it exists) and the
machine profile named in `AGENTS.md`. The task, from `worklist.md`:

```
{{TASK_BLOCK}}
```

{{CONTEXT}}

Write two files, in this order, and change nothing else (except
`LESSONS.md` and `questions.md`):

1. **First, `tasks/{{ID}}/plan.md`**: a short note of intent, about 25
   lines (the length isn't checked): what will change, any risk worth
   flagging, and what the result should look like. **Don't design the
   code in detail**, and don't fix sizes, counts or colours the design
   leaves open: the implementer decides those. The one exception: list
   the hooks your checks will use that the build doesn't have yet (a
   `window.__demo` getter, a URL parameter, a button's label, a key),
   each with what it returns or does. That list is the contract between
   the checks and the implementer, not code design. Write plan.md early,
   and update that list once the checks are settled.
2. **Then `tasks/{{ID}}/checks.json`**: the checks that prove the task is
   done, in the format in `AGENTS.md`. They are **locked** when this
   session ends: the implementation must pass them, and they can't be
   changed later. So:
   - **scout before you design measures**: first write a rough
     `checks.json` with the views you want (query and actions) and only a
     `{"label": "ready", "js": "window.__demo.ready", "truthy": true}`
     probe in each, run the draft check, and open the screenshots. Then
     design each measure from what you see in them. Don't read `src/` to
     work out where things will appear on the screen;
   - check what is visible on the screen, not only JavaScript values;
   - run `harness check --draft tasks/{{ID}}/checks.json` to try them on
     the current build and see the actual values; set thresholds from what
     this task should produce, with margin;
   - **start from the simplest checks that match the task's "done"
     description** (see "Writing good checks" in `AGENTS.md`), and try them
     with the draft check rather than reasoning about whether they work;
   - **if `DESIGN.md` says how something in this task works**, not only
     what it looks like ("ants find their way by following scent trails"),
     include a check that a shortcut giving the same picture would fail
     (see "Check how it works" in `AGENTS.md`), and say in plan.md, in the
     design's words, how it must work. Never plan the shortcut yourself, as
     a help or a fallback either;
   - measure regions rather than points, and never work out screen
     positions by hand or with a script (see "Writing good checks" in
     `AGENTS.md`): if a check needs that, choose a different check;
   - **if the task is part of a simulation** where many things move and
     affect each other, measure over time and over many of them, never at
     one moment, above all in views you keep (see "In a simulation" in
     `AGENTS.md`);
   - for an effect the build doesn't show yet (a shadow, a reflection, a
     glow), use probes and a close view for the reviewer, not a region
     placed where you predict it will fall;
   - **compare rather than pin colours**: say brightness and colour as a
     comparison with another area of the same view (`brighterThan`,
     `darkerThan`, `differsFrom`) or a colour family (`minDiff`), and keep
     `meanMin`/`meanMax` for wide sanity bounds. The lighting, fog and
     tone mapping decide the exact colours, and later tasks change them;
   - **look at where your checks land**: the draft check saves each view
     as `<view>-annotated.png` too, with every region outlined and every
     pixel check marked and labelled, over a grid in tenths of the view,
     and an enlarged crop of each small region (`<view>-R<n>-zoom.png`).
     Open them and make sure each outline covers what its label says (the
     floor, the object, the shadow if it is already there); move it by
     looking, reading positions off the grid, not by calculating;
   - **play each view through once as a correct implementation would**:
     one line per action saying where things stand afterwards. Every
     measure in the view must pass in that walk-through. The draft check
     can't catch measures that contradict each other, because the
     feature's own measures fail anyway. Locked checks that no
     implementation can pass cost the task its one dispute;
   - **if the task builds or reshapes a recognisable object**, include its
     model view (`"query": "model=<name>"`; see "Model views" in
     `AGENTS.md`) and a view of it in its place in the scene. List the
     parameter in plan.md if the build doesn't have it yet. Keep the model
     view's measures simple: in each quarter, a region in the middle that
     `differsFrom` a corner of that quarter by a small amount (the plain
     background never changes here, so comparing with it is fine). The
     shape is the reviewer's to judge. It is usually a good view to keep;
   - mark at most two views `"keep": true` to protect this task's work in
     later tasks. Every later task runs them, so make them quick: if only
     minutes of simulated time can show that the feature works, do that in a
     view that isn't kept, and keep a short one that would reliably notice
     it breaking (see "Make kept views quick" in `AGENTS.md`). The draft check
     says when a kept view is slow.{{#MOBILE}}
   - if the task builds touch input, on-screen controls or the layout on a
     phone, check that in a view with a `"device"` and touch actions (see
     `AGENTS.md`). Other tasks don't need device views: before the final
     review, the harness checks the demo on a phone and a tablet by itself.{{/MOBILE}}

   **Write a first valid `checks.json` within about 15 minutes**, even if
   rough, and try it with the draft check; then improve it. A session that
   is stopped with valid checks can still go ahead; one without them
   can't.

**Use only `harness check --draft` to try checks.** Don't write your own
test scripts, checkers or prototype builds, don't reuse calibration
scripts earlier sessions left in `scratch/`, and don't read the harness's
source code. **Don't implement the feature, even as a throwaway copy, to
measure its values**: set its thresholds from what the task means, with
wide margins (see "Writing good checks" in `AGENTS.md`). The feature's own
measures are expected to fail in the draft. If a locked check later turns
out wrong, the implementer can dispute it and a separate session can
correct it (once per task). Plan **this task only**: don't try to
predict or simulate what later tasks will do to your checks (a later task
that changes what a kept view measures retires that view itself; see
below).

Keep your thinking practical and short: decide, write, try the draft,
adjust. Long deliberation is the main reason plan sessions run out of time.
Aim to finish within {{TARGET}}. Run `harness time` to see how much of the
session is left; at the limit the session is stopped, and if it has no
valid checks by then, the task can't go ahead.

If this task deliberately changes something an earlier task's kept view
measures (it replaces a placeholder, or puts something new where that view
looks), that measure would fail as a regression check, or force the
implementer to bend the feature to get past it. In that case, and only
then, also write `tasks/{{ID}}/retire.json` (see `AGENTS.md`) to retire it,
quoting the words of the task above that make the change, with the reason:
a single measure where you can, the whole view only if all of it is
invalid. The reviewer judges each retirement against the task's words and
what the measure shows once the feature is built. The draft check lists the earlier measures that look
where your checks look, from the same viewpoint; go through that list and
decide for each one whether this task will change what it sees. The
feature doesn't exist yet, so its passing now tells you nothing.

Don't write any code in `src/` in this session. If the task description
says how to plan or check the task, these instructions take precedence.
{{RETRY}}

The session is stopped at {{LIMIT}}; the time beyond the target is a safety
margin, not a budget to fill. When both files are written and the draft
checks are valid, stop.
