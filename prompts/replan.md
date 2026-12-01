# Session: replan after task {{ID}}

Task **{{ID}}: {{TITLE}}** has just been {{OUTCOME}}. You are now the
planner: keep the plan of pending tasks right. Read `AGENTS.md` first, then
`DESIGN.md`, `approach.md`, `LESSONS.md`, `worklist.md`, and the task's
files in `tasks/{{ID}}/` (plan, attempt log, verdicts). You may read the
code in `src/`.

{{OUTCOME_DETAILS}}

Progress so far:

{{PROGRESS}}

{{NOTES}}

Update **`worklist.md`** (format in `AGENTS.md`):

- Add follow-up tasks for anything this task revealed (at most
  {{MAX_ADD}} new tasks in this session; the next free ID is
  **{{NEXT_ID}}**), drop tasks that are no longer needed, reorder, refine
  descriptions and estimates. Use the actual times above to size tasks:
  aim for 2 to 3 hours.
- Don't add tasks just to polish; add them when the design needs them.
- If the worklist is right as it is, leave it unchanged.

{{WRAP_UP}}

{{LESSONS_STATUS}}

Also: update `approach.md` if the approach has changed; prune and update
`LESSONS.md`; in `questions.md`, mark questions answered by the notes above
with `Status: answered`. Write a few lines in `tasks/{{ID}}/replan.md` about
what you changed and why. Change nothing else, and
don't write code. {{RETRY}}

You have {{LIMIT}}. When done, stop.
