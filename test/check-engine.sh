#!/usr/bin/env bash
# check-engine.sh - test "harness check" against the fixture demo.
#
# Builds a throwaway project from fixtures/hello in a temporary directory and
# runs: no task, draft, full pass with banking, partial, tampered lock,
# crash, build error, network access, invalid draft, regression views,
# phone and tablet views with touch, and the phone pass (in WebKit).
#
#   test/check-engine.sh            (on a machine with a GPU profile)
#   HARNESS_MACHINE_FILE=... HARNESS_CHROME_PATH=... HARNESS_ALLOW_SOFTWARE=1 test/check-engine.sh
#                                   (elsewhere, with software rendering)

set -uo pipefail
# Short frame-time measurements: the same code, without 14 s per frame-time view.
export HARNESS_FAST_PERF=1
HROOT="$(cd "$(dirname "$0")/.." && pwd)"
H="$HROOT/bin/harness"
P="$(mktemp -d)"
trap 'rm -rf "$P"' EXIT
pass=0 fail=0
ok()  { echo "ok   $1"; pass=$((pass + 1)); }
bad() { echo "FAIL $1"; fail=$((fail + 1)); }
expect() { # name, pattern, output
  if grep -qE -- "$2" <<<"$3"; then ok "$1"; else bad "$1 (wanted /$2/)"; echo "$3" | tail -n 8 | sed 's/^/     | /'; fi
}
event() { node -e "import('$HROOT/lib/state.mjs').then(s => s.appendEvent('run/state.tsv', '$1', '$2', '${3:-}'))"; }
lock() { local h; h="$(node -e "import('$HROOT/lib/checks/command.mjs').then(m => console.log(m.sha256(require('fs').readFileSync('tasks/$1/checks.json'))))")"; event "$1" started; event "$1" locked "$h"; }

cd "$P"
cp -r "$HROOT/fixtures/hello/src" .
printf 'dist/\nscratch/\nlogs/\ninbox/\n' > .gitignore
echo "# test project" > DESIGN.md
git init -q && git add -A && git -c user.name=t -c user.email=t@t commit -qm init
cp src/main.js /tmp/harness-test-main.js.$$
restore() { cp /tmp/harness-test-main.js.$$ src/main.js; }

mkdir -p tasks/t001
cat > tasks/t001/checks.json <<'EOF'
{ "views": [
  { "name": "spun", "actions": [ {"step": 2} ],
    "probes": [ {"label": "cube turned 1 radian", "js": "window.__demo.rotation()", "min": 0.99, "max": 1.01} ],
    "pixels": [ {"label": "background corner", "x": 0.02, "y": 0.02, "rgb": [32, 48, 80], "tolerance": 6} ],
    "regions": [ {"label": "cube in the middle", "x0": 0.45, "y0": 0.4, "x1": 0.55, "y1": 0.6, "meanMin": [60, null, null]} ],
    "keep": true },
  { "name": "perf", "frameTime": true } ] }
EOF

out="$($H check 2>&1)"; expect "no current task is a harness error" 'no current task' "$out"
out="$($H check --draft tasks/t001/checks.json 2>&1)"; expect "draft shows values" 'probe "cube turned 1 radian": 1 ' "$out"; expect "draft result" 'RESULT: DRAFT all measures pass' "$out"
expect "a small region is enlarged" 'small regions enlarged: scratch/checks/t001/draft/shots/spun-R1-zoom.png' "$out"
[ -s scratch/checks/t001/draft/shots/spun-R1-zoom.png ] && ok "zoom file written" || bad "zoom file written"
# Comparisons with another area of the same screenshot: the lit cube against the dark background corner.
echo '{"views":[{"name":"cmp","actions":[{"step":2}],"regions":[
  {"label":"cube brighter than the corner","x0":0.45,"y0":0.4,"x1":0.55,"y1":0.6,"brighterThan":{"x0":0,"y0":0,"x1":0.1,"y1":0.1,"by":10}},
  {"label":"cube stands out from the corner","x0":0.45,"y0":0.4,"x1":0.55,"y1":0.6,"differsFrom":{"x0":0,"y0":0,"x1":0.1,"y1":0.1,"by":10}},
  {"label":"cube darker than the corner (wrong)","x0":0.45,"y0":0.4,"x1":0.55,"y1":0.6,"darkerThan":{"x0":0,"y0":0,"x1":0.1,"y1":0.1,"by":10}}]}]}' > tasks/t001/compare.json
