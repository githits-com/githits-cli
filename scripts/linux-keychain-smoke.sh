#!/usr/bin/env bash
# Start a private bus and unlocked, disposable Secret Service for the keychain fixture.
set -euo pipefail

fixture_home=$(mktemp -d)
trap 'rm -rf -- "$fixture_home"' EXIT
install -d -m 700 "$fixture_home"/{config,data,runtime}

env -i PATH="$PATH" HOME="$fixture_home" \
    XDG_CONFIG_HOME="$fixture_home/config" XDG_DATA_HOME="$fixture_home/data" \
    XDG_RUNTIME_DIR="$fixture_home/runtime" GITHITS_KEYCHAIN_SMOKE=linux \
    timeout --kill-after=5s 45s dbus-run-session -- bash -euo pipefail -c '
        gnome-keyring-daemon --foreground --unlock --components=secrets <<< synthetic-keychain-fixture >/dev/null &
        daemon=$!
        trap "kill \"$daemon\" 2>/dev/null || true; wait \"$daemon\" 2>/dev/null || true" EXIT
        gdbus wait --session --timeout=8 org.freedesktop.secrets
        bun scripts/cli-smoke-keychain.ts "$@"
    ' linux-keychain-smoke "$@"
