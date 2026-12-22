import * as Cloudflare from "@alchemy.run/cloudflare";
import { NodeServices } from "@effect/platform-node";
import { expect, it } from "@effect/vitest";
import {
  AbuseScore,
  IntakeEvents,
  IntakeTicket,
  cleanVerdict,
} from "@rat-stack/core/intake";
import type { IntakeAdapter } from "@rat-stack/core/intake";
import { intakeAdapter as intakeOff } from "@rat-stack/core/intake-off";
import * as Alchemy from "alchemy";
import { AlchemyContext } from "alchemy/AlchemyContext";
import { collection } from "alchemy/Provider";
import { inMemoryState } from "alchemy/State";
import { ConfigProvider, Effect, Layer, Option, Ref } from "effect";
import * as HttpServerResponse from "effect/http/HttpServerResponse";

import { declareInterest } from "../src/cloudflare.js";

type Signup = Effect.Success<ReturnType<typeof declareInterest>>;

const fakeIntake: IntakeAdapter = {
  intake: () =>
    Layer.mergeAll(
      Layer.succeed(AbuseScore, {
        score: Effect.fn("AbuseScore.score")(() =>
          Effect.succeed(cleanVerdict)
        ),
      }),
      IntakeEvents.unavailableTestLayer,
      IntakeTicket.testLayer
    ),
  tickets: () => IntakeTicket.testLayer,
  unseal: () => Effect.die("The declaration opens no application"),
};

const declareWith = Effect.fnUntraced(function* declareWith(
  adapter: Option.Option<IntakeAdapter>
) {
  const captured = yield* Ref.make(Option.none<Signup>());

  class Host extends Cloudflare.Worker<Host>()(
    "Host",
    { main: import.meta.url },
    Effect.gen(function* makeHost() {
      yield* Ref.set(captured, Option.some(yield* declareInterest(adapter)));

      return { fetch: Effect.succeed(HttpServerResponse.empty()) };
    })
  ) {}

  const compiled = yield* Alchemy.Stack(
    "InterestHost",
    {
      providers: Layer.effect(Cloudflare.Providers, collection([])),
      state: inMemoryState(),
    },
    Host
  );

  return {
    bindings: new Set(compiled.bindings.Host?.map(({ sid }) => sid)),
    signup: Option.getOrThrow(yield* Ref.get(captured)),
  };
});

const host = Layer.mergeAll(
  NodeServices.layer,
  Layer.succeed(Alchemy.Stage, "intake-adapter"),
  Layer.succeed(AlchemyContext, {
    adopt: false,
    dev: false,
    dotAlchemy: ".alchemy",
  }),
  ConfigProvider.layer(
    ConfigProvider.fromUnknown({
      INTEREST_OPERATOR_TOKEN: "synthetic-operator-token",
      INTEREST_TOKEN_SECRET: "synthetic-token-secret",
    })
  )
);

it.effect(
  "without an intake adapter signup keeps both namespaces and confirmation but schedules and opens nothing",
  () =>
    Effect.gen(function* compareAdapters() {
      const live = yield* declareWith(Option.some(fakeIntake));
      const off = yield* declareWith(intakeOff);

      expect(live.bindings).toEqual(
        new Set(["Cron(*/5 * * * *)", "Interest", "InterestIndex"])
      );
      expect(off.bindings).toEqual(new Set(["Interest", "InterestIndex"]));

      expect(live.signup.interest?.applications).toBeDefined();
      expect(off.signup.interest).toMatchObject({
        applications: undefined,
        backfill: undefined,
        erasure: undefined,
        operatorToken: "synthetic-operator-token",
        redelivery: undefined,
      });

      expect(off.signup.joinTokens).toBeDefined();
    }).pipe(Effect.scoped, Effect.provide(host))
);
