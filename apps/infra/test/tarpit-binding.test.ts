import { expect, it } from "@effect/vitest";
import { Effect } from "effect";

import site from "../../site/package.json" with { type: "json" };
import stack from "../alchemy.run.js";
import { services } from "./binding-services.js";

const installed = Object.hasOwn(site.dependencies, "@rat-stack/tarpit");

it.effect(
  "the tarpit adds one key, one ledger and one daily purge to Mischief, and retains none of them",
  () =>
    Effect.gen(function* checkTarpitPlan() {
      const compiled = yield* stack;

      const resources = Object.values(compiled.resources)
        .filter(({ FQN }) => FQN.includes("Tarpit"))
        .map(({ FQN, RemovalPolicy, Type }) => [FQN, Type, RemovalPolicy]);

      expect(resources).toEqual(
        installed
          ? [
              ["TarpitHmacKey", "Alchemy.Random", "destroy"],
              ["TarpitLedger", "Cloudflare.D1Database", "destroy"],
            ]
          : []
      );

      const bindings: readonly {
        readonly sid: string;
        readonly data: unknown;
      }[] = compiled.bindings.Mischief ?? [];

      expect(
        bindings.filter(({ sid }) => sid === "Cron(17 3 * * *)")
      ).toMatchObject(installed ? [{ data: { crons: ["17 3 * * *"] } }] : []);

      expect(
        bindings.filter(({ sid }) => sid === "TarpitLedger")
      ).toMatchObject(
        installed
          ? [{ data: { bindings: [{ name: "TarpitLedger", type: "d1" }] } }]
          : []
      );
    }).pipe(Effect.provide(services({})))
);