out="$($H check --draft tasks/t001/compare.json 2>&1)"
expect "brighterThan passes and shows both brightnesses" 'region "cube brighter than the corner": mean rgb\([0-9,]+\), brightness [0-9.]+, .*brighterThan: [0-9.]+ above the area.s brightness 4[0-9.]* \(want 10\+ above\) ok' "$out"
expect "differsFrom passes" 'region "cube stands out from the corner": .*differsFrom: differs by [0-9]+ from rgb\([0-9,]+\) \(want 10\+\) ok' "$out"
expect "darkerThan fails with both values" 'FAIL: \[cmp\] region "cube darker than the corner \(wrong\)".*is [0-9.]+ above the comparison area.s 4[0-9.]*; must be at least 10 below \(darkerThan\)' "$out"
[ -s scratch/checks/t001/draft/shots/cmp-annotated.png ] && ok "comparison annotated" || bad "comparison annotated ($(ls scratch/checks/t001/draft/shots/ 2>&1 | tr '\n' ' '))"
rm tasks/t001/compare.json
# Clicking an on-screen control by CSS selector: real input at its middle; clear failures otherwise.
cat > tasks/t001/click.json <<'EOF'
{"views":[{"name":"btn","actions":[
  {"js":"document.body.insertAdjacentHTML('beforeend','<button id=b style=\"position:fixed;left:20px;top:20px;z-index:9\" onclick=\"window.__clicks=(window.__clicks||0)+1\">B</button><button id=h style=\"display:none\">H</button>')"},
  {"click":"#b"},{"click":"#nothing"},{"click":"#h"}],
  "probes":[{"label":"the button was clicked once","js":"window.__clicks","equals":1}]}]}
EOF
out="$($H check --draft tasks/t001/click.json 2>&1)"
expect "a click by selector presses the button" 'probe "the button was clicked once": 1 \(want equal to 1\) ok' "$out"
expect "a selector matching nothing fails clearly" 'the selector "#nothing" matches no element' "$out"
expect "a hidden element fails clearly" 'the selector "#h" matches an element that is hidden' "$out"
rm tasks/t001/click.json
# Views with the same setup share a page: one page load, a screenshot and measures for each.
echo '{"views":[
  {"name":"one","actions":[{"step":2}],"probes":[{"label":"turned","js":"window.__demo.rotation()","min":0.99}],"regions":[{"label":"cube","x0":0.45,"y0":0.4,"x1":0.55,"y1":0.6,"meanMin":[60,null,null]}]},
  {"name":"two","actions":[{"step":2}],"pixels":[{"label":"corner","x":0.02,"y":0.02,"rgb":[32,48,80],"tolerance":6}]},
  {"name":"other","probes":[{"label":"not turned","js":"window.__demo.rotation()","max":0.01}]}]}' > tasks/t001/share.json
out="$($H check --draft tasks/t001/share.json 2>&1)"
expect "views sharing a setup share a page load" 'Check time: [0-9]+ s \(3 views and the default view; 3 page loads, 2 views sharing one with another; up to [0-9]+ at a time\)' "$out"
expect "each view sharing a page has its own measures" 'pixel "corner": rgb\(3[0-9],4[0-9],[0-9]+\).* ok' "$out"
[ -s scratch/checks/t001/draft/shots/one.png ] && [ -s scratch/checks/t001/draft/shots/two.png ] && [ -s scratch/checks/t001/draft/shots/two-annotated.png ] && ok "each view sharing a page has its own screenshots" || bad "each view sharing a page has its own screenshots ($(ls scratch/checks/t001/draft/shots/ 2>&1 | tr '\n' ' '))"
grep -q '"sharedWith"' scratch/checks/t001/draft/result.json && grep -q '"load"' scratch/checks/t001/draft/result.json && ok "result.json has view times and sharing" || bad "result.json has view times and sharing"
# A view that fails only because it shared a page (a probe that writes) is run again alone, and passes.
echo '{"views":[
  {"name":"writer","probes":[{"label":"sets a flag","js":"(window.__flag = 1)","equals":1}]},
  {"name":"reader","probes":[{"label":"flag unset","js":"window.__flag === undefined","truthy":true}]}]}' > tasks/t001/share.json
