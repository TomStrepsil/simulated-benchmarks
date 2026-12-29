# Glossary

A package's benchmarks simulated at every commit under valgrind, so a cost repeats on any runner and a whole history can be charted.

## Measuring

**Harness**:
The directory, with its own `package.json`, whose entry module exports the benchmarks a history runs against each commit's package.

**Benchmark**:
A named set of scenarios with labels, exported by the harness.

**Scenario**:
One thing a benchmark measures: an untimed `setup`, a `run`, and an untimed `check`.

**Measured run**:
The one run of a scenario, after its warm-up, whose instructions make a point's cost.

**Entries**:
The package's subpaths the harness asks for, each loaded at every commit.

**Era**:
A shape of the package's exports, detected at a commit and bound onto the harness's one `Api`.

## Results

**Point**:
What one commit's scenarios cost on one runtime, under one key.

**Gap**:
A scenario with no cost at a commit, and why: invalid, unsupported or simulation-failed.

**Key**:
Everything that decides a cost: the image, the architecture, the runtime, the harness's files and dependencies, and the `prepare` hook. Points compare only within one key.

**Records**:
The points, package-unchanged markers and failures of one key, kept on the records branch.
