#!/usr/bin/env bash
# e2e2.sh - the runner's less common paths, with test/fake-model2.mjs:
# guard, banking, time limit, rethink and split, guidance, rewind, stop note, interrupt and resume.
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
# A "pause" note is noticed within a second (instead of ten).
export HARNESS_PAUSE_PEEK_SECONDS=1
run() { "$HROOT/bin/harness" run --model fake/model --think-model fake/model --skip-preflight "$@"; echo "runner exit: $?"; }
resume() { "$HROOT/bin/harness" resume --skip-preflight "$@"; echo "runner exit: $?"; }
# Start the runner (with any further arguments) and interrupt it (Ctrl-C)
# once a given line appears in its log.
run_and_interrupt() {
  local marker="$1" before; before=$(grep -c "$marker" logs/runner.log 2>/dev/null || true)
  run "${@:2}" & local rp=$!
  local n; for i in $(seq 1 600); do n=$(grep -c "$marker" logs/runner.log 2>/dev/null); [ "${n:-0}" -gt "${before:-0}" ] && break; sleep 1; done
  sleep 3; pkill -INT -f 'harness run --model fake/model'; wait $rp
}
# t003's first attempt asks for a pause: answer "continue" once the runner has paused.
( for i in $(seq 1 900); do
    if grep -q 'PAUSED in the middle of t003 implement-1' logs/runner.log 2>/dev/null; then sleep 2; printf 'continue\n' > inbox/zz-continue.md; break; fi
    sleep 1
  done ) &
echo "=== first run: interrupted while t002b's check dispute is judged"
run_and_interrupt 't002b dispute-1: session started' --budget-hours 100
echo "=== second run: judges the dispute again; paused and resumed during t003's first attempt; interrupted during t003's review"
run_and_interrupt 't003 verdict-1: session started'
echo "=== status after interrupt"; git status --short | head; git log --oneline -1
echo "=== third run: resumes at the review; interrupted during t004's slow first attempt"
run_and_interrupt 't004 implement-1: session started'
echo "=== fourth run, by harness resume (resumes; stops on the stop note)"
resume
echo "=== fifth run, by harness resume (after the stop note)"
resume
rm -f /tmp/.fake2-t003-review-$$
# archive/ is locked (mode 050: closed to its owner); open it, and unpack each archived run's .tar.xz.
archmode=$(stat -c %a archive 2>/dev/null); chmod 700 archive 2>/dev/null
for t in archive/*.tar.xz; do [ -e "$t" ] || continue; tar -xf "$t" -C archive && rm "$t"; done
fails=0
expect() { if eval "$2"; then echo "ok   $1"; else echo "FAIL $1"; fails=$((fails + 1)); fi; }
expect "design document untouched" "[ \"\$(cat DESIGN.md)\" = '# Flags' ]"
expect "model commit folded back (no model commit in history)" "! git log --format=%s | grep -q 'model commit'"
expect "t001 accepted from the banked state" "grep -q 't001.attempt-ended.n=1;result=pass;secs=[0-9]*;banked=1' run/state.tsv"
expect "t002 timed out, and its rethink had it split without another attempt" "[ \"\$(grep -oP '\tt002\t(rethink\tdecision=split|split|attempt-ended)' run/state.tsv | cut -f3 | tr '\n' ' ')\" = 'attempt-ended rethink split ' ]"
expect "rewound, archive pushed" "grep -qP '\trewound\t' run/state.tsv && git -C $W/origin2.git rev-parse -q --verify model/run-1-archive-1 >/dev/null"
expect "stopped by the note, then finished" "grep -qP '\tstopped\t' run/state.tsv && grep -qP '\tfinished\t' run/state.tsv"
expect "t004's timed-out plan salvaged" "grep -qP 't004\tplan-salvaged' run/state.tsv && grep -q 'Written by the runner' tasks/t004/plan.md"
expect "oversized LESSONS.md rejected, and replanning told" "grep -qP '\tlessons-rejected\t' run/state.tsv && grep -q 'were discarded for being over the limit' archive/model-run-1/logs/t004/replan-prompt.md"
expect "resumed at t003's review instead of redoing it" "grep -q 't003: attempt 1 passed its checks before the restart; reviewing it now' archive/model-run-1/logs/runner.log && [ \$(grep -c 't003 implement-1: session started' archive/model-run-1/logs/runner.log) -eq 2 ]"
expect "paused mid-session, resumed the same opencode session" "grep -q 'Resumed by \"continue\": t003 implement-1 carries on (opencode session ses_fake' archive/model-run-1/logs/runner.log && grep -q -- '--session ses_fake' scratch/resumed-t003 archive/*/scratch/resumed-t003 2>/dev/null"
# The rewind drops t003's events from the run branch; they are on its archive branch.
allstate() { for b in $(git for-each-ref --format='%(refname:short)' refs/heads); do git show "$b:run/state.tsv" 2>/dev/null; done; }
expect "pause events recorded; the notes it acted on filed as held" "allstate | grep -qP '\tpaused\treason=note;during=implement-1' && allstate | grep -qP '\tresumed\tafter=note;by=continue;during=implement-1' && allstate | grep -qP '\tcontrol\tpause;file=[^\t]*;held=1' && allstate | grep -qP '\tcontrol\tcontinue;file=[^\t]*;held=1'"
expect "guidance sent while t002a was implemented reached the same opencode session, then its folder, not a replanning" "grep -q 'Set the flag at the end of main.js' scratch/guided-t002a archive/*/scratch/guided-t002a 2>/dev/null && grep -q -- '--session ses_fake' scratch/guided-t002a archive/*/scratch/guided-t002a 2>/dev/null && allstate | grep -qP '\tt002a\tguided\tduring=implement-1;file=guide.md' && allstate | grep -qP '\tt002a\tguidance\tfile=[0-9]*-guide.md' && ! allstate | grep -qP '\treplanned\t.*guide.md'"
expect "the redo note, found at the restart in the middle of t003 (checks locked), waited for t003's replanning" "! allstate | grep -qP '\treplanned\tboundary=' && grep -qP 't003\treplanned\t.*notes=[0-9]*-?redo.md' run/state.tsv"
expect "a dispute interrupted while judged is judged again at the restart, not the attempt redone; nothing held stays behind" "grep -q 'is judged again (the implementation is the one set aside)' archive/model-run-1/logs/runner.log && [ \$(grep -c 't002b implement-1: session started' archive/model-run-1/logs/runner.log) -eq 2 ] && allstate | grep -qP 't002b\tdispute\tn=1;decision=rejected' && ! git log --all --format=%s | grep -q 'held during the dispute' && [ -z \"\$(git for-each-ref refs/harness/held-dispute)\" ]"
expect "harness resume continued with the recorded models; every restart kept the budget given at the start" "allstate | grep -P '\tresumed\tmodel=fake/model;think=fake/model;harness=[^;]*;budget=100\$' >/dev/null && [ \$(grep -c 'Budget: 100 h, as given with --budget-hours' archive/model-run-1/logs/runner.log) -eq 4 ] && grep -q 'finished' run/state.tsv"
expect "pushed" "[ \"\$(git rev-parse HEAD)\" = \"\$(git -C $W/origin2.git rev-parse model/run-1)\" ]"
expect "archive locked" "[ \"$archmode\" = 50 ]"
echo "e2e2: $fails failure(s)"
