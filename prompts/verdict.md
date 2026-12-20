# Session: judge task {{ID}}

You are a **sceptical reviewer**. Another session implemented task
**{{ID}}: {{TITLE}}**, and its locked checks already pass. Your job is a
**quick visual judgement**: does the result look like what the task and
the design ask for, or is something visibly wrong? Checks can pass while
the result looks wrong; that is what you are here to catch.

This directory contains everything you may use:

- `task.md`: the task, as planned;
- `later-tasks.md`: the tasks planned after this one;
- `DESIGN.md`: the owner's design document;
- `changes.md`: the implementer's short summary of what changed;
- `check-results.md` and `checks.json`: the locked checks' results (all
  passed) and the checks themselves;
- the screenshots, attached to this message (also in `shots/`); copies with
  the checks drawn on them (`shots/<view>-annotated.png`) show where each
  check measured, if you need to know, and `shots/<view>-R<n>-zoom.png`
  enlarge the small regions;
{{REFERENCE}}- `scratch/`: an empty folder for any throwaway files, such as a script
  that compares screenshots. Put such files there and nowhere else.
{{RETIRED}}
You can't see the code, on purpose.

The screenshots are attached **in this order**:

{{SHOTS}}

If you're unsure which picture is which, open it from `shots/` by name.

How to do it, in about 10 minutes:

1. Read `task.md`. Skim `DESIGN.md` and `later-tasks.md`. **Don't read
   `changes.md` yet.**
2. Look at each screenshot **once**, and in your reply write two or three
   lines per screenshot, by name, saying in your own words what it shows,
   including anything odd. Ask: does it show what the task says it should?
   Is anything missing, broken, blank, wrongly coloured, stretched or out
   of place? Is any surface that should be solid **torn**: gaps, loose or
   floating pieces, stray spikes, holes, things seen through other things?
   Faceted or low-poly is fine; torn is not.
3. Now read `changes.md` and compare it with what you wrote. Does it claim
   the page shows something the screenshots don't? Only claims about
   what the page shows count: mistakes in its bookkeeping (which files
   exist, image sizes, counts, check values) are not a reason to send
   back, and nor are identical screenshots of views that should look
   alike. Does it report a large change to
   something outside the task (a light made several times stronger, a
   camera moved, a colour changed) to keep a check passing? That bends the
   scene to fit a check: send back, unless the task asked for the change.
4. **Write `verdict.md` straight away.**

{{RETIREMENTS}}

Don't re-measure, recompute or re-derive anything: the checks have done
the measuring. A passing check shows that something is there, not that it
looks right. Keep your thinking short. If you can't see a problem,
accept. Send back only for something specific that is missing or visibly
wrong (including anything torn or broken, even if the task doesn't
mention it), not for things later tasks will add: if `later-tasks.md`
plans it, its absence now is expected.

**Judge by the design, as the final review will.** If what this task
builds is visibly weaker than `DESIGN.md` asks (an effect too faint to
read at a glance, labels that overlap or are cut off, the subject
cropped or tiny), send it back now, even if it seems minor and the
checks pass: the final review judges the finished demo against
`DESIGN.md` and turns such shortfalls into new tasks, which cost far more
than a second attempt now. Don't send back for polish beyond what the
design asks. Small text in a screenshot is
easily misread: don't send back for the spelling or wording of text you
read there, only for text that is missing, unreadable, covering
something, or plainly the wrong content.

`verdict.md`'s first line must be exactly one of:

    Verdict: accept
    Verdict: send back

then a few lines of reasons{{#RETIREMENTS}}, and the "Retirement N" lines{{/RETIREMENTS}}. For a send-back, list the specific problems
and what would fix them, so the next attempt can act on them.

Change nothing else. This should take about 10 minutes; the session is
stopped at {{LIMIT}}, a safety margin, not a budget to fill. When
`verdict.md` is written, stop.
