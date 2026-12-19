# ratstack

Learn [rat-stack](https://ratstack.sh) one concept at a time, without a checkout.

`ratstack` runs the local learn commands and an MCP server. Progress and display preferences stay in `~/.rat-learn` on your machine. Set `RAT_LEARN_DIRECTORY` to use another directory. The public concept deck comes from `https://ratstack.sh`.

## Commands

```sh
npx ratstack learnNext
npx ratstack learnRecord --event '{"conceptId":"lore.context-and-requirements","kind":"shown"}'
npx ratstack learnPreferences
npx ratstack learnSetPreferences --width wide
npx ratstack mcp
```

`npx ratstack --help` lists every command and flag.

## MCP

Add the server to an MCP client:

```json
{ "command": "npx", "args": ["-y", "ratstack", "mcp"] }
```

The server exposes the local learn tools only.

## Check conformance

`ratstack verify` runs all 970 portable vectors offline. It also checks the format and model expectations of every `.spock` file under `./spec` and `./specs`. Use `--specs` to choose another directory.

```sh
ratstack verify --json
ratstack verify --specs ./protocols --prove --require-spock
```

Install `spock-cli` alongside the CLI or put `spock` on your path. A mutant passes only when Spock observes its expected violation. With `--prove`, Z3 must discharge every safety obligation for a proof. A counterexample to induction fails the run.

Missing tools appear under `notChecked`. Add `--require-spock` in CI to fail when the requested checks cannot run or no specs were found. A passing score covers the checks that ran. Your application still needs its own evidence for the remaining laws.

Install `ratstack` and import the checks separately from the 970 portable vectors. These include 858 authority cases and 112 verdict and gate cases. The checks have no runtime dependencies and load no Effect code.

```js
import {
  verifyAuthorityVectors,
  verifyVerdictVectors,
} from "ratstack/conformance";
import authority from "ratstack/vectors/authority-boundary.v1.json" with { type: "json" };
import verdicts from "ratstack/vectors/verdict-lattice.v1.json" with { type: "json" };

console.log(verifyAuthorityVectors(authority));
console.log(verifyVerdictVectors(verdicts));
```

Each check returns `total`, `passed` and `mismatches`. Pass your own evaluator as the second argument to compare its results with the expected answers.

The authority cases use the reference policy. To check another policy, supply your own facts and expected decisions to `verifyAuthorityProfile`. Each case needs a unique ID.

```js
import {
  verifyAuthorityProfile,
  assessEvidenceCompleteness,
} from "ratstack/conformance";

const cases = [
  { id: "same", input: { tenant: 1, projectOwner: 1 }, expected: "publish" },
  { id: "other", input: { tenant: 1, projectOwner: 2 }, expected: "isolate" },
];
console.log(
  verifyAuthorityProfile(cases, ({ tenant, projectOwner }) =>
    tenant === projectOwner ? "publish" : "isolate"
  )
);
console.log(assessEvidenceCompleteness(["fail", "unknown", "retired"]));
```

The last call returns `verdict: "fail"` and `completeness: "partial"`. A `retired` gate leaves active results unchanged. An empty or entirely retired set cannot pass.

Lean 4.37.0 checks 26 theorems across the reference models for inventory, authority and verdicts. Custom profiles need their own evidence.

The [specification guide](https://ratstack.sh/systems/specification) also covers two recovery checks in the repository. DeliveryReplay tracks a dead letter’s `remoteEffect` as `applied`, `not-applied` or `unknown`. SharedAlarm checks that one alarm covers the earliest active deadline.

The [JSON report](https://ratstack.sh/spec/telemetry.json) lists evidence tiers and counts theorems and vectors. For each law, `declaresNotChecked` indicates whether the ledger marks any claim as unchecked. See the [conformance ledger in SPEC.md](https://github.com/joelhooks/rat-stack/blob/main/SPEC.md#5-reference-implementation-conformance-ledger) for individual unchecked claims and the checks cited for each law.

## Source

Built from [`apps/cli`](https://github.com/joelhooks/rat-stack/tree/main/apps/cli) and published from CI with npm provenance. `THIRD_PARTY_LICENSES.md` lists the bundled packages and their licenses.
