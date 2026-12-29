#!/usr/bin/env bash
# Installs Node $1 from nodejs.org, and records the V8 flags its V8 has that
# others' don't, for runtime.sh.
set -euo pipefail
case "$(dpkg --print-architecture)" in amd64) arch=x64 ;; arm64) arch=arm64 ;; *) exit 1 ;; esac
curl -fsSL "https://nodejs.org/dist/v$1/node-v$1-linux-${arch}.tar.xz" | tar -xJ -C /usr/local --strip-components=1
here=$(dirname "$0")
# --memory-pool-timeout=0 for a V8 that has it: Node 22's and 24's refuse it.
if grep -q -- --memory-pool-timeout <<<"$(node --v8-options)"; then echo --memory-pool-timeout=0; fi > "$here/v8-flags"
