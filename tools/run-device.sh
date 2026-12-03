#!/bin/sh
# Run the qualification fixture in Safari on an Apple runner.
set -eu

target=$1
case "$target" in
    macos|ios) ;;
    *) echo 'Expected macos or ios' >&2; exit 2 ;;
esac
if [ "$(uname -s)" != Darwin ]; then
    echo 'Safari qualification requires macOS' >&2
    exit 1
fi
app=$(CDPATH='' cd -- "$2" && pwd)
tools=$(CDPATH='' cd -- "$(dirname -- "$0")" && pwd)
revision=$(git -C "$app" rev-parse HEAD)
work=$(mktemp -d "${RUNNER_TEMP:-${TMPDIR:-/tmp}}/console-apple.XXXXXX")
simulator=
cleanup() {
    cd /
    rm -rf -- "$work"
    if [ -n "$simulator" ]; then
        xcrun simctl shutdown "$simulator" >/dev/null 2>&1 || true
        xcrun simctl delete "$simulator"
    fi
}
trap cleanup EXIT
trap 'exit 130' INT
trap 'exit 143' TERM

git -C "$app" archive "$revision" | tar -xf - -C "$work"
app=$work
cd "$app"
npm ci --ignore-scripts --no-audit --no-fund
npm run build

case "$target" in
    macos)
        sw_vers
        /usr/bin/safaridriver --version
        node "$tools/qualify.mjs" "$target" "$app" "$revision"
        ;;
    ios)
        sw_vers
        /usr/bin/safaridriver --version
        xcodebuild -version
        runtime=${RPT_IOS_RUNTIME:-com.apple.CoreSimulator.SimRuntime.iOS-26-2}
        device=com.apple.CoreSimulator.SimDeviceType.iPhone-17
        simulator=$(xcrun simctl create "rpt-console-$$" "$device" "$runtime")
        printf 'iPhone 17 simulator %s on %s\n' "$simulator" "$runtime"
        xcrun simctl boot "$simulator"
        xcrun simctl bootstatus "$simulator" -b
        RPT_IOS_UDID="$simulator" node "$tools/qualify.mjs" "$target" "$app" "$revision"
        ;;
esac
