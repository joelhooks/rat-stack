# Judge Router cartridge

`@rat-stack/judge-router` is a reusable, rules-first bounded decision routing cartridge with a redacted shadow judge, atomic admission ledger, and frozen scorecard promotion harness.

It owns:

- **Code-first legal menu + deterministic `v0` baseline (`makeJudgeRouter`)**: pure application code computes the allowed action menu and facts first. Singleton menus (`allowed.length === 1`) short-circuit with zero model calls and zero admission spend. The deterministic rules router always executes and remains the fallback.
- **Effect `Judge` port + strict `JudgeState` fence (`@rat-stack/judge-router`)**: validates every state through the router's Effect `Schema` with `{ onExcessProperty: "error" }`, enforces a conservative `<32K` token ceiling (`checkTokenBudget`), and averages `choice` questions in canonical + reversed option order (`askWithLaneAverage`, algorithm `canonical-reverse-mean-v1`), retaining both raw receipts.
- **Atomic admission ledger (`AdmissionLedger`)**: claims `(sourceRevision, contextRevision, questionSetVersion)` atomically as `pending` before any paid model call, caps claims per pass (`maxPairsPerPass`, default `10`) while counting overflow as `deferred`, and treats `pending` and `failed` (including HTTP `429`) as terminal with zero automatic retries.
- **Pinned TypeSafe adapter (`@rat-stack/judge-router/typesafe`)**: pins `jev-1.13.0` by default, rejects moving aliases such as `jev-latest` at layer construction, asserts response `model === pinned`, maps `429` to terminal `JudgeRateLimited`, and reads a caller-supplied `Redacted` per-app key.
- **Node SQLite WAL & receipt sink (`@rat-stack/judge-router/node`)**: persists atomic admission claims in built-in `node:sqlite` (`WAL`, `synchronous = FULL`, `0600` file in `0700` dir) and appends immutable private JSONL receipts.
- **Eval & scorecard harness (`@rat-stack/judge-router/eval`)**: separates `synthetic`, `explicit`, and `inferred` cohorts, validates 10+10 synthetic fixtures, computes exact 95% Clopper–Pearson intervals (`null` on zero denominator), Wilson lower bounds, macro-F1, planted-bug mutation checks (`verifyMutationFails`), and promotion verdicts (`evaluatePromotion`) using `@rat-stack/capability/verdict`.

## Privacy rule

Third-party judge models receive only allowlisted, schema-validated summaries and code-derived facts. Never pass raw customer text, raw transcripts, encrypted bodies, credentials, exact locations, or unallowlisted identifiers into `JudgeState`. Keep admission SQLite files, receipt logs, and per-app API keys private to the host application.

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
