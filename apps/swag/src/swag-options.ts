import { fromBase64Url } from "@rat-stack/swag/Contact/ContactEnvelope";
import { isSealKey } from "@rat-stack/swag/Contact/ContactSeal";
import { Config, Effect, Option, Predicate, Redacted, Schema } from "effect";

import type { ServiceFetcher } from "./swag-desk.ts";
import type { LimitAddress } from "./swag-limits.ts";
import { NativeRateLimitSchema, swagLimitsFrom } from "./swag-limits.ts";
import type { SwagOptions } from "./swag-request.ts";
import { D1BindingSchema, swagVaultWriter } from "./swag-vault-d1.ts";

const ServiceBindingSchema = Schema.declare<ServiceFetcher>(
  (value): value is ServiceFetcher =>
    Predicate.isObject(value) &&
    "fetch" in value &&
    Predicate.isFunction(value.fetch)
);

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

export const swagOptionsFrom = Effect.fn("swagOptionsFrom")(
  function* swagOptionsFrom(
    bindings: SwagBindings,
    limitAddress: LimitAddress
  ) {
    const intakeToken = yield* secret("SWAG_INTAKE_TOKEN");

    const pepper = yield* secret("SWAG_PEPPER");

    const idKey = yield* secret("SWAG_ID_KEY");

    const sealPublicKey = yield* Config.option(
      Config.String("SWAG_SEAL_PUBLIC_KEY")
    ).pipe(
      Effect.map(Option.flatMap(Schema.decodeUnknownOption(SealPublicKey)))
    );

    const sealKeyImports =
      Option.isSome(sealPublicKey) &&
      (yield* isSealKey(fromBase64Url(sealPublicKey.value)));

    const fetcher = Schema.decodeUnknownOption(ServiceBindingSchema)(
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
      !sealKeyImports ||
      Option.isNone(fetcher) ||
      Option.isNone(vault) ||
      Option.isNone(submitLimit)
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
      limits: swagLimitsFrom(limitAddress, submitLimit),
    });
  }
);
