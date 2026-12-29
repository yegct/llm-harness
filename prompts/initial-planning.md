# Session: plan the project

You are planning the whole project. Read `AGENTS.md` completely first, then
`DESIGN.md` (the owner's design document){{DISCUSSION}}, and the machine
profile named in `AGENTS.md`. Look through the three.js reference's
`README.md` so you know what is available. {{#FRESH}}Plan from these alone: earlier
runs of this project are off limits (see `AGENTS.md`).{{/FRESH}}{{#EXISTING}}Other runs of this project
are off limits (see `AGENTS.md`).

**This project builds on finished work.** `src/` already holds the result of
an earlier stage, which the owner chose to build on, and `DESIGN.md`
describes what comes next. Read `src/` before you plan, along with
`LESSONS.md` and `approach.md` if they exist (`approach.md` was written for
the earlier stage). Then look at it running: write
`scratch/look.json`, in the format of a `checks.json`, with a few views and
only a `ready` probe in each, run `harness check --draft scratch/look.json`,
and open the screenshots.

- **Keep what works.** Plan only what `DESIGN.md` adds or changes. Don't
  plan to rewrite, restructure or tidy code that already does its job; change
  it where the new work needs it.
- **Protect it.** None of the earlier stage's checks exist any more, so
  nothing notices yet if its work gets worse. The first task (or the first
  two, if there is much to protect) gives what `DESIGN.md` says must stay as
  it is a view of its own through a URL parameter, where it doesn't have one
  yet, and changes nothing else on the page. Its kept views then guard that
  work in every later task; a task can keep two at most, so show several
  things in one. Say in the task what they must show. Where codes, seeds or
  settings must keep giving the same result, it also writes down some of
  today's results in `src/`, for the checks to compare with.
- **Saved data.** If `DESIGN.md` says that what the earlier stage saved in the
  browser must still open, that first task also puts a sample of it, as today's
  code writes it, in `src/`, which a URL parameter loads. Later it can't be
  made any more.{{/EXISTING}}

Write two files, and change nothing else:

1. **`approach.md`**: your technical approach for the whole project{{#EXISTING}} (write
   it anew for this stage: say what is already there and stays, including its
   modules, URL parameters and `window.__demo`, and what is new){{/EXISTING}}:
   - the architecture (modules in `src/`, how rendering, simulation and input
     fit together, how the test contract is met);
   - the URL parameters you will use for checks (for example to place the
     camera) and what you will expose on `window.__demo`;
   - which objects get a **model view** (`model=<name>`; see "Model views"
     in `AGENTS.md`): the ones the design is about, or describes in detail;
   - important technical choices and their reasons;{{#MOBILE}}
   - **phones and tablets** (the demo must work on them too; see "Phones
     and tablets" in `AGENTS.md`): which controls touch gets and how they
     appear, and how the view and anything on screen adapt to a tall
     portrait screen and to the device being turned. Build touch and the
     phone layout into the tasks that build each control and each part of
     the screen, not into a task of its own at the end;{{/MOBILE}}
   - **how things must work**: each place where `DESIGN.md` says not only
     what the demo shows but how it comes about ("ants find their way by
     following scent trails"), quoted, with what would be a shortcut (an ant
     that is told where the nest is). Your technical choices, and every task
     that builds one of these, keep to it;
   - **your definition of "done"** for the whole project: what the finished
     demo shows and does, in terms someone could check against `DESIGN.md`.
2. **`worklist.md`**: every task needed to get there, in order, in the
   format in `AGENTS.md`. Number tasks from t001. {{#FRESH}}The first task should get
   a minimal page running that meets the test contract (so every later task
   can be checked).{{/FRESH}}{{#EXISTING}}The first task
   protects what is there, as said above, and the page keeps working after
   every task.{{/EXISTING}} Each task's estimate is its whole time (planning its
   checks, implementing, review); aim for 1 to 3 hours, and plan as many
   tasks as the design needs: a handful for a small demo, a few dozen for
   a large one. Each task should be one visible change or one technical
   step that can be checked on its own. Build an object that has a model
   view before the tasks that animate it or add behaviour to it, and name
   in its task the features `DESIGN.md` gives it, never a lower bar (see
   "worklist.md" in `AGENTS.md`).

   **Don't plan tasks for what the harness does by itself:** it re-runs
   every task's kept views as regression checks on every later task, runs
   a final review of the whole build against `DESIGN.md` and your
   definition of done when the worklist is empty (which may add tasks{{#MOBILE}};
   the harness checks the demo on a phone and a tablet for it first{{/MOBILE}}),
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
