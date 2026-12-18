import { Effect, Option, Predicate, Schema } from "effect";

export type LimitAddress = (key: string) => Effect.Effect<boolean>;

interface NativeRateLimitBinding {
  readonly limit: (options: {
    readonly key: string;
  }) => Promise<{ readonly success: boolean }>;
}

class SwagLimitUnavailable extends Schema.TaggedError<
  SwagLimitUnavailable,
  { readonly brand: unique symbol }
>()("SwagLimitUnavailable", {
  cause: Schema.Defect(),
}) {}

export const SWAG_SUBMIT_GLOBAL = "SWAG_SUBMIT_GLOBAL";

const stageHash = (stage: string) => {
  let hash = 5381;

  for (const character of stage) {
    hash = (hash * 33 + (character.codePointAt(0) ?? 0)) % 2 ** 32;
  }

  return hash % 100_000_000;
};

export const swagSubmitNamespaceId = (stage: string) =>
  stage === "prod" ? 1005 : 1_500_000_000 + stageHash(stage);

export const swagSubmitDeclaration = (stage: string) => ({
  namespaceId: swagSubmitNamespaceId(stage),
  simple: { limit: 20, period: 60 } as const,
});

export const NativeRateLimitSchema = Schema.declare<NativeRateLimitBinding>(
  (value): value is NativeRateLimitBinding =>
    Predicate.isObject(value) &&
    "limit" in value &&
    Predicate.isFunction(value.limit)
);

export interface SwagLimits {
  readonly perAddress: (
    scope: "page" | "stock" | "request" | "status",
    ip: string
  ) => Effect.Effect<boolean>;
  readonly global: () => Effect.Effect<boolean>;
}

export const swagLimitsFrom = (
  limitAddress: LimitAddress,
  global: Option.Option<NativeRateLimitBinding>
): SwagLimits => ({
  perAddress: (scope, ip) => limitAddress(`swag-${scope}:${ip}`),
  global: () =>
    Option.match(global, {
      onNone: () => Effect.succeed(false),
      onSome: (binding) =>
        Effect.tryPromise({
          catch: (cause) => new SwagLimitUnavailable({ cause }),
          try: () => binding.limit({ key: "swag-submit" }),
        }).pipe(
          Effect.map(({ success }) => success),
          Effect.orElseSucceed(() => false)
        ),
    }),
});
