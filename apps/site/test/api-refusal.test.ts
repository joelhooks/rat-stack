import { expect, it } from "@effect/vitest";
import { learnRecordContract } from "@rat-stack/core/contracts";
import { Effect, Schema } from "effect";
import * as Arbitrary from "effect/Arbitrary";
import * as HttpApiError from "effect/http-api/HttpApiError";
import type * as SchemaAST from "effect/SchemaAST";

import { fenceMessage } from "../../../packages/core/test/fixtures/fence-message.ts";
import { apiRefusalMessage } from "../src/api-refusal.js";
import { apiProjection } from "../src/app.js";

const refusalFor = (
  schema: Schema.Decoder<unknown>,
  input: Schema.Json,
  options?: SchemaAST.ParseOptions
) =>
  Schema.decodeUnknownEffect(schema)(input, options).pipe(
    Effect.matchEffect({
      onFailure: (cause) =>
        Effect.succeed(
          new HttpApiError.HttpApiSchemaError({ cause, kind: "Payload" })
        ),
      onSuccess: () => Effect.die("The input was expected to fail its schema."),
    })
  );

it.effect(
  "keeps each field path beside its own reason on a union refusal",
  () =>
    Effect.gen(function* unionRefusal() {
      const message = apiRefusalMessage(
        yield* refusalFor(learnRecordContract.input, {
          event: { at: 0, id: "a", kind: "shown", version: 1 },
        })
      );

      expect(message).toContain('Missing key at ["event"]["depth"]');
      expect(message).toMatch(/Expected "used"[^;]* at \["event"\]\["kind"\]/u);
      expect(fenceMessage(message), message).toBeDefined();
    })
);

it("documents the text/plain refusal body on every /api 400", () => {
  const operations = Object.entries(apiProjection.openApi().paths).flatMap(
    ([path, item]) =>
      [item.get, item.put, item.post].flatMap((operation) =>
        operation === undefined ? [] : [[path, operation] as const]
      )
  );

  expect(operations.length).toBeGreaterThan(0);

  for (const [path, operation] of operations) {
    expect(
      operation.responses["400"]?.content?.["text/plain"],
      path
    ).toBeDefined();
  }
});

it.effect("keeps one Fix step when a schema message itself says Fix", () =>
  Effect.gen(function* oneFix() {
    const message = apiRefusalMessage(
      yield* refusalFor(
        Schema.Struct({
          name: Schema.String.check(
            Schema.makeFilter(() => "Bad name. Fix: `rename it`.")
          ),
        }),
        { name: "x" }
      )
    );

    expect(message).toContain('["name"]');
    expect(message.split(" Fix: ")).toHaveLength(2);
    expect(fenceMessage(message), message).toBeDefined();
  })
);

const Canary = Schema.String.check(Schema.isPattern(/^[a-z]{12}$/u));

const Fault = Schema.Literals(["type", "filter", "literal", "excess", "union"]);

const leaky = Schema.Struct({
  count: Schema.Number,
  name: Schema.String.check(Schema.isMaxLength(3)),
  size: Schema.Literals(["s", "m"]),
  pick: Schema.Union([Schema.Number, Schema.Boolean]),
});

const valid = { count: 1, name: "ok", pick: 1, size: "s" };

const faultyField: Record<typeof Fault.Type, string> = {
  excess: "extra",
  filter: "name",
  literal: "size",
  type: "count",
  union: "pick",
};

const inputFor = (fault: typeof Fault.Type, canary: string) => ({
  ...valid,
  [faultyField[fault]]: canary,
});

it.effect.prop(
  "never echoes the rejected input, even when the decoder reports it",
  {
    canary: Arbitrary.schema(Canary),
    fault: Arbitrary.schema(Fault),
  },
  ({ canary, fault }) =>
    Effect.gen(function* quietRefusal() {
      const message = apiRefusalMessage(
        yield* refusalFor(leaky, inputFor(fault, canary), {
          onExcessProperty: "error",
          reportInput: true,
        })
      );

      expect(message).not.toContain(canary);
      expect(fenceMessage(message), message).toBeDefined();
    })
);
