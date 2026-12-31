# llm-harness

A prompt-to-finished-project harness for browser tech demos, which also
work on phones and tablets. You write a design document; a local model, through opencode, plans the project,
breaks it into tasks, writes its own checks, implements, judges and replans
until it decides the project is done. The harness only orchestrates, enforces
limits and runs checks the model can't change.

Every demo is a single HTML file built on three.js r187 (`WebGLRenderer`
only), with no other libraries and no network. The design is in
`DESIGN.md` of the "Andes Condor vibe coding" project; this file is the
operating manual.

Commands below are shown with the user that runs them: `you$` is your own
account, `vibe$` is the model's user, `nas$` is your account on the NAS.

---

## One-time setup

### 1. The `vibe` user

The model runs as its own user, so it can't touch your files or the
harness. Set it up like `condor` (which stays as it is for spec v2 runs):

```bash
you$ sudo adduser --disabled-password --gecos "LLM projects" vibe
you$ sudo usermod -aG video,render vibe        # GPU access for headless Chromium
you$ sudo chmod 750 /home/vibe
```

To work as `vibe` (for example to start a run): `sudo -iu vibe`. Check
that it can't read your home folder: `vibe$ ls ~you` should be refused.

Optionally, let your own account read `vibe`'s projects (run logs, task
files, archives), to look into a run without switching users. It is
read-only and covers `~vibe/projects` only: the rest of `vibe`'s home
holds its keys and stays closed, and `vibe` gets nothing of yours.

```bash
you$ sudo -u vibe mkdir -p /home/vibe/projects
you$ sudo find /home/vibe -mindepth 1 -maxdepth 1 ! -name projects \
       ! -type l -exec chmod o-rwx {} +
you$ sudo setfacl -m u:$USER:--x /home/vibe        # pass through, not list
you$ sudo setfacl -R -m u:$USER:rX,d:u:$USER:rX /home/vibe/projects
```

The `find` closes everything else in `vibe`'s home to other users (its
dotfiles are readable by anyone by default, which the home folder's 750
used to hide). The second `setfacl` covers what is there now and, through
the default entry, what runs create later. If projects with an `archive/`
already exist, run `sudo setfacl -d -m u::rwx,g::rwx,o::r-x
/home/vibe/projects/*/archive` too: a folder's first default entry copies
its mode, and a locked archive's would leave the runner unable to add to
it. The runner keeps `archive/` readable to
you while it stays closed to `vibe` (see the `archive/` rules below). A
file created with a 600 mode or moved in from elsewhere isn't covered;
running the second `setfacl` again fixes that. Check: `ls
/home/vibe/projects` works; `ls /home/vibe` and `touch
/home/vibe/projects/x` are refused.

### 2. Node

The harness needs Node 22 or later on the `PATH` of every user. Copy
`condor`'s Node (tested with Playwright in run 1) to a shared place; your
own Node (for example through nvm) is unaffected:

```bash
you$ sudo cp -a /home/condor/.local/node /opt/node && sudo chown -R root:root /opt/node
you$ echo 'export PATH=/opt/node/bin:$PATH' | sudo tee /etc/profile.d/node.sh
```

Check: `sudo -iu vibe node --version`.

### 3. Install the harness (read-only to `vibe`)

The harness lives in `/opt/llm-harness`, owned by you, readable by
everyone, writable only by you. That's what stops the model from editing
its own checks, prompts or runner. Use the shared Node for the install, so
it matches what `vibe` runs:

```bash
you$ sudo mkdir -p /opt/llm-harness && sudo chown "$USER": /opt/llm-harness
you$ git clone <your harness repository> /opt/llm-harness     # or unpack a tarball and git init
you$ cd /opt/llm-harness && export PATH=/opt/node/bin:$PATH
you$ npm ci
you$ PLAYWRIGHT_BROWSERS_PATH=/opt/llm-harness/browsers npx playwright install chromium webkit
you$ sudo PLAYWRIGHT_BROWSERS_PATH=/opt/llm-harness/browsers npx playwright install-deps webkit
you$ tools/install-refs.sh               # three.js r187 docs and examples, checked against three.lock
you$ chmod -R go-w /opt/llm-harness
you$ sudo ln -sf /opt/llm-harness/bin/harness /usr/local/bin/harness
you$ sudo git config --system --add safe.directory /opt/llm-harness
```

