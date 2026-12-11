# Session: {{HEADING}}

{{INTRO}}

{{READ}}

{{OUTCOME_DETAILS}}

Progress so far:

{{PROGRESS}}

{{NOTES}}

If a change is needed, update **`worklist.md`** (format in `AGENTS.md`):

- Add follow-up tasks for anything this task revealed (at most
  {{MAX_ADD}} new tasks in this session; the next free ID is
  **{{NEXT_ID}}**), drop tasks that are no longer needed, reorder, refine
  descriptions and estimates. Estimates are a task's whole time; use the
  actual times above to size them: aim for 1 to 3 hours.
- Don't add tasks just to polish; add them when the design needs them.
- **Drop any pending task whose work is already in the build** (this
  task, or a split, may have delivered it early). Don't turn it into a
  "verify" or "check" task: every task changes `src/` (see "worklist.md"
  in `AGENTS.md`).
- Task descriptions say what the task delivers and what "done" looks
  like, never how to plan, check or build it.
- **Prune `LESSONS.md`**: remove any lesson that is a strategy for writing
  or passing checks rather than a platform fact (scratch scripts,
  projection or screen-position calculations, searches of camera or light
  settings, bending a feature to fit a locked check), and any that is no
  longer true. See "LESSONS.md" in `AGENTS.md`.
- **If a task was skipped because its plan sessions found no valid
  checks**, the way it was being checked didn't work. If you add it again,
  make it smaller or different (for example, split what is visible from
  what is only set up), and don't prescribe a checking method: the plan
  session's instructions cover that.
- If the worklist is right as it is, leave it unchanged.

{{WRAP_UP}}

{{LESSONS_STATUS}}

Also: update `approach.md` if the approach has changed; prune and update
`LESSONS.md`; in `questions.md`, mark questions answered by the notes above
with `Status: answered`. Write a few lines in `{{RECORD}}` about
what you changed and why. Change nothing else, and
don't write code. {{RETRY}}

A quick check takes about 10 minutes; with notes or changes to make, aim to
finish within {{TARGET}}. The session is stopped at {{LIMIT}}; the time
beyond the target is a safety margin, not a budget to fill. When done,
stop.
