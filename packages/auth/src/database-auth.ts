import type { BetterAuthProps } from "@alchemy.run/better-auth";
import { Effect, Layer } from "effect";

export const databaseAuthLayer = (options: {
  readonly baseURL: string;
  readonly id: string;
  readonly secret: Exclude<BetterAuthProps["secret"], undefined>;
}) =>
  Layer.unwrap(
    Effect.promise(() => import("./auth.js")).pipe(
      Effect.map((module) => module.Auth.layer(options))
    )
  );
