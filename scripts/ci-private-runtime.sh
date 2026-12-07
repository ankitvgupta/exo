#!/bin/bash
set -euo pipefail

case "${1:-}" in
  prepare-demo)
    fixture=tests/fixtures/privacy-runtime-inbox.ts
    expected=60f38becdb1297aeb06a2a2b5d59d10c83a0967a
    [[ "${GITHUB_ACTIONS:-}" == true && "$(git hash-object "$fixture")" == "$expected" ]]
    grep -Fxq "$expected $fixture" .synthetic-fixtures
    cp -- "$fixture" src/main/demo/fake-inbox.ts
    rm -f -- src/extensions/mail-ext-calendar/src/demo-data.ts
    ;;
  packaged)
    home=$(mktemp -d)
    trap 'rm -rf -- "$home"' EXIT
    sudo unshare --net /bin/bash -eu -c '
      ip link set lo up
      exec runuser -u "$1" -- env -i HOME="$2" PATH="$3" CI=1 \
        EXO_DEMO_MODE=true ELECTRON_DISABLE_SANDBOX=1 \
        EXO_PACKAGED_BINARY="$PWD/release/linux-unpacked/exo" \
        xvfb-run -a ./node_modules/.bin/playwright test --project=packaged \
          --workers=1 --trace=off --retries=0 --reporter=line
    ' _ "$(id -un)" "$home" "$PATH"
    ;;
  *) exit 2 ;;
esac
