#!/usr/bin/env bash
# Builds QuickJS-ng $1's qjs from source into $2: its released binaries are
# linked statically, so neither the clock nor mark.so could be preloaded
# into them.
set -euo pipefail
apt-get update
apt-get install -y --no-install-recommends ca-certificates curl gcc g++ make cmake
curl -fsSL "https://github.com/quickjs-ng/quickjs/archive/refs/tags/v$1.tar.gz" | tar -xz -C /tmp
cmake -S "/tmp/quickjs-$1" -B /tmp/quickjs-build -DCMAKE_BUILD_TYPE=RelWithDebInfo
cmake --build /tmp/quickjs-build -j "$(nproc)" --target qjs_exe
cp /tmp/quickjs-build/qjs "$2/qjs"
