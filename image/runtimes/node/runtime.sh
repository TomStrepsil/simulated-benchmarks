# shellcheck shell=bash disable=SC2034 # sourced by simulate, run-worker and describe
# Node's adapter. Sourced, so it may use only bash's builtins: simulate starts
# no process before valgrind.

# V8's flags for a cost that repeats, which every V8 runtime shares
# (optimising compilers off, seeds fixed, every V8 thread's work on the main
# thread, young garbage collected by minor mark-sweep, not the scavenger),
# then those only this Node's V8 has, which install.sh probed.
mapfile -t v8_flags < /opt/simulated-benchmarks/v8-flags
mapfile -t -O "${#v8_flags[@]}" v8_flags < /opt/simulated-benchmarks/runtime/v8-flags

native=(node)
native_environment=()
simulated=(node --disable-wasm-trap-handler --v8-pool-size=1 "${v8_flags[@]}")
simulated_environment=()
simulated_preload=()
worker=(/opt/simulated-benchmarks/runtime/main.mjs)

runtime_version() {
  local version
  version=$(node --version)
  echo "${version#v}"
}
