#!/usr/bin/env bash
# Installs workerd $1, such as 1.20261217.1, from npm, and writes the config
# its worker runs from, whose compatibility date is the release's own: the
# clock in a simulation starts on that date too, as workerd refuses a
# compatibility date later than today.
set -euo pipefail
case "$(dpkg --print-architecture)" in amd64) arch=64 ;; arm64) arch=arm64 ;; *) exit 1 ;; esac
curl -fsSL "https://registry.npmjs.org/@cloudflare/workerd-linux-${arch}/-/workerd-linux-${arch}-$1.tgz" | tar -xz -C /tmp
mv /tmp/package/bin/workerd /usr/local/bin/workerd
rm -rf /tmp/package
here=$(dirname "$0")
echo "$1" > "$here/version"
release=${1#*.}
release=${release%%.*}
date="${release:0:4}-${release:4:2}-${release:6:2}"
date -u -d "$date" +%s > "$here/realtime-start"
# The V8 flags every V8 runtime shares, as Node's and Deno's adapters pass
# them, with --memory-pool-timeout=0, which workerd's V8 has.
flags=$(sed 's/.*/"&"/' "$here/../v8-flags" | paste -sd, -)
flags+=', "--memory-pool-timeout=0"'
sed -e "s/@COMPATIBILITY_DATE@/$date/" -e "s/@V8_FLAGS@/$flags/" "$here/workerd.capnp.in" > "$here/workerd.capnp"
