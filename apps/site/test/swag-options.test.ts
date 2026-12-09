import { expect, it } from "@effect/vitest";
import { toBase64Url } from "@rat-stack/swag/Contact/ContactEnvelope";
import { generateDropKeys } from "@rat-stack/swag/Contact/ContactOperator";
import { ConfigProvider, Effect, Option, Schema } from "effect";

import { swagOptionsFrom } from "../src/swag/swag-options.js";

const offCurve = toBase64Url(
  new Uint8Array([4, ...Array.from({ length: 64 }, () => 1)])
);

const wrongPrefix = toBase64Url(
  new Uint8Array(Array.from({ length: 65 }, () => 7))
);

const Breakage = Schema.Literals([
  "nothing",
  "intake token",
  "pepper",
  "id key",
  "seal key unset",
  "seal key empty",
  "seal key not base64url",
  "seal key off the curve",
  "seal key not a point",
  "swag service",
  "vault database",
  "submit limit",
]);

const bindings = {
  service: { fetch: () => Promise.resolve(new Response("unused")) },
  vault: {
    prepare: () => ({ bind: () => ({}) }),
    batch: () => Promise.resolve([]),
  },
  submitLimit: { limit: () => Promise.resolve({ success: true }) },
};

const brokenSealKeys = new Map<string, string | undefined>([
  ["seal key unset", undefined],
  ["seal key empty", ""],
  ["seal key not base64url", "-----BEGIN PUBLIC KEY----- not a raw point"],
  ["seal key off the curve", offCurve],
  ["seal key not a point", wrongPrefix],
]);

const secretsFor = (breakage: string, validSealKey: string) => {
  const sealKey = brokenSealKeys.has(breakage)
    ? brokenSealKeys.get(breakage)
    : validSealKey;

  const entries: readonly (readonly [string, string, string | undefined])[] = [
    ["intake token", "SWAG_INTAKE_TOKEN", "synthetic-intake"],
    ["pepper", "SWAG_PEPPER", "synthetic-pepper"],
    ["id key", "SWAG_ID_KEY", "synthetic-id-key"],
    ["seal key", "SWAG_SEAL_PUBLIC_KEY", sealKey],
  ];

  return Object.fromEntries(
    entries.flatMap(([broken, name, value]) =>
      broken === breakage || value === undefined ? [] : [[name, value]]
    )
  );
};

it.effect(
  "swag comes online only with every secret, binding and a seal key that imports as a P-256 point",
  () =>
    Effect.gen(function* readOptions() {
      const drop = yield* generateDropKeys.pipe(Effect.orDie);

      for (const breakage of Breakage.literals) {
        const secrets = secretsFor(breakage, drop.publicKey);

        const options = yield* swagOptionsFrom(
          {
            service: breakage === "swag service" ? undefined : bindings.service,
            vault: breakage === "vault database" ? undefined : bindings.vault,
            submitLimit:
              breakage === "submit limit" ? undefined : bindings.submitLimit,
          },
          { limit: () => Effect.succeed(true) }
        ).pipe(
          Effect.provide(
            ConfigProvider.layer(ConfigProvider.fromUnknown(secrets))
          )
        );

        expect(Option.isSome(options), breakage).toBe(breakage === "nothing");
      }
    })
);
