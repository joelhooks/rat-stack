import { expect, it } from "@effect/vitest";
import { Cause, Effect, Exit, Option, Schema } from "effect";

import { DeployStepError } from "../src/contracts.js";
import { driverRedeployMessage } from "../src/deployment-session.js";
import { serving, sessionOver } from "./fixtures/cloudflare-fake.js";
import type { ProviderEnvelope } from "./fixtures/cloudflare-fake.js";
import fixture from "./fixtures/worker-deployments.json" with { type: "json" };

const script = "fixture-script";

const currentFor = (body: ProviderEnvelope, status = 200) =>
  sessionOver(serving(body, status), driverRedeployMessage).pipe(
    Effect.flatMap((session) => session.current(script)),
    Effect.exit
  );

const refusalOf = <A, E>(exit: Exit.Exit<A, E>) =>
  Exit.isFailure(exit)
    ? Option.getOrUndefined(
        Option.filter(
          Cause.findErrorOption(exit.cause),
          Schema.is(DeployStepError)
        )
      )?.reason
    : undefined;

it.effect(
  "recorded deployment history selects the newest fully deployed version",
  () =>
    Effect.gen(function* test() {
      expect(yield* currentFor(fixture)).toStrictEqual(
        Exit.succeed(Option.some("00000000-0000-4000-8000-000000000006"))
      );
    })
);

it.effect(
  "the newest deployment wins by parsed time even when the list arrives reversed",
  () =>
    Effect.gen(function* test() {
      expect(
        yield* currentFor({
          ...fixture,
          result: {
            deployments: fixture.result.deployments.toReversed(),
          },
        })
      ).toStrictEqual(
        Exit.succeed(Option.some("00000000-0000-4000-8000-000000000006"))
      );
    })
);

it.effect.prop(
  "only a successful single-version 100-percent deployment establishes a live identity; a failed read is a refusal",
  {
    empty: Schema.Boolean,
    httpOk: Schema.Boolean,
    percentage: Schema.Literals([0, 50, 100]),
    split: Schema.Boolean,
    success: Schema.Boolean,
  },
  ({ empty, httpOk, percentage, split, success }) =>
    Effect.gen(function* test() {
      const versions = [
        { percentage, version_id: "candidate" },
        ...(split
          ? [{ percentage: 100 - percentage, version_id: "other" }]
          : []),
      ];

      const body = {
        ...fixture,
        result: {
          deployments: empty
            ? []
            : fixture.result.deployments.map((deployment, index) =>
                index === 0 ? { ...deployment, versions } : deployment
              ),
        },
        success,
      };

      const observed = yield* currentFor(body, httpOk ? 200 : 503);

      if (!httpOk || !success) {
        expect(refusalOf(observed)).toBe("worker-deployment-read-refused");

        return;
      }

      expect(observed).toStrictEqual(
        Exit.succeed(
          !empty && !split && percentage === 100
            ? Option.some("candidate")
            : Option.none()
        )
      );
    }),
  { arbitrary: { runs: 100 } }
);

it.effect(
  "a differently shaped provider body cannot supply a rollback target",
  () =>
    Effect.gen(function* test() {
      const outcome = yield* currentFor({
        ...fixture,
        result: fixture.result.deployments,
      });

      expect(refusalOf(outcome)).toBe("worker-deployment-read-refused");
    })
);
