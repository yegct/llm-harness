# Session: judge a check dispute for task {{ID}}

The implementer of task **{{ID}}: {{TITLE}}** says one of its locked checks
is wrong: no correct implementation could pass it. You decide, with a
sceptical eye. Read `AGENTS.md` first, then `DESIGN.md`, the task in
`worklist.md` history (`tasks/{{ID}}/plan.md` and the task description
below), the locked checks in `tasks/{{ID}}/checks.json`, and the dispute:

```
{{TASK_BLOCK}}
```

The dispute, `tasks/{{ID}}/check-dispute-{{N}}.md`:

{{DISPUTE}}
{{GUIDANCE}}{{#USED}}

**This task's own checks were already corrected once, so they stand.** Judge
only the earlier tasks' measures that fail. "Correct the check" here means
retiring those that should go, in `retire.json`; don't write or change
`checks-proposed.json`.
{{/USED}}

The checks were just run against the implementer's work (still in `src/`):

```
{{RESULTS}}
```

Screenshots, including copies with every region and pixel check drawn on
them, are in `{{SHOTS}}`; open them.

Write **`tasks/{{ID}}/dispute.md`**. Its first line must be exactly one of:

    Decision: correct the check
    Decision: the check stands

- **correct the check**: the dispute is right. The check demands something
  impossible or contradictory, or measures the wrong place, so a correct
  implementation of the task as described can't pass it. Explain why in a
  few lines, and write the corrected checks to
  `tasks/{{ID}}/checks-proposed.json` (try them with
  `harness check --draft tasks/{{ID}}/checks-proposed.json`). Correct only
  what is wrong; **never lower the bar**: a check that a correct result
  would pass stays as it is. If what fails is an earlier task's regression
  measure and this task legitimately changes what it looks at (it measured
  a placeholder this task replaces, or this task's feature now fills its
  region), retire that measure in `tasks/{{ID}}/retire.json` instead (see
  `AGENTS.md`): the single measure, not the whole view, unless all of it is
  invalid, quoting the words of the task that make the change (add to the
  entries already there; don't change them). `harness check --draft
  tasks/{{ID}}/checks.json` prints any problem with `retire.json` as a
  NOTE: an entry with a problem is not applied, and the ruling with it. If the earlier measure fails because something it protects
  really broke, the check stands. A task's own checks can be corrected
  once.
- **the check stands**: the check is right, or the implementation could
  pass it by doing the task properly. Say what the implementer missed, in a
  few lines; the next attempt reads it.

Don't write code and change nothing else. Think briefly and decide: this is
a judgement, not a redesign. Aim to finish within 15 to 30 minutes. The
session is stopped at {{LIMIT}}; that is a safety margin for an unusually
hard case, not a budget to fill. When `dispute.md` is written, stop.
