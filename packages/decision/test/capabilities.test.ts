import { expect, it } from "@effect/vitest";
import { SurfaceKind } from "@rat-stack/capability/authority";
import {
  Authorize,
  CurrentSurface,
  AuthorizationDenied,
} from "@rat-stack/capability/authorize";
import { Effect, Layer, Result } from "effect";

import {
  decisionPersonCapabilities,
  decisionReadCapabilities,
} from "../src/capabilities.js";
import { makeMemoryDecisionHost } from "../src/testing.js";
import { answer, answered, decision } from "./fixture.js";

const [read] = decisionReadCapabilities;

const [submit, undo] = decisionPersonCapabilities;

const personSurfaces = new Set(["session", "http", "rpc"]);

const { id: decisionId, revision } = decision;

const refusal = (capability: string) =>
  Result.fail(AuthorizationDenied.refusal(capability, "forbidden"));

for (const surface of SurfaceKind.literals) {
  const forPerson = personSurfaces.has(surface);

  it.effect(
    forPerson
      ? `a person can answer and undo over ${surface}`
      : `an agent on ${surface} can read a decision but never settle it`,
    () =>
      Effect.gen(function* reachability() {
        const owner = yield* makeMemoryDecisionHost(decision, {
          undoForMs: 5000,
        });

        const attempt = <A, E, R>(call: Effect.Effect<A, E, R>) =>
          call.pipe(
            Effect.provide(Layer.merge(owner.layer, Authorize.allowAll)),
            Effect.provideService(CurrentSurface, surface),
            Effect.result
          );

        const before = yield* owner.record;

        expect(yield* attempt(read.handler({ decisionId }))).toEqual(
          Result.succeed({ record: before })
        );

        const submitted = yield* attempt(
          submit.handler({ decisionId, intent: answer("approve"), revision })
        );

        if (forPerson) {
          expect(submitted).toMatchObject({
            success: { settlement: "recorded" },
          });
          expect(
            yield* attempt(undo.handler({ decisionId, revision }))
          ).toEqual(Result.succeed({ revision: 1 }));

          return;
        }

        expect(submitted).toEqual(refusal("decision_submit"));
        expect(yield* owner.record).toEqual(before);

        const standing = answered("approve", 0, 5000);
        yield* owner.publish(standing);
        expect(yield* attempt(undo.handler({ decisionId, revision }))).toEqual(
          refusal("decision_undo")
        );
        expect(yield* owner.record).toEqual(standing);
      })
  );
}
