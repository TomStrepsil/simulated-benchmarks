#!/usr/bin/env bash
# Installs Deno $1 from its GitHub release, with mimalloc, and records the V8
# flags its V8 has that others' don't, for runtime.sh.
set -euo pipefail
apt-get update
apt-get install -y --no-install-recommends libmimalloc2.0=2.1.2+ds-2
rm -rf /var/lib/apt/lists/*
case "$(dpkg --print-architecture)" in amd64) target=x86_64-unknown-linux-gnu ;; arm64) target=aarch64-unknown-linux-gnu ;; *) exit 1 ;; esac
curl -fsSL -o /tmp/deno.zip "https://github.com/denoland/deno/releases/download/v$1/deno-${target}.zip"
unzip -q -o /tmp/deno.zip -d /usr/local/bin
rm /tmp/deno.zip
here=$(dirname "$0")
if grep -q -- --memory-pool-timeout <<<"$(DENO_NO_UPDATE_CHECK=1 deno run --v8-flags=--help /dev/null 2>/dev/null || true)"; then echo --memory-pool-timeout=0; fi > "$here/v8-flags"
