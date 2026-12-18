import { NodeServices } from "@effect/platform-node";
import { expect, it } from "@effect/vitest";
import { AuthProviders, Stage } from "alchemy";
import { AlchemyContextLive } from "alchemy/AlchemyContext";
import { tryFindProviderRegistrationByType } from "alchemy/Provider";
import { ConfigProvider, Effect, Layer, Option, Schema } from "effect";
import * as Digest from "effect/crypto/Digest";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as HttpClient from "effect/http/HttpClient";

import site from "../../site/package.json" with { type: "json" };
import stack from "../alchemy.run.js";

const services = Layer.mergeAll(
  AlchemyContextLive.pipe(
    Layer.provideMerge(
      Layer.mergeAll(
        NodeServices.layer,
        SecureRandom.layerWebCrypto,
        Digest.layerWebCrypto
      )
    )
  ),
  Layer.succeed(Stage, "prod"),
  Layer.succeed(AuthProviders, {}),
  Layer.succeed(
    HttpClient.HttpClient,
    HttpClient.make(() =>
      Effect.die("provider-coverage-must-not-call-cloud-api")
    )
  )
);

const installed = Object.hasOwn(site.dependencies, "@rat-stack/learn-feedback");

const foundation = {
  "LearnFeedbackAuth/LearnFeedback-d1": ["Cloudflare.D1Database", "retain"],
  "LearnFeedbackAuth/LearnFeedback-d1-schema": ["Drizzle.Schema", "retain"],
  "LearnFeedbackAuth/LearnFeedbackSecret": ["Alchemy.Random", "retain"],
};

const checkFeedbackPlan = (
  compiled: Effect.Success<typeof stack>,
  enabled: boolean
) => {
  const resources = Object.values(compiled.resources)
    .filter((resource) => resource.FQN.includes("LearnFeedback"))
    .map(
      ({ FQN, Type, RemovalPolicy }) => [FQN, [Type, RemovalPolicy]] as const
    );

  const expected = installed ? foundation : {};

  expect(Object.fromEntries(resources)).toEqual(
    enabled
      ? { ...expected, LearnFeedbackAuth: ["Cloudflare.Worker", "destroy"] }
      : expected
  );

  const service = compiled.bindings.Mischief?.filter(
    (binding) => binding.sid === "LearnFeedbackAuth"
  );

  expect(service).toHaveLength(enabled ? 1 : 0);

  const migrations = Object.values(compiled.actions)
    .filter((action) => action.Type === "BetterAuth.Migrate")
    .map((action) => action.FQN);

  expect(migrations).toEqual(
    enabled ? ["LearnFeedbackAuth/LearnFeedbackMigrate"] : []
  );

  if (enabled) {
    expect(compiled.resources.LearnFeedbackAuth?.Props).toMatchObject({
      workersDev: false,
    });
    expect(service?.at(0)?.data).toMatchObject({
      bindings: [{ type: "service", name: "LearnFeedbackAuth" }],
    });
    expect(compiled.bindings.LearnFeedbackAuth).toMatchObject([
      { data: { bindings: [{ type: "d1", name: "LearnFeedback-d1" }] } },
    ]);
  }
};

it.effect.prop(
  "the production Stack provides every declared resource type in every auth and events flag combination",
  { auth: Schema.Boolean, events: Schema.Boolean },
  ({ auth, events }) =>
    Effect.gen(function* checkStackProviders() {
      for (const authEnabled of [auth, !auth]) {
        for (const eventsEnabled of [events, !events]) {
          const compiled = yield* stack.pipe(
            Effect.provide(services),
            Effect.provideService(
              ConfigProvider.ConfigProvider,
              ConfigProvider.fromUnknown({
                AUTH_ENABLED: authEnabled,
                EMAIL_FORWARD_TO: "forward@example.test",
                EVENTS_ENABLED: eventsEnabled,
              })
            )
          );

          const resources = Object.values(compiled.resources);

          expect(resources.length).toBeGreaterThan(0);
          checkFeedbackPlan(compiled, installed && authEnabled);

          for (const resource of resources) {
            const provider = yield* tryFindProviderRegistrationByType(
              resource.Type
            ).pipe(Effect.provideContext(compiled.services));

            expect(
              Option.isSome(provider),
              `${resource.FQN}: provider missing for ${resource.Type}; AUTH_ENABLED=${authEnabled}; EVENTS_ENABLED=${eventsEnabled}`
            ).toBe(true);
          }

          const actions = Object.values(compiled.actions);

          for (const action of actions) {
            expect(action.Kind, action.FQN).toBe("action");
            expect(action.Run, action.FQN).toBeTypeOf("function");
          }
        }
      }
    }),
  { arbitrary: { runs: 2 } }
);
