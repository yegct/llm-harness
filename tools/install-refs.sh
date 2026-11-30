#!/usr/bin/env bash
# install-refs.sh - install the pinned three.js release's documentation and
# example pages as local, read-only references in refs/three/.
#
# Run once after "npm ci", as the harness owner (it needs network access):
#   tools/install-refs.sh
#
# What it installs (the model has no network, so this is all it gets):
#   refs/three/docs/llms.txt, llms-full.txt   three.js's own summaries for LLMs
#   refs/three/docs/api/*.md                  the API reference, one page per class
#   refs/three/examples/*.html                the official example pages (source)
#   refs/three/manual/*.html                  the manual pages
#   refs/three/addons -> node_modules/three/examples/jsm   (addon sources)
#   refs/three/src    -> node_modules/three/src            (library sources)
#
# The git tag's commit is checked against three.lock, and the npm package
# installed by "npm ci" must be the same version.

set -euo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
cd "$ROOT"
# shellcheck disable=SC1091
source <(grep -E '^[A-Z_]+=' three.lock)

die() { echo "install-refs: $*" >&2; exit 1; }
command -v git >/dev/null || die "git not found"
[[ -f node_modules/three/package.json ]] || die "node_modules/three is missing: run 'npm ci' first"
installed="$(node -p "require('./node_modules/three/package.json').version")"
[[ "$installed" == "$THREE_NPM_VERSION" ]] || die "node_modules/three is $installed, but three.lock pins $THREE_NPM_VERSION"
locked="$(node -p "require('./package-lock.json').packages['node_modules/three'].integrity")"
[[ "$locked" == "$THREE_NPM_INTEGRITY" ]] || die "package-lock.json has three integrity $locked, but three.lock expects $THREE_NPM_INTEGRITY"

tmp="$(mktemp -d)"
trap 'rm -rf "$tmp"' EXIT

echo "Fetching three.js $THREE_TAG (docs and example pages only)..."
git clone --quiet --depth 1 --branch "$THREE_TAG" --filter=blob:none --sparse "$THREE_REPO" "$tmp/three" 2>/dev/null \
  || die "could not clone $THREE_REPO at $THREE_TAG"
got="$(git -C "$tmp/three" rev-parse HEAD)"
[[ "$got" == "$THREE_COMMIT" ]] || die "tag $THREE_TAG is commit $got, but three.lock expects $THREE_COMMIT. Not installing."
git -C "$tmp/three" sparse-checkout set --no-cone '/docs/llms.txt' '/docs/llms-full.txt' '/docs/pages/*.md' '/examples/*.html' '/manual/pages/*.html'

out="refs/three"
[[ -d "$out" ]] && chmod -R u+w "$out"
rm -rf "$out"
mkdir -p "$out/docs/api" "$out/examples" "$out/manual"
cp "$tmp/three/docs/llms.txt" "$tmp/three/docs/llms-full.txt" "$out/docs/"
for f in "$tmp"/three/docs/pages/*.html.md; do
  b="$(basename "$f" .html.md)"
  cp "$f" "$out/docs/api/$b.md"
done
cp "$tmp"/three/examples/*.html "$out/examples/"
cp "$tmp"/three/manual/pages/*.html "$out/manual/"
ln -s ../../node_modules/three/examples/jsm "$out/addons"
ln -s ../../node_modules/three/src "$out/src"

cat > "$out/README.md" <<EOF
# three.js $THREE_TAG reference (read-only)

This is the only three.js documentation available: there is no network.
It matches the installed library exactly (npm three@$THREE_NPM_VERSION,
git commit $THREE_COMMIT).

- \`docs/llms.txt\`, \`docs/llms-full.txt\`: three.js's own summaries for
  language models. Their CDN and import-map advice does not apply here (see
  the harness agent guide), and this harness uses WebGLRenderer only.
- \`docs/api/<Class>.md\`: the API reference, one page per class or module.
  Search it with grep, for example \`grep -l "shadowMap" docs/api/*.md\`.
- \`examples/*.html\`: the official example pages. Their source shows working
  usage of most features; ignore the import maps at the top.
- \`manual/*.html\`: the manual.
- \`addons/\`: the addon modules, importable as \`three/addons/<path>\`.
- \`src/\`: the library's own source.
EOF

chmod -R a-w "$out" 2>/dev/null || true
echo "Installed: $(find "$out/docs/api" -name '*.md' | wc -l) API pages, $(find "$out/examples" -name '*.html' | wc -l) example pages, $(find "$out/manual" -name '*.html' | wc -l) manual pages in $out/"
