import { expect, it } from "@effect/vitest";
import * as Output from "alchemy/Output";
import { Effect, Redacted, Schema } from "effect";

import stack from "../alchemy.run.js";
import { services } from "./binding-services.js";

const SuggestionBinding = Schema.Struct({
  bindings: Schema.Array(
    Schema.Struct({
      name: Schema.String,
      service: Schema.Unknown,
      type: Schema.String,
    })
  ),
  env: Schema.Record(Schema.String, Schema.Unknown),
});

const declaredBinding = stack.pipe(
  Effect.flatMap((compiled) =>
    Schema.decodeUnknownEffect(SuggestionBinding)(
      compiled.bindings.Mischief?.find(
        (binding) => binding.sid === "CatalogWorker"
      )?.data
    )
  )
);

it.effect(
  "binds the Catalog Worker to Mischief as a private service with the operator token as a redacted secret",
  () =>
    Effect.gen(function* checkSuggestionBinding() {
      const declared = yield* declaredBinding;
      const binding = declared.bindings.at(0);

      expect(declared.bindings).toHaveLength(1);
      expect(binding).toMatchObject({ name: "CATALOG", type: "service" });
      expect(
        Object.keys(
          yield* Schema.decodeUnknownEffect(
            Schema.Record(Schema.String, Schema.Unknown)
          )(Output.resolveUpstream(binding?.service))
        )
      ).toEqual(["CatalogWorker"]);

      const token = declared.env.CATALOG_OPERATOR_TOKEN;

      expect(Redacted.isRedacted(token)).toBe(true);
      expect(String(token)).not.toContain("synthetic-operator-token");
    }).pipe(
      Effect.provide(
        services({ CATALOG_OPERATOR_TOKEN: "synthetic-operator-token" })
      )
    )
);

it.effect(
  "declares the service binding without a token when none is configured, so suggestions fail closed",
  () =>
    Effect.gen(function* checkUnconfiguredBinding() {
      const declared = yield* declaredBinding;

      expect(declared.bindings).toHaveLength(1);
      expect(declared.env).toEqual({});
    }).pipe(Effect.provide(services({})))
);
