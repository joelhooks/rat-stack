/* oxlint-disable typescript/no-unsafe-argument, typescript/no-unsafe-call, typescript/no-unsafe-member-access, typescript/no-unsafe-assignment -- A process for the test to kill, run by itself without types. */
import { argv, stdout } from "node:process";

import { Effect } from "effect";

import { Ledger, ledgerLayer } from "../../dist/ledger.js";

const file = argv.at(2);

const agent = argv.at(3);

const program = Effect.gen(function* committer() {
  const ledger = yield* Ledger;

  for (let turn = 0; ; turn += 1) {
    const { revision } = yield* ledger.facts;

    const landed = yield* Effect.isSuccess(
      ledger.commit({
        base: revision,
        did: `${agent} ${turn}`,
        patch: {
          points: Array.from({ length: 20 }, (_, place) => ({
            id: `+.${place}`,
            was: null,
            now: [turn, place, 0],
          })),
          faces: [],
          names: [],
        },
        reads: { points: [], faces: [], names: [] },
        undoes: null,
        place: null,
      })
    );

    if (landed) {
      stdout.write(`${turn}\n`);
    }
  }
});

await Effect.runPromise(
  program.pipe(Effect.provide(ledgerLayer({ file, model: "m", agent })))
);
