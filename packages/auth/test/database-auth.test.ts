import * as Cloudflare from "@alchemy.run/cloudflare";
import * as Drizzle from "@alchemy.run/drizzle/Providers";
import * as Test from "@alchemy.run/test/Vitest";
import { expect } from "@effect/vitest";
import { databaseVendor as d1 } from "@rat-stack/database/vendor/d1";
import { databaseVendor as postgres } from "@rat-stack/database/vendor/hyperdrive-postgres";
import { ConfigProvider, Effect, Layer } from "effect";

import { AuthService } from "../src/auth-service.js";
import { databaseAuthLayer } from "../src/database-auth.js";

const { test } = Test.make({
  dev: true,
  providers: Layer.mergeAll(Cloudflare.providers(), Drizzle.providers()),
  sidecar: false,
  stage: `auth_vendor_${process.pid}`,
});

const config = ConfigProvider.fromUnknown({
  DATABASE_POSTGRES_HOST: "database.example.invalid",
  DATABASE_POSTGRES_DATABASE: "auth",
  DATABASE_POSTGRES_USER: "test",
  DATABASE_POSTGRES_PASSWORD: "local-test-password",
});

for (const [binding, provider, vendor] of [
  ["d1", "sqlite", d1],
  ["hyperdrive", "postgres", postgres],
] as const) {
  test.provider(
    `auth binds only ${binding} and plans a ${provider} migration`,
    (stack) =>
      Effect.gen(function* planAuth() {
        const worker = Cloudflare.Worker(
          "PrivateAuth",
          { main: import.meta.url },
          Effect.gen(function* authRoutes() {
            const auth = yield* AuthService;

            return { fetch: auth.fetch };
          }).pipe(
            Effect.provide(
              databaseAuthLayer({
                baseURL: "https://auth.example.invalid",
                id: "Auth",
                secret: "local-test-secret-with-enough-entropy",
              }).pipe(Layer.provide(vendor({ id: "Account" })))
            )
          )
        );

        // @effect-diagnostics-next-line anyUnknownInErrorContext:off -- ScratchStack.plan erases provider errors. Fail the test on any plan failure.
        const plan = yield* Effect.orDie(stack.plan(worker)).pipe(
          Effect.provideService(ConfigProvider.ConfigProvider, config)
        );

        expect(plan.resources.PrivateAuth?.bindings).toMatchObject([
          {
            data: { bindings: [{ type: binding, name: `Account-${binding}` }] },
          },
        ]);
        expect(plan.actions.AuthMigrate).toMatchObject({
          action: "run",
          input: { provider },
        });
      })
  );
}
