# Session: rethink task {{ID}}

Task **{{ID}}: {{TITLE}}** is a piece of a task that was already split, and
it has failed again: {{REASON}}. Read `AGENTS.md` first, then `DESIGN.md`,
`approach.md`, `LESSONS.md`, and everything in `tasks/{{ID}}/`: the plan,
the locked checks, the attempt log, the saved patches and any verdicts.

Decide what to do, and write **`tasks/{{ID}}/rethink.md`**. Its first line
must be exactly one of:

    Decision: change approach
    Decision: correct the check
    Decision: skip

- **change approach**: you see a different way to do it. Describe it
  concretely; it gets **one more attempt**, which will read your
  description.
- **correct the check**: the locked checks are wrong (they demand something
  impossible, contradictory, or measured in the wrong place), so no correct
  implementation could pass. Explain precisely why, with the measured
  values, and write the corrected checks to
  `tasks/{{ID}}/checks-proposed.json` (try them with
  `harness check --draft tasks/{{ID}}/checks-proposed.json`). If what
  fails is an **earlier task's** regression measure that this task
  legitimately invalidates, retire it instead, in `tasks/{{ID}}/retire.json`
  (see `AGENTS.md`; the single measure where you can, quoting the words of
  the task that make the change; add to the entries already there). This is
  allowed once per task, and **never to lower the bar**: a check that a
  correct result would pass stays. One more attempt follows.{{CHECK_ALLOWED}}
- **skip**: it can't be done in this project as things stand. Say what is
  missing as a result, and add a question in `questions.md` for the owner.
  The task is dropped and the project carries on.

Change nothing else, and don't write code. Aim to finish within {{TARGET}}.
The session is stopped at {{LIMIT}}; the time beyond the target is a safety
margin, not a budget to fill. When `rethink.md` is written, stop.
