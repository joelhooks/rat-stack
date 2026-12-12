# Measure limits on the real workload

**Applies when:** setting budgets, diagnosing contention, or claiming that a change made something faster or slower.

Plan measurement before budget edits; a requested constant is a hypothesis until the measured workload supports it. Keep guesses explicit and distinguish provider limits from local contention.

**Why:** A guessed limit can reject healthy work or leave overloaded work running longer. A single timing on a shared host measures the host as much as the change.

**Example:** `.github/workflows/ci.yml` uses `--concurrency=1` after sandbox contention; PRs #6 and #8 show budget changes alone were insufficient.

## Compare A and B in alternating runs

A speed claim compares two commits, A and B, on one machine, in one session, under the same command:

1. **Empty every cache first.** Delete Turbo's `.turbo`, every `node_modules/.cache`, every `dist`, the Vite output and every generated file before each run. A "cold" run that found a warm cache measures the cache.
2. **Alternate the order, at least twice.** One round is at least two A B B A blocks: A B B A A B B A, eight runs, four per commit. Drift in host load then lands on both sides, and the round holds back-to-back same-commit runs (B B, A A, B B) on both commits.
3. **Compute the noise floor.** For each commit, take its runs in the round: floor = (slowest − fastest) / (2 × median). The round's noise floor is the larger of the two commits' floors. Call a difference real only when |median B − median A| / median A is larger than that floor.
4. **Report every run.** Give each run's time in order, each commit's median and range, the floor, and the difference. Never report a best run.
5. **Run more than one concurrency.** Run one round at the tool's default concurrency and one round pinned to fewer cores (`taskset -c 0-7` around the whole process tree, so `availableParallelism()` agrees). A gain that only shows on 64 cores is not the gain a laptop or CI runner sees.
6. **Keep failed runs.** A run that exits non-zero stays in the evidence, marked failed, with its log. Report reruns separately; never drop a run silently.
7. **Record the conditions.** Write down the commits, the exact command, the load at the start of each run, and how caches were emptied.

**Worked example:** the build-speed proof behind PR #452 ran on a shared 64-core host. Each run waited for the load average to fall below 48 and emptied every cache first.

- **One full round, concurrency 1.** Order: base, B, B, base, base, B, B, base. Base runs, in order: 126.4, 159.8, 153.5 and 128.5 s; median 141.0 s, range 126.4 to 159.8 s. B runs, in order: 95.6, 113.0, 91.4 and 85.4 s; median 93.5 s, range 85.4 to 113.0 s.
- **Floor and verdict.** The floors are 11.8% for base and 14.8% for B, so the round's floor is 14.8%. The lane's report rounded that up to ±15%. The difference is (93.5 − 141.0) / 141.0 = −33.7%, well outside the floor.
- **The concurrency check was one block per setting, not a full round.** Turbo's default concurrency: main 122.6 and 111.9 s, head 84.4 and 75.6 s, about −32%. 8 CPUs at concurrency 1: main 131.2 and 127.5 s, head 90.7 and 88.3 s, about −31%. These meet step 5 but not step 2's minimum, so they support the first round rather than standing alone.
- **Failures.** Every timed run exited 0. The one failed gate in that lane stayed in the report next to its fix.

**Held by:** `rat-stack-mode`, Non-negotiables; `add-a-store`, step 4; `profile-a-worker`, Compare before and after; `AGENTS.md`, the Turbo telemetry rule to keep failed runs; review for measurements; planned: `explore-limits`.

**Prior art:** The alternating order and A/A noise floors are adapted from t3code's performance-regression guide (MIT, see `PROVENANCE.md`).
