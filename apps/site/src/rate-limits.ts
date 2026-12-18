import { Effect, Schema } from "effect";

import { agentLimitIds } from "./agent-front-door.js";

export class RateLimitUnavailable extends Schema.TaggedError<
  RateLimitUnavailable,
  { readonly brand: unique symbol }
>()("RateLimitUnavailable", {
  cause: Schema.Defect(),
  limiter: Schema.String,
}) {}

const stageHash = (stage: string) => {
  let hash = 5381;

  for (const character of stage) {
    const codePoint = character.codePointAt(0);

    if (codePoint !== undefined) {
      hash = (hash * 33 + codePoint) % 2 ** 32;
    }
  }

  return hash % 100_000_000;
};

export const rateLimitNamespaceIds = (stage: string) => {
  const blockStart = 1_000_000 + stageHash(stage) * 4;

  return {
    ...agentLimitIds(stage, blockStart),
    INTEREST_PER_IP: stage === "prod" ? 1004 : blockStart,
  };
};

export const interestDeclaration = (namespaceId: number) =>
  ({
    namespaceId,
    simple: { limit: 5, period: 60 },
  }) as const;

export type RateLimitName = keyof ReturnType<typeof rateLimitNamespaceIds>;

export interface NativeRateLimitBinding {
  readonly limit: (options: {
    readonly key: string;
  }) => Promise<{ readonly success: boolean }>;
}

export type RateLimitBindings = Readonly<
  Record<RateLimitName, NativeRateLimitBinding>
>;

export interface RateLimits {
  readonly limit: (name: RateLimitName, key: string) => Effect.Effect<boolean>;
}

export const rateLimitsFrom = (bindings: RateLimitBindings): RateLimits => ({
  limit: (name, key) =>
    Effect.tryPromise({
      catch: (cause) => new RateLimitUnavailable({ cause, limiter: name }),
      try: () => bindings[name].limit({ key }),
    }).pipe(
      Effect.map(({ success }) => success),
      Effect.orDie
    ),
});
