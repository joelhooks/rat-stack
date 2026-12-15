import * as NodeServices from "@effect/platform-node/NodeServices";
import { Effect, Schema, Stream } from "effect";
import { ChildProcess } from "effect/process";

import { runChild } from "../scripts/run-child.ts";

export const slots = 4;

const id = Schema.Int.check(
  Schema.isBetween({ minimum: 0, maximum: slots - 1 })
);

export const Command = Schema.Union([
  Schema.Struct({
    op: Schema.Literal("setCount"),
    n: Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 3 })),
  }),
  Schema.Struct({ op: Schema.Literal("submit"), id }),
  Schema.Struct({ op: Schema.Literal("approve"), id }),
  Schema.Struct({ op: Schema.Literal("decline"), id }),
  Schema.Struct({ op: Schema.Literal("withdraw"), id }),
  Schema.Struct({ op: Schema.Literal("ship"), id }),
  Schema.Struct({ op: Schema.Literal("release"), id }),
]);

export type History = readonly (typeof Command.Type)[];

const encode = Schema.encodeEffect(
  Schema.fromJsonString(
    Schema.Struct({
      version: Schema.Literal(1),
      slots: Schema.Literal(slots),
      commands: Schema.Array(Command),
    })
  )
);

const Request = Schema.Struct({
  status: Schema.Literals([
    "absent",
    "pending",
    "approved",
    "cancelled",
    "shipped",
    "declined",
    "withdrawn",
  ]),
  unitHeld: Schema.Boolean,
});

const Step = Schema.Struct({
  result: Schema.Literals([
    "accepted",
    "CountBelowCommitted",
    "RequestNotFound",
    "NotApproved",
    "OutOfStock",
  ]),
  count: Schema.Int,
  approved: Schema.Int,
  shipped: Schema.Int,
  requests: Schema.Array(Request).check(
    Schema.isMinLength(slots),
    Schema.isMaxLength(slots)
  ),
});

const decode = Schema.decodeEffect(
  Schema.fromJsonString(
    Schema.Struct({
      version: Schema.Literal(1),
      steps: Schema.Array(Step),
    })
  )
);

export const oracle = Effect.fnUntraced(function* oracle(commands: History) {
  const input = yield* encode({ version: 1, slots, commands });

  const output = yield* runChild(
    ChildProcess.make(
      `${import.meta.dirname}/../formal/.lake/build/bin/shelf-oracle`,
      [],
      { stdin: Stream.succeed(input).pipe(Stream.encodeText) }
    )
  );

  const response = yield* decode(output);

  return response.steps;
}, Effect.provide(NodeServices.layer));
