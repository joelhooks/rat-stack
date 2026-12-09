import { Config, Effect, Option, Redacted, Schema } from "effect";

import type { RateLimits } from "../rate-limits.js";
import { AssetBindingSchema } from "../static-assets.js";
import { NativeRateLimitSchema, swagLimitsFrom } from "./swag-limits.js";
import type { SwagOptions } from "./swag-request.js";
import { D1BindingSchema, swagVaultWriter } from "./swag-vault-d1.js";

export interface SwagBindings {
  readonly service: unknown;
  readonly vault: unknown;
  readonly submitLimit: unknown;
}

const secret = (name: string) =>
  Config.option(Config.Redacted(name)).pipe(
    Effect.map(Option.filter((value) => Redacted.value(value).length > 0))
  );

const SealPublicKey = Schema.String.check(
  Schema.isPattern(/^[A-Za-z0-9_-]{87}$/u)
);

export const swagOptionsFrom = (
  bindings: SwagBindings,
  rateLimits: RateLimits
) =>
  Effect.gen(function* readSwagOptions() {
    const intakeToken = yield* secret("SWAG_INTAKE_TOKEN");

    const pepper = yield* secret("SWAG_PEPPER");

    const idKey = yield* secret("SWAG_ID_KEY");

    const sealPublicKey = yield* Config.option(
      Config.schema(SealPublicKey, "SWAG_SEAL_PUBLIC_KEY")
    );

    const fetcher = Schema.decodeUnknownOption(AssetBindingSchema)(
      bindings.service
    );

    const vault = Schema.decodeUnknownOption(D1BindingSchema)(bindings.vault);

    const submitLimit = Schema.decodeUnknownOption(NativeRateLimitSchema)(
      bindings.submitLimit
    );

    if (
      Option.isNone(intakeToken) ||
      Option.isNone(pepper) ||
      Option.isNone(idKey) ||
      Option.isNone(sealPublicKey) ||
      Option.isNone(fetcher) ||
      Option.isNone(vault)
    ) {
      return Option.none<SwagOptions>();
    }

    return Option.some<SwagOptions>({
      fetcher: fetcher.value,
      keys: {
        intakeToken: intakeToken.value,
        pepper: pepper.value,
        idKey: idKey.value,
        sealPublicKey: sealPublicKey.value,
      },
      vault: swagVaultWriter(vault.value),
      limits: swagLimitsFrom(rateLimits, submitLimit),
    });
  });