out="$($H check --draft tasks/t001/share.json 2>&1)"
expect "a failure only when sharing a page is run again alone" 'NOTE: \[reader\] failed when run sharing a page with other views but passed on its own' "$out"
expect "and the view passes" 'RESULT: DRAFT all measures pass' "$out"; expect "the rerun is counted" 'Check time: .*1 run again on its own' "$out"
rm tasks/t001/share.json
lock t001
out="$($H check 2>&1)"; expect "full check passes" 'RESULT: PASS' "$out"; expect "banked" 'Banked' "$out"
git rev-parse -q --verify refs/harness/banked/t001 >/dev/null && ok "bank ref exists" || bad "bank ref exists"
out="$($H check --view spun 2>&1)"; expect "partial is never a pass" 'RESULT: PARTIAL PASS' "$out"
out="$($H check --view spun --view perf 2>&1)"; expect "repeated --view runs every named view" 'views matching spun, perf' "$out"; expect "repeated --view: first view ran" 'View "spun"' "$out"; expect "repeated --view: second view ran" 'View "perf"' "$out"
sed -i 's/0.99/0.5/' tasks/t001/checks.json
out="$($H check 2>&1)"; expect "tampered lock fails" 'changed since it was locked' "$out"
git checkout -q tasks/t001/checks.json 2>/dev/null || sed -i 's/"min": 0.5/"min": 0.99/' tasks/t001/checks.json
sed -i 's/const cube = makeCube();/const cube = makeCube(); undefinedThing();/' src/main.js
out="$($H check 2>&1)"; expect "crash stops early with the error" 'STOPPED EARLY.*undefinedThing' "$out"; restore
echo "let x = ;" >> src/main.js
out="$($H check 2>&1)"; expect "build error" 'BUILD FAILED' "$out"; restore
echo "fetch('https://example.com/x.json').catch(() => {});" >> src/main.js
out="$($H check 2>&1)"; expect "network blocked" 'tried to load https://example.com' "$out"; restore
echo '{"views":[{"name":"x"}],"extra":1}' > /tmp/harness-bad.$$.json
out="$($H check --draft /tmp/harness-bad.$$.json 2>&1)"; expect "invalid draft" 'RESULT: INVALID' "$out"; rm -f /tmp/harness-bad.$$.json
event t001 accepted
mkdir -p tasks/t002
echo '{"views":[{"name":"top","actions":[{"drag":[[0.5,0.5],[0.5,0.2]]}],"probes":[{"label":"demo answers","js":"typeof window.__demo.step","equals":"function"}]}]}' > tasks/t002/checks.json
lock t002
sed -i 's/cube.rotation.y = simTime \* 0.5;/cube.rotation.y = simTime * 0.25;/' src/main.js
out="$($H check 2>&1)"; expect "regression view catches a break" 't001-spun.*got 0.5' "$out"; expect "a failing regression suggests a dispute" "NOTE: an earlier task's regression measure fails" "$out"; expect "a failing regression probe names its task and code" 'probe "cube turned 1 radian": got 0.5, expected >= 0.99 and <= 1.01 \(tasks/t001/checks.json, js: window.__demo.rotation\(\)\)' "$out"; restore
out="$($H check 2>&1)"; expect "passes again after the fix" 'RESULT: PASS' "$out"

