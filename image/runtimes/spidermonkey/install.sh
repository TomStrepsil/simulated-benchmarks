#!/usr/bin/env bash
# Installs SpiderMonkey's shell from Firefox $1's release, such as 162.0.
set -euo pipefail
case "$(dpkg --print-architecture)" in amd64) arch=x86_64 ;; arm64) arch=aarch64 ;; *) exit 1 ;; esac
curl -fsSL -o /tmp/jsshell.zip "https://archive.mozilla.org/pub/firefox/releases/$1/jsshell/jsshell-linux-${arch}.zip"
mkdir -p /opt/spidermonkey
unzip -q -o /tmp/jsshell.zip -d /opt/spidermonkey
rm /tmp/jsshell.zip
