import type { BetterAuthProps } from "@alchemy.run/better-auth";
import { Effect, Layer } from "effect";

import type { AuthLayer } from "./auth.js";

export const databaseAuthLayer = (options: {
  readonly baseURL: string;
  readonly id: string;
  readonly secret: Exclude<BetterAuthProps["secret"], undefined>;
}): AuthLayer =>
  Layer.unwrap(
    Effect.promise(() => import("./auth.js")).pipe(
      Effect.map((module) => module.Auth.layer(options))
    )
  );
