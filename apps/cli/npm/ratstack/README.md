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

Install `ratstack` and import the checks and cases separately. The checks have no runtime dependencies and load no Effect code.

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

Each check returns `total`, `passed` and `mismatches`. Pass your own evaluator as the second argument to compare its results with the expected answers. The [evidence report](https://ratstack.sh/spec/telemetry.json) lists the checks behind each law.

## Source

Built from [`apps/cli`](https://github.com/joelhooks/rat-stack/tree/main/apps/cli) and published from CI with npm provenance. `THIRD_PARTY_LICENSES.md` lists the bundled packages and their licenses.
