# What a point measures

Each commit's package is packed as it would be published, installed into a copy of your benchmark harness, and run under valgrind on each runtime you choose, with its optimising compilers off. What valgrind counts doesn't depend on the machine, so a point measured today on one runner compares with one measured last month on another: a history can be backfilled over many runners at once, and nothing needs calibrating.

A point is what one scenario's measured run cost at one commit, counted by valgrind to the instruction across every thread the process runs, with V8's optimising compilers off: JavaScript runs in V8's Ignition interpreter and its Sparkplug baseline compiler only, and WebAssembly in its baseline compiler, Liftoff. It repeats on every run and every runner, on all the [runtimes and lines](USAGE.md#runtimes-versions-and-architectures), exactly or to within a few instructions in a million, but for code that creates errors on the SpiderMonkey shell (below). It is a figure to compare along one history, not a prediction of how long the code takes in production.

**Why JIT-compiled code can repeat.** What V8 does with JavaScript, its inline caches and type feedback, follows from the code and its inputs. What makes runs differ is time and threads, and the image takes those out: the optimising compilers are off, V8 runs with `--predictable` and fixed hash and random seeds, each thread reads a clock that advances a fixed step per read, young garbage is collected on the main thread (`--minor-ms`, under Limits below), and the process starts the same way every time, in a container of its own, with a process id of the same length. On arm64, valgrind emulates the processor's atomic loops rather than running them on the host, where an interrupt makes them loop again. CI simulates the same scenarios many times over on every image, on arm64 and x64, and fails if a cost differs by one instruction ([`test/repeats.test.ts`](../test/repeats.test.ts)).

**Runtimes.** `runtimes` lists the runtimes to simulate on, `node` by default. Each has a history and a page of its own: the first's at `performance/`, the others' at `performance/<runtime>.html`, such as `performance/deno.html`, linked from each other. Costs on one runtime never compare with another's, as they run different engines with different settings:

