import { expect, it } from "@effect/vitest";
import { Arbitrary, Effect, Match, Schema } from "effect";

import { Approve } from "../src/Shelf/Approve.command.ts";
import { Decline } from "../src/Shelf/Decline.command.ts";
import { MarkShipped } from "../src/Shelf/MarkShipped.command.ts";
import { ReleaseUnit } from "../src/Shelf/ReleaseUnit.command.ts";
import { SetCount } from "../src/Shelf/SetCount.command.ts";
import { SetShipTo } from "../src/Shelf/SetShipTo.command.ts";
import { Shelf } from "../src/Shelf/Shelf.aggregate.ts";
import { SHELF } from "../src/Shelf/Shelf.id.ts";
import { SubmitRequest } from "../src/Shelf/SubmitRequest.command.ts";
import { Country } from "../src/Shelf/SwagValues.ts";
import { WithdrawRequest } from "../src/Shelf/WithdrawRequest.command.ts";
import { Command, oracle, slots } from "./lean-oracle.ts";
import type { History } from "./lean-oracle.ts";
import {
  asOperatorAndIntake,
  contactDigestOf,
  freshSwagLayer,
  personKeyOf,
  rejectionTag,
  requestIdOf,
  secretOf,
  testKid,
} from "./swag-world.ts";

const sku = "shirt-m";

const country = Country.make("US");

const ids = Array.from({ length: slots }, (_, id) => requestIdOf(id));

const commandFor = Match.type<typeof Command.Type>().pipe(
  Match.discriminatorsExhaustive("op")({
    setCount: ({ n }) => new SetCount({ sku, count: n }),
    submit: ({ id }) =>
      new SubmitRequest({
        requestId: requestIdOf(id),
        sku,
        country,
        emailKey: personKeyOf("e", id),
        addressKey: personKeyOf("a", id),
        sourceKey: personKeyOf("b", id),
        secretDigest: secretOf(id, true),
        contactDigest: contactDigestOf(id),
        kid: testKid,
      }),
    approve: ({ id }) => new Approve({ requestId: requestIdOf(id) }),
    decline: ({ id }) =>
      new Decline({ requestId: requestIdOf(id), reason: "other" }),
    ship: ({ id }) => new MarkShipped({ requestId: requestIdOf(id) }),
    release: ({ id }) => new ReleaseUnit({ requestId: requestIdOf(id) }),
    withdraw: ({ id }) =>
      new WithdrawRequest({
        requestId: requestIdOf(id),
        secretDigest: secretOf(id, true),
      }),
  })
);

const compare = Effect.fnUntraced(
  function* compare(commands: History, mutant: boolean) {
    const steps = yield* oracle(commands);
    expect(steps).toHaveLength(commands.length);
    const shelves = yield* Shelf;
    yield* shelves.send(SHELF, new SetShipTo({ countries: [country] }));

    for (const [index, command] of commands.entries()) {
      const step = index + 1;
      const expected = steps[index];

      const cancels =
        mutant &&
        command.op === "withdraw" &&
        (yield* shelves.get(SHELF)).requests[requestIdOf(command.id)]
          ?.status === "approved";

      const result = yield* rejectionTag(
        shelves.send(SHELF, commandFor(command))
      );

      const state = yield* shelves.get(SHELF);

      const actual = {
        result,
        count: state.counts[sku] ?? 0,
        approved: (state.approved[sku] ?? 0) - (cancels ? 1 : 0),
        shipped: state.shipped[sku] ?? 0,
      };

      for (const field of ["result", "count", "approved", "shipped"] as const) {
        if (expected?.[field] !== actual[field]) {
          return {
            step,
            field,
            expected: expected?.[field],
            actual: actual[field],
          };
        }
      }

      const requests = ids.map((id) => {
        const request = state.requests[id];

        return request === undefined
          ? { status: "absent", unitHeld: false }
          : { status: request.status, unitHeld: request.unitHeld };
      });

      expect(requests, `requests after step ${step}`).toEqual(
        expected?.requests
      );
      expect(Object.keys(state.requests)).toHaveLength(
        requests.filter(({ status }) => status !== "absent").length
      );
    }

    return "agreed";
  },
  asOperatorAndIntake,
  Effect.provide(freshSwagLayer)
);

const agrees = Effect.fnUntraced(function* agrees(commands: History) {
  expect(yield* compare(commands, false)).toBe("agreed");
});

const one = { op: "setCount", n: 1 } as const;

const submit = { op: "submit", id: 0 } as const;

const approve = { op: "approve", id: 0 } as const;

const ship = { op: "ship", id: 0 } as const;

const release = { op: "release", id: 0 } as const;

const cancelled = [one, submit, approve, { op: "withdraw", id: 0 }] as const;

const next = { op: "submit", id: 1 } as const;

const zero = { op: "setCount", n: 0 } as const;

const directed = {
  "ship a cancelled reservation": [...cancelled, ship, ship, release],
  "block another request while cancellation holds the last unit": [
    ...cancelled,
    next,
  ],
  "release a cancelled unit once": [...cancelled, release, release, ship, next],
  "repeat approval and submission at zero availability": [
    one,
    submit,
    approve,
    approve,
    submit,
  ],
  "refuse counts below held and shipped commitments": [
    one,
    submit,
    approve,
    zero,
    ship,
    zero,
  ],
  "reject pending shipment and oversubscribed approval": [
    one,
    submit,
    ship,
    next,
    approve,
    { op: "approve", id: 1 },
  ],
  "close a full queue and reopen it on decline": [
    one,
    submit,
    next,
    { op: "submit", id: 2 },
    { op: "submit", id: 3 },
    { op: "decline", id: 0 },
    { op: "submit", id: 3 },
  ],
} satisfies Record<string, History>;

for (const [name, commands] of Object.entries(directed)) {
  it.effect(name, () => agrees(commands));
}

const histories = Schema.Array(Command).check(
  Schema.isMinLength(1),
  Schema.isMaxLength(32)
);

const openings = {
  empty: [],
  pending: [one, submit, next],
  reserved: [one, submit, next, approve],
  cancelled,
} satisfies Record<string, History>;

for (const [name, opening] of Object.entries(openings)) {
  it.effect.prop(
    `Shelf agrees with Lean after each command starting from ${name}`,
    { history: Arbitrary.schema(histories) },
    ({ history }) => agrees([...opening, ...history]),
    { arbitrary: { runs: 25 } }
  );
}

it.effect("detects premature return of a cancelled unit", () =>
  Effect.gen(function* mutant() {
    expect(yield* compare(cancelled, true)).toEqual({
      step: 4,
      field: "approved",
      expected: 1,
      actual: 0,
    });
  })
);
