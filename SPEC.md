# Rat Stack Specification v0.1

**Principles govern evolution. Laws govern conformance.** An application can change language, runtime, storage and deployment model and keep the same guarantees. The test is what a caller, operator or recipient can observe.

## 1. Structure of the specification

1. **Principles** say what to preserve when the design changes. [VISION.md](./VISION.md) explains why.
2. **Conditional laws** apply where a particular harm can occur. Each names an observable obligation and a case that breaks it. Only section 3 sets application requirements.
3. **Reference procedures** in [rat-stack-mode](./skills/rat-stack-mode/SKILL.md) show how to work here. [AGENTS.md](./AGENTS.md) governs this repository, including its choice of TypeScript, Effect, Alchemy and Effect UI.
4. **Enforcement** puts a check where it can observe the violation. A compiler can reject a missing dependency. Only observing the recipient can establish what it received.
5. **Evidence** says which claim a check supports, on which revision, under which conditions. Keep the result and any counterexample alongside the method.

Label the evidence for each claim separately. [Epistemic telemetry](.brain/resources/lore/epistemic-telemetry.mdfx#evidence) explains why a passing suite can leave a claim open under L7.

- `proved` means a checkable deduction establishes the stated property for all cases under explicit assumptions. State how the proof relates to the application.
- `bounded-checked` means a checker explored the specified model within stated bounds. Record assumptions, bounds and the result, including any failing trace.
- `property-tested` means a test checked generated values or histories against an independent expectation. Keep failing inputs or replay data.
- `lint-fenced` means a static rule detects a named source pattern. Give its scope and exceptions.
- `review-only` means the claim rests on inspection. Cite the artifact and the remaining uncertainty.
- `not-checked` means there is no completed check for that claim. This includes a skipped, interrupted or inconclusive run.
- `inapplicable` means the condition is absent. Say why. A missing test never makes a law inapplicable.

For example, the [Shelf pilot](packages/swag/formal/README.md) earns `proved` for inventory conservation in the Lean model and `property-tested` for agreement with the application. Each label covers only the stated claim.

To claim conformance, identify the application revision and operating conditions. For each law, show why it does or does not apply and give the evidence for each obligation. An observed violation defeats the claim. An unknown result leaves it open. A passing example supports that example alone. Keep its actual result alongside the claim without promoting it to a property test.

## 2. Portable core principles

The 41 linked notes give the reference procedures and examples. Carry the intent across implementations.

### People and interfaces

- [Judge through the person](skills/rat-stack-mode/principles/judge-through-the-person.md) using the actual interface. [Name outcomes honestly](skills/rat-stack-mode/principles/keep-boundary-words-honest.md).
- [Define one contract](skills/rat-stack-mode/principles/one-contract-many-projections.md) per action. [Check every surface](skills/rat-stack-mode/principles/hit-every-surface.md), including ways to reverse a decision. [Give agents a private feedback path](skills/rat-stack-mode/principles/every-app-takes-agent-feedback.md).
- [Use plain language](skills/rat-stack-mode/principles/use-plain-language.md), [design for the task](skills/rat-stack-mode/principles/design-serves-function.md) and [preserve evidence in every review view](skills/rat-stack-mode/principles/make-review-views-complete.md).

### Decisions and dependencies

- [Guard an invariant](skills/rat-stack-mode/principles/gates-guard-invariants.md) whenever a gate can stop work. [Preserve uncertainty](skills/rat-stack-mode/principles/keep-unknown-distinct.md) when a decision never arrived.
- [Keep a dependable baseline](skills/rat-stack-mode/principles/keep-the-stack-floor.md). [Check provider guarantees](skills/rat-stack-mode/principles/use-real-provider-guarantees.md) where the application relies on them.
- [Subtract before adding](skills/rat-stack-mode/principles/subtract-before-you-add.md). [Prove a replacement, move callers and delete the old path](skills/rat-stack-mode/principles/prove-move-delete.md).

### Durable facts and recovery

- [Name the authority](skills/rat-stack-mode/principles/name-the-system-of-record.md) for each fact. [Order writes per partition](skills/rat-stack-mode/principles/one-writer-per-partition.md), [validate before writing](skills/rat-stack-mode/principles/validate-before-durable-write.md) and [derive copies from the committed fact](skills/rat-stack-mode/principles/no-dual-writes.md).
- [Preserve observations](skills/rat-stack-mode/principles/store-source-facts.md). [Separate receipts from intent](skills/rat-stack-mode/principles/keep-execution-receipts.md). [Make retries idempotent](skills/rat-stack-mode/principles/make-operations-idempotent.md).
- [Limit private data](skills/rat-stack-mode/principles/scope-private-data.md) at every boundary. [Bound reads](skills/rat-stack-mode/principles/bound-every-read.md) and inspect the work behind each result. [Version published content](skills/rat-stack-mode/principles/version-content-artifacts.md).

### Operations

- [Preserve causal links](skills/rat-stack-mode/principles/parent-when-waiting-link-on-fan-out.md) across background work. [Separate metric labels from trace identifiers](skills/rat-stack-mode/principles/labels-filter-ids-trace.md).
- [Test the telemetry people rely on](skills/rat-stack-mode/principles/telemetry-is-a-tested-contract.md). [Alarm on imbalances](skills/rat-stack-mode/principles/alarm-on-what-must-balance.md) between work accepted, outstanding and finished.

### Verification and change

- [Check the artifact](skills/rat-stack-mode/principles/check-the-actual-artifact.md) through [the recipient's path](skills/rat-stack-mode/principles/prove-the-recipient-path.md). [Rebuild what you run](skills/rat-stack-mode/principles/rebuild-what-you-run.md).
- [Test broken behavior](skills/rat-stack-mode/principles/tests-detect-broken-behavior.md) and [show the guard catches it](skills/rat-stack-mode/principles/prove-the-fence-catches.md). [Find the cause](skills/rat-stack-mode/principles/find-the-cause-first.md) before changing a limit.
- [Measure real workloads](skills/rat-stack-mode/principles/measure-real-limits.md) and [optimise the whole feedback loop](skills/rat-stack-mode/principles/optimise-the-whole-loop.md).

### Collaboration

- [Look up facts](skills/rat-stack-mode/principles/look-it-up-first.md) before [asking for a decision](skills/rat-stack-mode/principles/ask-one-material-question.md). [Own the wait](skills/rat-stack-mode/principles/own-your-wait.md) until the result arrives.
- [Separate writers and verify their work](skills/rat-stack-mode/principles/separate-writers-verify-readers.md). [Encode repeated lessons in structure](skills/rat-stack-mode/principles/encode-lessons-in-structure.md).

## 3. Conditional conformance laws (v0.1)

### L1. Authority and capability enforcement

**Applies when** an application restricts an action or allows changes to the policy that governs it.

**Requirement.** A denied approval must leave the protected handler's execution count at zero. Permission to invoke an action alone must never grant permission to change its policy. Check both with a caller who has only invocation rights.

**Harm.** A caller can authorize its own write or cause a write despite a refusal.

**Counterexample.** A tool sends a message and then reports approval denied. Another violation occurs if its caller can turn off the approval requirement.

### L2. Projection equivalence and explicit reachability

**Applies when** an application exposes an action through any interface, called a surface. A projection presents the same contract through one surface.

**Requirement.** Specify the permitted surface and caller combinations for each action. Excluded combinations must have no execution path, including through another tool. For permitted projections, hold input, caller rights, policy, starting state and external responses fixed. Compare the domain result or failure, state change and external effects. Normalize only declared representation differences such as transport envelopes.

**Harm.** A caller can get a different decision by changing interfaces or reach a restricted action indirectly.

**Counterexample.** The command refuses an expired ticket while the HTTP endpoint accepts it. Hiding a restricted action from a menu while a generic dispatcher can still call it also fails.

### L3. Unknown stays distinct

**Applies when** a decision, measurement or report depends on evidence that can be absent, failed, late or incomplete.

**Requirement.** Preserve that uncertainty through storage, decisions and presentation. It must remain distinguishable from a measured zero, permanent refusal or pass. A policy may stop work while evidence is missing. The reason must still identify the gap.

**Harm.** Recovery stops prematurely, or a person acts on a fabricated result.

**Counterexample.** A delivery times out. The system records a permanent refusal and discards the pending request.

### L4. Single durable owner and replay safety

**Applies when** a fact or decision survives the process that produced it.

**Requirement.** Each durable fact must have one authoritative owner that orders changes. Derived copies must agree with that owner's committed history when rebuilt. Replaying a persisted decision must cause no duplicate external effect, including after a lost acknowledgement. Observe the effect at its destination.

**Harm.** Copies disagree over the decision, or a retry charges or contacts someone twice.

**Counterexample.** A recipient accepts a delivery. The sender crashes before saving the receipt, replays the decision with a new identity and delivers twice.

### L5. Owed work stays findable

**Applies when** the application accepts responsibility for work that can outlive the request.

**Requirement.** From acceptance until a recorded outcome discharges the obligation, recovery must be able to enumerate the work after any crash or restart. Specify how to resume, reconcile or explicitly cancel each item. Check the recovery path without the original process or prior knowledge of a missing identifier.

**Harm.** A promised delivery or erasure silently disappears.

**Counterexample.** A record commits, then the process dies before adding it to the only queue a recovery worker reads. Operators can retry by ID, but have no way to discover which ID to retry.

### L6. Cartridge isolation and two-part removal

**Applies when** the application claims a component can be removed. Call that component cartridge C. Specify fallback F, including an explicit absence of service where appropriate. Name the behaviors to keep and those to retire.

**Requirement.** Remove C and wire F. Both tests must pass.

1. **Preservation.** All retained dependencies resolve without C. Each retained owner still controls its own resources and state. Replay the retained behaviors and check their promised outcomes.
2. **Absence.** C's actions disappear from discovery and execution. Requests, queued jobs and schedules can no longer produce C's effects. Account for outstanding obligations under L5 and record who owns each retained or migrated resource.

Distinguish **disabled** (C remains installed with its activity off), **removed** (C leaves the running application, with an explicit disposition for its state) and **destroyed** (the named resources and data have been deleted and deletion verified). Removal alone never authorizes destruction.

**Harm.** Removing one job breaks another, leaves an unowned store or lets retired code keep collecting data.

**Counterexample.** After analytics removal the application still serves every page, but a scheduled job keeps forwarding events. Preservation passes and absence fails.

### L7. Honest verification

**Applies when** a check supports a claim about behavior or conformance, including a check of another guard.

**Requirement.** Show a counterexample or plant a bug for every guard. Observe it fail for the intended reason and accept the corresponding valid case. Report incomplete checks as `not-checked`, even when the enclosing suite succeeds. A check that never fails establishes nothing.

**Harm.** A broken safeguard can appear green indefinitely.

**Counterexample.** A checker stops before exploring any states. The runner reports a pass because it saw no counterexample.

## 4. Spec-to-fence traceability map

Every mechanism below is a reference implementation choice. The principle in each entry explains the choice. A law number identifies the harm the check helps prevent, within the stated scope. **Local** means the rule serves a principle without enforcing a v0.1 law. Another implementation can use different checks.

[Oxlint configuration](oxlint.config.ts) loads Ultracite core and type-aware plugins. It sets the file scopes, exceptions and severities. A lint match concerns source code. Runtime claims need separate evidence.

### Authority, interfaces and dependencies

[Boundary rules](scripts/oxlint-plugin-boundaries.ts) use the `rat-stack-boundaries` prefix.

- **Guard an invariant, L1.** For contracts that declare authorization, [implement](packages/capability/src/implement.ts) checks the surface and calls the [`@rat-stack/capability` Authorize port](packages/capability/src/authorize.ts) before the prompt and again after approval, just before handler entry. The host supplies the policy. The [reference policy](packages/capability/src/authority-matrix.ts) comes with [858 portable cases](packages/capability/vectors/authority-boundary.v1.json).
- **Compare authority profiles, L1 and L2.** [@rat-stack/capability/conformance](packages/capability/src/conformance.ts) and [ratstack/conformance](apps/cli/npm/ratstack/package.json) expose the same checks. Use verifyAuthorityVectors for the reference profile. For an application-owned policy, pass cases and an evaluator to verifyAuthorityProfile. Give equivalent calls on each reachable surface the same expected decision and include refusals on excluded surfaces.
- **Check authority at execution, L1, L2 and L3.** [AuthorityBoundary](packages/core/spec/AuthorityBoundary.spock) compares decisions and counts handler entries across surfaces when authority changes or a lookup fails. The [tests](packages/core/test/authority-boundary-spec.test.ts) require five weaker models and six individual guard changes to violate their named invariants. They replay revocation and role downgrade against concurrent Effect fibers. The [approval model](packages/core/spec/AuthorityBoundaryApproval.spock) adds three traces where authority changes during the wait.
- **Compare decisions, L1 and L3.** The [Lean oracle](packages/capability/formal/Oracle.lean) and [TypeScript evaluators](packages/capability/src/conformance.ts) receive the same inputs. The [differential test](packages/capability/test/capability.lean.oracle.ts) compares both with published answers and catches a forged pass.
- **Separate severity from completeness, L3.** [assessEvidenceCompleteness](packages/capability/src/verdict.ts) counts observed, unknown and retired gates separately. A failure alongside an unknown still fails with partial evidence. With no observations the verdict stays unknown. The meetGate operation treats retired gates as neutral. Ordinary verdicts remain three-valued.
- **Check distribution, L3 and L7.** The [site generator](apps/site/scripts/generate-content.ts) reads both vector files and builds the evidence report from the same sources as the CLI. The [Worker test](apps/site/test/worker-runtime-init.test.ts) checks HTTP status, JSON headers, vector contents and the report schema. The [npm manifest](apps/cli/npm/ratstack/package.json) exports the checks and vectors separately. The [tarball test](apps/cli/test/ratstack.e2e.test.ts) runs the checks in isolation and rejects unexpected runtime imports.
- **Check every surface, L1 and L2.** `no-devtools-in-production` restricts development imports. `no-browser-server-imports` keeps server implementations out of client and feature modules. Otherwise privileged operations can enter a public build.
- **Define one contract, L2.** `no-hand-rolled-surface` restricts constructors and browser tool registration. `no-feature-transport` keeps transport out of features. Independent entry points can drift on validation or failure handling.
- **Prove a replacement, L6.** `no-cross-layer-imports` checks dependency direction, Stack ownership and the two site integration points. Outside each cartridge, only [events.ts](apps/site/src/events.ts) may import `@rat-stack/events` and only [flags.ts](apps/site/src/flags.ts) may import `@rat-stack/flags`. `no-core-adapters` keeps provider dependencies outside core. A surviving import can make removal break an unrelated job.
- **Test removal, L6.** The [cartridge removal gate](packages/core/test/cartridge-removal.test.ts) copies site sources into a temporary project, substitutes each documented fallback in turn and typechecks without that dependency. It also switches the [feedback database](packages/learn-feedback/src/foundation.ts) in both directions and removes the unused vendor sources. The [application check](apps/site/test/cartridge-removal.test.ts) typechecks site and CLI sources, scripts and tests without each adapter and runs the Worker, privacy and fallback suites against the copied seams. [Auth plans](packages/auth/test/database-auth.test.ts) check the selected binding and migration provider.
- **Check the artifact, L6 in part.** `no-code-snippets-in-runtime` separates the highlighter from its core and keeps build tools out of Workers. The import restriction supports replacement. The startup cost and native renderer restrictions are local.
- **Check the recipient's path, local.** `no-browser-globals-on-server` catches references that would throw outside a browser.

### Runtime patterns

[Pattern rules](scripts/oxlint-plugin-patterns.ts) use the `rat-stack-patterns` prefix.

- **Define one contract, local.** `contract-binding-matches-name` keeps imports searchable. Matching identifiers cannot establish L2.
- **Preserve uncertainty, L3.** `effect-try-needs-catch` and `tagged-error-no-message-only` require usable failure information. Generic errors and prose-only reasons make recovery decisions ambiguous.
- **Order writes per partition, local.** `no-module-level-mutable-state`, `no-shared-pending-cache` and `shared-waiters` limit state, cancellation and failure leaking between requests. They cannot identify the durable owner in L4.
- **Check provider guarantees, local.** `acquire-release-constructs-in-acquire-body` catches resources created before cleanup can take responsibility. `no-sleep-in-loop` exposes hidden retry and cancellation paths. Neither makes interrupted work recoverable under L5.
- **Check every surface, L6 in part.** `flag-removal-date` demands a cleanup date and `retain-needs-stage-policy` checks for a retention policy. Forgotten flags and orphaned resources can outlive their owner. Both checks stop short of verifying removal.
- **Judge through the person, local.** `effect-ui-view-boundaries` rejects raw event attributes and missing or positional row keys. Reordering can otherwise attach a person's input to the wrong item.
- **Test telemetry, local.** `watch-effect-actors` requires actor registration so operators can see running machines. Registration alone cannot establish completion.
- **Version published content, local.** `audited-content-regex` restricts source matching in selected content scripts. `learn-snippet-idiom` checks teaching examples. Misparsed content and copied mistakes mislead readers.
- **Optimise the whole loop, local.** `hoist-schema-compile` warns on repeated parser compilation. **Encode repeated lessons, local.** `no-hand-rolled-hex` avoids inconsistent byte encoders.
- **Keep a dependable baseline, local.** `xstate-effect/no-inline-effect` rejects inline work that can be discarded. [Actor fixtures](packages/core/test/xstate-effect-rule.test.ts) exercise the plugin. This check cannot establish durable delivery.

### Types, error handling and house style

- **Preserve uncertainty, L3.** [Generic anti-slop rules](tools/oxlint/anti-slop/index.ts) restrict unknown and object signatures, unsafe dictionaries, widening, chained assertions, reflection and runtime type guesses. These patterns can hide missing data behind an asserted result. Requiring a safety reason records the assumption for review.
- **Name outcomes honestly, L3.** [Effect anti-slop rules](tools/oxlint/anti-slop/effect/index.ts) restrict manual tags, construction and comparisons, prefer exhaustive matching and tagged recovery, and require causes when narrowing. Dropping a cause can obscure which decision failed.
- **Prove a replacement, L6 in part.** `no-service-constructor-imports` detects local constructor imports that hide dependencies from composition. **Test telemetry, local.** `require-operation-span` checks instrumentation where missing operations would leave gaps in a trace.
- **Encode repeated lessons, local.** Ultracite, the naming and layout rules, ternary and spread restrictions, collection idioms, promise style and [no-comments](scripts/oxlint-plugin-no-comments.ts) limit confusing code, repeated copying and copied workarounds. `directive-reason` makes unexplained exceptions visible. None determines application conformance.
- **Keep a dependable baseline, L3 and L6 in part.** [Strict TypeScript and Effect diagnostics](tsconfig.base.json) check optional values, unsafe assertions, error channels and missing service or layer requirements. For example, `noUncheckedIndexedAccess` exposes absent entries and `missingLayerContext` exposes unsatisfied dependencies. Otherwise a missing value can masquerade as a known one, or a retained component can lose a dependency.
- **Encode repeated lessons, local.** The Effect language service settings cover global access, deterministic keys, generator idioms and spans. `floatingEffect` catches work that never runs. `effectFnOpportunity` flags missing instrumentation with the configured `effectFn` modes. Strict effect-tsrs makes both errors and warnings fail the check.

### Durable facts and recovery

- **Write each fact once, L4 and L5.** The [contact cell](packages/interest/src/join-contact-cell.ts) commits the contact decision, [transactional outbox](packages/core/src/join-intake-outbox.ts) revision and alarm together. One native [Interest.alarm()](packages/interest/src/interest-durable-object.ts) handles index retries and payload expiry, scheduling whichever comes first. [InterestIndex](packages/interest/src/interest-index-durable-object.ts) keeps the highest revision per submission, even after a clear. The [sweep](packages/interest/src/intake-sweep.ts) reads pending IDs and cannot clear a newer decision.
- **Check recovery, L5 and L7.** [JoinIntakeOutbox](packages/core/spec/JoinIntakeOutbox.spock) checks that delivery and erasure work stays indexed or has an unacknowledged revision with an alarm. The [protocol tests](packages/core/test/join-intake-outbox-spec.test.ts) require a counterexample for each of eight weakened models. The [local workerd test](packages/interest/test/join-intake-outbox.runtime.test.ts) forces an outbox write to fail and checks that the contact and alarm roll back with it.
- **Replay delivery, L4.** [DeliveryReplay](packages/core/spec/DeliveryReplay.spock) counts recipient effects independently of recorded keys. [Effect replays](packages/core/test/delivery-replay-spec.test.ts) expose repeated effects, lost work and late replies that overwrite a dead letter. [DeliveryLedger](packages/core/src/delivery-ledger.ts) decides when to apply a submission, replay a receipt or return a terminal dead letter. At exhaustion, the model and `DeliveryDeadLetter.remoteEffect` record `"applied" | "not-applied" | "unknown"`. The [Durable Object adapter](packages/interest/src/delivery-ledger-store.ts) stores the decision by key. The [local workerd test](packages/interest/test/delivery-replay.runtime.test.ts) counts recipient writes independently of receipts.
- **Pay for a decision once, L3 and L4.** [JudgeAdmission](packages/judge-router/spec/JudgeAdmission.spock) allows one paid judge call per admission identity and treats an abandoned or rate-limited claim as final. The [admission tests](packages/judge-router/test/admission-spec.test.ts) require a counterexample for each of six weakened models and race three Effect fibers for one claim.
- **Keep mail owed until it is confirmed, L4 and L5.** [Mailwatch](packages/mailwatch/spec/Mailwatch.spock) keeps a staged notice pending across crashes and advances the mailbox cursor only after confirmation. The [protocol tests](packages/mailwatch/test/mailwatch-spec.test.ts) require a counterexample for each of twelve weakened models. The [restart test](packages/mailwatch/test/mailwatch.test.ts) compares a SQLite-backed run with the model.
- **Limit private data, L5 in part.** The [crypto-shredding standard](.brain/areas/crypto-shredding.mdfx) sets how a cartridge erases a person: keep the value out of the events, rewrite it, or seal it under one key per person and destroy the key. A multi-tenant cartridge scopes that key to the tenant and the contact. Persisted snapshots, pending intents and receipts hold sealed values too. Suppression stops stay outside the sealed box, and erasure never lifts them. Copies held by outside providers sit outside our keys, so each needs its own tracked delete under L5. The [cartridge checklist](skills/rat-stack-mode/principles/scope-private-data.md) asks for all of this before the first durable write. No rule or test enforces the checklist. Forgetting a backup, a snapshot or a provider copy leaves a promised erasure undone.
- **Share one alarm, L5.** [SharedAlarm](packages/core/spec/SharedAlarm.spock) models retry, retention and cleanup deadlines on one object. At commit, the writer applies its change to the latest obligations. [reconcileAlarmDeadline](packages/core/src/shared-alarm.ts) returns the earliest active deadline or signals that the writer can clear the alarm. Invalid input aborts the update. The protocol requires a single commit for the obligations and alarm.
- **Check the owner's counts, L4 in part.** The [Shelf aggregate](packages/swag/src/Shelf/Shelf.aggregate.ts) owns inventory. Six [Lean theorems](packages/swag/formal/Shelf/Proofs.lean) establish conservation in a [single-SKU model](packages/swag/formal/Shelf/Inventory.lean). The [differential test](packages/swag/test/Shelf.lean.oracle.ts) compares the aggregate with the [executable oracle](packages/swag/formal/Oracle.lean) after each command.

### Checks on the checks

- **Check the evidence, L7.** The [repository test](packages/core/test/spec-ledger.test.ts) runs [verifySpecLedger](packages/spec/src/ledger.ts) against this file. It checks relative paths, principle links, law entries, evidence labels and the rule and diagnostic names in this map. Every Spock model under a package’s spec directory must have an entry in section 5. The [report builder](packages/spec/src/telemetry.ts) combines that result with the audit lists and the latest version of every vector suite. It refuses a suite with duplicate IDs, a version that disagrees with its file name or no conformance test. The [command](scripts/spec-telemetry.ts) writes the same JSON to stdout and an optional file.
- **Test broken behavior, L7.** [Effect test rules](scripts/oxlint-plugin-effect-tests.ts) reject manual Effect runners and runtime construction in matching test files. The generic `no-module-mocking` rule restricts module substitution. Bypassing scope cleanup or replacing the path under test can hide failures.
- **Find the cause, L7.** [Landmines](tools/oxlint/landmines/index.ts) warns about sleeps, timeouts, test doubles, retries and unsignaled polls. Timing and substitutes can mask a failure. [The budget check](tools/oxlint/landmines/baseline.ts) enforces reasoned entries for fixed sleeps, timeouts, doubles and schema compilation. Retries and unsignaled polls only warn.
- **Show the guard catches it, L7.** The [Effect canary](packages/core/test/effect-fence-canary.test.ts) runs strict effect-tsrs on planted errors, warnings and a clean control. It compares the exact diagnostics and checks waiver coverage. A silently disabled diagnostic can let a floating write compile without running.
- **Check the artifact, L7.** [Lefthook](lefthook.yml) reads the staged [pre-commit script](scripts/precommit.ts). A private checkout prevents unstaged fixes from making broken staged work pass. [Command policy](scripts/vcs-command-policy.js) rejects recognized hook bypasses in participating agent harnesses. [Policy tests](packages/core/test/vcs-command-policy.test.ts) exercise rejected and allowed commands.
- **Audit proof assumptions, L7.** The [Shelf audit](packages/swag/formal/Audit.lean) names six theorems and the [capability audit](packages/capability/formal/Audit.lean) names twenty. The [Shelf runner](packages/swag/scripts/check-lean.ts) and [capability runner](packages/capability/scripts/check-lean.ts) check transitive axioms and reject a planted proof gap. [CI](.github/workflows/ci.yml) requires Lean 4.37.0 and Lake for both [uncached proof tasks](turbo.json).
- **Separate receipts from intent, L3. Make retries idempotent, L4. Keep work in balance, L5.** The original [JoinIntake](packages/core/spec/JoinIntake.spock) model checks answer ordering, retry identity, erase precedence, tombstone ordering, sweep visibility and eventual settlement. An early answer can mislead a caller, a changed key can duplicate delivery and a missed index entry can strand work.
- **Keep outstanding work findable, L5.** [JoinIntakeSweepRace](packages/core/spec/JoinIntakeSweepRace.spock) checks whether an idle sweep could clear a newer erasure request under the earlier cleanup protocol. The [replay](packages/core/test/join-intake-sweep-race.test.ts) counts the next sweep’s deletion attempts with and without a version check.
- **Show the guard catches it, L7.** [Protocol tests](packages/core/test/join-intake-spec.test.ts) change individual model guards and require named counterexamples. A model disconnected from the runtime could still pass. [The action map and mutation record](packages/core/spec/README.md) connect those guards to implementation tests.

## 5. Reference implementation conformance ledger

The [baseline revision](https://github.com/joelhooks/rat-stack/tree/d517135bacc49a092072bcbb75df95fd63b89f3a) records the original evidence. The links below point to the current checks, including the [Node checker and replay tests](packages/spec/README.md). Spock 0.18.0 runs `spock check` on nine protocol specifications. `spock prove` checks safety by induction for all nine, with no trace depth limit. The [protocol proofs](packages/core/test/protocol-proofs-spec.test.ts), [delivery proof](packages/core/test/delivery-replay-spec.test.ts), [admission proof](packages/judge-router/test/admission-spec.test.ts) and [mailbox proofs](packages/mailwatch/test/mailwatch-spec.test.ts) require Z3 in CI. A local run without Z3 supplies no proof. `spock trace` compares recorded observations with allowed steps. For the Layer 1 algebraic proofs, Lean 4.37.0 proves 26 theorems across three models. Shelf accounts for six, Authority for five and Verdict for fifteen. Each proof covers the stated model assumptions. Whole application laws remain open.

### L1 and L2. Who can do what

Under its [stated assumptions](packages/core/spec/AuthorityBoundary.md#baseline-bounds-and-assumptions), [AuthorityBoundary](packages/core/spec/AuthorityBoundary.spock) covers one request, four roles, four credential types, six actions and three surfaces. The `safe` model checked 12,968 distinct states. Induction discharged 171 obligations across all six invariants. The model assumes that the final decision and handler entry happen together.

- **L1, `proved` for the model.** Denial leaves zero executions and invocation alone cannot change policy. A stale grant cannot authorize a write, and refresh cannot restore a lost role.
- **L1, [in-memory replays](packages/core/spec/AuthorityBoundary.md#baseline-action-map).** Both revocation and downgrade allow one write without the guard and zero with it. Atomic enforcement in deployed storage remains **`not-checked`**.
- **L2, `proved` for decisions and execution counts.** Session, HTTP and MCP agree for identical authority facts in the model. The [SurfaceBypass model](packages/core/spec/AuthorityBoundary.spock) breaks `surface_equivalence` on an inbox read. The model omits excluded routes, transport responses and external effects.
- **L1 and L2, `proved` for the approval decision.** The [approval wait](packages/core/spec/AuthorityBoundaryApproval.spock) explored 32 distinct states for one member post. Induction discharged 10 obligations. The terminal write count is one exactly when current authority permits the post. Revocation, downgrade and lookup failure can each happen once while approval waits. Without a second check, each [counterexample](packages/core/spec/AuthorityBoundary.md#approval-action-map) permits one write. The [Effect replay](packages/core/test/authority-boundary-spec.test.ts) suspends approval and repeats each change against [implement](packages/capability/src/implement.ts). Rechecking after approval leaves zero writes.
- **L1 and L2, [projection examples](packages/capability/test/authorization.test.ts).** HTTP, RPC, MCP, CLI and code mode all stop an initial refusal before prompting. A changed decision after approval blocks entry. Unchanged permission allows one handler call. The wrapper holds no lock across the handler’s writes. When authority is [revoked while a handler is paused](packages/capability/test/surface-reachability.test.ts), a handler that trusts the earlier check still commits one write. A handler that rechecks in its commit step commits none, so a write that must respect later revocation needs that recheck.
- **L1, `proved` for the [Authority Policy](packages/capability/formal/Authority/Policy.lean).** [Five theorems](packages/capability/formal/Authority/Proofs.lean) cover unavailable facts, stale or missing grants, separation of invocation from policy edits, equivalent reachable surfaces and denial precedence. The [oracle comparison](packages/capability/test/capability.lean.oracle.ts) checks 858 fixed cases against TypeScript. The Lean compiler, adapter mappings and agreement beyond those inputs remain **`not-checked`**.
- **L1, `property-tested` for invocation grants.** The [policy tests](packages/capability/test/authority-matrix.test.ts) check that invocation grants alone cannot authorize policy edits. Separately, `verifyAuthorityPdp` compares `evaluateAuthority` with [858 fixed vectors](packages/capability/vectors/authority-boundary.v1.json) and catches two mismatches in a deliberately stale adapter. This policy distinguishes resources and scopes beyond the model’s bounds.
- **L1 and L2, application profiles.** Use `verifyAuthorityProfile(cases, evaluate)` from `@rat-stack/capability/conformance` or `ratstack/conformance`. The [profile tests](packages/capability/test/conformance.test.ts) compare application-defined facts and expected decisions by case ID. The verifier rejects empty suites and blank or duplicate IDs before evaluation. The five Authority proofs cover only the reference model. Correctness of a custom policy, coverage of its reachable surfaces and agreement between an application handler’s external effects on each surface remain **`not-checked`**.
- **L2, `lint-fenced` for import and registration patterns.** [Boundary fixtures](packages/core/test/boundaries-rule.test.ts) exercise allowed and rejected imports. [Production bundle tests](apps/web/test/production-bundle.test.ts) check development tools stay out and use a development build as a control. [Failure privacy tests](packages/capability/test/failure-privacy.test.ts) exercise public fields through HTTP, RPC, MCP and code mode.
- **L2, `property-tested` for surface lists.** One [synthetic post](packages/capability/test/surface-reachability.test.ts) runs through session, HTTP, RPC, MCP, CLI and the code-mode dispatcher against all 64 possible surface lists. The handler runs once with the same output exactly when the list names the surface. It never runs otherwise. The [projection examples](packages/capability/test/authorization.test.ts) compare allowed, forbidden, unauthenticated and unavailable authority on the same surfaces, including the code-mode subprocess.

### L3 through L5. What happened and what remains due

- **L3, `proved` for missing authority.** The model keeps lookup status separate from denial and blocks execution when the lookup fails. [UnknownAllows](packages/core/spec/AuthorityBoundary.spock) lets a write through after a failed lookup and breaks `unknown_fails_closed`. The [projection examples](packages/capability/test/authorization.test.ts) check what the caller receives. HTTP answers 503, and HTTP, RPC, MCP and the CLI name the unknown authority. Code mode returns only `PermissionDenied`, so a program there cannot tell a failed lookup from a refusal.
- **L3, `proved` for the [Verdict Lattice](packages/capability/formal/Verdict/Lattice.lean).** [Fifteen theorems](packages/capability/formal/Verdict/Proofs.lean) cover conjunction, refinement and gates. Failure absorbs other evidence. Unknown cannot make a conjunction pass. The count gate requires a verified zero. Six proofs cover retired gates. `retired_left_id` and `retired_right_id` establish that `retired` is the identity of `meetGate`. Theorems `retired_never_allows` and `all_retired_never_allows` rule out permission from retirement alone. Theorems `retired_cannot_clear_fail` and `retired_cannot_clear_unknown` preserve both outcomes in either order. The [oracle](packages/capability/test/capability.lean.oracle.ts) checks [112 verdict and gate cases](packages/capability/vectors/verdict-lattice.v1.json).
- **L3, `property-tested` for evidence completeness.** The [portable checks](packages/capability/test/conformance.test.ts) check `assessEvidenceCompleteness` against generated lists of gates. For example, `fail`, `unknown` and `retired` together yield `fail` with `partial` evidence. [Verified readings](packages/capability/src/verdict.ts) use a private WeakSet and a decoder seal. A copy or another decoder's reading yields unknown. The counts-only export omits raw values and returns no counts for empty input. Upstream authenticity, the Lean compiler, decoder correctness, adapter mappings and agreement beyond the fixed inputs remain **`not-checked`**.
- **L3, local distribution checks.** The [Worker](apps/site/test/worker-runtime-init.test.ts) returns 858 authority cases at `/vectors/authority-boundary.v1.json` and 112 verdict and gate cases at `/vectors/verdict-lattice.v1.json`. The [isolated npm tarball test](apps/cli/test/ratstack.e2e.test.ts) verifies all 970 portable vectors for L1–L3 via the [`ratstack/conformance` subpath](apps/cli/npm/ratstack/package.json) with zero runtime dependencies. The two JavaScript modules built from [the merged revision](https://github.com/joelhooks/rat-stack/tree/b4534cb0f9f28d46aa231061c0aa04efaa3607a0) total 10,894 bytes (10.9 KB) and load no Effect code. The test requires fewer than 15,000 bytes.
- **L3, `property-tested`.** [Delivery histories](packages/core/test/join-delivery-machine.model.test.ts) distinguish timeouts from final refusals. [Request geography](packages/events/test/request-geo.test.ts) checks omission of unusable fields. These results cover those inputs and decisions.
- **L4, `property-tested`.** [Feedback histories](packages/catalog/test/Feedback.property.test.ts) check replay handling. Delivery histories check submission identity across retries. Induction also **`proved`** `SameKey` in the [original join model](packages/core/spec/JoinIntake.spock) for any nonnegative retry limit.
- **L4, `bounded-checked` after a lost acknowledgement.** [DeliveryReplay](packages/core/spec/DeliveryReplay.md) exhausted 15,196 distinct states at depth 24. The [bounds](packages/core/spec/DeliveryReplay.spock) allow five attempts for one submission and one extra copy per attempt. The recipient commits the key and effect together. Eight weakened models expose seven faults. Two isolate different harms from changing the retry key. [Deterministic Effect replays](packages/core/test/delivery-replay-spec.test.ts) reproduce each failure and check the guarded run. A duplicate after a lost reply leaves one effect. [Coercing an uncertain outcome](packages/core/spec/DeliveryReplay.spock) to `not-applied` violates `unknown_remote_effect_preserved` even if later attempts lose their packets.
- **L4, `proved` for every positive attempt limit.** In [DeliveryReplay](packages/core/spec/DeliveryReplay.spock), Spock and Z3 discharged 215 obligations for `unbounded_proof`. Induction covers stable keys, at most one transactional recipient effect, no silent drop, terminal dead letters and preservation of unknown outcomes. It assumes the recipient commits the effect and receipt together.
- **L4, local recipient recovery.** `spock trace` checks observations from live Durable Objects in local `workerd` against the `recipient` model. A planted second effect makes the trace diverge. After a lost reply and a restart, the [workerd test](packages/interest/test/delivery-replay.runtime.test.ts) recovers the original receipt. Retrying the same key leaves one effect, even past the attempt cap. The test reads back all three terminal outcomes after restart. A stored receipt takes precedence (`applied`). Confirmed non-application across attempts gives `not-applied`. A lost reply from a separate recipient leaves `unknown`, even when that recipient applied the submission. The [storage reader](packages/interest/src/delivery-ledger-store.ts) maps legacy `alreadyApplied: false` to `unknown`. A legacy `true` requires a receipt. Forcing the receipt write to fail rolls back the counter write. Two concurrent retries then produce one application and one replay with the same receipt.
- **L4, limits of recovery.** The runtime test caught [both mutations planted in PR #504](https://github.com/joelhooks/rat-stack/pull/504). Skipping receipt lookup repeated the effect. Removing the terminal guard allowed a replay after exhaustion. Atomicity covers only writes in the same [Durable Object transaction](packages/interest/src/delivery-ledger-store.ts). External provider side effects, deployed persistence, production recovery, physical crashes, operator replay, fairness, eventual delivery and unbounded time remain **`not-checked`**.

#### Paid decisions and watched mail

- **L4, `proved` for judge admission.** Induction discharged 41 obligations in [JudgeAdmission](packages/judge-router/spec/JudgeAdmission.spock) for every router mode and nonnegative pass cap. One identity gets at most one paid call. A rate limit is final, a single-option menu never calls the judge and shadow mode never changes the live action. The model covers one identity in one pass and counts a pair of lane requests as one call.
- **L4 and L5, `proved` for mail custody.** Induction discharged 52 obligations in [Mailwatch](packages/mailwatch/spec/Mailwatch.spock) for one notice and any number of crashes. The notice stays pending until confirmed, the cursor moves only afterwards and every retry keeps the same fire ID. Delivery can repeat, so a recipient that needs one effect must deduplicate by that ID.
- **L3 and L4, `bounded-checked` for mail selection.** Two single-step models exhaust 2 and 800 distinct states. They cover late arrivals, exclusions, subject and body terms, deadlines, invites and replies. The [same tests](packages/mailwatch/test/mailwatch-spec.test.ts) prove both by induction.

#### Shelf inventory conservation

- **L4 in part, `proved` in Lean 4.37.0.** The model covers one SKU, any number of request slots and every finite command history from an empty shelf. Approved and shipped counts stay nonnegative and match the request phases. Their sum never exceeds stock. The [six theorems](packages/swag/formal/Shelf/Proofs.lean) cover initialization, each step, the final state, every trace state, cancellation and shipping. Withdrawing an approved request keeps its reservation. Shipping transfers one unit from approved to shipped.
- **L4 in part, `property-tested` for agreement.** The [differential suite](packages/swag/test/Shelf.lean.oracle.ts) runs the real `@rat-stack/swag` Domain aggregate in memory against the compiled Lean oracle. Across 100 generated histories and seven directed examples, it compares result tags, stock, both counters, request statuses and held units after each command. [The sample](packages/swag/formal/README.md) uses four slots and a fixed clock. The Lean compiler, JSON adapter, command mapping, deployed storage and transaction isolation remain **`not-checked`**.

#### Join intake recovery

- **L5, `proved` for every positive outbox revision limit.** Induction discharged 422 obligations for one submission, two messages in flight and one sweep reader. The [safety run](packages/core/spec/JoinIntakeOutbox.md) exhausted 111,158 distinct states at depth 21. That [bounded run](packages/core/spec/JoinIntakeOutbox.spock) allowed four revisions. Owed work stays indexed or has a revision awaiting acknowledgement and a scheduled alarm. All eight [weakened models](packages/core/test/join-intake-outbox-spec.test.ts) violate their named invariants. The replays exercise out-of-order updates and stale acknowledgements. Recovery assumes alarm delivery and an available index. The model establishes no time bound or eventual settlement.
- **L5, local runtime example.** The [workerd test](packages/interest/test/join-intake-outbox.runtime.test.ts) observes rollback on an outbox failure. During an index outage, the single native `Interest.alarm()` retries updates and expires a short-lived payload. After recovery, `InterestIndex` lists pending delivery and erasure work and excludes the expired contact. Its monotonic revisions prevent stale updates from undoing a mark or a clear. Production Durable Object migration and live Cloudflare alarm delivery remain **`not-checked`**.

#### Erasing a person

- **L5, `review-only` for the cartridge erasure audit.** The [audit](.brain/areas/crypto-shredding.mdfx#cartridges-that-will-seal) read the source of each cartridge that can hold personal data. It records the erase path, known gaps and the Alchemy release needed before any field can use the Domain Vault. No cartridge uses that Vault yet. Existing tests cover [per-contact sealing and erasure](packages/intake-live/test/sealed-intake-events.test.ts), [retention and erase markers](packages/interest/test/join-contact-retention.model.test.ts) and [sealed swag contacts](packages/swag/test/ContactSeal.property.test.ts). Tenant-scoped keys, surviving suppression stops, sealed snapshots, provider deletes, expiry of provider backups, key-store restores and root key custody remain **`not-checked`** in this repository.

#### One alarm for several obligations

- **L5, `proved` for every positive deadline limit.** Induction discharged 76 obligations for retry, retention and cleanup on one object. [SharedAlarm](packages/core/spec/SharedAlarm.md) explored 1,928 distinct states at depth seven. The [baseline](packages/core/spec/SharedAlarm.spock) gives each active obligation a deadline of 1, 2 or 3. The model keeps the alarm armed exactly while work remains and schedules it no later than the earliest deadline. [Effect replays](packages/core/test/shared-alarm-spec.test.ts) expose all five unsafe models. A competing overwrite and a premature clear violate `earliest_obligation_armed`. Skipping cleanup on cancellation, crashing before arming and clearing on restart violate `no_stranded_obligation`.
- **L5, `property-tested` for deadline selection.** The same suite compares `reconcileAlarmDeadline` with sorted active deadlines and rejects incomplete plans. The model assumes atomic publication. Deployed storage, alarm firing, timing precision, fairness and eventual completion remain **`not-checked`**.

#### Earlier join protocols

- **L3 and L5, `proved` for join safety.** The [base model](packages/core/spec/JoinIntake.spock) assumes one submission, atomic record and index writes and no erase during the request. Induction discharged 542 obligations for all nonnegative crash, retry and outage limits. An answer requires a committed or removed record. Delivery respects observed erasure, removal follows the tombstone, erase markers win and owed work remains indexed.
- **L5, `bounded-checked` for eventual settlement.** The [recorded runs](packages/core/spec/README.md) cover one submission, at most one crash, one provider retry and one event-store outage. [JoinIntakeSettles](packages/core/spec/JoinIntake.spock) also relies on fair progress, including continued sweeps and recovery of the event store. The model covers the work marker. Sealed payload retention, metadata writes and real alarms lie outside it.
- **L5, `bounded-checked` counterexamples.** [IndexAfterRecord](packages/core/spec/JoinIntake.spock) breaks `OwedIsFindable` when the record commits and the index write fails. [MarkBeforeSave](packages/core/spec/JoinIntake.spock) also fails when a sweep clears the mark before the save. Operators could retry by ID, but the sweep could still miss the work.
- **L5, `proved` for one erasure and one sweep.** Induction discharged 88 obligations. [Versioned cleanup](packages/core/spec/JoinIntakeSweepRace.spock) preserves work returned as pending. In the [nine-step replay](packages/core/test/join-intake-sweep-race.test.ts), `IntakeSweep` retries the deletion once with the version check and never without it. The index runs in memory. A [crash before the second mark](packages/core/spec/JoinIntakeSweepRace.spock) can still hide the erasure even with the check.
- **L3 and L5, `bounded-checked` counterexample.** [EarlyErase](packages/core/spec/JoinIntake.spock) breaks `EraseWins` when a later commit overwrites the mark. The [documented sticky guard](packages/core/spec/README.md#weaker-environments) can instead refuse the ready commit while the caller still gets an answer. The answer then lacks commit evidence. These traces concern the modeled protocol. The current adapter has separate [retention histories](packages/interest/test/join-contact-retention.model.test.ts).

### L6 and L7. What the fence establishes

- **L6, `lint-fenced` for Events and Flags imports.** [Boundary fixtures](packages/core/test/boundaries-rule.test.ts) reject imports outside the designated modules. In the [local removal examples](packages/core/test/cartridge-removal.test.ts), both site copies typecheck without the removed dependency. Planting its import in the Worker fails with `TS2307`.
- **L6, local preservation and absence.** With capture off, the request returns its original path with no visitor cookie, scheduled work or sink delivery. With default flags, list and read return the declarations and their defaults. The unavailable ledger rejects flips and evidence writes. Removing Database while retaining D1 Auth fails typechecking. Restoring Database clears the errors. [RunLog examples](packages/database/test/run-log.test.ts) exercise local SQLite and PGlite separately.
- **L6, local tarpit removal.** The [removal test](packages/tarpit/test/removal.test.ts) deletes the package from a disposable host and runs the README fallback. The host's own pages keep their replies, every decoy path returns the host's 404 and a leftover import fails typechecking. The [58 tarpit vectors](packages/tarpit/vectors/tarpit.v1.json) record which requests must pass through to the host. A [local workerd test](packages/tarpit/test/cloudflare.runtime.test.ts) checks atomic D1 commits, one alarm and the daily purge. Destruction of a deployed ledger and key, and expiry from D1 Time Travel, remain **`not-checked`**.
- **L6, local vendor swap.** The [isolation test](packages/core/test/cartridge-removal.test.ts) changes one [foundation import](packages/learn-feedback/src/foundation.ts) between D1 and Hyperdrive Postgres. Each site copy typechecks without the other vendor's implementation. A planted import of the excluded vendor fails. [Auth](packages/auth/src/auth.ts) selects the matching adapter. [Worker plans](packages/auth/test/database-auth.test.ts) show one vendor binding and the matching migration provider. The [bundle check](apps/site/scripts/startup-report.ts) rejects Auth and database modules in the public Worker. The private Worker does not isolate the unused adapter. [Auth](packages/auth/src/auth.ts) imports both on demand, so a local D1 build also contains the Postgres driver and a Hyperdrive build contains the D1 adapter. The site build lists the D1 bundle’s modules in `apps/site/dist/startup-auth/analysis.json`.
- **L6, `review-only` for state disposition.** The [Events procedure](packages/events/README.md#state-disposition) accounts for the bucket, stream and salt. The [Flags procedure](packages/flags/README.md#state-disposition) covers KV, ledger receipts and pending work. The [Database procedure](packages/database/README.md#state-disposition) distinguishes a swap, disablement, removal and destruction. Schema creation leaves existing rows at the source. Live deployment, production data migration, cessation of effects and resource destruction remain **`not-checked`**. Removal grants no permission to delete data.
- **L7, Shelf proof and oracle controls.** The [axiom audit](packages/swag/formal/Audit.lean) reports zero `sorryAx` dependencies across all six theorems. The [runner](packages/swag/scripts/check-lean.ts) allows only `propext`, `Classical.choice` and `Quot.sound` and rejects a planted `sorryAx`. The [oracle test](packages/swag/test/Shelf.lean.oracle.ts) detects a premature release at step four. If both Lean and Lake are absent locally, the task [warns that the proof did not run](packages/swag/test/lean-availability.test.ts) and exits successfully. The same run fails in GitHub Actions.
- **L7, local ledger checks.** The [ledger tests](packages/spec/test/ledger.test.ts) accept a complete example and reject missing targets, stale principle links, uncovered laws, invented identifiers, unknown evidence labels and a missing section. The [live check](packages/core/test/spec-ledger.test.ts) verifies references in this document. Local CI leaves site deployment, npm publication, full production conformance and a planted bug for every application guard **`not-checked`**.
- **L7, machine-readable evidence.** Run `pnpm spec:telemetry` to check the [ledger and sources](scripts/spec-sources.ts). The [local Worker test](apps/site/test/worker-runtime-init.test.ts) reads the public HTTP report at `/spec/telemetry.json`. The [schema](packages/spec/src/telemetry.ts) reports relative links, distinct targets, rule identifiers, badge counts, audited theorem names and counts, registered Spock models, and vector cases with the test that runs each suite. For each law it lists evidence tiers and sets `declaresNotChecked` to true when this ledger marks a claim as unchecked. Each badge counts once, even when two laws share it. [Drift tests](packages/spec/test/telemetry.test.ts) reject missing laws, broken references and invalid evidence. [PR checks](.github/workflows/ci.yml) publish the JSON in the job summary and the `turbo-runs` artifact. This report inventories evidence. Run the cited checks to establish results for a revision.
- **L7, portable conformance suites.** Eight suites beside the capability vectors use versioned JSON and synthetic data. They cover [X reads](packages/x/test/reads.test.ts), [iPhone reads](packages/iphone/test/conformance.test.ts), [iPhone actions](packages/iphone/test/acts.test.ts), [judge routing](packages/judge-router/test/conformance.test.ts), [mailbox replay](packages/mailwatch/test/conformance.test.ts), [private wiki access](packages/private-wiki/test/conformance.test.ts), [loop decisions](packages/loops/test/conformance.test.ts) and [tarpit replies](packages/tarpit/test/conformance.test.ts). The last five also plant a faulty adapter and name the cases it breaks. Live providers, physical devices and host adapters outside this repository remain **`not-checked`**.
- **L7, `property-tested` for command policy.** [Generated commit messages](packages/core/test/vcs-command-policy.test.ts) exercise both allowed commands and rejected attempts to skip checks.
- **L7, `lint-fenced` for selected test shortcuts.** The [canary](packages/core/test/effect-fence-canary.test.ts) checks that planted diagnostics actually fire. The [protocol tests](packages/core/test/join-intake-spec.test.ts) require the weaker models to fail for the expected reason. A [passing counterexample test](.brain/resources/lore/epistemic-telemetry.mdfx#controls) records a violation in that configuration. The settlement test accepts only a completed search. The same suite checks that a model that fails to parse or exhausts its budget is never reported as checked.

To inspect a claim, run its cited check and keep the result with the revision. For the protocol, build the checker adapter with `pnpm --filter @rat-stack/spec build`, then run `pnpm --filter @rat-stack/core exec vitest run test/join-intake-spec.test.ts` and read the warnings as well as the exit status. For the repository gate, run `pnpm turbo run check test build --summarize`. Neither command certifies a deployment.
