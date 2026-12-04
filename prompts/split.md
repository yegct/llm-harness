# Session: split task {{ID}}

Task **{{ID}}: {{TITLE}}** has failed: {{REASON}}. It is probably too big
or too risky to do in one go. Your job is to split it into **2 to 5 smaller
pieces**. Read `AGENTS.md` first, then `DESIGN.md`, `approach.md`,
`LESSONS.md`, `worklist.md`, and everything in `tasks/{{ID}}/`: the plan,
the attempt log, the saved patches of failed attempts (`attempt-*.patch`)
and any verdicts. They tell you what was tried and what went wrong.

Edit **`worklist.md`**: remove `{{ID}}` and put its pieces at the top, in
order, with IDs **{{ID}}a**, **{{ID}}b**, ... (up to {{ID}}e). Each piece is
one step that can be checked on its own and is worth keeping on its own
(about 1 to 2 hours); together they do what `{{ID}}` was meant to do. Use
what the attempts learnt: if part of an attempt worked, a piece can say
"apply the working part of attempt-1.patch". Other tasks that depended on
`{{ID}}` must now depend on its last piece.

Also write `tasks/{{ID}}/split.md`: why it failed and how the pieces avoid
that (under 30 lines). You may update `LESSONS.md` and `questions.md`.
Change nothing else, and don't write code. {{RETRY}}

Put the pieces in `worklist.md` within about {{DRAFT}}, then refine them
and write `split.md`. Aim to finish within {{TARGET}}. The session is
stopped at {{LIMIT}}; the time beyond the target is a safety margin, not a
budget to fill. When done, stop.
