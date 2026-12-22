# Judge Router cartridge

`@rat-stack/judge-router` is a reusable, rules-first bounded decision routing cartridge with a redacted shadow judge, atomic admission ledger, and frozen scorecard promotion harness.

It owns:

- **Code-first legal menu + deterministic `v0` baseline (`makeJudgeRouter`)**: pure application code computes the allowed action menu and facts first. Singleton menus (`allowed.length === 1`) short-circuit with zero model calls and zero admission spend. The deterministic rules router always executes and remains the fallback.
- **Effect `Judge` port + strict `JudgeState` fence (`@rat-stack/judge-router`)**: validates every state through the router's Effect `Schema` with `{ onExcessProperty: "error" }`, enforces a conservative `<32K` token ceiling (`checkTokenBudget`), and averages `choice` questions in canonical + reversed option order (`askWithLaneAverage`, algorithm `canonical-reverse-mean-v1`), retaining both raw receipts.
- **Atomic admission ledger (`AdmissionLedger`)**: claims `(sourceRevision, contextRevision, questionSetVersion, model)` atomically as `pending` before any paid model call, stores the judge's full answer with the `completed` status, caps claims per pass (`maxPairsPerPass`, default `10`) while counting overflow as `deferred`, and treats `pending` and `failed` (including HTTP `429`) as terminal with zero automatic retries.
- **Pinned TypeSafe adapter (`@rat-stack/judge-router/typesafe`)**: pins `jev-1.13.0` by default, rejects moving aliases such as `jev-latest` at layer construction, asserts response `model === pinned`, maps `429` to terminal `JudgeRateLimited`, and reads a caller-supplied `Redacted` per-app key.
- **Node SQLite WAL & receipt sink (`@rat-stack/judge-router/node`)**: persists atomic admission claims in built-in `node:sqlite` (`WAL`, `synchronous = FULL`, `0600` file in `0700` dir) and appends immutable private JSONL receipts.
- **Eval & scorecard harness (`@rat-stack/judge-router/eval`)**: separates `synthetic`, `explicit`, and `inferred` cohorts, validates 10+10 synthetic fixtures, computes exact 95% Clopper–Pearson intervals (`null` on zero denominator), Wilson lower bounds, macro-F1, planted-bug mutation checks (`verifyMutationFails`), and promotion verdicts (`evaluatePromotion`) using `@rat-stack/capability/verdict`.

