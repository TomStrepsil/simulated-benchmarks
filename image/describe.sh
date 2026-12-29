#!/usr/bin/env bash
# Prints what the simulator needs to know of the image, as JSON: its runtime
# adapter's declaration, the runtime's version, and valgrind's.
set -euo pipefail
# shellcheck source=runtimes/node/runtime.sh
source /opt/simulated-benchmarks/runtime/runtime.sh
printf '{"adapter":%s,"version":"%s","valgrind":"%s"}\n' "$(< /opt/simulated-benchmarks/runtime/adapter.json)" "$(runtime_version)" "$VALGRIND_CODSPEED_VERSION"
