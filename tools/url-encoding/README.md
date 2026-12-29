# Compare URL encoders on the site generator’s inputs

Run this from a full clone of [rat-stack](https://github.com/joelhooks/rat-stack) on Linux x64. Use Node 24.24.0, pnpm 11.29.0, [Blood 0.0.26](https://github.com/anomalyco/blood/releases/tag/v0.0.26), Clang with the wasm32 target, wasm-ld, GNU time and taskset. Set `BLOOD_CC` and `BLOOD_WASM_LD` to the compiler and linker paths if needed. The second round needs access to logical CPUs 0 through 7.

```sh
bash tools/url-encoding/run.sh
```

[The script](run.sh) builds the [Blood function](main.blood) in a temporary directory. It checks out [the public generator revision](https://github.com/joelhooks/rat-stack/tree/fcfb0bdf730ed8ad8e2a330b408642dfb4351e1f) there, installs its frozen dependencies and generates the site once. Its lockfile provides workerd. The script removes the temporary files on exit. The site build has no dependency on Blood.

## What to check

- [Capture](capture.ts) records each call to [encodeUrl](https://github.com/joelhooks/rat-stack/blob/fcfb0bdf730ed8ad8e2a330b408642dfb4351e1f/apps/site/scripts/markdown-html.ts#L71-L109) in memory, including repeats. [The driver](measure.ts) takes the original function and its constants directly from that revision. Both runtimes get the same strings in the same order.
- [The synthetic fixtures and byte comparisons](bench.ts) exercise pairs of ASCII characters, existing escapes, malformed escapes, Unicode, isolated UTF-16 surrogates and a long string. Each runtime compares the bytes of every result from [tuned TypeScript](tuned.ts) and WASM with the original before timing. A mismatch stops the run. Only the generator inputs enter the timings.
- [The package](package.blood) declares `caps: []`. The host checks `WebAssembly.Module.imports(module).length === 0` before instantiation. Each call writes UTF-8 into reusable linear memory and decodes a view of the output. The two transfers and the WASM call count toward the time. TypeScript can return the input string directly.
- Each sample starts a new process. Cold measures setup and the first pass with the inputs already loaded. [Node](node.ts) compiles the module from bytes. [Local workerd](worker.capnp) supplies a precompiled binding. Both instantiate on first use. Process launch, disk reads, site generation and the parity checks are outside the clock.
- After one more untimed pass, warm measures a batch of 16 passes divided by 16. This reduces the effect of workerd’s coarse clock. Each timed pass consumes the output lengths. GNU time measures peak resident memory for the entire child, including startup, inputs and both phases.
- Each round runs current, tuned, WASM, WASM, tuned, current twice. Removing any one implementation leaves two A B B A blocks. The driver prints the one-minute host load at each start. It reports the median and range for each implementation. Take the larger of the two half-ranges divided by their respective medians. Compare the absolute median difference divided by the tuned median to that noise floor. This describes the observed spread.

## Run on December 29, 2026

Linux x64, AMD Ryzen Threadripper PRO 9985WX. The default process saw 80 logical CPUs. The second round used `taskset -c 0-7`. Node 24.24.0, pnpm 11.29.0, workerd 1.20261026.1 (compatibility date 2026-05-28 with `nodejs_compat`). Blood 0.0.26 reported compiler `9278c48e` and store `33f2e756`. The build used `--target wasm32-unknown-unknown --emit cdylib --opt 3`, Clang 23.1.3 and LLD 23.1.3. **Blood warned that this Clang version can miscompile vectorized loops at high optimization.** The output comparisons establish agreement only on these inputs. Prefer a fixed compiler when repeating the experiment and record its version.

Both runtimes matched on 16,521 calls and 18,233 synthetic cases. All 16,521 outputs were unchanged. The [quick check](tuned.ts) returned 16,403 strings immediately. WASM handled 924,500 bytes in and 924,500 bytes out per pass. All timed processes exited successfully.

- Input JSON SHA-256 `8696d8bcc0c21250845c9c29cded43033d4b1a6095bf9b777cb7e8ee51d439ca`
- Module SHA-256 `0fd625c2ba2909fad640429359d10c803bc2e175f92c7001bc31b9aa00c44fcf`

### Medians and ranges

Each cell gives the median followed by the minimum and maximum. The last two columns compare WASM with tuned TypeScript. Times are milliseconds per pass. RSS is peak KiB per process. Percentages use unrounded observations.

| Runtime and CPUs | Metric | Current | Tuned | WASM | Difference | Floor |
| --- | --- | --- | --- | --- | --- | --- |
| Node 80 | cold | 30.331 (29.907–33.685) | 2.059 (1.747–2.647) | 7.683 (6.683–9.601) | +273.1% | 21.9% |
| Node 80 | warm | 25.923 (25.456–27.088) | 1.008 (0.890–1.141) | 3.276 (3.099–3.405) | +224.9% | 12.4% |
| Node 80 | RSS | 80766 (77896–87480) | 80880 (77644–85360) | 83052 (81708–84040) | +2.7% | 4.8% |
| workerd 80 | cold | 25.000 (23.000–30.000) | 2.000 (2.000–2.000) | 8.000 (7.000–9.000) | +300.0% | 12.5% |
| workerd 80 | warm | 20.813 (20.250–25.375) | 1.094 (1.000–1.188) | 4.594 (4.500–5.000) | +320.0% | 8.6% |
| workerd 80 | RSS | 66966 (65364–69692) | 67364 (66520–72556) | 67882 (67180–69588) | +0.8% | 4.5% |
| Node 8 | cold | 28.291 (27.835–30.248) | 1.866 (1.660–2.156) | 6.423 (6.041–6.564) | +244.2% | 13.3% |
| Node 8 | warm | 26.539 (25.447–27.297) | 1.009 (0.938–1.083) | 3.299 (3.193–3.531) | +227.1% | 7.2% |
| Node 8 | RSS | 85586 (85000–86448) | 86626 (82616–88348) | 86104 (84400–87180) | -0.6% | 3.3% |
| workerd 8 | cold | 24.500 (22.000–28.000) | 2.000 (1.000–2.000) | 7.500 (7.000–8.000) | +275.0% | 25.0% |
| workerd 8 | warm | 21.500 (20.125–25.688) | 1.031 (0.938–1.063) | 4.781 (4.688–5.063) | +363.6% | 6.1% |
| workerd 8 | RSS | 69724 (65356–70580) | 68088 (66468–69960) | 71062 (69568–71776) | +4.4% | 2.6% |

The time gaps cleared the floor in both rounds. The default RSS differences fell inside the floor. With eight CPUs only workerd’s RSS difference cleared it. The process measurements give no consistent memory advantage across settings.

### Individual observations

Read each group from top to bottom in execution order. Each row gives the load, cold and warm milliseconds, and peak KiB for one fresh process.

#### Node 80

```text
Encoder   Load   Cold ms   Warm ms   Peak KiB
current  20.35    29.907    26.236      78812
tuned    20.35     1.747     1.141      77644
wasm     20.35     7.870     3.405      81708
wasm     20.35     6.683     3.099      83424
tuned    20.35     2.074     1.010      78240
current  20.35    30.024    27.088      87480
current  20.35    33.685    25.609      77896
tuned    20.35     2.044     0.890      85360
wasm     20.35     7.497     3.363      82680
wasm     20.35     9.601     3.189      84040
tuned    20.35     2.647     1.006      83520
current  20.35    30.638    25.456      82720
```

#### workerd 80

```text
Encoder   Load   Cold ms   Warm ms   Peak KiB
current  19.60    30.000    25.375      65364
tuned    19.60     2.000     1.125      66520
wasm     19.60     7.000     4.500      69588
wasm     19.60     8.000     4.625      67392
tuned    19.60     2.000     1.063      72556
current  19.60    25.000    20.250      66724
current  19.60    23.000    20.750      69692
tuned    19.60     2.000     1.000      66604
wasm     19.60     9.000     5.000      67180
wasm     19.60     8.000     4.563      68372
tuned    19.60     2.000     1.188      68124
current  19.60    25.000    20.875      67208
```

#### Node 8

```text
Encoder   Load   Cold ms   Warm ms   Peak KiB
current  19.60    27.838    26.267      85352
tuned    19.60     1.660     1.049      86952
wasm     19.60     6.041     3.193      87132
wasm     19.60     6.564     3.531      87180
tuned    19.60     1.833     0.969      88348
current  19.60    27.835    25.447      86448
current  19.60    30.248    27.297      85000
tuned    19.60     2.156     1.083      82616
wasm     19.60     6.326     3.260      84400
wasm     19.32     6.520     3.338      85076
tuned    19.32     1.899     0.938      86300
current  19.32    28.744    26.812      85820
```

#### workerd 8

```text
Encoder   Load   Cold ms   Warm ms   Peak KiB
current  19.32    28.000    25.688      70580
tuned    19.32     2.000     1.063      66684
wasm     19.32     7.000     4.688      71492
wasm     19.32     8.000     5.063      69568
tuned    19.32     1.000     1.063      69492
current  19.32    25.000    22.625      69528
current  19.32    22.000    20.125      69920
tuned    19.32     2.000     0.938      69960
wasm     19.32     7.000     4.688      70632
wasm     19.32     8.000     4.875      71776
tuned    19.32     2.000     1.000      66468
current  19.32    24.000    20.375      65356
```