- **Node** and **Deno** run V8, with the same flags: Ignition and Sparkplug only, `--predictable`, `--single-threaded` and `--minor-ms`. Deno's simulation allocates with mimalloc rather than glibc's malloc, as glibc's left its heap laid out differently from run to run.
- **Bun** runs JavaScriptCore with its JIT off, so code runs in the LLInt interpreter only, with its concurrent and parallel GC off, fixed seeds, its real-time timers off and modules transpiled on the JavaScript thread. Bun allocates with an allocator of its own, built in and called by its own names, so unlike glibc's its work counts in a point.
- **workerd** runs V8 with the flags Node and Deno share. A measured run there can still sweep memory that earlier collections left, so a cost repeats but can jump between commits ([#15](https://github.com/TomStrepsil/simulated-benchmarks/issues/15)).
- **The SpiderMonkey shell** runs without Ion, its optimising compiler, and without helper threads: code runs in its interpreters and baseline compiler. As in Firefox, it doesn't record the stack each promise was made on, which Firefox does only while debugging. Creating an error does record its stack, at a cost that depends on where memory lands, so a scenario that makes many errors can differ between machines: by up to 1.3% in one that makes 200.
- **QuickJS** has only an interpreter, so runs as it is.

The harness, its build and each commit's install are the same for every runtime. Node, Deno and Bun resolve `node_modules` with their own export conditions and run TypeScript as it is; the others run a bundle made at each commit (see [Runtimes, versions and architectures](USAGE.md#runtimes-versions-and-architectures)).

**Instructions and cycles.** Instructions are an exact count. Cycles are an estimate from a simulated cache model, valgrind-codspeed's, not a measurement of real hardware.

**Limits:**

- Optimisation is off, so a change that speeds up the interpreter can shrink, vanish or reverse once TurboFan or Maglev (or, on Bun, JavaScriptCore's baseline, DFG and FTL tiers) optimise the code. Simulating with optimisation on isn't supported yet.
- On Node and Deno, young-generation garbage is collected by V8's minor mark-sweep collector, not the scavenger they use by default. GC cost is like for like along a history, but its share of a point isn't production's.
- Nothing checks your points against real hardware. [How far to trust a point](#how-far-to-trust-a-point) has how one package's compared.

Only the measured run is counted, not the warm-up, `setup` or `check`. The work done inside glibc's allocator (`malloc`, `free` and the like), or workerd's or SpiderMonkey's own, is left out, as it depends on the state of the allocator's free lists, while the calls themselves still count; so is the work inside glibc's formatted output (`snprintf` and the like), which V8 calls to format a line for each garbage collection, with a time in it, and one of Node 22's own lookups while it collects garbage, whose cost depends on where code lands in memory. The worker marks the measured run for valgrind by printing a line that the image turns into valgrind's own requests, or on Bun with CodSpeed's native hooks.

## How far to trust a point

A step in a history nearly always means the work your package causes changed. It doesn't mean your users will notice: a point counts unoptimised work, and the optimising compilers that run your code in production often remove the difference.

To see how often, 124 changes in one package, [replace-content-transformer](https://github.com/TomStrepsil/replace-content-transformer), were both simulated on Node 26 and timed on [Bencher](https://bencher.dev/docs/tutorial/bare-metal/)'s bare-metal runners, with V8's optimising compilers on, as in production. Those from commits with a change to find were timed again with them off, as in simulation:

| Simulated change | Scenarios | Confirmed with the compilers off | Confirmed with them on |
| --- | ---: | ---: | ---: |
| Over 15% | 13 | 13 | 13 |
| 0.5% to 15% | 44 | 33 | 7 |

With the compilers off, timing checks the simulation itself: it confirmed 46 of the 57 changes, with all 24 of those over 5%, and none went the other way. With them on, it shows how much of that work is left once optimised.

- **A large step is worth acting on.** Trust its direction, not its size: a 57% saving simulated was 25% in production's code. All 13 came from two commits, so take 15% as a rough guide.
- **A small step is a reason to look, not proof of a regression.** One of the 44 even went the other way in optimised code.
- **No step is good evidence that nothing changed, not a guarantee.** Of 67 changes simulated under 0.5%, one was real in optimised code, at 8%.

**Why JavaScript does this.** A JavaScript engine runs your code in two forms. At first, every call, closure, property read and short-lived object costs something each time. Code that runs often is then compiled again for the types it has seen, and much of that cost can go: a small function's code replaces the call to it, and an object that never leaves the function is never allocated. So tidying code into more functions can show as a regression here, and undoing it as a saving, when neither changes how fast it runs in production. In that package, one commit cost 14% more simulated and another saved 8%, and neither could be told from no change once optimised. But the same two commits' changes to a different scenario, of 5% to 6%, were real in production too. A point can't tell you which kind you have; timing can.

**What it can get wrong:** a step where nothing relevant changed. V8 sometimes compiles code in the middle of the measured run, and a commit can shift when. The worker is built to avoid it, but be suspicious of a step in a short scenario that the commit's changes don't explain.

**What it can miss:** what only optimised code does, such as a function V8 stops optimising; the garbage collector Node uses by default, and collection on other threads; waiting on files or the network; and anything your scenarios don't run.

### Beside a wall-clock benchmark

A wall-clock tool such as Bencher times your code as it really runs. Neither is simply the more reliable, as they answer different questions:

| | Simulated here | Timed on bare metal |
| --- | --- | --- |
| Answers | Did the work change, and at which commit? | Is it faster or slower in real time? |
| Code runs | Unoptimised | Optimised, as in production |
| Repeats | Exactly, or to within a few in a million | To about 1.5% here, over 8 jobs of 4 minutes |
| Compares across machines | Yes, on one architecture | Only on the same hardware |

Use this to find the commit, then time that commit and the one before it to decide whether it matters. [Accuracy](ACCURACY.md) has the method, every result and their limits.
