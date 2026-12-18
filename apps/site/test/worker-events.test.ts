import * as Cloudflare from "@alchemy.run/cloudflare";
import { expect, it } from "@effect/vitest";
import type { IdentityMode } from "@rat-stack/core/event-sink";
import {
  Flags,
  decodeFlag,
  eventFlags,
  eventsIdentityMode,
} from "@rat-stack/core/flags";
import type { Flag } from "@rat-stack/core/flags";
import { InterestDirectory } from "@rat-stack/core/interest";
import { ConfigProvider, Effect, Layer, Option, Ref } from "effect";
import type { ConfigError } from "effect/Config";
import type * as Scope from "effect/Scope";

import type { MischiefRouteOptions } from "../src/app.js";
import type { RateLimitBindings } from "../src/rate-limits.js";
import { makeMischief } from "../src/worker.js";
import type { RequestCapture } from "../src/worker.js";
import { untouchedRawExecutionContext } from "./fixtures/execution-context.js";
import {
  disposeFixtureAssets,
  fetchFixtureAsset,
} from "./generated-content.js";

type InitializedMischief = Effect.Effect<
  { readonly fetch: Cloudflare.Workers.HttpEffect },
  ConfigError,
  Scope.Scope
>;

const rateLimit = {
  limit: () => Promise.resolve({ success: true }),
};

const rateLimitBindings = {
  API_PER_IP: rateLimit,
  EXECUTE_GLOBAL: rateLimit,
  EXECUTE_PER_IP: rateLimit,
  INTEREST_PER_IP: rateLimit,
};

const workerEnvironment = {
  ...(rateLimitBindings satisfies RateLimitBindings),
  ASSETS: { fetch: fetchFixtureAsset },
  CODE_SANDBOX: {
    load: () => {
      throw new Error("The events request must not invoke the sandbox");
    },
  },
  WEBSITE: { fetch: fetchFixtureAsset },
};

const unavailableLegacyMcp = {
  forward: () => Effect.die(new Error("Unexpected legacy MCP request")),
} satisfies NonNullable<MischiefRouteOptions["legacyMcp"]>;

const runtimeServices = Layer.provideMerge(
  Cloudflare.Workers.RateLimitBinding,
  Layer.mergeAll(
    Layer.succeed(Cloudflare.Workers.WorkerEnvironment, workerEnvironment),
    ConfigProvider.layer(ConfigProvider.fromUnknown({}))
  )
);

interface Seen {
  readonly captureCity: boolean | undefined;
  readonly identityMode: IdentityMode;
}

const fetchThrough = (capture?: RequestCapture, liveFlags?: Flags["Service"]) =>
  Effect.acquireUseRelease(
    Effect.sync(() => {
      const previous = globalThis.__ALCHEMY_RUNTIME__;
      globalThis.__ALCHEMY_RUNTIME__ = true;

      return previous;
    }),
    () =>
      Effect.gen(function* fetchThroughWorker() {
        yield* Effect.addFinalizer(() => Effect.promise(disposeFixtureAssets));

        const backgroundRuns = yield* Ref.make(0);

        const execution = Cloudflare.WorkerExecutionContext.of({
          access: Effect.succeedNone.pipe(Effect.map(Option.getOrUndefined)),
          cache: {
            purge: () =>
              Effect.die(new Error("The events request must not purge")),
          },
          exports: {},
          passThroughOnException: Effect.fn(
            "Cloudflare.WorkerExecutionContext.passThroughOnException"
          )(() => Effect.void),
          props: Effect.succeed({}),
          raw: untouchedRawExecutionContext,
          waitUntil: Effect.fn("Cloudflare.WorkerExecutionContext.waitUntil")(
            (effect) =>
              Effect.andThen(
                Ref.update(backgroundRuns, (runs) => runs + 1),
                effect
              ).pipe(Effect.ignore)
          ),
        });

        const erasedWorkerInit: unknown = makeMischief(
          unavailableLegacyMcp,
          InterestDirectory.memory,
          capture,
          undefined,
          undefined,
          liveFlags
        ).pipe(Effect.provide(runtimeServices));

        // SAFETY: runtimeServices provides the bindings Alchemy erases from the init effect type.
        // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- runtimeServices provides the Worker init bindings.
        const workerInit = erasedWorkerInit as InitializedMischief;
        const worker = yield* workerInit;
        const handler = Cloudflare.Workers.makeRequestHandler(worker.fetch);

        const responseEffect: unknown = handler({
          context: {},
          env: workerEnvironment,
          input: new Request(
            "https://ratstack.sh/not-a-route?utm_source=x&token=secret",
            {
              headers: { accept: "text/html", host: "ratstack.sh" },
            }
          ),
          kind: "Cloudflare.Workers.WorkerEvent",
          type: "fetch",
        });

        if (responseEffect === undefined) {
          return yield* Effect.die(
            new Error("Worker fetch handler was absent")
          );
        }

        // SAFETY: Alchemy's handler provides request services before casting its response effect to any.
        // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- makeRequestHandler erases its response effect type.
        const typedResponseEffect = responseEffect as Effect.Effect<Response>;

        const response = yield* typedResponseEffect.pipe(
          Effect.provideService(Cloudflare.WorkerExecutionContext, execution)
        );

        return {
          backgroundRuns: yield* Ref.get(backgroundRuns),
          status: response.status,
        };
      }),
    (previous) =>
      Effect.sync(() => {
        globalThis.__ALCHEMY_RUNTIME__ = previous;
      })
  );

it.effect(
  "the Worker hands each request to the capture port with default or live settings and runs its background work through waitUntil",
  () =>
    Effect.gen(function* wireCapture() {
      const seen = yield* Ref.make<readonly Seen[]>([]);

      const capture: RequestCapture = (settings) => (app) =>
        Effect.gen(function* observe() {
          const response = yield* app;

          yield* Ref.update(seen, (all) => [
            ...all,
            {
              captureCity: settings.captureCity,
              identityMode: settings.identityMode,
            },
          ]);

          yield* settings.runInBackground(Effect.void);

          return response;
        });

      const override = Flags.of({
        registry: eventFlags,
        get: Effect.fn("Flags.get")(<A>(flag: Flag<A>) =>
          decodeFlag(flag)(
            flag.name === eventsIdentityMode.name ? "persistent" : flag.default
          )
        ),
      });

      for (const flags of [undefined, override]) {
        const result = yield* fetchThrough(capture, flags);

        expect(result.status).toBe(404);
        expect(result.backgroundRuns).toBe(1);
      }

      expect(yield* Ref.get(seen)).toStrictEqual([
        { captureCity: true, identityMode: "daily" },
        { captureCity: true, identityMode: "persistent" },
      ]);
    }).pipe(Effect.scoped)
);

it.effect(
  "a Worker composed without the capture port serves the same response with no background work",
  () =>
    Effect.gen(function* serveWithoutCapture() {
      const result = yield* fetchThrough();

      expect(result.status).toBe(404);
      expect(result.backgroundRuns).toBe(0);
    }).pipe(Effect.scoped)
);