# Planning: earlier measures that look where the draft's checks look, from the same viewpoint.
echo '{"views":[{"name":"middle","actions":[{"wait":50}],"regions":[{"label":"tower","x0":0.44,"y0":0.38,"x1":0.56,"y1":0.62,"meanMin":[0,0,0]}]},{"name":"aside","query":"cam=other","regions":[{"label":"other","x0":0,"y0":0,"x1":1,"y1":1,"meanMin":[0,0,0]}]}]}' > tasks/t002/draft.json
out="$($H check --draft tasks/t002/draft.json 2>&1)"
expect "draft lists an overlapping earlier measure" 't001-spun "cube in the middle": 100% of it is inside middle "tower"' "$out"
expect "a passing regression view takes one line in a draft" 'View "t001-spun" \(regression\): scratch/checks/t002/draft/shots/t001-spun.png  all [0-9]+ measures pass' "$out"
grep -E '^  View "' <<<"$out" | head -1 | grep -q '(regression)' && grep -E '^  View "' <<<"$out" | tail -1 | grep -qv '(regression)' && ok "the draft's own views come after the regression views" || bad "the draft's own views come after the regression views ($(grep -E '^  View "' <<<"$out" | cut -c1-40 | tr '\n' '|'))"
grep -q 'background corner' <<<"$(grep -A3 'Earlier measures that look' <<<"$out")" && bad "a measure from another viewpoint isn't listed" || ok "a measure from another viewpoint isn't listed"
rm tasks/t002/draft.json
# Retiring one measure of a kept view: the rest of the view still runs.
event t002 retired 'view=t001-spun;measure=background%20corner'
sed -i 's/0x203050/0x802020/' src/main.js
out="$($H check 2>&1)"; expect "this task's retired measure still runs, for the reviewer" 'Retired regression measure \(run for the reviewer, not counted\): t001-spun "background corner", retired by t002' "$out"
expect "its failure is shown but not counted" 'RETIRED, NOT COUNTED: \[t001-spun~retired\] pixel "background corner"' "$out"; expect "the rest of the view still passes" 'RESULT: PASS' "$out"
expect "the retired measure's value is shown" 'pixel "background corner": rgb\(128,32,32\).*FAILS' "$out"
sed -i 's/cube.rotation.y = simTime \* 0.5;/cube.rotation.y = simTime * 0.25;/' src/main.js
out="$($H check 2>&1)"; expect "the view's other measures still catch a break" 't001-spun.*got 0.5' "$out"; restore

# Many regression views: a plain check samples them, --all and the runner's --task run all.
event t002 accepted
for n in 3 4 5 6 7 8; do
  id="t00$n"; mkdir -p tasks/$id
  printf '{"views":[{"name":"a","probes":[{"label":"x","js":"1","equals":1}],"keep":true},{"name":"b","probes":[{"label":"y","js":"2","equals":2}],"keep":true}]}' > tasks/$id/checks.json
  lock $id; event $id accepted
done
mkdir -p tasks/t009 && echo '{"views":[{"name":"own","probes":[{"label":"z","js":"3","equals":3}]}]}' > tasks/t009/checks.json && lock t009
out="$($H check 2>&1)"; expect "a plain check samples regression views" 'Regression views: 10 of 13 run' "$out"
expect "the sample includes the latest task's views" 't008-a' "$out"
n_all=$($H check --all 2>&1 | grep -c '(regression)'); [ "$n_all" -eq 13 ] && ok "--all runs all 13 regression views" || bad "--all runs all 13 regression views (ran $n_all)"
n_task=$($H check --task t009 --no-bank 2>&1 | grep -c '(regression)'); [ "$n_task" -eq 13 ] && ok "the runner's check runs all 13" || bad "the runner's check runs all 13 (ran $n_task)"
# Run several at a time or one at a time, the measures come out the same.
HARNESS_CHECK_PARALLEL=1 $H check --all --no-bank --out scratch/serial >/dev/null 2>&1
out="$(HARNESS_CHECK_PARALLEL=3 $H check --all --no-bank --out scratch/parallel 2>&1)"
expect "--all: views sharing a setup share page loads" 'Check time: [0-9]+ s \(14 views and the default view; 3 page loads, 13 views sharing one with another; up to 3 at a time\)' "$out"
measures() { node -e "const r=require('./$1/result.json');const v=r.views;console.log(JSON.stringify(Object.keys(v).sort().map(k=>[k,v[k].probes,v[k].image&&v[k].image.pixels,v[k].image&&v[k].image.regions,v[k].image&&v[k].image.mean])))"; }
[ "$(measures scratch/serial)" = "$(measures scratch/parallel)" ] && ok "parallel and serial checks measure the same" || bad "parallel and serial checks measure the same"
a1=$($H check 2>&1 | grep '(regression)' | sed 's/:.*//' | sort | tr '\n' ' '); a2=$($H check 2>&1 | grep '(regression)' | sed 's/:.*//' | sort | tr '\n' ' ')
[ "$a1" != "$a2" ] && ok "the sample rotates between checks" || bad "the sample rotates between checks"

