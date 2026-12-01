#!/usr/bin/env bash
# e2e.sh - run a whole project with the scripted fake model (test/fake-model.mjs)
# and check the outcome. Needs a browser (see check-engine.sh for the
# environment variables to use software rendering).
set -uo pipefail
HROOT="$(cd "$(dirname "$0")/.." && pwd)"
W="${E2E_DIR:-$(mktemp -d)}"
rm -rf "$W/proj" "$W/origin.git"
git init -q --bare "$W/origin.git"
mkdir -p "$W/proj" && cd "$W/proj"
git init -q -b main
git config user.name tester; git config user.email tester@localhost
printf '# A cube demo\n\nShow a spinning cube with some flags.\n' > DESIGN.md
git add -A && git commit -qm "Design" && git remote add origin "$W/origin.git" && git push -q -u origin main
mkdir -p inbox
printf 'continue\n' > inbox/01-continue.md
printf 'about: general\nPlease keep the background dark.\n' > inbox/02-note.md
touch -d '-2 minutes' inbox/*.md
export OPENCODE="$HROOT/test/fake-opencode" FAKE_SCRIPT="$HROOT/test/fake-model.mjs" HARNESS_FAST_PERF=1
"$HROOT/bin/harness" run --model fake/model --pause-after-planning &
RP=$!
# The worklist grows past twice the plan: answer the pause with "continue".
for i in $(seq 1 900); do grep -q 'paused.*reason=growth' run/state.tsv 2>/dev/null && break; sleep 1; done
printf 'continue\n' > inbox/03-continue.md; touch -d '-2 minutes' inbox/03-continue.md
wait $RP
echo "runner exit: $?"
# Expected outcome.
fails=0
expect() { if eval "$2"; then echo "ok   $1"; else echo "FAIL $1"; fails=$((fails + 1)); fi; }
expect "finished" "grep -q 'finished' run/state.tsv"
expect "t001 t002 t003a t004 t005 accepted" "[ \$(grep -cP '\taccepted\t' run/state.tsv) -eq 5 ]"
expect "t002 sent back once" "grep -q 't002.verdict.n=1;result=send-back' run/state.tsv"
expect "t003 split" "grep -qP 't003\tsplit' run/state.tsv"
expect "t003b skipped after rethink" "grep -qP 't003b\tskipped' run/state.tsv"
expect "note reached replanning" "grep -q 'keep the background dark' logs/t001/replan-prompt.md"
expect "growth pause and resume" "grep -q 'resumed.after=growth' run/state.tsv"
expect "two final reviews" "[ \$(grep -c 'final-review.round' run/state.tsv) -eq 2 ]"
expect "report, build, showcase" "[ -s run/report.md ] && [ -s build/index.html ] && [ -s showcase/shots/overview.png ]"
expect "t004 retired t001-spun and was accepted" "grep -qP 't004\tretired\tview=t001-spun' run/state.tsv && grep -qP 't004\taccepted' run/state.tsv"
expect "verdict saw the retirement" "grep -q 'retired earlier checks' logs/t004/verdict-1-prompt.md"
expect "report: total task times and harness version" "grep -q 'Actual, all sessions' run/report.md && grep -q 'actual in all sessions' run/report.md && grep -q -- '- Harness: .* (from the start)' run/report.md"
expect "replanning sees total task times" "grep -q 'Actual, all sessions' logs/t002/replan-prompt.md"
expect "pushed" "[ \"\$(git rev-parse HEAD)\" = \"\$(git -C $W/origin.git rev-parse model/run-1)\" ]"
echo "e2e: $fails failure(s)"
