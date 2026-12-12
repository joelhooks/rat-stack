# Measure limits on the real workload

**Applies when:** setting budgets, diagnosing contention, or claiming that a change made something faster or slower.

Plan measurement before budget edits; a requested constant is a hypothesis until the measured workload supports it. Keep guesses explicit and distinguish provider limits from local contention.

**Why:** A guessed limit can reject healthy work or leave overloaded work running longer. A single timing on a shared host measures the host as much as the change.

**Example:** `.github/workflows/ci.yml` uses `--concurrency=1` after sandbox contention; PRs #6 and #8 show budget changes alone were insufficient.

## Compare A and B in alternating runs

A speed claim compares two commits, A and B, on one machine, in one session, under the same command:

1. **Empty every cache first.** Delete Turbo's `.turbo`, every `node_modules/.cache`, every `dist`, the Vite output and every generated file before each run. A "cold" run that found a warm cache measures the cache.
2. **Alternate the order.** Run A B B A, then repeat. Drift in host load or temperature then lands on both sides instead of on whichever ran second.
3. **Measure the noise floor.** The back-to-back same-commit pairs in that order (B B, A A) are an A/A comparison. Their spread is the noise floor. A difference smaller than the floor is no difference.
4. **Report medians with ranges.** Give every run's time, the median, and the spread. Never report a best run.
5. **Run more than one concurrency.** Time one run at the tool's default concurrency and one pinned to fewer cores (`taskset -c 0-7` around the whole process tree, so `availableParallelism()` agrees). A gain that only shows on 64 cores is not the gain a laptop or CI runner sees.
6. **Keep failed runs.** A run that exits non-zero stays in the evidence, marked failed, with its log. Report reruns separately; never drop a run silently.
7. **Record the conditions.** Write down the commits, the exact command, the load at the start of each run, and how caches were emptied.

**Worked example:** the build-speed proof behind PR #452 ran this protocol on a shared 64-core host.

- **Order and floor.** Its first round ran base, B, B, base, base, B, B, base under `--concurrency=1`. The same-commit pairs gave the noise check: the base runs spread from 126 s to 160 s, so it reported both medians (141.0 s and 93.5 s) as ±15%.
- **Concurrency.** A later round measured Turbo's default concurrency (main 122.6 s and 111.9 s, head 84.4 s and 75.6 s) and an 8-CPU pin at concurrency 1 (main 131.2 s and 127.5 s, head 90.7 s and 88.3 s). That gave about −32% and −31%.
- **Load and failures.** Each run waited for the load average to fall below 48 before it started. Every timed run exited 0. The one failed gate in that lane stayed in the report next to its fix.

**Held by:** `rat-stack-mode`, Non-negotiables; `add-a-store`, step 4; `profile-a-worker`, Compare before and after; `AGENTS.md`, the Turbo telemetry rule to keep failed runs; review for measurements; planned: `explore-limits`.

**Prior art:** The alternating order and A/A noise floors are adapted from t3code's performance-regression guide (MIT, see `PROVENANCE.md`).
