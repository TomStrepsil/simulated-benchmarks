# shellcheck shell=bash disable=SC2034 # sourced by simulate, run-worker and describe
# Deno's adapter. Sourced, so it may use only bash's builtins: simulate starts
# no process before valgrind.

# The V8 flags every V8 runtime shares, as Node's adapter passes them, then
# those only this Deno's V8 has, which install.sh probed; but Node's own
# --v8-pool-size and --disable-wasm-trap-handler.
mapfile -t v8_flags < /opt/simulated-benchmarks/v8-flags
mapfile -t -O "${#v8_flags[@]}" v8_flags < /opt/simulated-benchmarks/runtime/v8-flags

# Every permission, as Node and Bun have them; the harness's node_modules as
# it is installed, resolved as Node resolves it; no lockfile written; no
# update check, which runs on threads of its own and reaches the network.
deno_run=(deno run --allow-all --node-modules-dir=manual --no-lock --quiet)
native=("${deno_run[@]}")
native_environment=(DENO_NO_UPDATE_CHECK=1 DENO_NO_PROMPT=1)
printf -v v8_flag_list "%s," "${v8_flags[@]}"
simulated=("${deno_run[@]}" "--v8-flags=${v8_flag_list%,}")
# tokio, which Deno runs on, keeps an idle thread of its pool waiting 10 s at
# a time, in real time, so whether one woke in the measured run varied: a wait
# that long never ends, so an idle thread sleeps until there's work for it.
simulated_environment=("${native_environment[@]}" MIMALLOC_PURGE_DELAY=-1 SIMULATED_BENCHMARKS_ENDLESS_WAIT_NS=9000000000)
# Deno analyses modules on tokio's threads while the JavaScript thread runs,
# and under glibc's malloc, whose threads share free chunks, the JavaScript
# thread's heap is laid out a little differently from run to run by the time
# a scenario runs, so V8's memsets and frees there, as it collects garbage,
# cost a few instructions more or less. mimalloc gives each thread a heap of
# its own, each size of block at fixed offsets in its pages. Its timer that
# returns memory runs in real time, which the clock doesn't fix, so it never
# does, as in Bun.
simulated_preload=("/usr/lib/$HOSTTYPE-linux-gnu/libmimalloc.so.2")
worker=(/opt/simulated-benchmarks/runtime/main.mjs)

runtime_version() {
  local version
  version=$(DENO_NO_UPDATE_CHECK=1 deno --version)
  version=${version%%$'\n'*}
  version=${version#deno }
  echo "${version%% *}"
}
