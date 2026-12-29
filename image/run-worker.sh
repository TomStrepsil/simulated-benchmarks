#!/usr/bin/env bash
# Runs the worker natively on the image's runtime, for a check: the request is
# in the environment, and the worker's result lines go to standard output.
set -euo pipefail
# shellcheck source=runtimes/node/runtime.sh
source /opt/simulated-benchmarks/runtime/runtime.sh
if ((${#native_environment[@]} > 0)); then export "${native_environment[@]}"; fi
# mark.so makes standard output line-buffered, so each result line reaches
# the simulator as it's printed.
LD_PRELOAD=/opt/simulated-benchmarks/mark.so exec "${native[@]}" "${worker[@]}"
