#!/bin/sh
# Trust a vendor key only for this build-time repository and installation.
set -eu

uri=$1
suite=$2
key_url=$3
fingerprint=$4
package=$5
key=/etc/apt/keyrings/rpt-console-vendor.asc
source=/etc/apt/sources.list.d/rpt-console-vendor.sources

mkdir -p /etc/apt/keyrings
curl --proto '=https' -fsSL "$key_url" -o "$key"
chmod 0644 "$key"
printf '%s\n' 'Types: deb' "URIs: $uri" "Suites: $suite" 'Components: main' \
    "Architectures: $(dpkg --print-architecture)" "Signed-By: $key $fingerprint" \
    > "$source"
apt-get update
DEBIAN_FRONTEND=noninteractive apt-get install -y --no-install-recommends "$package"
# Chrome and Edge can create automatic-update sources during installation.
rm -f "$source" "$key" /etc/apt/sources.list.d/google-chrome.list \
    /etc/apt/sources.list.d/microsoft-edge.list
rm -rf /var/lib/apt/lists/*