# Saved data: "reload" opens the page again with what it saved, and every view starts with nothing saved.
cat >> src/main.js <<'EOF'
window.__demo.visits = Number(localStorage.getItem('visits') || 0) + 1;
localStorage.setItem('visits', window.__demo.visits);
if (params.get('breaks') && window.__demo.visits > 1) { delete window.__demo; throw new Error('bad save'); }
EOF
cat > tasks/t009/reload.json <<'EOF'
{ "views": [
  { "name": "first", "probes": [ {"label": "first visit", "js": "window.__demo.visits", "equals": 1} ] },
  { "name": "again", "actions": [ {"step": 2}, {"down": "KeyW"}, {"reload": true}, {"step": 1} ],
    "probes": [ {"label": "second visit", "js": "window.__demo.visits", "equals": 2}, {"label": "started afresh", "js": "window.__demo.rotation()", "min": 0.49, "max": 0.51} ] },
  { "name": "phone", "device": "phone-portrait", "actions": [ {"reload": true} ], "probes": [ {"label": "second visit by phone", "js": "window.__demo.visits", "equals": 2} ] },
  { "name": "broken", "query": "breaks=1", "actions": [ {"reload": true}, {"step": 1} ], "probes": [ {"label": "x", "js": "1", "equals": 1} ] } ] }
EOF
out="$($H check --draft tasks/t009/reload.json 2>&1)"
expect "every view starts with nothing saved" 'probe "first visit": 1 .* ok' "$out"
expect "a reload keeps what the page saved" 'probe "second visit": 2 .* ok' "$out"
expect "a reload loses what was only in memory" 'probe "started afresh": 0.5 .* ok' "$out"
expect "a reload on a phone keeps what the page saved" 'probe "second visit by phone": 2 .* ok' "$out"
expect "a demo that can't open what it saved fails" 'FAIL: \[broken\] action 1 \(\{"reload":true\}\): after loading the page again, the demo never set .*first console error: uncaught: bad save' "$out"
rm tasks/t009/reload.json; restore

# Phones and tablets: views with a device run in WebKit with touch actions.
cat > tasks/t009/touch.json <<'EOF'
{ "views": [
  { "name": "tap", "device": "phone-portrait", "actions": [ {"tap": [0.5, 0.5]} ],
    "probes": [ {"label": "a touch went down", "js": "window.__demo.touches", "min": 1} ],
    "regions": [ {"label": "cube in the middle", "x0": 0.3, "y0": 0.4, "x1": 0.7, "y1": 0.6, "differsFrom": {"x0": 0, "y0": 0, "x1": 1, "y1": 0.1, "by": 40}} ] },
  { "name": "swipe", "device": "phone-portrait", "actions": [ {"swipe": [[0.2, 0.5], [0.8, 0.5]]} ],
    "probes": [ {"label": "camera turned", "js": "Math.abs(window.__demo.cameraAzimuth() - Math.atan2(3, 4))", "min": 0.2} ] },
  { "name": "pinch", "device": "tablet-landscape", "actions": [ {"pinch": {"at": [0.5, 0.5], "scale": 2}} ],
    "probes": [ {"label": "camera closer", "js": "window.__demo.cameraDistance()", "max": 5}, {"label": "two touches", "js": "window.__demo.touches", "min": 2} ] },
  { "name": "turn", "device": "phone-portrait", "actions": [ {"rotate": true} ],
    "probes": [ {"label": "now landscape", "js": "window.__demo.size()", "equals": [852, 393]} ] },
  { "name": "desk", "probes": [ {"label": "laptop size", "js": "window.__demo.size()", "equals": [1280, 720]} ] } ] }
