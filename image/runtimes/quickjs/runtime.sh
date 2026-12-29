# shellcheck shell=bash disable=SC2034 # sourced by simulate, run-worker and describe
# QuickJS's adapter, which loads a bundle: qjs has neither Node-API nor
# node_modules resolution. It has no JIT and collects cycles on allocation
# counts, so it repeats as it is. Sourced, so it may use only bash's
# builtins: simulate starts no process before valgrind.
native=(qjs)
native_environment=()
simulated=(qjs)
simulated_environment=()
simulated_preload=()
worker=(--module /bundle/worker.mjs)

runtime_version() {
  local version
  read -r version < /opt/simulated-benchmarks/runtime/version
  echo "$version"
}
