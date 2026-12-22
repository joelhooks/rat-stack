import { expect, it } from "@effect/vitest";
import { Effect } from "effect";

import site from "../../site/package.json" with { type: "json" };
import stack from "../alchemy.run.js";
import { services } from "./binding-services.js";

const installed = Object.hasOwn(site.dependencies, "@rat-stack/interest");

const accepts = Object.hasOwn(site.dependencies, "@rat-stack/intake-live");

for (const configured of [true, false]) {
  it.effect(
    `Mischief keeps local intake namespace identities and the shared limit with signup secret configured = ${configured}`,
    () =>
      Effect.gen(function* verifyIntakeBindings() {
        const compiled = yield* stack;

        const bindings: readonly {
          readonly sid: string;
          readonly data: unknown;
        }[] = compiled.bindings.Mischief ?? [];

        const declarations = (sid: string) =>
          bindings.flatMap((binding) =>
            binding.sid === sid ? [binding.data] : []
          );

        expect(declarations("INTEREST_PER_IP")).toEqual([
          {
            bindings: [
              {
                type: "ratelimit",
                name: "INTEREST_PER_IP",
                namespaceId: "1004",
                simple: { limit: 5, period: 60 },
              },
            ],
          },
        ]);

        const crons = bindings.filter(
          (binding) =>
            binding.sid.startsWith("Cron(") &&
            binding.sid !== "Cron(17 3 * * *)"
        );

        expect(crons.map(({ sid, data }) => ({ sid, data }))).toEqual(
          installed && accepts && configured
            ? [{ sid: "Cron(*/5 * * * *)", data: { crons: ["*/5 * * * *"] } }]
            : []
        );

        const names = installed
          ? ["Interest", "InterestIndex"]
          : ["SiteTicket"];

        for (const name of ["Interest", "InterestIndex", "SiteTicket"]) {
          const matches = declarations(name);

          if (!names.includes(name)) {
            expect(matches).toEqual([]);
            continue;
          }

          expect(matches.length).toBeGreaterThan(0);

          for (const binding of matches) {
            expect(binding).toStrictEqual({
              bindings: [
                {
                  type: "durable_object_namespace",
                  name,
                  className: name,
                  scriptName: undefined,
                  hostNamespace: undefined,
                  transferredFrom: undefined,
                },
              ],
            });
          }
        }
      }).pipe(
        Effect.provide(
          services(
            configured
              ? { INTEREST_TOKEN_SECRET: "synthetic-token-secret" }
              : {}
          )
        )
      )
  );
}
