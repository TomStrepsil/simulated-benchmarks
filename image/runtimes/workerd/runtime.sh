# shellcheck shell=bash disable=SC2034 # sourced by simulate, run-worker and describe
# workerd's adapter, which loads a bundle: workerd has neither Node-API nor
# node_modules resolution, so the worker is bundled with the harness and the
# package for its export conditions, and runs from the config beside it.
# Sourced, so it may use only bash's builtins: simulate starts no process
# before valgrind.
read -r realtime_start < /opt/simulated-benchmarks/runtime/realtime-start
native=(workerd test /bundle/workerd.capnp)
native_environment=()
simulated=("${native[@]}")
worker=()
# The clock on the release's date, which the config's compatibility date is.
# tcmalloc, built into workerd, releases memory on a thread that sleeps a
# second between passes, in real time, so whether a pass landed in the
# measured run varied: a sleep that long never ends, so the thread makes
# its one pass as workerd starts.
simulated_environment=(
  SIMULATED_BENCHMARKS_REALTIME_START_S="$realtime_start"
  SIMULATED_BENCHMARKS_ENDLESS_SLEEP_NS=1000000000
)
simulated_preload=()

runtime_version() {
  local version
  read -r version < /opt/simulated-benchmarks/runtime/version
  echo "$version"
}
