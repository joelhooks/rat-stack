import { expect, it } from "@effect/vitest";
import * as Output from "alchemy/Output";
import { Effect, Redacted, Schema } from "effect";

import site from "../../site/package.json" with { type: "json" };
import stack from "../alchemy.run.js";
import { services } from "./binding-services.js";

const installed = Object.hasOwn(site.dependencies, "@rat-stack/swag-server");

const settings = {
  SWAG_INTAKE_TOKEN: "synthetic-intake",
  SWAG_PEPPER: "synthetic-pepper",
  SWAG_ID_KEY: "synthetic-id",
  SWAG_SEAL_PUBLIC_KEY: "synthetic-seal",
};

const bindingData = Schema.Struct({
  bindings: Schema.Array(
    Schema.Struct({
      name: Schema.String,
      type: Schema.String,
      service: Schema.optionalKey(Schema.Unknown),
      databaseId: Schema.optionalKey(Schema.Unknown),
    })
  ),
  env: Schema.optionalKey(Schema.Record(Schema.String, Schema.Unknown)),
});

for (const configured of [true, false]) {
  it.effect(
    `preserves production Swag resources and binding targets with secrets ${configured ? "configured" : "absent"}`,
    () =>
      Effect.gen(function* checkSwagPlan() {
        const compiled = yield* stack;

        const resources = Object.values(compiled.resources)
          .filter(({ FQN }) => FQN.includes("Swag"))
          .map(({ FQN, Type, RemovalPolicy }) => [FQN, Type, RemovalPolicy]);

        expect(resources).toEqual(
          installed
            ? [
                ["SwagVaultDatabase", "Cloudflare.D1Database", "retain"],
                ["SwagWorker", "Cloudflare.Worker", "retain"],
                ["Swag.DomainBackfill", "Cloudflare.Workflow", "retain"],
                [
                  "Swag.DomainBackfillRun",
                  "Cloudflare.Domain.Backfill",
                  "retain",
                ],
              ]
            : []
        );

        const gateway = compiled.bindings.Mischief ?? [];

        const limits = gateway.filter(
          ({ sid }) => sid === "SWAG_SUBMIT_GLOBAL"
        );

        expect(limits).toHaveLength(installed ? 1 : 0);

        if (installed) {
          expect(limits[0]?.data).toEqual({
            bindings: [
              {
                name: "SWAG_SUBMIT_GLOBAL",
                type: "ratelimit",
                namespaceId: "1005",
                simple: { limit: 20, period: 60 },
              },
            ],
          });
        }

        for (const [target, name, type] of [
          ["SwagWorker", "SWAG", "service"],
          ["SwagVaultDatabase", "SwagVaultDatabase", "d1"],
        ] as const) {
          const matches = gateway.filter(({ sid }) => sid === target);
          expect(matches).toHaveLength(installed ? 1 : 0);

          if (!installed) {
            continue;
          }

          const declared = yield* Schema.decodeUnknownEffect(bindingData)(
            matches[0]?.data
          );

          expect(declared.bindings).toHaveLength(1);
          const [binding] = declared.bindings;
          expect(binding).toMatchObject({ name, type });

          const upstream = yield* Schema.decodeUnknownEffect(
            Schema.Record(Schema.String, Schema.Unknown)
          )(
            Output.resolveUpstream(
              type === "d1" ? binding?.databaseId : binding?.service
            )
          );

          expect(Object.keys(upstream)).toEqual([target]);

          if (type === "service") {
            const expected = configured ? settings : {};
            expect(Object.keys(declared.env ?? {}).toSorted()).toEqual(
              Object.keys(expected).toSorted()
            );

            for (const [key, value] of Object.entries(expected)) {
              const secret = declared.env?.[key];
              expect(
                Redacted.isRedacted(secret) && Redacted.value(secret) === value,
                key
              ).toBe(true);
            }
          }
        }
      }).pipe(
        Effect.provide(
          services(
            configured
              ? { ...settings, SWAG_OPERATOR_TOKEN: "synthetic-operator" }
              : {}
          )
        )
      )
  );
}
