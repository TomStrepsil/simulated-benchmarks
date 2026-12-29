# shellcheck shell=bash disable=SC2034 # sourced by simulate, run-worker and describe
# Bun's adapter. Sourced, so it may use only bash's builtins: simulate starts
# no process before valgrind.

# No auto-install: the harness's node_modules is installed already.
native=(bun --no-install)
native_environment=()
simulated=("${native[@]}")
# JavaScriptCore's options, which Bun reads from BUN_JSC_ variables, for a
# cost that repeats: LLInt, its interpreter, only, as its baseline JIT
# doesn't repeat; the GC on the main thread, with no random scheduling; a
# fixed seed for Math.random; GC heuristics sized from a fixed RAM size, not
# the machine's. Bun's own timers in real time, which the clock doesn't fix,
# are off: its GC timer, and its allocator's purge of freed pages. Modules
# are transpiled on the JavaScript thread, not a pool of threads, whose
# allocations, a different number each run before the scenario starts, left
# blocks owned by other threads for the measured run to free.
simulated_environment=(
  BUN_JSC_useJIT=0
  BUN_JSC_useConcurrentGC=0
  BUN_JSC_useParallelMarkingConstraintSolver=0
  BUN_JSC_numberOfGCMarkers=1
  BUN_JSC_useStochasticMutatorScheduler=0
  BUN_JSC_forceWeakRandomSeed=1
  BUN_JSC_forcedWeakRandomSeed=1
  BUN_JSC_forceRAMSize=4294967296
  BUN_GC_TIMER_DISABLE=1
  MIMALLOC_PURGE_DELAY=-1
  BUN_FEATURE_FLAG_DISABLE_ASYNC_TRANSPILER=1
)
# Bun has its allocator built in.
simulated_preload=()
# Imported, not run as a file: Bun keeps the details of a file it's told to run
# on its stack throughout, and its GC, which looks for pointers there, takes the
# file's times for some, at a cost that depends on when the image was made.
worker=(-e 'import "/opt/simulated-benchmarks/runtime/main.mjs"')

runtime_version() {
  bun --version
}
