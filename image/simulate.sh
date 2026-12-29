#!/usr/bin/env bash
# Simulates the worker on the image's runtime under callgrind, writing
# callgrind's output to $1. The request is in the environment, and the
# worker's result lines go to standard output.
#
# Each simulation runs in a container of its own, and this script uses only
# bash's builtins until it starts valgrind, so the runtime's process id always
# has two digits: V8 formats it into every GC's trace line, so a longer one
# costs more. The runtime's adapter, runtime.sh, says how to run it so that a
# cost repeats.
set -euo pipefail

out=$1
callgrind_out=/tmp/${out##*/}

# shellcheck source=runtimes/node/runtime.sh
source /opt/simulated-benchmarks/runtime/runtime.sh

# shellcheck disable=SC2054 # the caches' geometries are comma-separated
valgrind_flags=(
  -q --tool=callgrind --instr-atstart=no --separate-threads=no --combine-dumps=yes
  --cache-sim=yes --I1=32768,8,64 --D1=32768,8,64 --LL=8388608,16,64 --cycle-estimation=yes
  --deterministic-rng=yes --collect-systime=nsec --read-inline-info=yes --compress-strings=no
)
# Arm64's atomics without LSE, as valgrind runs them, are load-exclusive and
# store-exclusive loops, whose store fails, and loops again, when the host
# takes an interrupt between the two. Valgrind's fallback emulation doesn't
# use the host's exclusive monitor, so they loop the same every run.
if [[ $HOSTTYPE == aarch64 ]]; then
  valgrind_flags+=(--sim-hints=fallback-llsc)
fi

if ((${#simulated_environment[@]} > 0)); then export "${simulated_environment[@]}"; fi
# The clock, then mark.so, which turns the worker's marker lines into
# callgrind's requests: after the clock, so that the clock's sleeps call it.
preload=/opt/simulated-benchmarks/clock.so:/opt/simulated-benchmarks/mark.so
for library in "${simulated_preload[@]}"; do preload+=":$library"; done
# Docker's own start of the container uses up from 5 to 8 ids or more, so this uses up the rest of those with one digit.
while : & (($! < 10)); do :; done
wait
status=0
LD_PRELOAD=$preload setarch "$HOSTTYPE" --addr-no-randomize valgrind \
  "${valgrind_flags[@]}" --callgrind-out-file="$callgrind_out" --log-file="$out.log" \
  "${simulated[@]}" "${worker[@]}" || status=$?
if [ -e "$callgrind_out" ]; then mv "$callgrind_out" "$out"; fi
exit "$status"
