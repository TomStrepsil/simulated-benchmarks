#!/usr/bin/env bash
# Installs the qjs build.sh built, QuickJS-ng $1.
set -euo pipefail
here=$(dirname "$0")
mv "$here/build/qjs" /usr/local/bin/qjs
echo "$1" > "$here/version"
