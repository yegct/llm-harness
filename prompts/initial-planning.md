# Session: plan the project

You are planning the whole project. Read `AGENTS.md` completely first, then
`DESIGN.md` (the owner's design document){{DISCUSSION}}, and the machine
profile named in `AGENTS.md`. Look through the three.js reference's
`README.md` so you know what is available. Plan from these alone: earlier
runs of this project are off limits (see `AGENTS.md`).

Write two files, and change nothing else:

1. **`approach.md`**: your technical approach for the whole project:
   - the architecture (modules in `src/`, how rendering, simulation and input
     fit together, how the test contract is met);
   - the URL parameters you will use for checks (for example to place the
     camera) and what you will expose on `window.__demo`;
   - important technical choices and their reasons;
   - **your definition of "done"** for the whole project: what the finished
     demo shows and does, in terms someone could check against `DESIGN.md`.
2. **`worklist.md`**: every task needed to get there, in order, in the
   format in `AGENTS.md`. Number tasks from t001. The first task should get
   a minimal page running that meets the test contract (so every later task
   can be checked). Each task's estimate is its whole time (planning its
   checks, implementing, review); aim for 1 to 3 hours, and plan as many
   tasks as the design needs: a handful for a small demo, a few dozen for
   a large one. Each task should be one visible change or one technical
   step that can be checked on its own.

   **Don't plan tasks for what the harness does by itself:** it re-runs
   every task's kept views as regression checks on every later task, runs
   a final review of the whole build against `DESIGN.md` and your
   definition of done when the worklist is empty (which may add tasks),
   then has the model choose and shoot showcase views, and makes the final
   single-file build. So no "final integration", "regression pass",
   "final check", "screenshots" or "build" tasks.

You may also start `LESSONS.md` and `questions.md` (see `AGENTS.md`) if you
have something to record. Don't write any code in this session.

**Work in drafts.** Write a complete first version of both files within
about {{DRAFT}}, even if parts are rough, then improve them. Keep your
thinking practical: decide, write, refine.

Check `worklist.md` against the format rules before you finish: the runner
rejects an invalid worklist. {{RETRY}}

Aim to finish within {{TARGET}}. The session is stopped at {{LIMIT}}; the
time beyond the target is a safety margin for unusually large designs, not
a budget to fill. When both files are written, stop.
