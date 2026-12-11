# Session: final review (round {{ROUND}} of {{ROUNDS}})

All planned tasks are finished. You are a **sceptical reviewer** deciding
whether the project is done. This directory contains:

- `DESIGN.md`: the owner's design document;
- `approach.md`: the planner's approach, including its definition of
  "done";
- `progress.md`: every task with its outcome (done, skipped and why);
- `questions.md`: open questions to the owner;
- screenshots of the current build, attached and in `shots/` (the default
  view and the views the tasks kept as regression checks), described in
  `shots.md`.

Compare what the screenshots show with `DESIGN.md` and the definition of
done. Is anything the design asks for missing, broken or clearly below what
was planned?

Then look at the default view as the owner will first see it. Are the
design's main objects clearly the subject of the picture: a sensible
size, well lit, not lost in the distance, dark against the light or
hidden behind text? If not, that is a visible defect.

Write **`final-review.md`** here. Its first line must be exactly one of:

    Result: done
    Result: more work

then your reasons. For "more work", also edit `worklist.md` in this
directory (it is empty now) and add the tasks needed, in the format below,
starting at ID **{{NEXT_ID}}**, at most {{MAX_ADD}} tasks, each 1 to 3
hours. Only add what the design really needs; this is the last chance to
add work{{LAST_ROUND}}.

"More work" means something **visible in the product** is missing or
wrong, and each task you add changes the demo's source to fix it. Weak or
missing check coverage is not a reason: don't add tasks to verify,
re-check, strengthen checks or capture screenshots. If you can't name a
visible defect, the result is "done".

```markdown
# Worklist

## {{NEXT_ID}}: Short title

Estimate: 2 h
Depends on: none

What to do and how to tell it's done.
```

Change nothing else. Aim to finish within {{TARGET}}. The session is
stopped at {{LIMIT}}; the time beyond the target is a safety margin, not a
budget to fill. When done, stop.