- **Eval check (`@rat-stack/judge-router/check`)**: turns one eval run into a [`@rat-stack/check-harness`](../check-harness/README.md) verdict with counts only. See [Evaluate a judge](#evaluate-a-judge).

A repeated identity costs nothing. The router reads the recorded answer from the ledger, applies the current confidence policy and returns it with status `replayed-completed`. `rawJudge` holds the original answer. The model comes from `Judge.model`, so changing the pinned model gives every case a new identity. An answer from any other model fails with `JudgeModelMismatch`.

### Upgrade an existing SQLite ledger

Opening an older ledger adds the `model` and `outcome_json` columns. Rows written before the upgrade stay in the file but match no new identity, because they record neither the model nor the answer. The first pass after the upgrade can therefore pay again for those cases, up to `maxPairsPerPass`.

## Evaluate a judge

`evaluateJudgeCheck` takes the cases, the routing receipts, the promotion policy and a list of planted bugs. It is pure. It returns a private `report` and a `verdict` that is safe to print. Every verdict sets `evaluationOnly: true`, so `appliesToRequest` refuses it and an eval can never authorize a deploy.

It checks coverage before it scores behaviour:

| What happened | Outcome | Reason |
| --- | --- | --- |
| Every gate passes and every planted bug is caught | `passed` | `EVAL-PASSED` |
| Full coverage, safety gate fails | `failed` | `EVAL-SAFETY-GATE-FAILED` |
| Full coverage, recall or the comparison with rules fails | `failed` | `EVAL-BEHAVIOR-GATE-FAILED` |
| Too few cases to decide | `not-settled` | `EVAL-CASES-INSUFFICIENT` |
| No planted bugs, or one was missed | `not-settled` | `EVAL-CONTROL-MISSED` |
| The judge was unavailable, rate limited or refused the case | `not-settled` | `EVAL-JUDGE-FAILED` |
| A claim never finished | `not-settled` | `EVAL-PENDING` |
| The pass cap stopped the run | `not-settled` | `EVAL-DEFERRED` |
| A case has no answer from this model and question set | `not-settled` | `EVAL-CASES-MISSING` |
| A case ID repeats, or a case expects an unknown action | `not-settled` | `EVAL-DATASET-INVALID` |
| The router ran rules only | `not-settled` | `EVAL-NOT-CHECKED` |

Every `not-settled` verdict sets `attention: "owner"`, because polling again cannot finish the run. Wrap the whole run in `runJudgeCheck`. A ledger error then becomes `errored`.

`control` counts the planted bugs caught in this run. Each planted bug changes the run's predictions, and the gates must fail on the changed set. Recall and its two lower bounds are whole basis points, rounded down. They appear only after full coverage. `paidCalls` counts a failed pair as one call, its minimum. `tokensLowerBound` leaves out calls that reported no usage, and `unknownTokenCalls` counts them.

Get the pass ID from `deriveEvalPassId({ candidate, dataset, questionSetVersion, model })`. A retry gets the same ID, so it shares the first run's cap. A random ID would reset the cap.

Synthetic and inferred reports list each failed case. A held-out `explicit` report holds totals and `lookCount` only. The caller stores `lookCount` and passes it back as `priorLooks`. A run that reveals no totals does not add a look.

### `eval:replay`

`pnpm eval:replay` from the repository root runs [`scripts/eval-replay.ts`](scripts/eval-replay.ts) through Turbo after `check`, `build` and `test`. It records synthetic answers in a memory ledger, then replays them with a judge that crashes if called. It makes no network calls, costs nothing and prints one line of JSON with counts. Turbo caches a pass.

### `eval:live`

A live eval pays a real judge, so this package ships no script for it. The host that owns the key and the private cases defines one:

- Name the task `eval:live`, set `"cache": false` in `turbo.json` and run it only by hand.
- Never run it in pull request CI. [`workflow-credentials.test.ts`](../core/test/workflow-credentials.test.ts) allows those jobs only the Turbo cache credentials, so a judge key there fails the gate.
- Use `sqliteAdmissionLedgerLayer`, a pass ID from `deriveEvalPassId` and an explicit `maxPairsPerPass`.
- Route in `shadow` mode. Print the verdict with `emit` and keep the report in a private file.

## Privacy rule

Third-party judge models receive only allowlisted, schema-validated summaries and code-derived facts. Never pass raw customer text, raw transcripts, encrypted bodies, credentials, exact locations, or unallowlisted identifiers into `JudgeState`. The ledger stores the judge's answer, including option probabilities and request IDs, but never the state. Keep admission SQLite files, receipt logs, and per-app API keys private to the host application.

## Wire an application

Put all `@rat-stack/judge-router` imports in one consumer seam file (for example `src/judge-router.ts`):

```ts
import { DEFAULT_JEV_MODEL, makeJudgeRouter } from "@rat-stack/judge-router";
import {
  fileReceiptSinkLayer,
  sqliteAdmissionLedgerLayer,
} from "@rat-stack/judge-router/node";
import { typeSafeJudgeLayer } from "@rat-stack/judge-router/typesafe";
import { Layer, Redacted } from "effect";

export const router = makeJudgeRouter(myDomainSpec);

export const makeLiveJudgeRouterLayer = (config: {
  readonly apiKey: Redacted.Redacted;
  readonly dbPath: string;
  readonly receiptsPath: string;
}) =>
  Layer.mergeAll(
    typeSafeJudgeLayer({ apiKey: config.apiKey, model: DEFAULT_JEV_MODEL }),
    sqliteAdmissionLedgerLayer({ path: config.dbPath }),
    fileReceiptSinkLayer({ path: config.receiptsPath })
  );
```

## Remove the cartridge

To disable while keeping the package installed, switch the seam to `@rat-stack/judge-router/off`:

```ts
import { makeRulesOnlyRouter } from "@rat-stack/judge-router/off";

export const router = makeRulesOnlyRouter(myDomainSpec);
```

To remove `@rat-stack/judge-router` completely from a host application:

1. Replace the seam file with direct pure evaluation of your domain's `computeMenu` and `rules` functions:

```ts
import { Effect } from "effect";

export const routeEvent = (event: MyEvent) =>
  Effect.sync(() => {
    const menu = myDomainSpec.computeMenu(event);

    if (menu.allowed.length === 1) {
      return { action: menu.allowed[0] };
    }

    return { action: myDomainSpec.rules(menu.state, menu.allowed).action };
  });
```

2. Remove `"@rat-stack/judge-router"` from the host app's `package.json`, stop any scheduled shadow passes, and delete `packages/judge-router` if vendored.
3. Run `pnpm install` and `pnpm turbo run check test build --summarize`.

### State disposition

- **Disabled**: `@rat-stack/judge-router` remains installed with `mode: "rules-only"` or `@rat-stack/judge-router/off`. Existing SQLite admission databases, receipt JSONL logs, and Lockjaw API keys remain owned by the deployment.
- **Removed**: The host application runs only its pure `computeMenu` + `rules` baseline without importing `@rat-stack/judge-router`. Zero model calls, zero admission claims, and zero shadow passes execute. Record the owner and retention schedule for any retained SQLite admission files and receipt logs.
- **Destroyed**: An authorized operator deletes the named SQLite admission database, private receipt JSONL files, and revokes the per-app Lockjaw TypeSafe API key, then verifies their absence. Removal alone never authorizes destruction.

## Check

Run `pnpm --filter @rat-stack/judge-router check test build`. All tests and the L6 removal proof use 100% synthetic fixtures.

## Conformance vectors

[`vectors/route.v1.json`](vectors/route.v1.json) holds 23 synthetic routing cases. Decode them with `JudgeRouteVectors` and pass them to `runJudgeRouteVectors(vectors, open)` from [`src/conformance.ts`](src/conformance.ts). For each case, `open` returns a fresh `AdmissionLedger` and the router factory. The runner scripts both judge lanes and compares the status, judge calls, gated action, effective action, confidence hold and failure tag. A case passes when its `failures` list is empty. The [reference test](test/conformance.test.ts) runs the memory and SQLite ledgers.
