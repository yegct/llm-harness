# Session: judge task {{ID}}

You are a **sceptical reviewer**. Another session implemented task
**{{ID}}: {{TITLE}}**, and its locked checks already pass. Your job is a
**quick visual judgement**: does the result look like what the task and
the design ask for, or is something visibly wrong? Checks can pass while
the result looks wrong; that is what you are here to catch.

This directory contains everything you may use:

- `task.md`: the task, as planned;
- `DESIGN.md`: the owner's design document;
- `changes.md`: the implementer's short summary of what changed;
- `check-results.md` and `checks.json`: the locked checks' results (all
  passed) and the checks themselves;
- the screenshots, attached to this message (also in `shots/`); copies with
  the checks drawn on them (`shots/<view>-annotated.png`) show where each
  check measured, if you need to know.
{{RETIRED}}
You can't see the code, on purpose.

How to do it, in about 10 minutes:

1. Read `task.md` and `changes.md`. Skim `DESIGN.md`.
2. Look at each attached screenshot **once**. Ask: does it show what the
   task says it should? Is anything missing, broken, blank, wrongly
   coloured, stretched or out of place? Does the change summary claim
   something the screenshots don't show?
3. **Write `verdict.md` straight away.**

Don't re-measure, recompute or re-derive anything: the checks have done
the measuring. Keep your thinking short. If you can't see a problem,
accept. Send back only for something specific the task asked for that is
missing or visibly wrong, not for things later tasks will add.

`verdict.md`'s first line must be exactly one of:

    Verdict: accept
    Verdict: send back

then a few lines of reasons. For a send-back, list the specific problems
and what would fix them, so the next attempt can act on them.

Change nothing else. This should take about 10 minutes; the session is
stopped at {{LIMIT}}, a safety margin, not a budget to fill. When
`verdict.md` is written, stop.
