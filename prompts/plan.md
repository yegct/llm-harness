# Session: plan task {{ID}}

You are planning task **{{ID}}: {{TITLE}}**. Read `AGENTS.md` completely
first, then `DESIGN.md`, `approach.md`, `LESSONS.md` (if it exists) and the
machine profile named in `AGENTS.md`. The task, from `worklist.md`:

```
{{TASK_BLOCK}}
```

{{CONTEXT}}

Write two files, and change nothing else (except `LESSONS.md` and
`questions.md`):

1. **`tasks/{{ID}}/plan.md`**: how you will implement this task: which files
   change, the approach, the risks, and what the result should look like.
   Keep it short and concrete (under 60 lines).
2. **`tasks/{{ID}}/checks.json`**: the checks that prove the task is done,
   in the format in `AGENTS.md`. They are **locked** when this session ends:
   the implementation must pass them, and they can't be changed later. So:
   - check what is visible on the screen, not only JavaScript values;
   - run `harness check --draft tasks/{{ID}}/checks.json` to try them on
     the current build and see the actual values; set thresholds from what
     this task should produce, with margin;
   - mark at most two views `"keep": true` to protect this task's work in
     later tasks.

Don't write any code in `src/` in this session. {{RETRY}}

You have {{LIMIT}} for this session. When both files are written and the
draft checks are valid, stop.
