#!/bin/sh
# Run an exact app commit in the chosen disposable Linux browser image.
set -eu

browser=$1
app=$(realpath "$2")
image=$3
tools=$(CDPATH='' cd -- "$(dirname -- "$0")" && pwd)
case "$browser" in chrome|edge|firefox) ;; *) echo 'Expected chrome, edge or firefox' >&2; exit 2 ;; esac
revision=$(git -C "$app" rev-parse HEAD)
pulled=$(docker image pull "$image")
printf '%s\n' "$pulled" >&2
digest=$(printf '%s\n' "$pulled" | sed -n 's/^Digest: //p')
case "$digest" in sha256:*) ;; *) echo 'Could not resolve image digest' >&2; exit 1 ;; esac

git -C "$app" archive "$revision" | docker run --rm --init --interactive \
    --label rpt_advanced_console.test=true \
    --cpus=1 --memory=640m --memory-swap=640m --pids-limit=256 \
    --shm-size=128m --tmpfs /work:rw,exec,size=512m --tmpfs /tmp:rw,exec,size=256m \
    --mount "type=bind,src=$tools,dst=/browser-tools,readonly" \
    --env HOME=/work --env CI=true --workdir /work "$image@$digest" \
    sh -ec '
        tar -xf -
        npm ci --cache /tmp/console-npm-cache --ignore-scripts --no-audit --no-fund
        rm -rf -- /tmp/console-npm-cache
        npm run build
        case $1 in
            chrome) google-chrome --version; export RPT_CONSOLE_BROWSER=/usr/bin/google-chrome ;;
            edge) microsoft-edge --version; export RPT_CONSOLE_BROWSER=/usr/bin/microsoft-edge ;;
            firefox)
                firefox-esr --version
                exec node /browser-tools/qualify.mjs firefox /work "$2"
                ;;
        esac
        cp /browser-tools/playwright.static.config.mjs .
        cp -a dist /tmp/console-test-site
        node_modules/.bin/esbuild test/browser/reader.js --bundle --platform=browser --format=esm \
            --outfile=/tmp/console-test-site/test/browser/reader.js
        npm run test:e2e -- --config playwright.static.config.mjs --workers=1
    ' sh "$browser" "$revision"
