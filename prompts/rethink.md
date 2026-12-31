# Session: rethink task {{ID}}

Task **{{ID}}: {{TITLE}}**{{#PIECE}} (a piece of a task that was already
split){{/PIECE}} has failed: {{REASON}}.
Your job is to find out **why**, and decide what happens next. Read
`AGENTS.md` first, then `DESIGN.md`, `approach.md`, `LESSONS.md`, and
everything in `tasks/{{ID}}/`: the plan, the locked checks, the attempt log,
the saved patches and any verdicts. In `src/`, read the parts the attempts
worked on.
{{GUIDANCE}}

**First settle this: could the attempts' approach ever have worked?** An
implementer deep in an attempt keeps adjusting the approach it started
with; you are here to look at that approach from outside.

- Say in a few sentences how the attempts made the feature work, step by
  step, from their patches (their changes are no longer in `src/`).
- Follow that mechanism through on paper: what does it produce after a
  while, with everything in the scene taking part? Is that what the failing
  measures show?
- Signs that the approach is wrong, not its settings: the same constants
  tuned over and over, a fix for one measure breaking another, results that
  move but never settle, special cases added to rescue it. More tuning or
  smaller pieces won't help then: only a different mechanism does.
- Signs that it is right but too much for one go: some parts work and pass,
  and the rest wasn't reached or is a separate problem.

Then write **`tasks/{{ID}}/rethink.md`**. Its first line must be exactly one
of:

    Decision: change approach
    Decision: correct the check
{{#PIECE}}    Decision: skip
{{/PIECE}}{{#WHOLE}}    Decision: split
{{/WHOLE}}
- **change approach**: the approach is what fails, and you see a different
  one. Say why the old one can't work, then describe the new one concretely:
  how it works step by step, why it doesn't fail the same way, what to keep
  from the attempts and what to leave out. It gets **one more attempt**,
  which will read your description. It must work the way `DESIGN.md` says
  the thing works: a shortcut that only looks the same (see "Check how it
  works" in `AGENTS.md`) isn't an approach.
- **correct the check**: the locked checks are wrong (they demand something
  impossible, contradictory, or measured in the wrong place), so no correct
  implementation could pass. Explain precisely why, with the measured
  values, and write the corrected checks to
  `tasks/{{ID}}/checks-proposed.json` (try them with
  `harness check --draft tasks/{{ID}}/checks-proposed.json`). If what
  fails is an **earlier task's** regression measure that this task
  legitimately invalidates, retire it instead, in `tasks/{{ID}}/retire.json`
  (see `AGENTS.md`; the single measure where you can, quoting the words of
  the task that make the change; add to the entries already there). A
  task's own checks can be corrected once, and **never to lower the bar**:
  a check that a correct result would pass stays. One more attempt follows.{{CHECK_ALLOWED}}
{{#PIECE}}- **skip**: it can't be done in this project as things stand. Say what is
  missing as a result, and add a question in `questions.md` for the owner.
  The task is dropped and the project carries on.
{{/PIECE}}{{#WHOLE}}- **split**: the approach is sound but the task is too big. Say which parts
  worked, where the attempts got stuck and where to cut; a separate session
  then splits it into pieces. (If you choose one of the others and that
  attempt fails too, the task is split then.)
{{/WHOLE}}
Change nothing else, and don't write code. Aim to finish within {{TARGET}}.
The session is stopped at {{LIMIT}}; the time beyond the target is a safety
margin, not a budget to fill. When `rethink.md` is written, stop.
