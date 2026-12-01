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
- **Keep an attempt log** in `tasks/{{ID}}/attempt-log.md`: append a few
  lines whenever you learn something and at least every 30 minutes: what
  you tried, what worked, what didn't and why, which scratch scripts are
  useful. If this attempt fails, the next one reads it.
- When `harness check` passes, the runner saves that state automatically.
  Once it passes and the screenshots look right, run `harness check --all`
  once (all regression views; a plain check may run only a sample), then
  **write `tasks/{{ID}}/changes.md`** (a short summary for the reviewer: what
  changed and what the screenshots should show, under 30 lines, no code)
  and stop. Don't keep polishing.
- Record anything a future session should know in `LESSONS.md`.

Time limit: {{LIMIT}} (run `harness time`). At the limit the session is
stopped; work since the last passing check may be lost.
