# Session: split task {{ID}}

Task **{{ID}}: {{TITLE}}** has failed: {{REASON}}. It is too big or too
risky to do in one go. Your job is to split it into **2 to 5 smaller
pieces**. Read `AGENTS.md` first, then `DESIGN.md`, `approach.md`,
`LESSONS.md`, `worklist.md`, and in `tasks/{{ID}}/` the rethink
(`rethink.md`), the plan, the attempt log and any verdicts. They tell you
what was tried and what went wrong.
{{GUIDANCE}}

**Don't diagnose the failure again.** A separate session has already looked
into it: `rethink.md`, if it is there, says why the attempts failed and
what to do instead (if a later attempt followed it and failed too, the
attempt log says how that went). You are cutting the task into smaller steps, not fixing the
attempt: a few minutes on where the attempts got stuck and which parts
worked is enough. **If `rethink.md` says an approach can't work, no piece
may build on it**: the pieces' descriptions name the approach that replaces
it, since their implementers don't read `tasks/{{ID}}/`. Skim the saved
patches of failed attempts (`attempt-*.patch`) only to see which parts
worked; don't study them line by line, run the code or debug it.

Edit **`worklist.md`**: remove `{{ID}}` and put its pieces at the top, in
order, with IDs **{{ID}}a**, **{{ID}}b**, ... (up to {{ID}}e). Each piece is
one step that can be checked on its own and is worth keeping on its own
(about 1 to 2 hours of implementation); together they do what `{{ID}}` was
meant to do. Use what the attempts learnt: if part of an attempt worked, a
piece can say so roughly, such as "apply the camera part of
attempt-1.patch"; the implementer works out the details. Other tasks that
depended on `{{ID}}` must now depend on its last piece.

Also write `tasks/{{ID}}/split.md`: where the attempts got stuck, in a
few lines, and how the pieces get past it (under 30 lines in all). You may update `LESSONS.md` and `questions.md`.
Change nothing else, and don't write code. {{RETRY}}

Put the pieces in `worklist.md` within about 10 minutes, then refine them
and write `split.md`. Aim to finish within 15 to 30 minutes. The session
is stopped at {{LIMIT}}; that is a safety margin for an unusually hard
case, not a budget to fill. When done, stop.
