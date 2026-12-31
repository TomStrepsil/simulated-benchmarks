# Accuracy

Simulated changes checked against timed ones, in December 2026. [How far to trust a point](measurement.md#how-far-to-trust-a-point) has what to make of it.

13 pairs of commits, from [replace-content-transformer](https://github.com/TomStrepsil/replace-content-transformer) and [regex-partial-match](https://github.com/TomStrepsil/regex-partial-match), were simulated on arm64 and timed on [Bencher](https://bencher.dev/docs/tutorial/bare-metal/)'s x64 bare metal, running the same benchmarks on the same Node 26. That gives 394 scenarios, of which 178 changed when simulated:

| Simulated change | Scenarios | Confirmed, compilers off | Confirmed, compilers on | Timed size, off | Timed size, on |
| --- | ---: | ---: | ---: | ---: | ---: |
| Over 50% | 36 | 36 | 36 | 1.04 | 0.70 |
| 15% to 50% | 31 | 31 | 30 | 1.13 | 0.53 |
| 5% to 15% | 46 | 45 | 36 | 0.90 | 0.62 |
| 0.5% to 5% | 65 | 46 | 20 | 1.08 | 0.56 |

Timed size is the median share of the simulated change that was timed, as logs, so 1 is the same size.

- **With V8's optimising compilers off, as in simulation**, timing checks the simulation itself. It confirmed 158 of the 178, contradicted none, and gave about the same sizes on another architecture.
- **With them on, as in production**, direction holds and size doesn't: one change went the other way, of under 5%, and most shrank.
- **Small changes depend on the package.** With the compilers on, 34 of 35 changes of 5% to 15% were confirmed in regex-partial-match, and 2 of 11 in replace-content-transformer.
- **It misses what only optimised code does.** Of 216 scenarios simulated as unchanged, 12 did change with the compilers on. Eight were in [one commit](https://github.com/TomStrepsil/regex-partial-match/commit/d785b9e), 3% to 7% slower, and at most 0.9% with them off ([four of them on Bencher](https://bencher.dev/perf/simulated-benchmarks?branches=01a2c259-667c-7258-b0fe-aab131f7a579&testbeds=01a29dc3-8d40-723c-986a-c3362af135bd&benchmarks=01a2c255-7a25-743e-be6e-fe6c8befc52b,01a2c255-7a25-743e-be6e-fe6f561f1f1c,01a2c255-7a25-743e-be6e-fe72de1f249e,01a2c255-7a26-7100-9729-fec15b355c25&measures=01a29dc4-296f-779f-b928-a5bd10c7c64b&start_time=1798545600000&end_time=1798588800000), where 1.05 is 5% slower).

## Method

- **Timing.** Each pair had 8 jobs of about 4 minutes. A job timed the older commit, a second copy of it and the newer one by turns, in 20 ms slices. The compilers were on for all 13 pairs, and off as well for all but two with no simulated change.
- **A timed change is real** where its 95% interval across jobs clears zero and that of the second copy. A simulated one is over 0.5%. Both rules were set before any result, and the bands after.

## Check it yourself

The [`accuracy-2026-12` release](https://github.com/TomStrepsil/simulated-benchmarks/releases/tag/accuracy-2026-12) has every timing, simulated cost and benchmark, and a table of every scenario. To work out the figures again, from a checkout of this repository:

```sh
curl -LO https://github.com/TomStrepsil/simulated-benchmarks/releases/download/accuracy-2026-12/accuracy-2026-12.tar.gz
echo "bb0c0d91679bd83e7e6349b0bdcbf8ccd174e4b5b24eb2071a4267a2790ade64  accuracy-2026-12.tar.gz" | shasum -a 256 -c
tar xzf accuracy-2026-12.tar.gz
node scripts/check-accuracy.ts accuracy-2026-12
```

Add `--bencher` to check the timings against [Bencher's public reports](https://api.bencher.dev/v0/projects/simulated-benchmarks/reports) too.

## Limits

- Both packages are by this project's author, and work on text. Only Node 26 was timed.
- Most pairs were picked for a large simulated change, so these aren't the rates for a typical commit.
- How the worker warms up was tuned on replace-content-transformer's timings. regex-partial-match's came after, so they're the independent check.
- With the compilers off, timings differ by a few percent even between copies of one package: 43 of the 172 scenarios simulated as unchanged count as changed, by 5.4% at most.

## Beside a wall-clock history

regex-partial-match also has a history timed with [mitata](https://github.com/evanwashere/mitata) on GitHub's shared runners. Of the changes over 5% above, 65 can be compared with it. It confirmed 39, where Bencher confirmed 63. The rest were lost in noise, but for one that went the other way: where the package hadn't changed, 1 figure in 20 moved by over 22%.

That's the shared runner more than mitata, which can still compare two commits side by side on a quiet machine.
