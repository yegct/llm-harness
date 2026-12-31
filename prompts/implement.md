# Session: implement task {{ID}} (attempt {{ATTEMPT}} of {{ATTEMPTS}})

You are implementing task **{{ID}}: {{TITLE}}**. Read `AGENTS.md` completely
first, then `approach.md`, `LESSONS.md` (if it exists), the machine profile
named in `AGENTS.md`, and the task's plan, `tasks/{{ID}}/plan.md`. The task:

```
{{TASK_BLOCK}}
```

The locked checks are in `tasks/{{ID}}/checks.json`. The task is done when
`harness check` ends with `RESULT: PASS` **and** the screenshots it lists
really show what the task asks for (open them and look). A separate
reviewer will judge the screenshots against `DESIGN.md` and the task.

{{HISTORY}}

As you work:

- Change only files in `src/`, plus `tasks/{{ID}}/attempt-log.md`,
  `tasks/{{ID}}/changes.md`, `LESSONS.md` and `questions.md`.
- **Everything about the checks is in `AGENTS.md`**: what each measure
  computes and on what scale. Don't read the harness's source code, and
  don't write scripts to re-measure the screenshots:
  `harness check --view <name>` (or `--view a,b` for several) prints every
  measured value of the views it runs, and the annotated screenshots show
  them where they are measured, on a grid in tenths of the view. To look
  closely at a small region, open its `<view>-R<n>-zoom.png`; to look
  closely at anything else, cropping and enlarging the screenshot into
  `scratch/` is fine.
- **Build, then measure; don't predict.** A `harness check --view <name>`
  run takes seconds. Working out by hand or by script what a change will
  do to the measured values (lighting, specular, tone mapping, a probe's
  statistics) takes many minutes and is usually wrong. As soon as you
  know what to build (the task and plan say), write a first version, run
  the views it affects, and tune from the measured values: change one
  thing, run the view, look. The same goes for screen positions (don't
  work out where your geometry will land in a check's region: build it
  and look at the annotated screenshot) and for regressions (don't read
  earlier tasks' `checks.json` to guess which of their measures a change
  will break: `harness check --all` runs them all in several minutes).
- **Keep an attempt log** in `tasks/{{ID}}/attempt-log.md`: append a few
  lines whenever you learn something and at least every 30 minutes: what
  you tried, what worked, what didn't and why, which scratch scripts are
  useful. If this attempt fails, the next one reads it.
- When `harness check` passes, the runner saves that state automatically.
  Once it passes and the screenshots look right, run `harness check --all`
  once (all regression views; a plain check may run only a sample), in the
  foreground with `timeout: 1800000` so that the call waits for it, then
  **write `tasks/{{ID}}/changes.md`** (a short summary for the reviewer: what
  changed, how the new behaviour comes about, and what the screenshots
  should show, under 35 lines, no code) and stop. Don't keep polishing.
- **Where `DESIGN.md` says how something works, build it that way**, even if
  a shortcut would pass the checks and look the same: if it says ants find
  their way by following scent, no ant may use the nest's position, not as a
  fallback or a gentle pull either. If the real mechanism doesn't work yet,
  the mechanism is what to fix. If the code this task builds on takes such a
  shortcut, say so in `changes.md`.
- **If a locked check is wrong**, meaning no correct implementation of the
  task as described could pass it (it contradicts itself or the task, or
  measures the wrong place), **don't bend the feature to pass it**, and
  don't search for scene parameters by calculation to satisfy it: needing
  that is a sign the check is wrong. Implement the task as described, then
  write **`tasks/{{ID}}/check-dispute.md`**: which view and measure, why no
  correct result can pass (measured values, what the screenshots show),
  and what the check should say instead. Then stop. A separate session
  judges the dispute and corrects the check if you are right (once per
  task); if not, you get its reasons and the attempt counts. **Dispute
  as soon as you see it**: once a screenshot or zoomed crop shows that a
  region doesn't cover the feature (it sits on another part, or the wrong
  one of several), or a check demands something the task's words don't
  (a different label, an extra part), stop tuning. Making the feature
  brighter, bigger or stronger than the task means, or changing what it
  says, to get past such a check is bending it.
- **The same goes for an earlier task's regression measure** that this
  task's feature, built as described, makes fail because it changes what
  the measure looks at (it measured a placeholder this task replaces, or
  this task's feature now fills its region). It was set for the scene
  before this task. **Don't tune things outside this task to satisfy it**
  (global lighting, fog, exposure, another object's colour or size), and
  don't distort this task's feature to get past it (making something glow
  that should be lit, dimming or resizing part of it). Dispute it in
  `check-dispute.md`, naming the view and the measure's label; the judge
  can retire it, also when this task's own checks were already corrected
  once. A regression that fails because something earlier really
  broke is yours to fix.
- Record anything a future session should know in `LESSONS.md` (platform
  facts only; see "LESSONS.md" in `AGENTS.md`).

**Pace.** This task is estimated at {{ESTIMATE}} in all (planning,
implementing and review); aim to have it passing well within that, and
have a first piece built and measured within about 15 minutes: one part
of the feature is enough, and the rest follows part by part. Write code
straight into the files, not drafted in full in your reasoning first. The
session is stopped at {{LIMIT}} (run `harness time`); the time beyond your
estimate is a safety margin for a task that turns out harder than planned,
not a budget to fill. This is a pace to keep, not a deadline: getting the
checks to pass properly still comes first, so don't cut corners, give up
on part of the task or dispute a check to save time. At the limit, work
since the last passing check may be lost.
