#!/usr/bin/env bash
# e2e2.sh - the runner's less common paths, with test/fake-model2.mjs:
# guard, banking, time limit and split, rewind, stop note, interrupt and resume.
set -uo pipefail
HROOT="$(cd "$(dirname "$0")/.." && pwd)"
W="${E2E_DIR:-$(mktemp -d)}"
chmod -R u+rwx "$W/proj2" 2>/dev/null; rm -rf "$W/proj2" "$W/origin2.git"
git init -q --bare "$W/origin2.git"
mkdir -p "$W/proj2" && cd "$W/proj2"
git init -q -b main; git config user.name tester; git config user.email tester@localhost
printf '# Flags\n' > DESIGN.md
git add -A && git commit -qm Design && git remote add origin "$W/origin2.git" && git push -q -u origin main 2>/dev/null
export OPENCODE="$HROOT/test/fake-opencode" FAKE_SCRIPT="$HROOT/test/fake-model2.mjs" HARNESS_FAST_PERF=1 HARNESS_LIMITS="implement=0.25,plan=0.25"
export E2E_RUN_ID=$$
run() { "$HROOT/bin/harness" run --model fake/model --think-model fake/model --skip-preflight "$@"; echo "runner exit: $?"; }
# Start the runner and interrupt it (Ctrl-C) once a given line appears in its log.
run_and_interrupt() {
  local marker="$1" before; before=$(grep -c "$marker" logs/runner.log 2>/dev/null || true)
  run & local rp=$!
  for i in $(seq 1 600); do [ "$(grep -c "$marker" logs/runner.log 2>/dev/null || echo 0)" -gt "${before:-0}" ] && break; sleep 1; done
  sleep 3; pkill -INT -f 'harness run --model fake/model'; wait $rp
}
echo "=== first run: interrupted during t003's review"
run_and_interrupt 't003 verdict-1: session started'
echo "=== status after interrupt"; git status --short | head; git log --oneline -1
echo "=== second run: resumes at the review; interrupted during t004's slow first attempt"
run_and_interrupt 't004 implement-1: session started'
echo "=== third run (resumes; stops on the stop note)"
run
echo "=== fourth run (after the stop note)"
run
rm -f /tmp/.fake2-t003-review-$$
archmode=$(stat -c %a archive 2>/dev/null); chmod 700 archive 2>/dev/null
fails=0
expect() { if eval "$2"; then echo "ok   $1"; else echo "FAIL $1"; fails=$((fails + 1)); fi; }
expect "design document untouched" "[ \"\$(cat DESIGN.md)\" = '# Flags' ]"
expect "model commit folded back (no model commit in history)" "! git log --format=%s | grep -q 'model commit'"
expect "t001 accepted from the banked state" "grep -q 't001.attempt-ended.n=1;result=pass;secs=[0-9]*;banked=1' run/state.tsv"
expect "t002 timed out and was split at once" "grep -qP 't002\tsplit' run/state.tsv"
expect "rewound, archive pushed" "grep -qP '\trewound\t' run/state.tsv && git -C $W/origin2.git rev-parse -q --verify model/run-1-archive-1 >/dev/null"
expect "stopped by the note, then finished" "grep -qP '\tstopped\t' run/state.tsv && grep -qP '\tfinished\t' run/state.tsv"
expect "t004's timed-out plan salvaged" "grep -qP 't004\tplan-salvaged' run/state.tsv && grep -q 'Written by the runner' tasks/t004/plan.md"
expect "oversized LESSONS.md rejected, and replanning told" "grep -qP '\tlessons-rejected\t' run/state.tsv && grep -q 'were discarded for being over the limit' archive/model-run-1/logs/t004/replan-prompt.md"
expect "resumed at t003's review instead of redoing it" "grep -q 't003: attempt 1 passed its checks before the restart; reviewing it now' archive/model-run-1/logs/runner.log && [ \$(grep -c 't003 implement-1: session started' archive/model-run-1/logs/runner.log) -eq 2 ]"
expect "pushed" "[ \"\$(git rev-parse HEAD)\" = \"\$(git -C $W/origin2.git rev-parse model/run-1)\" ]"
expect "archive locked" "[ \"$archmode\" = 0 ]"
echo "e2e2: $fails failure(s)"
