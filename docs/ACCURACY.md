# Accuracy

Simulated changes checked against changes in real time, in December 2026. [How far to trust a point](MEASUREMENT.md#how-far-to-trust-a-point) has what to make of it.

**In short:**

- **Simulation measures unoptimised code well.** Of 57 changes it found, timing the same unoptimised code on bare metal confirmed 46 and contradicted none.
- **Large steps show in production's optimised code too, small ones mostly don't.** With the optimising compilers on, all 13 changes over 15% were confirmed, and 7 of the 44 between 0.5% and 15%.
- **No step nearly always means no change.** Of 67 scenarios simulated within 0.5%, one changed in optimised code.

## Method

- **What was compared.** Six pairs of neighbouring commits of [replace-content-transformer](https://github.com/TomStrepsil/replace-content-transformer), in 16 to 24 scenarios each, 124 in all. Four pairs were chosen as having a change in their simulated history, two as having none.
- **Simulated** as this action does, on Node 26.15.1, on arm64. A change is one of over 0.5% in cycles.
- **Timed** on [Bencher](https://bencher.dev/docs/tutorial/bare-metal/)'s bare-metal runners, on the same Node on x64 (an Intel Xeon at 3.2 GHz), calling the same `run` functions on the same packed commits. Each pair had 8 jobs of about 4 minutes, spread over about 2 to 3 hours. A job ran four processes, each timing the older commit, a second copy of it and the newer one in 20 ms slices, in an order that rotated.
- **A timed change is real** where the 95% interval of the newer commit over the older, across jobs, clears that of the second copy over the older. So the machine's own noise, measured in the same jobs, has to be beaten.
- **Timed again with V8's optimising compilers off**, as they are in simulation, for the four pairs with a change. That tells what the optimiser removes from what simulation gets wrong.

These rules were set before any result. The bands in the tables were chosen after. The timings are from 23 December, and the simulations were made again on 26 December with the worker as published. The jobs are in Bencher's public project, [simulated-benchmarks](https://bencher.dev/perf/simulated-benchmarks), under each pair's newer commit, such as `pair-f4cd0bb` and `pair-f4cd0bb-unoptimised`.

## Against unoptimised code

This is the check of the simulation itself: the same code, in the same compilers, on real hardware.

| Simulated change | Scenarios | Confirmed | Not confirmed | Opposite |
| --- | ---: | ---: | ---: | ---: |
| Over 15% | 13 | 13 | 0 | 0 |
| 0.5% to 15% | 44 | 33 | 11 | 0 |

- **Sizes agree closely too.** Over the 80 scenarios the simulated and timed changes, as logs, correlate at 0.99, and at 0.95 over the 44 small ones alone, where they differ by a median of 1.2 percentage points.
- **The 11 not confirmed were all under 5%.** Three of them, short streams simulated at about +1%, were timed at about −1%, though within the noise of the second copy, so they don't count as opposite.
- **What it missed was small.** Of the 23 scenarios simulated within 0.5%, 7 did change, by 0.3% to 2.3%.

## Against optimised code

This is what a package's users run, on all six pairs.

| Simulated change | Scenarios | Confirmed | Not confirmed | Opposite |
| --- | ---: | ---: | ---: | ---: |
| Over 15% | 13 | 13 | 0 | 0 |
| 0.5% to 15% | 44 | 7 | 36 | 1 |

- **Direction holds better than size.** The 13 large changes were timed at between 0.4 and 1.2 times their simulated size.
- **Small changes don't predict much.** Over the 44, the correlation falls from 0.95 with the compilers off to 0.30 with them on. In 19 of the 36 not confirmed, the timed interval excludes the simulated size, so the change shrank or went; in the other 17, 8 jobs couldn't tell.
- **The one opposite** was simulated at +4.9%, and timed at −4.3%.
- **The one missed**, of 67 simulated within 0.5%, was a short stream, simulated at +0.2% and timed at +8.4%.
- **The two pairs with no change** gave none by either method, in 44 scenarios, and simulated at 0.0% in each.

## Why optimised code can differ

JavaScript has no one speed. V8 first runs a function in its interpreter and baseline compiler, where each call, closure, property read and short-lived object costs something every time. Once the function is hot, its optimising compilers, Maglev and TurboFan, compile it again for the types it has seen. They can put a called function's code in place of the call, keep an object that never escapes off the heap, and drop repeated reads and checks. Simulation counts only the first kind of code, so that costs repeat.

So a point sees all the work in the code, including what the optimiser would remove. Two commits show it:

- **[`706459e`](https://github.com/TomStrepsil/replace-content-transformer/commit/706459e)** moved text handling that each search strategy had for itself into one shared module, which took more calls, and a closure per chunk.
- **[`f4cd0bb`](https://github.com/TomStrepsil/replace-content-transformer/commit/f4cd0bb)** took the closure and some of the calls out again.

| Commit | Scenario, in 16 KiB chunks | Simulated | Timed, compilers off | Timed, compilers on |
| --- | --- | ---: | ---: | ---: |
| `706459e` | String anchor, web stream | +13.7% | +10.9% | −0.8%, not real |
| `706459e` | Regular expression, web stream | +5.9% | +4.3% | +5.0% |
| `f4cd0bb` | String anchor, Node stream | −8.2% | −6.4% | +0.9%, not real |
| `f4cd0bb` | Regular expression, web stream | −4.8% | −5.9% | −6.0% |

Simulation was right about the work each time. For the string anchor, the optimiser removed it, so neither the regression nor its fix made a difference to users. For the regular expression, it didn't, and both did. Nothing in the simulated figures tells the two apart: only timing optimised code does, or simulating with optimisation on, which [isn't supported yet](https://github.com/TomStrepsil/simulated-benchmarks/issues/9).

A large step survives more often as it's usually more than calls and small objects: `647a6d9` sent one chunk per write rather than one per piece, so the streams themselves did less, and `98a98d7` added a promise and event listeners around each wait.

| Commit | Scenario | Simulated | Timed, compilers off | Timed, compilers on |
| --- | --- | ---: | ---: | ---: |
| `647a6d9` | String anchor, 16 KiB chunks | −77.9% | −76.3% | −62.3% |
| `647a6d9` | Regular expression, 1 KiB chunks | −57.0% | −50.7% | −25.4% |
| `98a98d7` | Lookahead, 1 KiB chunks | +60.3% | +75.2% | +35.5% |

## Repeating

All 11 commits were simulated twice, 4 scenarios at a time, on the same arm64 Mac. Of 224 costs, 209 were the same to the instruction. The other 15 differed by at most 2 instructions in a million, 14 of them in the scenarios with lookahead; why hasn't been found. The smallest step counted above is thousands of times larger.

## Limits of this evidence

- It is one package, which transforms text streams, on Node 26 alone. The other runtimes weren't timed.
- The 13 large changes come from two commits.
- Simulation was on arm64 and timing on x64, so some differences may be the architecture's.
- The timed code with the compilers off used V8's default garbage collection and threads, where simulation runs `--single-threaded --minor-ms`.
- How the worker warms up was changed in answer to the timings with the compilers off on the same four pairs, as the measured run had included one-off work: filling inline caches and compiling. So those timings aren't an independent check of it.
- With the compilers on, 8 jobs could tell a change of roughly 1.5% or more in the typical scenario, and 0.3% with them off. Smaller real changes count here as none.

## Every scenario

The timed changes in bold are real, by the rule above.

<details>
<summary>All 124 scenarios, pair by pair</summary>

**`b64c54e` to `f4cd0bb`**

| Scenario | Simulated | Compilers off | 95% interval | Compilers on | 95% interval |
| --- | ---: | ---: | --- | ---: | --- |
| string-anchor/web-text-transformer/serial 64 B chunks | −1.2% | **−0.7%** | −1.2% to −0.1% | −1.8% | −3.2% to −0.4% |
| string-anchor/web-text-transformer/serial 1 KiB chunks | −3.3% | **−2.4%** | −2.7% to −2.2% | +0.1% | −0.8% to +1.0% |
| string-anchor/web-text-transformer/serial 16 KiB chunks | −4.6% | **−3.5%** | −3.6% to −3.4% | +1.2% | −0.2% to +2.6% |
| string-anchor/web-text-transformer/serial short stream | −0.5% | **−2.1%** | −2.2% to −1.9% | −2.3% | −3.4% to −1.1% |
| regex/web-text-transformer/serial 64 B chunks | −1.3% | **−2.6%** | −3.0% to −2.1% | **−3.6%** | −5.1% to −2.1% |
| regex/web-text-transformer/serial 1 KiB chunks | −3.7% | **−4.7%** | −4.9% to −4.6% | **−5.0%** | −6.0% to −3.9% |
| regex/web-text-transformer/serial 16 KiB chunks | −4.8% | **−5.9%** | −6.2% to −5.6% | **−6.0%** | −6.4% to −5.6% |
| regex/web-text-transformer/serial short stream | +0.3% | **−2.0%** | −2.2% to −1.8% | −1.7% | −3.8% to +0.5% |
| string-anchor/node-transform/serial 64 B chunks | −2.9% | **−1.1%** | −1.6% to −0.6% | −1.4% | −3.2% to +0.3% |
| string-anchor/node-transform/serial 1 KiB chunks | −6.8% | **−4.8%** | −5.1% to −4.5% | −0.3% | −1.5% to +0.9% |
| string-anchor/node-transform/serial 16 KiB chunks | −8.2% | **−6.4%** | −7.2% to −5.6% | +0.9% | −0.6% to +2.3% |
| string-anchor/node-transform/serial short stream | −0.4% | −1.8% | −2.2% to −1.3% | +1.8% | −2.1% to +5.9% |
| balanced-pair/web-transformer/serial 64 B chunks | −1.1% | **−0.7%** | −1.0% to −0.5% | −0.9% | −1.7% to 0.0% |
| balanced-pair/web-transformer/serial 1 KiB chunks | −3.2% | **−1.9%** | −2.0% to −1.8% | −0.8% | −1.2% to −0.3% |
| balanced-pair/web-transformer/serial 16 KiB chunks | −4.3% | **−3.2%** | −3.6% to −2.8% | −0.1% | −1.1% to +1.0% |
| balanced-pair/web-transformer/serial short stream | −0.8% | **−2.1%** | −2.3% to −1.8% | −0.7% | −2.7% to +1.5% |
| string-anchor/web-text-transformer/lookahead 64 B chunks | −1.8% | −0.1% | −0.6% to +0.4% | +1.3% | −0.4% to +2.9% |
| string-anchor/web-text-transformer/lookahead 1 KiB chunks | −1.1% | −0.4% | −0.9% to +0.1% | +0.4% | −2.2% to +3.0% |
| string-anchor/web-text-transformer/lookahead 16 KiB chunks | −0.4% | −0.3% | −0.8% to +0.2% | +1.1% | −1.7% to +4.1% |
| string-anchor/web-text-transformer/lookahead short stream | −0.4% | **−2.3%** | −2.7% to −2.0% | +1.5% | −0.3% to +3.4% |
| string-anchor/web-stream/serial-promise 64 B chunks | −1.3% | **−1.1%** | −1.3% to −0.8% | 0.0% | −0.7% to +0.7% |
| string-anchor/web-stream/serial-promise 1 KiB chunks | −2.2% | **−3.2%** | −3.6% to −2.8% | −0.4% | −2.3% to +1.6% |
| string-anchor/web-stream/serial-promise 16 KiB chunks | −2.4% | **−3.4%** | −3.8% to −2.9% | −0.7% | −3.2% to +1.8% |
| string-anchor/web-stream/serial-promise short stream | −0.8% | −2.1% | −2.6% to −1.7% | +0.6% | −2.2% to +3.4% |

**`e1bb964` to `706459e`**

| Scenario | Simulated | Compilers off | 95% interval | Compilers on | 95% interval |
| --- | ---: | ---: | --- | ---: | --- |
| string-anchor/web-text-transformer/serial 64 B chunks | +3.0% | **+4.8%** | +4.1% to +5.5% | −0.3% | −1.6% to +1.1% |
| string-anchor/web-text-transformer/serial 1 KiB chunks | +9.6% | **+8.3%** | +8.0% to +8.5% | −0.8% | −3.1% to +1.5% |
| string-anchor/web-text-transformer/serial 16 KiB chunks | +13.7% | **+10.9%** | +10.7% to +11.1% | −0.8% | −2.6% to +1.1% |
| string-anchor/web-text-transformer/serial short stream | +1.2% | −1.0% | −1.2% to −0.7% | −1.8% | −3.6% to 0.0% |
| regex/web-text-transformer/serial 64 B chunks | +1.7% | +2.5% | +1.8% to +3.2% | **+4.7%** | +3.6% to +5.8% |
| regex/web-text-transformer/serial 1 KiB chunks | +4.6% | **+3.5%** | +3.0% to +4.0% | **+4.2%** | +3.5% to +4.9% |
| regex/web-text-transformer/serial 16 KiB chunks | +5.9% | **+4.3%** | +3.7% to +4.9% | **+5.0%** | +4.2% to +5.9% |
| regex/web-text-transformer/serial short stream | +0.4% | 0.0% | −0.3% to +0.3% | +2.8% | −0.1% to +5.8% |
| string-anchor/node-transform/serial 64 B chunks | +5.3% | **+6.4%** | +5.7% to +7.2% | −0.1% | −0.9% to +0.7% |
| string-anchor/node-transform/serial 1 KiB chunks | +10.4% | **+6.7%** | +6.2% to +7.1% | −0.9% | −2.0% to +0.1% |
| string-anchor/node-transform/serial 16 KiB chunks | +12.1% | **+7.9%** | +7.1% to +8.7% | −1.3% | −2.4% to −0.1% |
| string-anchor/node-transform/serial short stream | +1.2% | −0.9% | −1.0% to −0.8% | +0.8% | −1.6% to +3.2% |
| balanced-pair/web-transformer/serial 64 B chunks | +0.7% | **+2.9%** | +2.4% to +3.4% | −0.6% | −1.9% to +0.7% |
| balanced-pair/web-transformer/serial 1 KiB chunks | +3.5% | +2.8% | +2.3% to +3.2% | −1.6% | −3.0% to −0.1% |
| balanced-pair/web-transformer/serial 16 KiB chunks | +4.9% | +2.7% | +2.2% to +3.2% | **−4.3%** | −5.5% to −3.1% |
| balanced-pair/web-transformer/serial short stream | +0.2% | **+1.4%** | +1.3% to +1.5% | **+8.4%** | +5.8% to +11.0% |
| string-anchor/web-text-transformer/lookahead 64 B chunks | +2.7% | **+2.6%** | +2.2% to +3.0% | +1.5% | −1.5% to +4.6% |
| string-anchor/web-text-transformer/lookahead 1 KiB chunks | +2.0% | **+3.0%** | +2.5% to +3.5% | +1.4% | −1.3% to +4.2% |
| string-anchor/web-text-transformer/lookahead 16 KiB chunks | +1.2% | **+3.3%** | +2.9% to +3.7% | −0.5% | −3.2% to +2.2% |
| string-anchor/web-text-transformer/lookahead short stream | +0.7% | −0.7% | −1.0% to −0.4% | −0.1% | −2.2% to +2.1% |
| string-anchor/web-stream/serial-promise 64 B chunks | +2.1% | +2.9% | +2.5% to +3.4% | +1.7% | −0.2% to +3.6% |
| string-anchor/web-stream/serial-promise 1 KiB chunks | +3.2% | **+3.4%** | +2.6% to +4.2% | +1.6% | −0.4% to +3.7% |
| string-anchor/web-stream/serial-promise 16 KiB chunks | +3.5% | **+3.5%** | +2.7% to +4.4% | 0.0% | −1.4% to +1.4% |
| string-anchor/web-stream/serial-promise short stream | +1.3% | −0.2% | −0.6% to +0.2% | −0.5% | −2.1% to +1.1% |

**`356d861` to `647a6d9`**

| Scenario | Simulated | Compilers off | 95% interval | Compilers on | 95% interval |
| --- | ---: | ---: | --- | ---: | --- |
| string-anchor/web-text-transformer/serial 64 B chunks | −20.5% | **−18.6%** | −19.0% to −18.3% | **−23.8%** | −24.8% to −22.7% |
| string-anchor/web-text-transformer/serial 1 KiB chunks | −68.2% | **−64.6%** | −64.7% to −64.5% | **−55.2%** | −56.5% to −53.8% |
| string-anchor/web-text-transformer/serial 16 KiB chunks | −77.9% | **−76.3%** | −76.3% to −76.2% | **−62.3%** | −64.2% to −60.3% |
| string-anchor/web-text-transformer/serial short stream | −8.0% | **−7.6%** | −7.8% to −7.4% | **−5.7%** | −7.1% to −4.3% |
| regex/web-text-transformer/serial 64 B chunks | −18.7% | **−16.3%** | −16.6% to −16.1% | **−13.8%** | −14.7% to −12.8% |
| regex/web-text-transformer/serial 1 KiB chunks | −57.0% | **−50.7%** | −50.7% to −50.6% | **−25.4%** | −26.2% to −24.5% |
| regex/web-text-transformer/serial 16 KiB chunks | −64.0% | **−58.9%** | −59.0% to −58.9% | **−26.8%** | −27.2% to −26.4% |
| regex/web-text-transformer/serial short stream | −5.9% | **−5.4%** | −5.6% to −5.1% | −2.8% | −6.1% to +0.6% |
| string-anchor/node-transform/serial 64 B chunks | −28.6% | **−22.4%** | −23.0% to −21.8% | **−21.9%** | −22.8% to −20.9% |
| string-anchor/node-transform/serial 1 KiB chunks | −68.1% | **−68.1%** | −68.4% to −67.9% | **−55.2%** | −56.1% to −54.2% |
| string-anchor/node-transform/serial 16 KiB chunks | −73.6% | **−76.3%** | −76.5% to −76.1% | **−62.6%** | −63.7% to −61.5% |
| string-anchor/node-transform/serial short stream | −7.6% | **−4.8%** | −5.0% to −4.7% | −3.6% | −5.8% to −1.4% |
| string-anchor/web-text-transformer/lookahead 64 B chunks | −0.1% | −0.1% | −0.3% to +0.1% | −0.5% | −2.0% to +1.1% |
| string-anchor/web-text-transformer/lookahead 1 KiB chunks | 0.0% | **+0.7%** | +0.5% to +0.9% | −0.7% | −2.6% to +1.3% |
| string-anchor/web-text-transformer/lookahead 16 KiB chunks | 0.0% | **+1.0%** | +0.9% to +1.2% | −0.1% | −1.8% to +1.7% |
| string-anchor/web-text-transformer/lookahead short stream | 0.0% | −1.3% | −1.5% to −1.1% | −0.3% | −1.8% to +1.2% |

**`9c66258` to `98a98d7`**

| Scenario | Simulated | Compilers off | 95% interval | Compilers on | 95% interval |
| --- | ---: | ---: | --- | ---: | --- |
| string-anchor/web-text-transformer/serial 64 B chunks | 0.0% | +1.2% | +0.8% to +1.5% | −1.3% | −3.0% to +0.3% |
| string-anchor/web-text-transformer/serial 1 KiB chunks | 0.0% | **+0.3%** | +0.2% to +0.5% | −0.9% | −2.6% to +0.8% |
| string-anchor/web-text-transformer/serial 16 KiB chunks | 0.0% | 0.0% | −0.1% to +0.2% | −0.8% | −2.6% to +1.0% |
| string-anchor/web-text-transformer/serial short stream | 0.0% | −1.7% | −1.8% to −1.5% | −0.1% | −1.0% to +0.8% |
| regex/web-text-transformer/serial 64 B chunks | 0.0% | +0.6% | +0.4% to +0.8% | +0.3% | −0.9% to +1.4% |
| regex/web-text-transformer/serial 1 KiB chunks | 0.0% | −0.1% | −0.3% to +0.1% | +0.6% | −0.1% to +1.3% |
| regex/web-text-transformer/serial 16 KiB chunks | 0.0% | −0.3% | −0.5% to 0.0% | +0.4% | −0.7% to +1.5% |
| regex/web-text-transformer/serial short stream | 0.0% | −1.6% | −1.9% to −1.3% | +0.8% | −1.1% to +2.7% |
| string-anchor/node-transform/serial 64 B chunks | 0.0% | +0.9% | +0.5% to +1.2% | −1.3% | −4.2% to +1.6% |
| string-anchor/node-transform/serial 1 KiB chunks | 0.0% | +1.1% | +0.7% to +1.5% | +0.1% | −2.0% to +2.3% |
| string-anchor/node-transform/serial 16 KiB chunks | 0.0% | +1.2% | +0.7% to +1.7% | −1.2% | −3.1% to +0.7% |
| string-anchor/node-transform/serial short stream | 0.0% | +0.3% | 0.0% to +0.7% | −0.7% | −2.8% to +1.5% |
| string-anchor/web-text-transformer/lookahead 64 B chunks | +34.3% | **+46.9%** | +46.7% to +47.2% | **+25.6%** | +24.9% to +26.3% |
| string-anchor/web-text-transformer/lookahead 1 KiB chunks | +60.3% | **+75.2%** | +74.4% to +76.0% | **+35.5%** | +34.5% to +36.4% |
| string-anchor/web-text-transformer/lookahead 16 KiB chunks | +63.0% | **+79.1%** | +78.3% to +79.9% | **+37.5%** | +36.5% to +38.6% |
| string-anchor/web-text-transformer/lookahead short stream | +15.5% | **+17.8%** | +17.5% to +18.2% | **+16.8%** | +15.0% to +18.6% |

**`706459e` to `9d110ed`**

| Scenario | Simulated | Compilers off | 95% interval | Compilers on | 95% interval |
| --- | ---: | ---: | --- | ---: | --- |
| string-anchor/web-text-transformer/serial 64 B chunks | 0.0% |  |  | +0.3% | −0.9% to +1.6% |
| string-anchor/web-text-transformer/serial 1 KiB chunks | 0.0% |  |  | +0.6% | −1.0% to +2.3% |
| string-anchor/web-text-transformer/serial 16 KiB chunks | 0.0% |  |  | +0.5% | −1.1% to +2.2% |
| string-anchor/web-text-transformer/serial short stream | 0.0% |  |  | −1.2% | −2.2% to −0.3% |
| regex/web-text-transformer/serial 64 B chunks | 0.0% |  |  | +0.1% | −0.3% to +0.5% |
| regex/web-text-transformer/serial 1 KiB chunks | 0.0% |  |  | +0.3% | −0.6% to +1.1% |
| regex/web-text-transformer/serial 16 KiB chunks | 0.0% |  |  | +0.2% | −0.6% to +0.9% |
| regex/web-text-transformer/serial short stream | 0.0% |  |  | −1.7% | −3.8% to +0.4% |
| string-anchor/node-transform/serial 64 B chunks | 0.0% |  |  | −0.1% | −1.7% to +1.5% |
| string-anchor/node-transform/serial 1 KiB chunks | 0.0% |  |  | −0.1% | −1.3% to +1.2% |
| string-anchor/node-transform/serial 16 KiB chunks | 0.0% |  |  | +0.3% | −0.9% to +1.5% |
| string-anchor/node-transform/serial short stream | 0.0% |  |  | −1.1% | −4.6% to +2.5% |
| balanced-pair/web-transformer/serial 64 B chunks | 0.0% |  |  | −0.4% | −1.1% to +0.3% |
| balanced-pair/web-transformer/serial 1 KiB chunks | 0.0% |  |  | +0.4% | −0.8% to +1.7% |
| balanced-pair/web-transformer/serial 16 KiB chunks | 0.0% |  |  | +0.1% | −1.1% to +1.2% |
| balanced-pair/web-transformer/serial short stream | 0.0% |  |  | −1.2% | −3.7% to +1.4% |
| string-anchor/web-text-transformer/lookahead 64 B chunks | 0.0% |  |  | −0.3% | −1.4% to +1.0% |
| string-anchor/web-text-transformer/lookahead 1 KiB chunks | 0.0% |  |  | −0.9% | −2.6% to +0.7% |
| string-anchor/web-text-transformer/lookahead 16 KiB chunks | 0.0% |  |  | 0.0% | −1.8% to +1.9% |
| string-anchor/web-text-transformer/lookahead short stream | 0.0% |  |  | +0.2% | −2.6% to +3.0% |
| string-anchor/web-stream/serial-promise 64 B chunks | 0.0% |  |  | +0.7% | −0.1% to +1.5% |
| string-anchor/web-stream/serial-promise 1 KiB chunks | 0.0% |  |  | +0.9% | −0.7% to +2.5% |
| string-anchor/web-stream/serial-promise 16 KiB chunks | 0.0% |  |  | −0.9% | −2.9% to +1.1% |
| string-anchor/web-stream/serial-promise short stream | 0.0% |  |  | −0.6% | −2.5% to +1.3% |

**`90effba` to `f0821e1`**

| Scenario | Simulated | Compilers off | 95% interval | Compilers on | 95% interval |
| --- | ---: | ---: | --- | ---: | --- |
| string-anchor/web-text-transformer/serial 64 B chunks | 0.0% |  |  | −0.2% | −0.8% to +0.4% |
| string-anchor/web-text-transformer/serial 1 KiB chunks | 0.0% |  |  | −0.4% | −1.0% to +0.2% |
| string-anchor/web-text-transformer/serial 16 KiB chunks | 0.0% |  |  | −0.1% | −0.7% to +0.4% |
| string-anchor/web-text-transformer/serial short stream | 0.0% |  |  | −0.8% | −2.2% to +0.6% |
| regex/web-text-transformer/serial 64 B chunks | 0.0% |  |  | −0.2% | −1.2% to +0.8% |
| regex/web-text-transformer/serial 1 KiB chunks | 0.0% |  |  | 0.0% | −0.4% to +0.4% |
| regex/web-text-transformer/serial 16 KiB chunks | 0.0% |  |  | −0.2% | −0.5% to +0.1% |
| regex/web-text-transformer/serial short stream | 0.0% |  |  | −0.6% | −1.9% to +0.7% |
| string-anchor/node-transform/serial 64 B chunks | 0.0% |  |  | −0.7% | −1.7% to +0.3% |
| string-anchor/node-transform/serial 1 KiB chunks | 0.0% |  |  | 0.0% | −0.6% to +0.6% |
| string-anchor/node-transform/serial 16 KiB chunks | 0.0% |  |  | +0.2% | −0.2% to +0.6% |
| string-anchor/node-transform/serial short stream | 0.0% |  |  | 0.0% | −2.6% to +2.7% |
| balanced-pair/web-transformer/serial 64 B chunks | 0.0% |  |  | +0.3% | −0.9% to +1.5% |
| balanced-pair/web-transformer/serial 1 KiB chunks | 0.0% |  |  | −0.2% | −0.9% to +0.6% |
| balanced-pair/web-transformer/serial 16 KiB chunks | 0.0% |  |  | −0.4% | −1.0% to +0.3% |
| balanced-pair/web-transformer/serial short stream | 0.0% |  |  | −0.9% | −2.4% to +0.6% |
| string-anchor/web-text-transformer/lookahead 64 B chunks | 0.0% |  |  | +0.4% | −1.6% to +2.3% |
| string-anchor/web-text-transformer/lookahead 1 KiB chunks | 0.0% |  |  | +0.9% | −0.9% to +2.8% |
| string-anchor/web-text-transformer/lookahead 16 KiB chunks | 0.0% |  |  | +2.7% | +0.8% to +4.6% |
| string-anchor/web-text-transformer/lookahead short stream | 0.0% |  |  | +0.4% | −0.8% to +1.7% |

</details>