EOF
out="$($H check --draft tasks/t009/touch.json 2>&1)"
expect "device views are labelled" 'View "tap" \(phone-portrait, WebKit\)' "$out"
expect "a tap reaches the demo" 'probe "a touch went down": 1 \(want >= 1\) ok' "$out"
expect "a device view is measured at its size" 'region "cube in the middle": .* ok' "$out"
expect "a swipe turns the camera" 'probe "camera turned": [0-9.]+ \(want >= 0.2\) ok' "$out"
expect "a pinch zooms in with two fingers" 'probe "two touches": 2 \(want >= 2\) ok' "$out"
expect "a pinch zooms in" 'probe "camera closer": [0-9.]+ \(want <= 5\) ok' "$out"
expect "turning the phone swaps its size" 'probe "now landscape": \[852,393\]' "$out"
expect "other views stay on the laptop" 'probe "laptop size": \[1280,720\]' "$out"
echo '{"views":[{"name":"t","actions":[{"tap":[0.5,0.5]}],"probes":[{"label":"x","js":"1","equals":1}]}]}' > tasks/t009/touch.json
out="$($H check --draft tasks/t009/touch.json 2>&1)"; expect "touch actions need a device" 'needs the view to set "device"' "$out"
rm tasks/t009/touch.json
# The phone pass: on its own, and as part of the final views.
out="$($H check --mobile 2>&1)"; expect "the phone pass passes on the fixture" 'RESULT: PASS \(phone pass\)' "$out"
expect "the phone pass lists both devices" 'tablet-landscape \(1180x820, pixel ratio 2\)' "$out"
out="$($H check --regressions-only --no-bank --out scratch/final 2>&1)"; expect "the final views include the phone pass" 'Phones and tablets \(WebKit, touch; no frame-rate target\): no problems' "$out"
[ -s scratch/final/shots/mobile-phone-turned.png ] && [ -s scratch/final/shots/mobile-tablet-landscape.png ] && ok "the phone pass's screenshots are with the final views" || bad "the phone pass's screenshots are with the final views ($(ls scratch/final/shots 2>&1 | tr '\n' ' '))"
echo '{ "mobile": false }' > project.json
out="$($H check --regressions-only --no-bank --out scratch/final 2>&1)"
grep -q 'Phones and tablets' <<<"$out" && bad '"mobile": false leaves the phone pass out' || ok '"mobile": false leaves the phone pass out'
rm project.json
# What the phone pass catches.
sed -i 's|Math.min(window.devicePixelRatio, 2)|window.devicePixelRatio|' src/main.js
out="$($H check --mobile 2>&1)"; expect "phone pass: uncapped pixel ratio" 'FAIL: \[phone-portrait\] the canvas renders 1179x2556 pixels .*pixel ratio 3.00' "$out"; restore
sed -i "s|^addEventListener('resize'|if (false) addEventListener('resize'|" src/main.js
out="$($H check --mobile 2>&1)"; expect "phone pass: no resize handling" "FAIL: \[phone-portrait, turned\] the canvas \(393x852 at 0, 0\) doesn't fit the 852x393 screen" "$out"; restore
echo "renderer.domElement.style.touchAction = 'auto';" >> src/main.js
out="$($H check --mobile 2>&1)"; expect "phone pass: browser gestures left on" 'FAIL: \[phone-portrait\] the canvas lets the browser use touch gestures itself \(touch-action "auto"' "$out"; restore
echo "addEventListener('pointermove', (e) => { if (e.pointerType === 'touch') console.error('touch broke'); });" >> src/main.js
out="$($H check --mobile 2>&1)"; expect "phone pass: errors from touch input" 'FAIL: \[phone-portrait, touch\] touch input .* caused [0-9]+ console error\(s\); first: touch broke' "$out"; restore

rm -f /tmp/harness-test-main.js.$$
echo "$pass passed, $fail failed"
[[ $fail -eq 0 ]]
