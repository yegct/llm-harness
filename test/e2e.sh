#!/usr/bin/env bash
# e2e.sh - run a whole project with the scripted fake model (test/fake-model.mjs)
# and check the outcome. Needs a browser (see check-engine.sh for the
# environment variables to use software rendering).
set -uo pipefail
HROOT="$(cd "$(dirname "$0")/.." && pwd)"
W="${E2E_DIR:-$(mktemp -d)}"
chmod -R u+rwx "$W/proj" 2>/dev/null; rm -rf "$W/proj" "$W/origin.git"
git init -q --bare "$W/origin.git"
mkdir -p "$W/proj" && cd "$W/proj"
git init -q -b main
git config user.name tester; git config user.email tester@localhost
printf '# A cube demo\n\nShow a spinning cube with some flags. Colour it like the dog in reference/dog.jpg.\n' > DESIGN.md
# A reference picture (wider than 1024 px, so it is scaled), and a file
# that isn't a picture (warned about, ignored).
mkdir -p reference && cp "$HROOT/test/reference-dog.jpg" reference/dog.jpg && echo notes > reference/notes.txt
git add -A && git commit -qm "Design" && git remote add origin "$W/origin.git" && git push -q -u origin main
mkdir -p inbox
printf 'continue\n' > inbox/01-continue.md
printf 'about: general\nPlease keep the background dark.\n' > inbox/02-note.md
touch -d '-2 minutes' inbox/*.md
# The paused runner checks the inbox every 2 s instead of every minute.
export OPENCODE="$HROOT/test/fake-opencode" FAKE_SCRIPT="$HROOT/test/fake-model.mjs" HARNESS_FAST_PERF=1 HARNESS_PAUSE_POLL_SECONDS=2
# Replanning gets 6 s (the fake's slow replanning must time out); the growth
# limit's "at least 6 more" is off, so this small plan pauses.
export HARNESS_LIMITS="replan=0.1" HARNESS_GROWTH_MIN_ADD=0
"$HROOT/bin/harness" run --model fake/model --think-model fake/model --pause-after-planning &
RP=$!
# The worklist grows past twice the plan: answer the pause with "continue".
for i in $(seq 1 900); do grep -q 'paused.*reason=growth' run/state.tsv 2>/dev/null && break; sleep 1; done
printf 'continue\n' > inbox/03-continue.md; touch -d '-2 minutes' inbox/03-continue.md
wait $RP
echo "runner exit: $?"
# archive/ is locked (mode 050: closed to its owner); open it to check what's inside. Each
# archived run is a .tar.xz: unpack() replaces the new ones by their
# folders (the runner numbers later archives the same either way).
unpack() { for t in archive/*.tar.xz; do [ -e "$t" ] || continue; tar -xf "$t" -C archive && rm "$t"; done; }
archmode=$(stat -c %a archive 2>/dev/null); chmod 700 archive 2>/dev/null
packed=$(ls archive); unpack
# Expected outcome.
fails=0
expect() { if eval "$2"; then echo "ok   $1"; else echo "FAIL $1"; fails=$((fails + 1)); fi; }
expect "finished" "grep -q 'finished' run/state.tsv"
expect "t001 t002 t003a t004 t005 accepted" "[ \$(grep -cP '\taccepted\t' run/state.tsv) -eq 5 ]"
expect "t002 sent back once" "grep -q 't002.verdict.n=1;result=send-back' run/state.tsv"
expect "t003 split, after a rethink and a third attempt" "[ \"\$(grep -oP '\tt003\t(rethink|split|attempt-ended)(?=\t)' run/state.tsv | cut -f3 | tr '\n' ' ')\" = 'attempt-ended attempt-ended rethink attempt-ended split ' ]"
expect "t003b skipped after rethink" "grep -qP 't003b\tskipped' run/state.tsv"
expect "note sent during the pause after planning reached a replanning before t001 was planned" "grep -q 'keep the background dark' archive/model-run-1/logs/run/replan-1/replan-prompt.md && grep -q 'replan for new notes' archive/model-run-1/logs/run/replan-1/replan-prompt.md && [ \$(grep -nP '^[^\t]*\t-\treplanned\tboundary=1;' run/state.tsv | cut -d: -f1) -lt \$(grep -nP '\tt001\tstarted\t' run/state.tsv | cut -d: -f1) ]"
expect "growth pause and resume" "grep -q 'resumed.after=growth' run/state.tsv"
expect "two final reviews" "[ \$(grep -c 'final-review.round' run/state.tsv) -eq 2 ]"
expect "report, build, showcase" "[ -s run/report.md ] && [ -s build/index.html ] && [ -s showcase/shots/overview.png ]"
expect "machine lesson, whole, in run/lessons-to-add.md and the report" "grep -qx -- '- The fake GPU draws flags in fake colours.' run/lessons-to-add.md && grep -qx -- '- The fake GPU draws flags in fake colours.' run/report.md && ! grep -q 'Another lesson' run/lessons-to-add.md && git ls-files --error-unmatch run/lessons-to-add.md >/dev/null"
expect "CDN copy built, smoke-checked (or no network) and reported" "grep -qP '\tcdn-build\tstatus=(verified|unverified);' run/state.tsv && grep -q 'type=\"importmap\"' build/cdn/index.html && grep -q 'build/cdn/index.html' run/report.md"
expect "t004 retired t001-spun and was accepted" "grep -qP 't004\tretired\tview=t001-spun' run/state.tsv && grep -qP 't004\taccepted' run/state.tsv"
expect "verdict ruled on the retirement" "grep -q 'rule on the retirement' archive/model-run-1/logs/t004/verdict-1-prompt.md && grep -qP 't004\tverdict\t.*retirements-kept=1;retirements-rejected=0' run/state.tsv"
expect "phone pass before the final review, and in the report" "grep -qP '\tmobile-check\tok=' run/state.tsv && grep -q -- '- Phones and tablets: ' run/report.md"
expect "report: total task times and harness version" "grep -q 'Actual, all sessions' run/report.md && grep -q 'actual in all sessions' run/report.md && grep -q -- '- Harness: .* (from the start)' run/report.md"
expect "replanning sees total task times" "grep -q 'Actual, all sessions' archive/model-run-1/logs/t002/replan-prompt.md"
expect "run's logs and scratch archived at the end, compressed" "echo \"\$packed\" | grep -qx model-run-1.tar.xz && ! echo \"\$packed\" | grep -qx model-run-1 && [ -d archive/model-run-1/logs/t001 ] && [ -d archive/model-run-1/scratch ] && [ ! -e logs ] && [ ! -e scratch ] && grep -q 'Archiving logs/' archive/model-run-1/logs/runner.log"
expect "archive locked at the end" "[ \"$archmode\" = 50 ]"
expect "a timed-out boundary replanning isn't retried; its note goes to t001's replanning" "grep -qP '\t-\tnotes-carried\t[0-9]*-?02-note.md' run/state.tsv && [ \$(grep -cP '\t-\treplanned\tboundary=' run/state.tsv) -eq 1 ] && grep -q 'handed over again' archive/model-run-1/logs/t001/replan-prompt.md && grep -qP 't001\treplanned\t.*notes=[0-9]*-?02-note.md' run/state.tsv"
expect "t004's dispute was upheld and its check corrected" "grep -qP 't004\tdispute\tn=1;decision=upheld' run/state.tsv && [ -s tasks/t004/checks-original.json ] && [ -s tasks/t004/dispute-1.md ] && [ -s tasks/t004/check-dispute-1.md ] && grep -q 'checks were corrected' archive/model-run-1/logs/t004/verdict-1-prompt.md"
expect "an upheld dispute with an invalid correction is asked again, told what is wrong" "grep -q 't004: the dispute was upheld, but the corrected check is invalid.*asking again' archive/model-run-1/logs/runner.log && grep -q \"the correction can't be applied\" archive/model-run-1/logs/t004/dispute-1-2-prompt.md"
expect "annotated screenshots saved" "ls archive/model-run-1/scratch/checks/t001/verify-1/shots/spun-annotated.png >/dev/null"
expect "the skip raised a question for the owner" "grep -q '^## Q[0-9]*: t003b (.*) was skipped' questions.md && grep -q 'From the runner' questions.md"
expect "status lists the skipped task" "grep -q '^- t003b: ' run/status.md"
expect "report names both models and the output limits" "grep -q 'every other session .fake/model.' run/report.md && grep -q 'Capped steps' run/report.md"
STAGE="${TMPDIR:-/tmp}/llm-harness-stage-$(id -un)/proj-model-run-1"
expect "reference pictures: named at the start, the other file warned about, listed in the agent guide" "grep -q 'Reference pictures: dog.jpg\.' archive/model-run-1/logs/runner.log && grep -q 'ignored in reference/ (not a .png, .jpg, .jpeg or .webp picture): notes.txt' archive/model-run-1/logs/runner.log && grep -q 'Pictures from the owner, in .reference/.: .dog.jpg.' AGENTS.md"
expect "verdicts get the reference picture to open, scaled, not attached" "grep -q 'reference pictures (.reference/dog.jpg.)' archive/model-run-1/logs/t001/verdict-1-prompt.md && file \"\$STAGE\"/t001-verdict-1/reference/dog.jpg | grep -q 'JPEG.*1024x640' && grep -q '^Attached: default\.png' tasks/t001/verdict-1.md && ! grep -q 'dog' tasks/t001/verdict-1.md"
expect "the final review has the reference picture attached last, and listed in shots.md" "grep -q '^Attached: .*\.png, dog\.jpg\$' run/final-review-1.md && grep -q '1\. .reference/dog.jpg.' \"\$STAGE\"/final-review-1/shots.md"
expect "agent guide states the step limit" "grep -q 'is cut off after about 32,000 tokens' AGENTS.md"
expect "pushed" "[ \"\$(git rev-parse HEAD)\" = \"\$(git -C $W/origin.git rev-parse model/run-1)\" ]"
# Reopening the finished run for a tweak: a new segment on the same branch.
printf 'about: general\nPlease add one more flag.\n' > inbox/tweak.md; touch -d '-2 minutes' inbox/tweak.md
"$HROOT/bin/harness" run --model fake/model --think-model fake/model --skip-preflight --reopen > "$W/reopen.txt" 2>&1
echo "reopen exit: $?"
chmod 700 archive 2>/dev/null; unpack
expect "reopened, planned a tweak task, finished again with final-2" "grep -qP '\treopened\tsegment=2' run/state.tsv && grep -qP '\treopen-planned\ttasks=1' run/state.tsv && git -C $W/origin.git rev-parse -q --verify refs/tags/model/run-1/final-2 >/dev/null && [ \$(grep -cP '\tfinished\t' run/state.tsv) -eq 2 ]"
expect "report shows the segments separately" "grep -q '^## Segments' run/report.md && grep -q '| original run |' run/report.md && grep -q '| reopened (2) |' run/report.md"
expect "project README written by the harness, saying finished" "head -1 README.md | grep -q 'Written by llm-harness' && grep -q '^# A cube demo' README.md && grep -q 'Finished' README.md"
expect "reopening without a note is refused" "! \"$HROOT/bin/harness\" run --model fake/model --think-model fake/model --skip-preflight --reopen >/dev/null 2>&1"
expect "the pause banner went to runner.log" "grep -q '### PAUSED' archive/model-run-1/logs/runner.log"
# The start-of-run safety net: leftovers from an unfinished run are archived
# before a new run starts (this new run fails at once: FAKE_MODE=fail).
mkdir -p scratch && touch scratch/leftover && printf 'about: general\nfor the new run\n' > inbox/fresh.md
OPENCODE="$HROOT/test/fake-opencode" FAKE_SCRIPT= FAKE_MODE=fail "$HROOT/bin/harness" run --model fake/model --think-model fake/model --skip-preflight --new > /dev/null 2>&1
archmode=$(stat -c %a archive 2>/dev/null); chmod 700 archive 2>/dev/null; unpack
expect "leftovers archived before a new run, notes kept for it" "[ -e archive/model-run-1-3/scratch/leftover ] && [ -e inbox/fresh.md ] && [ ! -e archive/model-run-1-3/inbox ]"
expect "archive locked again" "[ \"$archmode\" = 50 ]"
expect "new run numbered from the NAS: model/run-2" "[ \"\$(git rev-parse --abbrev-ref HEAD)\" = model/run-2 ]"
expect "run 1 gone from the local repository, still on the NAS" "! git rev-parse -q --verify refs/heads/model/run-1 >/dev/null && [ -z \"\$(git tag -l 'model/run-1/*')\" ] && git -C $W/origin.git rev-parse -q --verify model/run-1 >/dev/null"
expect "run 1 not reachable through git log --all or the reflog" "! git log --all --format=%s | grep -q 'Run finished' && ! git reflog --all --format=%s | grep -q 'Run finished'"
expect "fetching limited to main" "[ \"\$(git config --get-all remote.origin.fetch)\" = '+refs/heads/main:refs/remotes/origin/main' ] && [ \"\$(git config remote.origin.tagOpt)\" = --no-tags ]"
echo "e2e: $fails failure(s)"
