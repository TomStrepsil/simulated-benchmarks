# shellcheck shell=bash disable=SC2034 # sourced by simulate, run-worker and describe
# SpiderMonkey's shell's adapter, which loads a bundle: the shell has neither
# Node-API nor node_modules resolution. Sourced, so it may use only bash's
# builtins: simulate starts no process before valgrind.
native=(/opt/spidermonkey/js)
# The shell's libraries are beside it.
native_environment=(LD_LIBRARY_PATH=/opt/spidermonkey)
# For a cost that repeats: no helper threads, so compilation and GC run on
# the main thread; no Ion, its optimising compiler, as V8's are off for
# Node; garbage collected whole, not in slices on time budgets; no stack
# captured for each promise but while debugging, as in Firefox, as each frame is
# looked up in a table hashed by address, so its collisions depend on where
# memory lands, which differs between hosts. The interpreters and baseline
# compiler tier up on counts, not time.
simulated=(/opt/spidermonkey/js --no-threads --no-ion --no-incremental-gc --no-parallel-marking --async-stacks-capture-debuggee-only)
simulated_environment=("${native_environment[@]}")
simulated_preload=()
worker=(-m /bundle/worker.mjs)

runtime_version() {
  local version
  version=$(LD_LIBRARY_PATH=/opt/spidermonkey /opt/spidermonkey/js --version)
  echo "${version#JavaScript-C}"
}
