#!/usr/bin/env bash
# Installs Bun $1 from its GitHub release.
set -euo pipefail
case "$(dpkg --print-architecture)" in amd64) target=x64 ;; arm64) target=aarch64 ;; *) exit 1 ;; esac
curl -fsSL -o /tmp/bun.zip "https://github.com/oven-sh/bun/releases/download/bun-v$1/bun-linux-${target}.zip"
unzip -q -o /tmp/bun.zip -d /tmp/bun
mv "/tmp/bun/bun-linux-${target}/bun" /usr/local/bin/bun
rm -rf /tmp/bun /tmp/bun.zip
