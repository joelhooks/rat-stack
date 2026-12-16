# Authority and verdicts

Run `pnpm --filter @rat-stack/capability test:lean` with Lean and Lake 4.37.0. The uncached Turbo task runs before the package tests. Both tools are required in GitHub Actions. Locally, the runner warns `not-checked` if both are absent. A partial installation or a version mismatch fails.

## Evidence

**Proved.** [Authority](Authority/Proofs.lean) covers unavailable facts, stale revisions and epochs, revoked delivery grants, invocation-only grants, agreement on reachable surfaces and denial despite other grants. The [policy](Authority/Policy.lean) models explicit denial as a surface exclusion or a failed required policy check. Anonymous public reads have their own rule. The three workspace kinds share identical rules.

[Verdict](Verdict/Proofs.lean) proves conjunction is commutative, associative and idempotent. Failure absorbs other evidence. Unknown cannot pass a conjunction. Only pass opens a gate. Refinement preserves failure and never drops pass to unknown. A retired gate leaves its neighbor unchanged in either order. A list of retired gates never allows. The count example passes exactly when verification succeeds and the measured count is zero.

[Audit](Audit.lean) reports transitive axiom dependencies. The runner permits only `propext`, `Classical.choice` and `Quot.sound` and checks that a temporary proof using `sorry` triggers rejection of `sorryAx`.

**Tested on fixed inputs.** The [oracle test](../test/capability.lean.oracle.ts) sends only inputs to the compiled model. It compares the results to 858 authority cases, 112 verdict cases and the TypeScript evaluators. A mutation accepts a forged reading and must produce a mismatch.

**`not-checked` by the proofs.** The Lean compiler, JSON and adapter mappings, JavaScript object identity, decoder correctness, upstream authenticity, TypeScript equivalence beyond the cases and deployed enforcement remain outside the proofs.

## Portable use

Import `@rat-stack/capability/conformance`. Pass the JSON arrays in [authority-boundary.v1.json](../vectors/authority-boundary.v1.json) and [verdict-lattice.v1.json](../vectors/verdict-lattice.v1.json) to `verifyAuthorityVectors` and `verifyVerdictVectors` respectively. Both accept an optional evaluator and report `total`, `passed` and `mismatches` by id. The arrays load separately from the two dependency-free JavaScript modules.

The 858 authority cases form the reference profile. For another policy, call `verifyAuthorityProfile(vectors, evaluate)` with your own facts in each `input` and a string, boolean or number in `expected`. The verifier rejects empty suites and blank or repeated IDs before calling your evaluator. It reports each difference as `{ id, expected, actual }`. The authority proofs cover only the reference model.

Use `combineGateVerdicts` for gate conjunction. An empty list returns `unknown`. A nonempty list of retired gates returns `retired`. Both fail closed under `gateVerdictAllows`. The original three-valued operations still accept only pass, fail and unknown.

Use `assessEvidenceCompleteness` to count observed passes and failures, unknown gates and retired gates separately. With no observations it returns `empty` and `unknown`. With some observations and any unknowns it returns `partial`. A measured failure still yields `fail`. Only a complete set of passing active gates yields `pass`.

The gate owner registers a trusted decoder with `createReadingDecoder(decode, judge)`. Return `undefined` from `decode` for unusable input. Call `evaluateGate(decoder, decoder.read(raw))` with that same decoder. The frozen decision belongs to that decoder and module instance. Copies, fabricated objects and readings from another decoder yield `unknown`. A new independent reading starts a new refinement history. Use `toCountsOnly(rows)` to export only pass, fail and unknown counts. An empty batch yields `undefined`.
