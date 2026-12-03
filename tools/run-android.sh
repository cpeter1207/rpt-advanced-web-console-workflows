#!/usr/bin/env bash
# Run the shared WebDriver checks in Chrome on the selected Android emulator.
set -euo pipefail

app=$(cd -- "$1" && pwd)
serial=$2
tools=$(cd -- "$(dirname -- "$0")" && pwd)
port=4173
case "$serial" in
    emulator-[0-9]*) ;;
    *) echo 'An Android emulator serial is required' >&2; exit 2 ;;
esac
test "$(adb -s "$serial" get-state)" = device
test "$(adb -s "$serial" shell getprop ro.kernel.qemu | tr -d '\r')" = 1 ||
    test "$(adb -s "$serial" shell getprop ro.boot.qemu | tr -d '\r')" = 1
adb -s "$serial" shell pm path com.android.chrome
browser_version=$(adb -s "$serial" shell dumpsys package com.android.chrome |
    tr -d '\r' | awk '/^ *versionName=/ && !found { sub(/^ *versionName=/, ""); print; found=1 }')
[[ "$browser_version" =~ ^[0-9]+\.[0-9]+\.[0-9]+\.[0-9]+$ ]]
printf 'Android emulator API %s, Chrome %s\n' \
    "$(adb -s "$serial" shell getprop ro.build.version.sdk | tr -d '\r')" "$browser_version"

download_index=https://googlechromelabs.github.io/chrome-for-testing
build=${browser_version%.*}
milestone=${browser_version%%.*}
# Match the Chrome build first. ChromeDriver supports matching milestones when
# Google publishes the corresponding Android build without a driver binary.
if ! version=$(curl --proto '=https' -fsSL "$download_index/latest-patch-versions-per-build.json" |
    jq -er --arg build "$build" '.builds[$build].version'); then
    version=$(curl --proto '=https' -fsSL "$download_index/latest-versions-per-milestone.json" |
        jq -er --arg milestone "$milestone" '.milestones[$milestone].version')
fi
[[ "$version" =~ ^[0-9]+\.[0-9]+\.[0-9]+\.[0-9]+$ ]]
[[ "$version" == "$milestone".* ]]
download="https://storage.googleapis.com/chrome-for-testing-public/$version/linux64/chromedriver-linux64.zip"
work=$(mktemp -d "${RUNNER_TEMP:-/tmp}/console-android.XXXXXX")
mapped=false
cleanup() {
    if "$mapped" && ! adb -s "$serial" reverse --remove "tcp:$port"; then
        echo 'The emulator did not remove the test-only reverse mapping' >&2
    fi
    rm -rf -- "$work"
}
trap cleanup EXIT
trap 'exit 130' INT
trap 'exit 143' TERM
curl --proto '=https' --proto-redir '=https' -fsSL --retry 2 "$download" -o "$work/chromedriver.zip"
sha256sum "$work/chromedriver.zip"
unzip -p "$work/chromedriver.zip" chromedriver-linux64/chromedriver > "$work/chromedriver"
chmod 0755 "$work/chromedriver"
export PATH="$work:$PATH"
chromedriver --version

revision=$(git -C "$app" rev-parse HEAD)
mkdir "$work/app"
git -C "$app" archive "$revision" | tar -xf - -C "$work/app"
app="$work/app"
cd "$app"
npm ci --ignore-scripts --no-audit --no-fund
npm run build
adb -s "$serial" reverse --no-rebind "tcp:$port" "tcp:$port"
mapped=true
RPT_ANDROID_SERIAL=$serial RPT_CONSOLE_FIXTURE_PORT=$port \
    node "$tools/qualify.mjs" android "$app" "$revision"
