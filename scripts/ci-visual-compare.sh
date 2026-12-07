#!/usr/bin/env bash
set -euo pipefail
umask 077

# Run on a Linux Docker host with both commits available locally.
# Only the dependency bootstrap has network; it receives the two manifests alone.
base=${VISUAL_BASE_SHA:?base commit}; head=${VISUAL_HEAD_SHA:?candidate commit}
[[ $base =~ ^[0-9a-f]{40}$ && $head =~ ^[0-9a-f]{40}$ ]]
git cat-file -e "${base}^{commit}"
git cat-file -e "${head}^{commit}"
for test_input in tests/e2e/{visual-regression.spec.ts,helpers/a11y.ts}; do
  [[ $(git rev-parse "$base:$test_input") == "$(git rev-parse "$head:$test_input")" ]] ||
    { echo "Visual oracle or launch contract changed; independent review required." >&2; exit 1; }
done
dest=
if (( $# != 0 )); then
  [[ $# == 2 && $1 == --base-only && -d $2 ]]
  dest=$(realpath "$2")
fi
scripts=$(cd "$(dirname "$0")/visual-parity" && pwd)
image=mcr.microsoft.com/playwright:v1.58.2-jammy@sha256:4698a73749c5848d3f5fcd42a2174d172fcad2b2283e087843b115424303a565
work=$(mktemp -d)
trap 'rm -rf -- "$work"' EXIT
mkdir "$work/snapshots"
quiet() {
  local stage=$1; shift
  if ! "$@" >"$work/log" 2>&1; then
    echo "Visual parity failed: $stage" >&2
    return 1
  fi
}
revision() {
  local rev=$1 mode=$2 dir="$work/$2"
  mkdir "$dir"
  git archive "$rev" package.json package-lock.json | tar -x -C "$dir"
  local -a container=(docker run --rm --log-driver=none --user "$(id -u):$(id -g)"
    -e HOME=/tmp/home -e TZ=UTC -e LANG=C.UTF-8 -w /app -v "$dir:/app")
  quiet "$mode dependency bootstrap" "${container[@]}" "$image" bash -euc '
    mkdir -p "$HOME"; npm ci --ignore-scripts --no-audit --no-fund
    node node_modules/electron/install.js
  '
  git archive "$rev" electron-vite.config.ts tailwind.config.js postcss.config.js \
    tsconfig.json tsconfig.node.json tsconfig.web.json src/renderer src/shared src/preload \
    src/main/window.ts src/extensions/mail-ext-calendar/src/renderer resources/icon.png \
    tests/e2e/visual-regression.spec.ts tests/e2e/helpers/a11y.ts \
    | tar -x -C "$dir"
  # Both sides use the same launcher; nonvisual tests can opt into their own profile.
  git archive "$base" tests/e2e/launch-helpers.ts | tar -x -C "$dir"
  mkdir -p "$dir/src/main/ipc"
  cp "$scripts/main.ts" "$dir/src/main/index.ts"
  cp "$scripts/config.mjs" "$dir/parity.config.mjs"
  cp "$scripts/check.mjs" "$dir/check.mjs"
  # Only this independently reviewed seed is permitted, even for a new head.
  local seed=9d69903a0daabfc76559bae2fae8fd93fb5859c2
  [[ $(git rev-parse "$head:tests/fixtures/privacy-runtime-inbox.ts") == "$seed" ]]
  git cat-file blob "$seed" > "$dir/src/main/seed.ts"
  printf '%s\n' 'import { ConfigSchema } from "../../shared/types";' \
    'export const getConfig = () => ConfigSchema.parse({});' > "$dir/src/main/ipc/settings.ipc.ts"
  local access=ro
  if [[ $mode == base ]]; then access=rw; fi
  container+=(--network=none --shm-size=1g
    -e CI=1 -e EXO_VISUAL_REGRESSION=1 -e ELECTRON_DISABLE_SANDBOX=1)
  quiet "$mode isolated build and comparison" "${container[@]}" -v "$work/snapshots:/snapshots:$access" "$image" bash -euc '
    mkdir -p "$HOME"
    node_modules/.bin/electron-vite build
    extra=(--update-snapshots=none)
    if [[ $1 == base ]]; then extra=(--update-snapshots=all); fi
    xvfb-run -a node_modules/.bin/playwright test -c parity.config.mjs "${extra[@]}"
    node check.mjs
  ' _ "$mode"
  if [[ $mode == base ]]; then
    quiet "pixel-change negative control" "${container[@]}" -v "$work/snapshots:/snapshots:ro" "$image" bash -euc '
      mkdir -p "$HOME"
      for stylesheet in out/renderer/assets/*.css; do
        echo "body::after{content:\"\";position:fixed;inset:10% 20%;z-index:2147483647;background:#23ab79;pointer-events:none}" >> "$stylesheet"
      done
      if xvfb-run -a node_modules/.bin/playwright test -c parity.config.mjs \
          --grep "inbox default view" --update-snapshots=none; then exit 1; fi
      node check.mjs control
    '
  fi
}
revision "$base" base
names=(inbox-default compose-empty settings-general)
for name in "${names[@]}"; do [[ -s "$work/snapshots/$name-e2e-linux.png" ]]; done
if [[ -n $dest ]]; then
  target="$dest/tests/e2e/visual-regression.spec.ts-snapshots"
  [[ $(realpath -m "$target") == "$target" ]]
  mkdir -p "$target"
  for name in "${names[@]}"; do
    [[ ! -e "$target/$name-e2e-linux.png" && ! -L "$target/$name-e2e-linux.png" ]]
    cp "$work/snapshots/$name-e2e-linux.png" "$target/"
  done
else
  revision "$head" candidate
fi
echo "Visual parity checks passed."
