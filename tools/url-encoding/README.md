# Compare URL encoders on the site generator’s inputs

Run this from a full clone of [rat-stack](https://github.com/joelhooks/rat-stack) on Linux x64. Use Node 24.24.0, pnpm 11.29.0, [Blood 0.0.26](https://github.com/anomalyco/blood/releases/tag/v0.0.26), Clang with the wasm32 target, wasm-ld, GNU time and taskset. Set `BLOOD_CC` and `BLOOD_WASM_LD` to the compiler and linker paths if needed. The second round needs access to logical CPUs 0 through 7.

```sh
bash tools/url-encoding/run.sh
```

[The script](run.sh) builds the [Blood function](main.blood) in a temporary directory. It checks out [the public generator revision](https://github.com/joelhooks/rat-stack/tree/fcfb0bdf730ed8ad8e2a330b408642dfb4351e1f) there, installs its frozen dependencies and generates the site once. Its lockfile provides workerd. The script removes the temporary files on exit. The site build has no dependency on Blood.

## What to check

- [Capture](capture.ts) records each call to [encodeUrl](https://github.com/joelhooks/rat-stack/blob/fcfb0bdf730ed8ad8e2a330b408642dfb4351e1f/apps/site/scripts/markdown-html.ts#L71-L109) in memory, including repeats. [The driver](measure.ts) takes the original function and its constants directly from that revision. Both runtimes get the same strings in the same order.
- [The synthetic fixtures and byte comparisons](bench.ts) exercise pairs of ASCII characters, existing escapes, malformed escapes, Unicode, isolated UTF-16 surrogates and a long string. Each runtime tests [TypeScript](tuned.ts) and WASM with and without the same quick check. Before timing it compares every result byte for byte with the original. A mismatch stops the run. Only the generator inputs enter the timings.
- [The package](package.blood) declares `caps: []`. The host checks `WebAssembly.Module.imports(module).length === 0` before instantiation. Each call that reaches WASM writes UTF-8 into reusable linear memory and decodes a view of the output. The two transfers and the WASM call count toward the time. The quick check runs in TypeScript before either encoder. It returns the input string immediately when every character is safe. No bytes cross into WASM on that path.
- Each sample starts a new process. Cold measures setup and the first pass with the inputs already loaded. [Node](node.ts) compiles the module from bytes. [Local workerd](worker.capnp) supplies a precompiled binding. Both instantiate during setup, even with the quick check. Process launch, disk reads, site generation and the parity checks are outside the clock.
- After one more untimed pass, warm measures a batch of 16 passes divided by 16. This reduces the effect of workerd’s coarse clock. Each timed pass consumes the output lengths. GNU time measures peak resident memory for the entire child, including startup, inputs and both phases.
- Each round runs the original generator (`current`), TypeScript using `encodeURI` (`ts`), Blood (`wasm`) and the same two encoders behind the quick check (`checkedTs`, `checkedWasm`). The driver runs them in that order and in reverse, three times. Any pair gets three A B B A blocks and six fresh processes per implementation. Each start records the one-minute host load.
- For each pair, divide each implementation’s half-range by its median. The larger fraction is the observed noise floor. Compare it with the absolute difference between medians divided by the baseline median. This rule describes sample spread. It provides no statistical confidence interval.

## Type checking

From the repository root after installing dependencies, run `pnpm turbo run typecheck-scripts --summarize`. CI runs the same benchmark type check through `check` without installing Blood. [The fixture](fixture.ts), [the selected implementation](lane.ts) and [the WASM binding](urls.wasm.ts) declare the types of the modules supplied in the temporary directory by [the driver](measure.ts) and [workerd](worker.capnp).

## Run on December 29, 2026

Linux x64, AMD Ryzen Threadripper PRO 9985WX. The default process saw 80 logical CPUs. The second round used `taskset -c 0-7`. Node 24.24.0, pnpm 11.29.0, workerd 1.20261026.1 (compatibility date 2026-05-28 with `nodejs_compat`). Blood 0.0.26 reported compiler `9278c48e` and store `33f2e756`. The build used `--target wasm32-unknown-unknown --emit cdylib --opt 3`, Clang 23.1.3 and LLD 23.1.3. **Blood warned that this Clang version can miscompile vectorized loops at high optimization.** The output comparisons establish agreement only on these inputs. Prefer a fixed compiler when repeating the experiment and record its version.

Both runtimes matched on 16,521 generator calls and 18,233 synthetic cases. All 16,521 generator outputs were unchanged. The [quick check](tuned.ts) returned 16,403 strings immediately. With the check, WASM handled 118 calls and 11,055 bytes in each direction per pass. Without it, WASM handled all calls and 924,500 bytes each way. One-minute load ranged from 60.92 to 78.08 during the timed runs on a shared machine.

- Input JSON SHA-256 `8696d8bcc0c21250845c9c29cded43033d4b1a6095bf9b777cb7e8ee51d439ca`
- Module SHA-256 `0fd625c2ba2909fad640429359d10c803bc2e175f92c7001bc31b9aa00c44fcf`

### Medians and ranges

Each cell gives the median followed by the minimum and maximum. Times are milliseconds per pass. RSS is peak KiB per process.

| Runtime and CPUs | Metric | Current | TS | WASM | TS with check | WASM with check |
| --- | --- | --- | --- | --- | --- | --- |
| Node 80 | cold | 39.114 (35.011–42.209) | 4.494 (3.878–5.143) | 8.817 (8.043–10.618) | 2.135 (1.788–2.279) | 2.575 (2.334–3.290) |
| Node 80 | warm | 31.967 (29.915–37.561) | 3.520 (3.263–4.070) | 4.427 (3.574–5.080) | 1.573 (1.349–2.032) | 1.484 (1.341–1.955) |
| Node 80 | RSS | 91298 (89252–93740) | 91542 (88436–94784) | 92366 (90628–95320) | 92128 (89012–93816) | 92900 (90276–95820) |
| workerd 80 | cold | 27.500 (24.000–29.000) | 4.500 (4.000–6.000) | 9.000 (8.000–10.000) | 2.000 (1.000–4.000) | 3.000 (2.000–3.000) |
| workerd 80 | warm | 22.844 (21.625–23.875) | 2.906 (2.688–3.250) | 5.094 (4.938–5.375) | 1.156 (1.000–1.313) | 1.188 (1.063–1.313) |
| workerd 80 | RSS | 66932 (66336–69144) | 67810 (66376–70960) | 70268 (67424–72736) | 69704 (64616–71624) | 69990 (66340–73724) |
| Node 8 | cold | 50.291 (43.419–68.887) | 6.344 (4.528–9.625) | 11.460 (9.645–12.850) | 2.366 (1.928–3.135) | 3.818 (2.733–5.161) |
| Node 8 | warm | 40.566 (35.331–44.096) | 3.966 (3.553–5.231) | 4.886 (4.472–6.081) | 1.833 (1.754–1.978) | 2.014 (1.546–2.239) |
| Node 8 | RSS | 97748 (95256–103320) | 101366 (96680–104548) | 98706 (96744–101856) | 99828 (94596–101508) | 100064 (96140–102504) |
| workerd 8 | cold | 41.000 (28.000–53.000) | 5.000 (5.000–6.000) | 11.000 (10.000–14.000) | 3.000 (2.000–6.000) | 3.500 (3.000–8.000) |
| workerd 8 | warm | 30.281 (25.750–39.813) | 3.563 (3.438–3.875) | 6.844 (5.875–7.313) | 1.531 (1.375–2.063) | 1.438 (1.250–2.188) |
| workerd 8 | RSS | 68914 (63288–70652) | 66078 (62888–70584) | 66552 (64792–71340) | 65516 (63728–71612) | 66278 (63484–70216) |

### Paired comparisons

Each cell gives the change in the median and the noise floor, using the unrounded samples. The first two columns compare WASM to TypeScript under the same conditions. The last two show what adding the check did to each encoder. A negative change means less time or memory. Treat a change within the floor as inconclusive.

| Runtime and CPUs | Metric | WASM vs TS without check | WASM vs TS with check | Check added to TS | Check added to WASM |
| --- | --- | --- | --- | --- | --- |
| Node 80 | cold | +96.2% / 14.6% | +20.6% / 18.6% | -52.5% / 14.1% | -70.8% / 18.6% |
| Node 80 | warm | +25.8% / 17.0% | -5.7% / 21.7% | -55.3% / 21.7% | -66.5% / 20.7% |
| Node 80 | RSS | +0.9% / 3.5% | +0.8% / 3.0% | +0.6% / 3.5% | +0.6% / 3.0% |
| workerd 80 | cold | +100.0% / 22.2% | +50.0% / 75.0% | -55.6% / 75.0% | -66.7% / 16.7% |
| workerd 80 | warm | +75.3% / 9.7% | +2.7% / 13.5% | -60.2% / 13.5% | -76.7% / 10.5% |
| workerd 80 | RSS | +3.6% / 3.8% | +0.4% / 5.3% | +2.8% / 5.0% | -0.4% / 5.3% |
| Node 8 | cold | +80.6% / 40.2% | +61.4% / 31.8% | -62.7% / 40.2% | -66.7% / 31.8% |
| Node 8 | warm | +23.2% / 21.1% | +9.8% / 17.2% | -53.8% / 21.1% | -58.8% / 17.2% |
| Node 8 | RSS | -2.6% / 3.9% | +0.2% / 3.5% | -1.5% / 3.9% | +1.4% / 3.2% |
| workerd 8 | cold | +120.0% / 18.2% | +16.7% / 71.4% | -40.0% / 66.7% | -68.2% / 71.4% |
| workerd 8 | warm | +92.1% / 10.5% | -6.1% / 32.6% | -57.0% / 22.4% | -79.0% / 32.6% |
| workerd 8 | RSS | +0.7% / 5.8% | +1.2% / 6.0% | -0.9% / 6.0% | -0.4% / 5.1% |

### Individual observations

Read each group from top to bottom in execution order. Each row gives the load, cold and warm milliseconds, and peak KiB for one fresh process.

#### Node 80

```text
Encoder      Load   Cold ms   Warm ms   Peak KiB
current     60.92    40.089    37.561      92704
ts          60.92     4.834     4.070      90160
wasm        60.92    10.618     4.693      90628
checkedTs   60.92     2.265     1.886      89012
checkedWasm 60.92     3.290     1.955      92876
checkedWasm 60.92     3.132     1.476      95820
checkedTs   60.92     2.279     2.032      92128
wasm        60.92    10.548     5.080      91416
ts          60.92     5.143     4.047      88436
current     60.92    40.995    33.661      93312
current     62.53    42.209    30.365      93740
ts          62.53     3.878     3.334      92924
wasm        62.53     8.235     3.574      93264
checkedTs   62.53     1.788     1.428      93816
checkedWasm 62.53     2.440     1.493      92680
checkedWasm 62.53     2.334     1.341      90276
checkedTs   62.53     2.005     1.469      93536
wasm        62.53     8.800     4.557      94704
ts          62.53     4.077     3.263      93724
current     62.53    35.011    32.122      89704
current     62.53    38.139    31.813      89892
ts          62.53     4.503     3.426      94784
wasm        62.53     8.834     4.298      91468
checkedTs   62.53     2.275     1.349      92108
checkedWasm 62.53     2.630     1.683      92924
checkedWasm 62.53     2.520     1.424      93572
checkedTs   62.53     1.899     1.677      92128
wasm        62.53     8.043     3.923      95320
ts          62.53     4.486     3.614      88884
current     62.53    35.825    29.915      89252
```

#### workerd 80

```text
Encoder      Load   Cold ms   Warm ms   Peak KiB
current     66.17    29.000    23.875      68212
ts          66.17     5.000     2.938      67480
wasm        66.17     9.000     5.125      70716
checkedTs   66.17     2.000     1.125      66984
checkedWasm 66.17     2.000     1.125      70736
checkedWasm 66.17     3.000     1.250      66340
checkedTs   66.17     4.000     1.313      64616
wasm        66.17    10.000     5.375      67424
ts          66.17     4.000     2.813      69424
current     66.17    29.000    21.625      66632
current     66.17    27.000    23.000      66336
ts          66.17     6.000     3.250      70960
wasm        66.17     9.000     4.938      69904
checkedTs   66.17     2.000     1.313      69580
checkedWasm 66.17     2.000     1.313      70472
checkedWasm 66.17     3.000     1.250      68516
checkedTs   66.17     2.000     1.125      71624
wasm        66.17     8.000     5.313      72736
ts          66.17     4.000     2.875      68044
current     66.17    24.000    23.625      66548
current     66.17    28.000    22.688      69144
ts          66.17     5.000     2.938      66376
wasm        66.17     8.000     5.000      70632
checkedTs   66.17     1.000     1.188      69828
checkedWasm 66.17     3.000     1.063      73724
checkedWasm 66.17     3.000     1.063      69508
checkedTs   66.17     2.000     1.000      70724
wasm        66.17     9.000     5.063      67624
ts          66.17     4.000     2.688      67576
current     66.72    25.000    22.438      67232
```

#### Node 8

```text
Encoder      Load   Cold ms   Warm ms   Peak KiB
current     66.72    44.917    35.331     103320
ts          66.72     4.756     5.231     104548
wasm        66.72    10.604     4.472     101856
checkedTs   66.72     3.135     1.900     101352
checkedWasm 66.72     3.996     1.546     101364
checkedWasm 66.72     2.733     1.834     102504
checkedTs   66.72     2.546     1.754      98388
wasm        66.72    11.715     4.641     100040
ts          66.72     6.037     3.883      96892
current     66.72    43.419    40.854      97600
current     66.72    68.887    40.279     102092
ts          70.58     6.672     4.049     102476
wasm        70.58    12.850     4.960      99144
checkedTs   70.58     2.110     1.789     101508
checkedWasm 70.58     3.034     1.674      98764
checkedWasm 70.58     4.152     2.194     101636
checkedTs   70.58     2.185     1.819     100896
wasm        70.58     9.645     5.000      96984
ts          70.58     6.652     3.768     103028
current     70.58    48.370    41.963      96940
current     70.58    58.657    44.096      95256
ts          70.58     9.625     4.570      96680
wasm        70.58    11.849     6.081      96744
checkedTs   70.58     1.928     1.848      98760
checkedWasm 70.58     5.161     2.239      96948
checkedWasm 70.58     3.639     2.194      96140
checkedTs   70.58     2.981     1.978      94596
wasm        70.58    11.205     4.811      98268
ts          72.86     4.528     3.553     100256
current     72.86    52.213    37.127      97896
```

#### workerd 8

```text
Encoder      Load   Cold ms   Warm ms   Peak KiB
current     72.86    53.000    35.750      70384
ts          72.86     5.000     3.500      70584
wasm        72.86    14.000     7.313      71340
checkedTs   72.86     6.000     1.625      71612
checkedWasm 72.86     4.000     1.813      66264
checkedWasm 72.86     8.000     2.188      68204
checkedTs   72.86     2.000     1.375      66092
wasm        72.86    13.000     6.625      66236
ts          72.86     6.000     3.875      62888
current     72.86    42.000    31.188      68212
current     72.86    40.000    39.813      68048
ts          72.86     5.000     3.563      65468
wasm        72.86    10.000     7.188      66112
checkedTs   72.86     3.000     1.438      65136
checkedWasm 78.08     3.000     1.313      63484
checkedWasm 78.08     4.000     1.563      70216
checkedTs   78.08     4.000     2.063      65072
wasm        78.08    12.000     7.063      64792
ts          78.08     5.000     3.563      69376
current     78.08    48.000    29.188      63288
current     78.08    32.000    29.375      70652
ts          78.08     5.000     3.625      64140
wasm        78.08    10.000     5.875      67016
checkedTs   78.08     3.000     1.375      65896
checkedWasm 78.08     3.000     1.313      66292
checkedWasm 78.08     3.000     1.250      66112
checkedTs   78.08     3.000     1.750      63728
wasm        78.08    10.000     6.250      66868
ts          78.08     5.000     3.438      66688
current     78.08    28.000    25.750      69616
```
