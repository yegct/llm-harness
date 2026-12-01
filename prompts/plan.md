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

1. **First, `tasks/{{ID}}/plan.md`**: how you will implement this task:
   which files change, the approach, the risks, and what the result should
   look like. Keep it short and concrete (under 40 lines), and write it
   early: a first version within the first 10 minutes. You can refine it
   later.
2. **Then `tasks/{{ID}}/checks.json`**: the checks that prove the task is
   done, in the format in `AGENTS.md`. They are **locked** when this
   session ends: the implementation must pass them, and they can't be
   changed later. So:
   - check what is visible on the screen, not only JavaScript values;
   - run `harness check --draft tasks/{{ID}}/checks.json` to try them on
     the current build and see the actual values; set thresholds from what
     this task should produce, with margin;
   - mark at most two views `"keep": true` to protect this task's work in
     later tasks.

**Use only `harness check --draft` to try checks.** Don't write your own
test scripts, checkers or prototype builds, and don't read the harness's
source code. Plan **this task only**: don't try to predict or simulate
what later tasks will do to your checks (a later task that changes what a
kept view measures retires that view itself; see below).

Aim to finish within about 20 minutes. Run `harness time` to see how much
of the session is left; at the limit the session is stopped, and if it
has no valid checks by then, the task can't go ahead.

If this task deliberately changes something an earlier task's kept view
measures (it replaces a placeholder, or puts something new where that view
looks), that view would fail as a regression check. In that case, and only
then, also write `tasks/{{ID}}/retire.json` (see `AGENTS.md`) to retire it,
with the reason. The draft check output lists the regression views in
force.

Don't write any code in `src/` in this session. {{RETRY}}

You have {{LIMIT}} for this session. When both files are written and the
draft checks are valid, stop.
