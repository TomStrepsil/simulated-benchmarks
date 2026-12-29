#!/usr/bin/env bash
# Bundles the worker with the harness and the commit's package, for a runtime
# that loads a bundle, with the bundler's own Node: bundle.mjs says how.
set -euo pipefail
exec /opt/simulated-benchmarks/bundler/node /opt/simulated-benchmarks/bundle.mjs "$@"
