# Machine profiles

One file per machine the harness runs on: `machines/<name>.md`. Every
session reads the profile for the machine it runs on, and the check engine
takes its Chromium flags from it.

The runner picks the profile whose `hostnames:` line lists this computer's
hostname, or the one named with `--machine <name>` (or the
`HARNESS_MACHINE` environment variable).

## Format

```markdown
---
hostnames: my-laptop
chromium_flags: --use-gl=angle --use-angle=gl-egl --ignore-gpu-blocklist
three_checked: r187
---
# Machine profile: ...

Free Markdown: hardware, driver quirks (verified ones separate from
precautions), defaults of the pinned three.js release that matter, and
performance notes.
```

- `chromium_flags`: the flags headless Chromium needs to render WebGL on the
  GPU. The harness adds its own flags for frame timing on top.
- `three_checked`: the three.js release the notes were checked against.
  When the harness moves to a newer release, re-check the three.js section
  and update this line.
- `check_parallel` (optional, 1 to 8, default 3): how many views a check
  runs at the same time, each in its own page. Views with frame timing
  always run alone. Use 1 on a GPU that struggles with several WebGL pages
  at once; `HARNESS_CHECK_PARALLEL` overrides it for one command.

The model never writes to these files. New facts reach them by hand, from
the run reports and the projects' `LESSONS.md`.