WebKit (Safari's engine) runs the phone and tablet checks; `install-deps`
adds the system libraries it needs (Playwright may warn that Linux Mint
isn't officially supported; it works). If you'd rather not let it choose,
start WebKit once and install what it says is missing: on the Framework
laptop that was only `sudo apt-get install libavif16`. The last line lets
other users read the harness's commit (git otherwise refuses a repository
owned by someone else). Check as `vibe`:
`sudo -iu vibe harness version` prints the commit and `three.js r187`, and
`sudo -iu vibe touch /opt/llm-harness/x` is refused. Then run the check
engine's tests on the GPU (about three and a half minutes; "59 passed, 0
failed"):
`sudo -iu vibe /opt/llm-harness/test/check-engine.sh`.

**Updating the harness** later: as yourself, `git pull` (or `git am` a
patch), then `npm ci` and `tools/install-refs.sh` if `package.json` or
`three.lock` changed. Don't update in the middle of a run; between runs is
fine. Each run records the harness commit it used.

### 4. opencode for `vibe`

opencode is a single binary. Put one copy in a shared, root-owned folder,
so `vibe` can run it but not update it (it stays the version runs were
tested with), and start from `condor`'s configuration, which has the tested
v2 format, the llama-swap provider, image input and the 150,000 context
limit. The key is a separate file the configuration refers to:

```bash
you$ sudo mkdir -p /opt/opencode/bin
you$ sudo install -o root -g root -m 755 /home/condor/.opencode/bin/opencode /opt/opencode/bin/opencode
you$ echo 'export PATH=/opt/opencode/bin:$PATH' | sudo tee /etc/profile.d/opencode.sh
you$ sudo install -o vibe -g vibe -m 700 -d /home/vibe/.config/opencode
you$ sudo install -o vibe -g vibe -m 600 /home/condor/.config/opencode/opencode.json /home/vibe/.config/opencode/
you$ sudo install -o vibe -g vibe -m 600 /home/condor/.config/opencode/llama-swap.key /home/vibe/.config/opencode/
```

Then two changes to `vibe`'s `opencode.json`: `"autoupdate": false`, and,
at the **end** of the `permissions` list (later rules override earlier
ones), rules that let sessions read the three.js reference and the machine
profile, which the agent guide points them at, while every other directory
outside the project stays denied (including the harness's own source, so
the model doesn't build copies of the checker):

```json
{ "action": "external_directory", "resource": "/opt/llm-harness/refs/**", "effect": "allow" },
{ "action": "external_directory", "resource": "/opt/llm-harness/machines/**", "effect": "allow" }
```

Also at the end of the list, rules that keep sessions out of `archive/`,
where earlier runs' logs, scratch files and builds are kept (a run must
work from the design document, not from an earlier run's code):

```json
{ "action": "read", "resource": "archive", "effect": "deny" },
{ "action": "read", "resource": "archive/*", "effect": "deny" },
{ "action": "glob", "resource": "*archive*", "effect": "deny" },
{ "action": "shell", "resource": "*archive*", "effect": "deny" }
```

To add all four without opening an editor (as `vibe`; it prints nothing):

```bash
vibe$ cp ~/.config/opencode/opencode.json ~/.config/opencode/opencode.json.bak
vibe$ node -e 'const fs=require("fs"),f=process.env.HOME+"/.config/opencode/opencode.json";const c=JSON.parse(fs.readFileSync(f,"utf8"));c.permissions.push({action:"read",resource:"archive",effect:"deny"},{action:"read",resource:"archive/*",effect:"deny"},{action:"glob",resource:"*archive*",effect:"deny"},{action:"shell",resource:"*archive*",effect:"deny"});fs.writeFileSync(f,JSON.stringify(c,null,2)+"\n")'
```

(In `*archive*`, `*` matches anything, including `/`. The shell rule
matches only the command's text, so `ls arch*` still works; the runner also
locks `archive/` with mode 050 (no access for `vibe`), and records any session that reaches for
earlier runs in the run report.)

This governs opencode's file tools; the model's shell can still read
world-readable files, so it is a strong nudge rather than a wall.

Check: in a scratch folder, `opencode run --standalone -m <model>` asking
the model to read `/opt/llm-harness/refs/three/README.md` and the machine
profile (allowed), and `/opt/llm-harness/lib/build.mjs` and `/etc/hostname`
(refused), with its file-reading tool. For the archive rules, in a folder
with an `archive/` subfolder: reading a file in it, globbing `archive/**`,
`ls archive` and `head archive/...` in the shell are all refused (tested
2026-12-01 with opencode v2.4.3).

#### Two model entries: implementing and thinking

Every run names two models: `--model` for implementation and
`--think-model` for every other session (planning, task plans, reviews,
replanning, splits, rethinks, final review, showcase). They may be the same,
but the recommended setup is a second opencode entry for the **same server
model with a lower per-step output limit** (`limit.output`). A step is
everything the model thinks and writes before its next action; at the limit
opencode cuts it off and the model has to act. With 32,000 tokens, a single
step of planning could run for about 26 minutes (at 20 tokens per second)
without doing anything; 12,000 bounds it at about 10. Implementation keeps
the full limit, because writing a whole source file happens within one
step. The run report shows both limits and counts the steps that hit them.

The entry is a copy of the model's own, with another name, the lower
limit and `modelID` pointing the server at the real model (as `vibe`,
backing up first; it prints nothing):

```bash
vibe$ cp ~/.config/opencode/opencode.json ~/.config/opencode/opencode.json.bak
vibe$ node -e 'const fs=require("fs"),f=process.env.HOME+"/.config/opencode/opencode.json";const c=JSON.parse(fs.readFileSync(f,"utf8"));const m=c.providers.aillm.models;const b=JSON.parse(JSON.stringify(m["qwen3.8-27b-coder"]));b.name="Qwen3.8 27B (coder, brief)";b.modelID="qwen3.8-27b-coder";b.limit.output=12000;m["qwen3.8-27b-coder-brief"]=b;fs.writeFileSync(f,JSON.stringify(c,null,2)+"\n")'
```

Check: `vibe$ cd ~/scratch && opencode run --standalone -m aillm/qwen3.8-27b-coder-brief "Reply with exactly one word: READY"`
answers READY. (If the server reports an unknown model, this opencode
version calls the field `id` instead of `modelID`; the harness reads
either.)

A different model entirely also works as the thinking model; it must
accept images, since it reviews screenshots (the preflight checks).

#### The server, for the preflight and live statistics

Optionally, the server's address and key in `vibe`'s `~/.bashrc`, so the
preflight can also measure the server's speed and context size directly,
and the runner can report what the server is doing during a run (see
"Live statistics" below):

```bash
export HARNESS_LLM_URL=http://llm-server:8080/v1
export HARNESS_LLM_KEY="$(cat ~/.config/opencode/llama-swap.key)"
```

Check: `vibe$ cd ~/scratch && harness preflight --model aillm/qwen3.8-27b-coder`
(and again with `--model aillm/qwen3.8-27b-coder-brief`) ends with
`PREFLIGHT PASSED` (on 2026-11-30: 370 prompt and 20.5
generated tokens per second, context 150,000 of 262,144).

### 5. NAS: one directory for all project repositories

`vibe`'s key may fetch, push and create repositories only under
`~/git/llm-projects/` on the NAS, and nothing else.

On the NAS, as yourself:

```bash
nas$ mkdir -p ~/git/llm-projects ~/bin
nas$ command -v git-receive-pack git-upload-pack       # note the folder
```

Copy `tools/nas-git-llm-projects` from the harness to `~/bin/` on the NAS
(`scp -O`, since Synology may have SFTP off) and `chmod 755` it. If the folder printed above isn't `/usr/bin` or
`/usr/local/bin`, add it to the script's `PATH=` line.

On the laptop, a key for `vibe`:

```bash
vibe$ mkdir -p -m 700 ~/.ssh
vibe$ ssh-keygen -q -t ed25519 -N "" -C "vibe@laptop-linux (llm-projects)" -f ~/.ssh/llm_projects
vibe$ cat >> ~/.ssh/config <<'EOF'
Host vibe-git
  Hostname 192.168.1.7
  User chris
  IdentityFile ~/.ssh/llm_projects
  IdentitiesOnly yes
EOF
vibe$ chmod 600 ~/.ssh/config && ssh-keyscan -H 192.168.1.7 >> ~/.ssh/known_hosts
vibe$ cat ~/.ssh/llm_projects.pub
```

Add that public key to `~/.ssh/authorized_keys` on the NAS as **one line**,
with the restriction in front (`echo ~/bin/nas-git-llm-projects` on the NAS
shows the full path):

```
command="/var/services/homes/chris/bin/nas-git-llm-projects",no-port-forwarding,no-X11-forwarding,no-agent-forwarding,no-pty ssh-ed25519 AAAA... vibe@laptop-linux (llm-projects)
```

Git identity for the runner's commits:

```bash
vibe$ git config --global user.name "llm-harness (vibe)"
vibe$ git config --global user.email "vibe@laptop.invalid"
vibe$ git config --global init.defaultBranch main
```

Check: `vibe$ ssh vibe-git` and `vibe$ git ls-remote vibe-git:git/andes-condor.git`
are refused; pushing to `vibe-git:git/llm-projects/test.git` creates it.

### 6. Machine profile

`machines/framework13-strix-point.md` is this laptop's: GPU flags, driver
quirks, three.js defaults. The runner picks it because its `hostnames:`
line lists `laptop-linux`; if `hostname` prints something else, change that
line (or pass `--machine framework13-strix-point`). For another machine,
write a new profile (see `machines/README.md`). The model reads the profile
but never writes it; promote new facts from run reports by hand.

---

## Per project

### Create the repository

A project is a git repository whose `main` branch holds just your design
document, `DESIGN.md`, at the root, and optionally `project.json`:

```json
{ "frameRate": 60, "startupSeconds": 15, "budgetHours": 80, "mobile": true }
```

All four are optional: the frame-rate target (default 60 fps, so a median
frame time of at most 16.7 ms at 1920x1200), the startup limit (default
15 s), a budget in hours of model time (default: none, so the limit is
twice the model's own initial estimate), and whether the demo must also
work on phones and tablets (default `true`; see "Phones and tablets"
below). The frame-rate target is for the laptop only, never for phones and
tablets.

```bash
vibe$ mkdir ~/projects/andes-condor && cd ~/projects/andes-condor
vibe$ git init && cp /tmp/DESIGN.md . && git add DESIGN.md && git commit -m "Design"
vibe$ git remote add origin vibe-git:git/llm-projects/andes-condor.git
vibe$ git push -u origin main
```

(Copy the design document somewhere `vibe` can read it, such as `/tmp`.)

**Optional: reference pictures.** Photos or drawings for the run to
compare against (the animal, building or object the demo shows) go in
`reference/`, committed with the design. Use `.png`, `.jpg`, `.jpeg` or
`.webp` files of about 1024 px. A few are enough: every look at one costs
the model context. In `DESIGN.md`, name each file, and say what it shows
and what the demo should match: "`reference/dog-side.jpg`: the dog from
the side; match its proportions, coat colours and ear shape". Say too
whether a picture is only to look at (the default) or material for the
page, such as a texture; the page loads nothing from the network, so
material is embedded in it.

```bash
vibe$ mkdir reference && cp /tmp/dog-side.jpg /tmp/dog-front.jpg reference/
vibe$ git add reference DESIGN.md && git commit -m "Reference pictures"
```

Every session's agent guide lists the pictures, and the planning and
implementing sessions open them when a task concerns what they show. Each
task's reviewer gets copies to open when its task is about them, and the
final review has them attached next to the screenshots. No session can
change them. The runner log names them at the start of a run, and warns
about other files in `reference/` and about pictures `DESIGN.md` never
mentions.

### Optional: design with the model

Have no design document yet? Start from an idea instead:

```bash
vibe$ mkdir ~/projects/andes-condor && cd ~/projects/andes-condor
vibe$ harness design --think-model aillm/qwen3.8-27b-coder
vibe$ git remote add origin vibe-git:git/llm-projects/andes-condor.git
vibe$ git push -u origin main
```

In an empty folder `harness design` initializes git (it also works in a clean
repository without `DESIGN.md`). opencode starts as for `harness discuss`
below. The model is told what the harness can build (one three.js page, no
network, the frame-rate and startup targets, and that it also works on
phones and tablets, with touch) but gets no agent guide: it
decides what the project is, and leaves how to build and check it to the
planning session. It asks what you'd like to make. Give it a rough idea: it
replies with a short draft, marks which parts are its own suggestions, and
works through the open points with you one question at a time. When you're happy,
ask it to write `DESIGN.md`, then quit opencode. Only `DESIGN.md` is kept and
committed. So is `project.json`, if you agreed on a frame rate, startup
limit or budget other than the defaults, or to leave out phones and
tablets. Read the design and change anything
you like before the run.

### Optional: discuss the design first

```bash
vibe$ harness discuss --think-model aillm/qwen3.8-27b-coder
```

Name the model with `--model` or `--think-model` (`--think-model` wins if
both are given, so you can pass the same options as to `harness run`).
Interactive opencode has no option for the model, so the harness shows you
which model to choose and a line to send, copies that line to the clipboard
(with `wl-copy`, `xclip` or `xsel`), and waits for Enter. opencode then
starts in the project without sending anything: switch to the model in its
model picker, then paste and send the line, which points the model to its
instructions. Without `--model` or `--think-model`, check the picker anyway: it may not
show the `model` in `vibe`'s opencode configuration. The model reads
`DESIGN.md` and asks you about anything unclear, one question at a time. As in
`harness design`, it is told what the harness can build but gets no agent
guide, which is written for the run's unattended sessions. It writes no
code. When you're done, ask it to write `discussion.md`, then quit
opencode: only `discussion.md` is kept and committed to `main`, and the
planning session reads it.

### Start a run

In tmux, as `vibe`, from the project folder:

```bash
vibe$ tmux new -s run
vibe$ harness run --model aillm/qwen3.8-27b-coder --think-model aillm/qwen3.8-27b-coder-brief
```

`--model` implements; `--think-model` does every other session (see "Two
model entries" above). Both are required; they may be the same. Each is an
opencode model reference, `provider/model`: `aillm` is the provider's name
in `vibe`'s `opencode.json` and `qwen3.8-27b-coder` the model's entry under
it. A bare model name is refused before the run starts. A resumed
run may be given other models: the change is recorded and the report lists
every pair used.

Options:

- `--pause-after-planning`: stop after the plan is written, so you can read
  `approach.md` and `worklist.md` before any code; resume with a `continue`
  note.
- `--budget-hours N`: model-time budget for this run (overrides
  `project.json`). The run pauses for feedback at whichever comes first: this
  budget, or twice the model's initial estimate. A restart without it keeps
  the budget given before.
- `--machine NAME`: a machine profile other than the one for this hostname.
- `--branch NAME`, `--new`: see "How git is used".
- `--reopen`: reopen the finished run on the current branch for small
  changes described in inbox notes (see "Small changes to a finished
  run").
- `--skip-preflight`: don't repeat the preflight (it costs a minute).
- `--bare`: almost no structure, to compare with an ordinary run (see "Runs
  without the structure").

Session time limits are 6 hours for implementation, 2 hours for the
initial planning, for each task's plan, for judging a check dispute and
for splitting a task, 3 hours for a `--bare` run's sessions, and 1 hour for
every other session. To change them,
set `HARNESS_LIMITS` before starting, in minutes, for example
`HARNESS_LIMITS="initial-planning=90,implement=300"` (phases:
initial-planning, plan, implement, verdict, replan, split, rethink,
dispute, final-review, showcase, reopen, bare). Each prompt asks the model to
aim for a quarter to a half of its limit and calls the rest a safety
margin; where the session writes a working file, it is also asked for a
first complete version within about a sixth of the limit. The verdict,
dispute and split prompts name a fixed, shorter target: about 10 minutes
for a verdict, 15 to 30 for a dispute or a split. Implementation is asked
to keep pace with the task's estimate instead, without cutting corners to
do so.

The run starts with the **preflight**: the GPU renders, opencode answers,
image input works, and (with `HARNESS_LLM_URL`) the server's speed and
context size; for both models when they differ. It stops with a clear
message if anything is wrong, before any session. (The speed test starts
with a unique line, so the server can't answer it from its prompt cache;
if it still processed too few prompt tokens, it says the prompt speed
wasn't measured rather than report a wrong number.)

---

## During a run

**The tmux pane** shows one line per step: the current task, the phase
(plan, implement, verdict, replan, ...), how each ended, and a reminder of
the elapsed time every 15 minutes. Detach with Ctrl-B D; reattach with
`tmux attach -t run`.

**Logs**, per task and phase, in the project's `logs/` folder (not
committed):

```bash
vibe$ tail -f logs/t004/implement-1.log      # what the model is doing, readable
```

The logs include the model's reasoning, between `(thinking)` and
`(end of thinking)` (to leave it out, start the run with
`HARNESS_RECORD_THINKING=0`; it only changes what is logged, not how the model
thinks). `logs/<task>/<phase>-prompt.md` is exactly what each session was told,
`<phase>.jsonl` the raw opencode events, and `logs/runner.log` the pane's
lines. When a run finishes, its `logs/`, `scratch/` and `dist/` (and any inbox
notes it never read) are compressed into `archive/<branch>.tar.xz` (the
slash a dash), e.g. `archive/qwen3.8-27b-coder-run-2.tar.xz`, so the next
run starts clean. A new run also archives anything an unfinished run left
behind before it starts. `archive/` is **locked** (mode 000) so the model
can't stumble on earlier runs' work; to look inside, as `vibe`:

```bash
vibe$ chmod 700 archive        # the runner locks it again when it next starts or archives
vibe$ mkdir -p /tmp/runs && tar -xf archive/qwen3.8-27b-coder-run-2.tar.xz -C /tmp/runs
vibe$ less /tmp/runs/qwen3.8-27b-coder-run-2/logs/t004/implement-1.log
```

Compressing uses xz at its highest setting (`-9e`), which comes with
every Debian and Mint install. If it fails, the run's files stay in an
ordinary folder, `archive/<branch>/`, and `runner.log` says why. Runs
archived before compressing was added are folders too.

**Status**: `run/status.md`, rewritten at every task boundary: tasks done,
skipped and pending (the next pending tasks and every skipped task, with
its reason), time used against the budget, growth, and the open questions.

**`harness watch`**, from the project folder in any terminal (as `vibe`;
the runner prints the command when it starts), follows the run without
touching it: 1 the status, 2 `logs/runner.log`, 3 the session log as it
is written (each stretch of the model's thinking on one line; `t` shows
it in full), 4 the live statistics below and totals for the whole
run, including the time spent on work that was thrown away (failed
attempts, tasks later split or skipped). Its top lines show the session
and step in progress, the last check result, how long the model has been
quiet, open questions you haven't answered and notes not yet picked up,
and warn when `run/live.json` stops changing mid-session. Screen 5, the
inbox, shows the model's open questions in full (with where your answer
is, if you've sent one: not taken yet, or waiting for a replanning), the
guidance you've sent for the task in progress (waiting, or given to the
model) and the other notes waiting in `inbox/`, and writes notes: `a`
answers a question, `n` writes a note and `g` guides the task in progress
(see "Guiding the task in progress" below), each in
`$EDITOR` (else `nano`; with neither it refuses), from a template whose
instructions below a scissors line are removed (a note left empty isn't
sent); `p`, `c`, `w` and `s` send `pause`, `continue`, `wrap up` and
`stop` after a `y`. Notes arrive in `inbox/` whole (written under a hidden name, then
renamed), in the format below. Keys: 1-5 or Tab, arrows, PgUp/PgDn, Home,
End (follows a log again), q. `NO_COLOR` turns colours off.

**Live statistics**: `run/live.json` (not committed), rewritten as each
session goes on: its steps, tool calls, output tokens, share of reasoning,
context in use and largest, compactions, steps that hit the output limit,
time to the first code edit and the last `harness check` result. With
`HARNESS_LLM_URL` set, the runner also asks the server every 30 seconds
(`HARNESS_LIVE_POLL_SECONDS`) for the request in progress (`/slots`), its
prompt and generation speeds and speculative-decoding (MTP) acceptance
(llama-server's `/metrics`, which needs `--metrics`), and, from llama-swap,
the server machine's GPU temperature, load, power and memory. It asks only
about a model llama-swap's `/running` lists as loaded: asking
`/upstream/<model>/...` loads a model that isn't. Each session's totals go
into its `phase` event in `run/state.tsv`, and the report adds them up
("Session statistics").

**The model's questions** are in `questions.md`, each with the default it is
going with meanwhile. The model never waits for you. Answer whenever you
like, with a note (below). When the runner skips a task, it adds a question
itself ("From the runner": which task, why, where to look), so a skip shows
up with the open questions; your answer reaches the replanning session,
which decides whether and how to add the work back.

**Notes to the model**: put one new file per note in the project's
`inbox/` folder. `inbox/README.md` has the details and ready-to-paste
commands.
In short:

```
about: t014
The sky is too dark near the horizon.
```

Notes are given to the replanning session after the current task, which
adds, changes or drops pending tasks. A note too late for that one (sent
while it runs, during a pause such as the one after planning, or before a
restart) gets a replanning of its own before the next task is planned, so
that task's checks are written with it in mind. The exception is a restart
in the middle of a task whose checks are already locked: the note waits
for the replanning after that task. Write `answer: Q003`
instead of `about:` to answer a question. A note starting
`guide t014` is for the task in progress (below). A note starting
`redo from t014` rolls the project back to just before t014 (see "How git
is used") and replans from there: the only way anything is undone.

**Guiding the task in progress**: ordinary notes never reach a task whose
checks are locked. If you can see that it is going about things the wrong
way, press `g` on the `harness watch` Inbox screen, or send a note whose
first line is `guide` and the task:

```
guide t014
Stop tuning the fog density: the fog is drawn before the water, so no
value can work. Draw it in a pass after the water instead.
```

If the model is implementing that task, the runner stops the session after
the step it is on and carries on at once in the same opencode session, with
your note. Otherwise the note waits for the task's next step: a rethink, a
split or the next attempt. (So after Ctrl-C you can write the note, then
`harness resume`.) It is kept in `tasks/<id>/guidance.md`, and every later
attempt, rethink, split, dispute and review of the task is given it. The
model is told to put your guidance before the plan and its own notes. The
locked checks still count, but if one can't be passed by following your
guidance, it is told to dispute that check. For a task that isn't in
progress, a `guide` note is treated like an ordinary note about it.

**Pauses**: the run pauses at a task boundary when the worklist has grown
past twice the initial plan (and at least 6 tasks beyond it, so small plans
have room), or the budget is used up (or after planning, if
you asked). The pane shows a banner and `run/status.md` says why. It checks
the inbox once a minute; resume with a note whose first line is:

- `continue`: carry on. On its own it extends the limit that caused the
  pause (growth by one more times the initial plan, or the budget by 20%);
  or say how much: `continue budget +40h`, `continue growth 3x`.
- `budget +40h` or `growth 3x` (or both on one line): raise the limit. If
  that limit caused the pause and is no longer reached, the run carries on
  by itself; any other pause goes on. This also works while the run is
  going: the runner counts it at the next task boundary, so you can add
  hours before they run out.
- `wrap up`: drop everything not needed for a coherent ending, finish that,
  then do the showcase, final build and report (no final review).
- `stop`: commit and stop. `wrap up` and `stop` also work while the run is
  going: they take effect at the next task boundary.

**Pausing now**: a note whose first line is `pause` (or `p` on the
`harness watch` Inbox screen) pauses in the middle of a task. The model
finishes the step it is on, meaning one request to the model and its tool
calls. The runner then stops opencode and leaves the session's work in the
working tree, uncommitted. If a step runs on for 15 minutes after the note,
the session is stopped anyway and that step is redone.

While paused, the runner checks the inbox every few seconds:
- `continue` resumes the same opencode session (`opencode run --session`),
  so the model keeps its context. Time spent paused doesn't count against
  the session's limit or the budget. Resuming makes the model server read
  the whole conversation again, which can take a few minutes on a local
  model.
- `stop` ends the run there. The interrupted work is set aside at the next
  start, as after Ctrl-C.

A pause lasts only while the runner keeps running. If the runner is killed
while paused, it behaves like Ctrl-C. A `pause` sent between sessions
pauses at the next task boundary.

**Ctrl-C** stops at once: the current session is killed and nothing more is
committed. Run `harness resume` to continue: it runs `harness run` again
with the options the run was last started with (the models, `--machine`;
the budget is kept anyway), and the runner sees the unfinished run branch,
saves any uncommitted leftovers to `scratch/interrupted/` and resumes at
the step that was interrupted. Options given to `harness resume` replace
the recorded ones, for example `harness resume --skip-preflight` or
`harness resume --model aillm/other-model`. Running the same `harness run`
command again does the same.

**If the runner stops by itself** with `STOPPED:`, the message says why.
A session that fails within a minute (wrong model name, server down,
credentials) is a setup problem: nothing is committed, so fix it and run
`harness resume` (with `--model` or `--think-model` if a model name was
wrong). The same goes for a harness problem in the checks.

### How a task goes

1. **Plan**: the model writes `tasks/<id>/plan.md` and its checks,
   `tasks/<id>/checks.json`, trying them with `harness check --draft`. The
   runner validates and **locks** the checks. Where `DESIGN.md` says how
   something works, not only what it looks like, the checks should include
   one that a shortcut would fail.
2. **Implement** (up to 6 hours): the model works until `harness check`
   passes. The moment it passes, that state is saved ("banked"), so later
   fiddling can't lose it. The runner then verifies on its own and reverts
   any change the session wasn't allowed to make.
3. **Verdict**: a fresh, sceptical session sees only the design, the task,
   the checks and their results, the screenshots and a short change summary
   (no code), and accepts or sends back. It describes each screenshot (named,
   in order) in its own words before it reads the change summary, so the
   summary can't tell it what to see. If the task builds a recognisable
   object (an animal, a vehicle, a building), it also writes down what the
   object reads as, whether it is broken (loose pieces, gaps, stray
   spikes) and, part by part, whether each is shaped like the real thing
   or still a bare ball, tube or box. The runner draws the conclusion,
   even if the reviewer accepted: a broken object goes back, and so does
   one that doesn't read as what the design describes or has two or more
   bare parts, unless a later task will shape them (the reviewer must
   quote its words). To make such faults visible, these tasks show the
   object alone, from four sides, in a **model view** (`model=<name>` in
   the URL) as well as in its place in the scene. It also sends the task
   back if the summary itself describes a shortcut where the design says how
   the thing works (creatures that should follow a trail but are told where
   to go).
4. **Replan**: after an accept (or a skip), a session with the wide view
   updates the worklist and applies your notes. If it runs out of time (or
   its changes are rejected), your notes are handed to the next replanning
   again, so none are lost. Notes that arrive after it has started, or
   during a pause, get a replanning of their own before the next task is
   planned; if that one runs out of time, they go to the replanning after
   the task, as above.

**Check disputes**: if the implementer finds a locked check that no correct
implementation could pass, it doesn't bend the feature to fit: it writes
`tasks/<id>/check-dispute.md` and stops. A separate session judges the
dispute against the check results and screenshots: it either corrects the
check (never to lower the bar) or says why the check stands, and the
attempt is then verified as usual. A task's own checks are corrected at most
once. After that, a dispute is still judged when an earlier task's measure
fails, but it can only retire such measures. The reviewer is told
about any correction. Disputes and their outcomes are in
`tasks/<id>/dispute-<n>.md`, `run/state.tsv` and the report.

**Regression checks**: each task may keep up to two of its check views,
which every later task's check re-runs. Their thresholds were set for the
scene as it was, so a later task that changes what one looks at (it
replaces a placeholder, or puts something new there) retires it, in
`tasks/<id>/retire.json`: a single measure where it can, so the rest of the
view keeps protecting what it protects. The planner's draft check lists
the earlier measures that look where its own checks look, from the same
viewpoint, so it can decide for each one before the checks are locked. If
the implementer meets one later, it disputes it rather than tuning
lighting or other objects to get past it. The reviewer sees every
retirement and keeps or rejects it; one that only quotes the wrong words of
the task is kept, with the reviewer's correction of the quote. To keep such clashes rare, checks say brightness and colour as
comparisons between two areas of the same screenshot (brighter than,
darker than, stands out from), which survive later changes to lighting,
fog and exposure, and keep absolute colour limits for wide sanity bounds.

**Annotated screenshots**: wherever checks run, each view's screenshot also
comes as `<view>-annotated.png`, with every region outlined and every pixel
check marked, labelled and coloured by result (green passed, red failed)
with the measured value. The planner uses them to see whether its regions
sit where it means them to; the implementer, the dispute judge and the
reviewer see them too.

**Check speed**: regression views pile up, so checks get slower as a run
goes on. To keep that down, a check runs views without frame timing a few
at a time (`check_parallel` in the machine profile, default 3), lets views
with the same URL parameters and actions share one page load and
screenshot, and measures frame time in one 4 s run unless it comes over
half the limit (then the median of three). Views with frame timing run
alone. A view that fails after running alongside others or sharing a page
is run again on its own, and that result counts, so a failure is always
one the view shows by itself. Every check ends with a `Check time:` line;
each view's time (page load, actions, frame timing, measuring) is in its
`result.json`, the runner logs its own checks as `check` events, and the
report totals the time spent in checks. The planner is asked to keep only
quick views: where a feature takes minutes of simulated time to show, a long
view proves it once, in its own task, and a short one guards it from then
on. The draft check points out a kept view that is slow; it's advice, not a
limit.

Two attempts per task (a send-back counts). After that, or at the 6-hour
cut-off, a **rethink** session looks into why they failed, above all
whether their approach could ever have worked. It decides to change the
approach or to correct a check that is provably wrong (as above), each
with one more attempt, or, if the approach is sound but the task too big,
to split it. If the extra attempt fails too, or the rethink gives no
decision, the task is split, once, into 2 to 5 pieces. A piece goes the
same way, except that its rethink can skip it instead of splitting it, and
that it is skipped if its extra attempt fails; a skip adds a question for
you. Failed attempts are kept as patches with the model's attempt log,
and later attempts are told to use them.

When the worklist is empty, a **final review** compares the build with the
design; it may add tasks, at most twice. Before each one, the harness runs
the **phone pass** (see "Phones and tablets"), and the review sees its
results and screenshots. It sees at most 16 screenshots: the default view,
the phone pass's four, and the kept views spread across tasks (one per
task, the most recent tasks first, then a second per task while there is
room); the check summary it reads covers every view. Then the model chooses and shoots
its **showcase** views, the runner makes the final build and writes the
**run report**.

### Phones and tablets

Unless `project.json` says `"mobile": false`, a demo must also work on
phones and tablets (iPhone, iPad, Android), held either way up, with touch
instead of a keyboard and mouse. A touch screen may get a smaller set of
controls (shortcuts and extras can be left out), but the main things the
design lets you do must work by touch. There's no frame-rate target on
them.

- The design session asks about touch controls; the planner says in
  `approach.md` which controls touch gets and how the view adapts to a
  tall portrait screen; the agent guide (`AGENTS.md`) lists what a demo
  needs: Pointer Events, on-screen controls only on touch screens,
  `touch-action: none` on the canvas, sizing from the window and following
  `resize`, a pixel ratio of at most 2, sound started by a tap, and the
  viewport meta tag. With `"mobile": false`, none of this is in the prompts
  or the guide.
- **Task checks** don't run on phones unless they ask to: a view with a
  `"device"` (`phone-portrait`, `phone-landscape`, `tablet-portrait`,
  `tablet-landscape`) runs in WebKit as that device, with the touch actions
  `tap`, `swipe`, `pinch` and `rotate`. The planner uses them for tasks
  that build touch input or the phone layout. Nothing else runs twice.
- **The phone pass**, once before each final review and again in the final
  build's check, without the model: the default view on a phone held
  upright (393x852, pixel ratio 3) and a tablet held sideways (1180x820,
  pixel ratio 2), in WebKit with touch. It checks that the demo starts and
  shows something without console errors, is laid out at the device's
  width, its canvas fits the screen and covers most of it, the page doesn't
  scroll, the canvas renders at a pixel ratio of at most 2 without being
  stretched, and `touch-action` keeps the browser's own gestures off it.
  Then it turns each device and checks the layout again, and on the phone
  double-taps (the page must not zoom), swipes and pinches (no console
  errors). Its screenshots (`mobile-*.png`) go to the final review, which
  judges what a check can't: whether the subject is framed on a portrait
  screen, and whether the touch controls are there. Its results are in
  `run/state.tsv` (`mobile-check`) and the report.
- To run it yourself on a project, as `vibe`: `harness check --mobile`
  (it builds first; screenshots in `scratch/checks/mobile/shots/`).
- WebKit on Linux is Safari's engine, not iOS Safari: it catches engine
  differences, not iOS's own behaviour (the address bar, audio rules). Look
  at the result on your own phone too (see "After a run").

---

## How git is used

- Each run is a branch from `main`: `<model>/run-<n>`, for example
  `qwen3.8-27b-coder/run-1`, named after `--model` without its provider. When `--think-model` is
  a different server model, both are named:
  `qwen3.8-27b-coder+other-model/run-1` (an entry for the same server model,
  such as `-brief`, keeps the plain name). `harness run` continues the current run branch
  if it is unfinished, or starts the next number; `--new` forces a new run,
  `--branch NAME` picks one.
- Every step is a commit (plan and locked checks, failed attempts, accepted
  task, replan, notes, pauses), pushed to the NAS straight away. Every
  accepted task is also tagged `<branch>/<id>` (for example
  `qwen3.8-27b-coder/run-1/t014`), and the end of the run
  `<branch>/final`.
- **Rewinds** (`redo from t014`): the abandoned work is first saved on the
  branch `<branch>-archive-<n>` (pushed too), and the tags of the abandoned
  tasks move to `<branch>-archive-<n>/<id>`. Then the run branch goes back
  to just before t014 and the run continues from there. Nothing is lost.
- **Tracked**: `DESIGN.md`, `project.json`, `discussion.md`, `AGENTS.md`
  (the agent guide, written by the harness), `approach.md`, `worklist.md`,
  `LESSONS.md`, `questions.md`, `feedback/` (your notes, once picked up),
  `run/` (the event log `state.tsv`, `status.md`, `report.md`, final
  reviews), `tasks/<id>/` (plan, checks, attempt logs and patches, check
  results, verdicts, screenshots), `src/`, `showcase/`, `build/`.
- **Ignored** (in the project folder, never committed, survive resets):
  `inbox/`, `logs/`, `scratch/` (the model's throwaway files, check output),
  `dist/` (intermediate builds), `archive/` (earlier runs' logs, scratch and
  builds, one `.tar.xz` per run).
- **Earlier runs are hidden from each run**: when a run starts or resumes,
  the runner removes other runs' branches and tags from the project's local
  repository (only those the NAS has, so nothing is lost), limits fetching
  to `main`, and empties the reflog. So `git log --all` and `git reflog`
  show only `main` and the current run. Everything stays on the NAS. A new
  run needs the NAS reachable, to choose its number.
- To look at a run from your own account, clone from the NAS with your own
  key: `you$ git clone <nas>:git/llm-projects/andes-condor.git`.

---

## After a run

- `run/report.md`: tasks done, split and skipped; actual times against the
  model's estimates; send-backs, check disputes and rethinks; worklist
  growth; frame time and startup of the final build; the phone pass; time spent in checks
  (the sessions' and the runner's, and the runner's longest); preflight speed;
  tokens per phase (and how many reasoning steps hit the per-step output
  limits); the final `LESSONS.md` and the lessons marked `(machine)`; open
  questions.
- `run/lessons-to-add.md` (only when there are any): the lessons marked
  `(machine)`, ready to paste into the machine profile (see "Promoting
  machine facts").
- `showcase/`: the model's chosen views (`views.json`), their screenshots
  (`shots/`) and what each shows (`notes.md`).
- `build/index.html`: the finished demo, one self-contained file. Open it in
  a browser. To open it on a phone or tablet, serve it over your network,
  for example `python3 -m http.server -d build` in the project, then
  `http://<laptop's address>:8000/` on the phone (on the same network).
- `build/cdn/index.html`: the same demo for sharing, much smaller (a few
  KB of the project's own code instead of over a megabyte): it loads the
  pinned three.js from a CDN (jsDelivr) through an import map, with an
  integrity hash for every three.js file, so it needs an internet
  connection. At the end of the run it is smoke-checked against
  `build/index.html` (a few seconds): it must start, log no errors, load
  nothing else, and its default view must look the same. A copy that fails
  is removed; one that couldn't be checked (no network) is kept, and the
  report and the final banner say so. `HARNESS_CDN_BUILD=0` skips it.
- `tasks/<id>/`: everything about each task, including its screenshots.

- `README.md` in the project: written by the harness for you (and anyone
  who clones the project): what it is, the run, how to look at the demo,
  how its source is put together, and where everything is.

### What's in a project's source

`src/main.js` is the entry point. `harness build` follows its imports (and
three.js) and bundles everything into one self-contained page.
`src/index.html` is only a template: the page skeleton with the marker
`<!-- HARNESS:BUNDLE -->` where the bundled script goes, so it rarely
changes and never lists the scripts itself. The build lands in
`dist/index.html` (not committed); the final build is copied to
`build/index.html`, and its CDN copy written to `build/cdn/index.html`
(see "After a run"). To look at the demo mid-run, as `vibe` in the project:
`harness build && xdg-open dist/index.html` (harmless to the run). Run by
you, `harness build` also writes the CDN copy, `dist/cdn/index.html`, and
smoke-checks it the same way as at the end of a run (screenshots of a
failed check in `dist/cdn-smoke/`); it skips that during a model's session,
and with `HARNESS_CDN_BUILD=0`.

### Promoting machine facts

The machine profile (`machines/<name>.md` in the harness) holds hard-won
facts about the machine, its driver and the pinned three.js version; every
session reads it, and the model can't change it. The model marks lessons of
that kind `(machine)` in `LESSONS.md`; the report lists them under
"Candidates for the machine profile", and the final banner says how many.
They are also in the project's `run/lessons-to-add.md`, as a list wrapped
like the profile's, ready to paste. A candidate that starts "Contradicts
the profile:" says an existing entry is wrong: check its evidence, then
correct or remove that entry. Copy the ones that hold into the profile
yourself, as `chris`:

```bash
you$ cd /opt/llm-harness
you$ nano machines/framework13-strix-point.md     # add the fact, in the style of the others
you$ git commit -am "Machine profile: <the fact>"
you$ chmod -R go-w /opt/llm-harness && git push
```

The next run's sessions see it.

### Small changes to a finished run

To tweak a finished run (fix a detail, adjust a speed) without a whole new
run, describe what you want in notes, then reopen it, as `vibe` on the
run's branch:

```bash
vibe$ git switch qwen3.8-27b-coder/run-3          # if it isn't the current branch
vibe$ cat > inbox/tweak.md <<'EOF'
about: general
D should strafe at the same speed as A.
EOF
vibe$ harness run --model aillm/qwen3.8-27b-coder --think-model aillm/qwen3.8-27b-coder-brief --reopen
```

`harness resume --reopen` does the same with the models the run used.

A session turns the notes into a few tasks (at least one note is needed;
the design document stays as it is), then the run carries on as usual:
plan, implement, review and replan each task, a final review, a new
showcase and final build. It gets its own growth and budget allowance,
finishes with the next final tag (`<branch>/final-2`, `final-3`, ...), and
the report shows each segment's figures separately, so the original run
stays comparable with other runs. A change to the design itself (new
functionality) is a different matter, not supported yet.

To undo a reopening that went wrong (the wrong notes, a stopped
session) and reopen again, put the branch back at its last finish. Moving
the notes from `feedback/` back to `inbox/` by hand isn't enough. The
reopening committed them together with a `reopened` event, so the run no
longer counts as finished and `--reopen` refuses. On the next start, the
harness also saves your uncommitted moves to `scratch/interrupted/` and
discards them.

```bash
vibe$ git log --oneline --decorate -15    # find the last <branch>/final or final-N tag
vibe$ git reset --hard qwen3.8-27b-coder/run-3/final
vibe$ git push --force origin qwen3.8-27b-coder/run-3
vibe$ ls inbox/                           # put the notes here (git reset leaves inbox/ alone)
vibe$ harness resume --reopen
```

Above the tag there should be only the reopening's own commits ("Notes
from the owner: …", "Harness: reopen the run (segment N)" and what came
after). The force push is needed because the NAS has those commits; the
harness doesn't force-push them away itself, so without it each push in
the new segment fails. Wait 30 seconds after the last change to a note
before reopening: the harness doesn't take a note changed more recently
than that.

---

### Runs without the structure

Is all the planning, checking and reviewing worth its time? To find out, run
the same design a second time with `--bare`, and compare the two demos:

```bash
vibe$ harness run --new --bare --budget-hours 20 --model aillm/qwen3.8-27b-coder --think-model aillm/qwen3.8-27b-coder-brief
```

A `--bare` run is a loop of fresh sessions that all get the same short
prompt: look at what is there, do the most valuable thing next, leave notes
in `progress.md`, stop. It has no plan, tasks, locked checks, reviews or
replanning. What it keeps is what a fair comparison needs: the same rules,
three.js reference and machine profile, `harness check` (the generic checks
and the phone pass), screenshots of any view the model wants to see, a
commit after every session, and the showcase, final build and report at the
end.

- **Give it the hours the ordinary run took** ("Model time" in that run's
  `run/report.md`). `--budget-hours` is required (or `budgetHours` in
  `project.json`): when it is used up, the run finishes instead of pausing.
- It also finishes when two sessions in a row say the demo is done and the
  second one found nothing to change. The report says when that was: as good
  in half the time is a result too.
- `--model` does every session; `--think-model` only the showcase.
- Its branch is `<model>.bare/run-<n>`, so both runs' branches stay apart.
  `harness resume` continues it; it can't be reopened, and a run can't
  change from one kind to the other.
- After each session the runner checks the demo and records the result, but
  doesn't act on it. If the last session leaves a demo that doesn't start,
  the final build is the last one that did, and the report says so.
- `pause`, `continue`, `stop`, `wrap up` and `budget +10h` notes work; any
  other note is only filed. For a fair comparison, send the ordinary run no
  notes or guidance either.
- Three sessions in a row that change nothing pause the run.

To compare, open both `build/index.html` files and read both reports. A demo
can look right by a shortcut the design rules out, so look at the code for
that too. One pair of runs says little about small differences: the same
design run twice the same way differs as well.

### Building in stages

A large idea can be built as a series of projects in one repository, each
starting from the finished code of the one before. `main` holds the current
starting point, and every run branches from it, as always.

For the first stage, do nothing special. When a run has given you a result
worth building on, make it the starting point of the next stage. As `vibe`, in
the project folder, with no run in progress there:

```bash
RUN='qwen4-35b+qwen3.8-flash-next/run-2'          # the run you chose
git switch main
git fetch origin "$RUN"
git rm -rq --ignore-unmatch src reference          # the previous stage's
git checkout FETCH_HEAD -- src approach.md
git checkout FETCH_HEAD -- LESSONS.md              # an error here only means it has none
cp /path/to/the/next/DESIGN.md DESIGN.md
mkdir -p reference && cp /path/to/its/pictures/*.jpg reference/   # if it has any
git add -A && git status --short                   # look before you commit
git commit -m "Stage 2: <what it adds>" && git tag stage-2
git push origin main stage-2
harness run --model ... --think-model ...
```

- **Copy, never merge.** Merging a run's branch into `main` would bring its event
  log along, and the next run would think it was already finished.
- `git fetch` gets the run from the NAS as it stands now, including anything
  changed by reopening it. The chosen run needn't be the latest one.
- **In `DESIGN.md`, describe the next stage only**, and say what already exists,
  what must stay as it is, and whether saved data or codes from the earlier
  stage must keep working. The planning session reads the code itself.
- The runner notices that `src/` holds code when a run starts, and says so. The
  planning session is then told to read it, to keep what works, and to begin
  with a task that protects it with kept views, because the earlier run's checks
  don't come along. `approach.md` comes along so that the planner knows how
  the code is put together; it must write a new one.
- To give reviewers something to compare with, copy one or two of the chosen run's
  best screenshots (from its `showcase/shots/`) to `reference/`, and name them in
  `DESIGN.md`: "`reference/stage-1-side.png`: how it looked at the end of stage 1;
  it must stay at least as good".
- A stage can be run again as often as you like: `harness run --new` starts from
  `main`, so from the same starting point, until you move `main` on.
- Run numbers go on across stages. The `stage-<n>` tags on `main` show where each one
  began (`git log --oneline main`). Unlike other runs' tags, they stay in the
  local repository.
- To return to an earlier stage after `main` has moved on:
  `git switch --detach stage-2`, then `harness run --branch stage-2-again/run-1`
  with the models.

## The harness itself

```
bin/harness            the command (run, design, discuss, preflight; build, check, time)
                       (check's phone and tablet parts: lib/checks/mobile.mjs, touch.mjs)
lib/                   build, checks, runner, sessions, worklist, inbox, guard
prompts/               one prompt per session type
guide/AGENTS.md        the agent guide copied into every project
machines/              machine profiles
three.lock             the pinned three.js release (git commit, npm integrity)
tools/install-refs.sh  installs the three.js references into refs/
tools/nas-git-llm-projects   the NAS forced command
fixtures/hello/        a tiny demo used only to test the harness
test/                  tests, including a fake opencode and scripted fake models
```

Tests (no model needed; with software rendering outside the laptop, set
`HARNESS_MACHINE_FILE`, `HARNESS_CHROME_PATH` and `HARNESS_ALLOW_SOFTWARE=1`):

- `npm test`: the unit tests, every `test/*.test.mjs` (about 15 s);
- `test/check-engine.sh`: `harness check` against the fixture demo;
- `test/e2e.sh` and `test/e2e2.sh`: whole runs with scripted fake models
  (a few minutes each; run them one at a time, never during a real run).

## License

MIT, copyright (c) 2026 Chris Thompson: see `LICENSE`. The harness's
dependencies are installed, not included: three.js and esbuild are under
the MIT license, Playwright under Apache-2.0, and the Chromium that
Playwright downloads under its own licenses.
