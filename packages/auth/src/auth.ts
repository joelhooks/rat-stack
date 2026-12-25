import { BetterAuth, Memory } from "@alchemy.run/better-auth";
import type { BetterAuthProps } from "@alchemy.run/better-auth";
import type { Worker, WorkerEnvironment } from "@alchemy.run/cloudflare";
import { DatabaseVendor } from "@rat-stack/database";
import { Effect, Layer, Match } from "effect";

import { authOptions } from "./auth-options.js";
import { AuthService } from "./auth-service.js";

export { authOptions } from "./auth-options.js";

export type { AuthInstance } from "./auth-options.js";

export interface AuthLayerOptions {
  readonly baseURL?: string;
  readonly id?: string;
  readonly secret?: Exclude<BetterAuthProps["secret"], undefined>;
}

export interface MemoryLayerOptions {
  readonly baseURL?: string;
}

export type AuthLayer = Layer.Layer<
  AuthService,
  never,
  DatabaseVendor | Worker | WorkerEnvironment
>;

// @effect-diagnostics-next-line leakingRequirements:off -- Better Auth methods intentionally retain per-request RuntimeContext requirements.
export class Auth extends AuthService {
  static layer(options: AuthLayerOptions = {}): AuthLayer {
    return Layer.unwrap(
      Effect.gen(function* buildAuthLayer() {
        const vendor = yield* DatabaseVendor;

        const adapter = yield* Match.value(vendor).pipe(
          Match.tags({
            D1: ({ database }) =>
              Effect.promise(
                () => import("@alchemy.run/better-auth/CloudflareD1")
              ).pipe(Effect.map(({ CloudflareD1 }) => CloudflareD1(database))),
            HyperdrivePostgres: ({ connection, migrationUrl }) =>
              Effect.promise(
                () => import("@alchemy.run/better-auth/CloudflareHyperdrive")
              ).pipe(
                Effect.map(({ CloudflareHyperdrive }) =>
                  CloudflareHyperdrive(connection, { migrate: migrationUrl })
                )
              ),
          }),
          Match.exhaustive
        );

        return Layer.effect(
          Auth,
          BetterAuth({ ...authOptions, ...options }).pipe(
            Effect.provide(adapter)
          )
        );
      })
    );
  }

  static memoryLayer(secret: string, options: MemoryLayerOptions = {}) {
    const configured =
      options.baseURL === undefined
        ? { ...authOptions, secret }
        : { ...authOptions, baseURL: options.baseURL, secret };

    return Layer.effect(
      Auth,
      BetterAuth(configured).pipe(Effect.provide(Memory()))
    );
  }
}
