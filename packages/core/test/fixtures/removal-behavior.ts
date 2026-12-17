import { NodeCrypto } from "@effect/platform-node";
import { expect, it } from "@effect/vitest";
import { Approval } from "@rat-stack/capability/approval";
import { EventSink } from "@rat-stack/core/event-sink";
import type { events, memoryEvents } from "@rat-stack/core/events-off";
import { getFlag, listFlags } from "@rat-stack/core/flag-capabilities";
import { FlagTarget } from "@rat-stack/core/flag-control";
import {
  flipFeatureFlag,
  recordFlagEvidence,
} from "@rat-stack/core/flag-write-capabilities";
import {
  FlagStorageError,
  eventFlags,
  eventsIdentityMode,
} from "@rat-stack/core/flags";
import type { Flags } from "@rat-stack/core/flags";
import { Effect, Layer, Ref } from "effect";
import { HttpServerRequest, HttpServerResponse } from "effect/http";

export const verifyEventsOff = (adapter: {
  readonly events: typeof events;
  readonly memoryEvents: typeof memoryEvents;
}) => {
  it.effect(
    "events-off serves the request without visitor cookies, background work or sink deliveries",
    () =>
      Effect.gen(function* serveWithoutCapture() {
        const { capture, recorded } = yield* adapter.memoryEvents("unused");
        const sent = yield* Ref.make(0);
        const scheduled = yield* Ref.make(0);

        const serve = HttpServerRequest.HttpServerRequest.pipe(
          Effect.map((request) => HttpServerResponse.text(request.url))
        );

        for (const identityMode of ["daily", "persistent"] as const) {
          const withEventCapture = capture({
            identityMode,
            runInBackground: (task) =>
              Ref.update(scheduled, (count) => count + 1).pipe(
                Effect.andThen(task)
              ),
          });

          const response = yield* withEventCapture(serve).pipe(
            Effect.provideService(
              HttpServerRequest.HttpServerRequest,
              HttpServerRequest.fromWeb(
                new Request("https://example.com/retained")
              )
            ),
            Effect.provideService(EventSink, {
              send: (batch) =>
                Ref.update(sent, (count) => count + batch.length),
            }),
            Effect.map(HttpServerResponse.toWeb)
          );

          expect(response.status).toBe(200);
          expect(yield* Effect.promise(() => response.text())).toBe(
            "/retained"
          );
          expect(response.headers.getSetCookie()).toEqual([]);
        }

        expect(
          yield* adapter.events({ enabled: true, id: "removed" })
        ).toBeUndefined();
        expect(yield* recorded).toEqual([]);
        expect(yield* Ref.get(sent)).toBe(0);
        expect(yield* Ref.get(scheduled)).toBe(0);
      })
  );
};

export const verifyFlagDefaults = (
  suite: string,
  layer: ReturnType<typeof Flags.defaults>
) => {
  const defaults = Layer.mergeAll(layer, Approval.denyAll, NodeCrypto.layer);

  it.layer(defaults)(suite, (test) => {
    test.effect("lists the declared flags and returns their defaults", () =>
      Effect.gen(function* readDefaults() {
        const flags = yield* listFlags.handler({});
        expect(flags.map(({ name }) => name)).toEqual(
          eventFlags.map(({ name }) => name)
        );

        for (const flag of eventFlags) {
          expect(yield* getFlag.handler({ context: {}, name: flag.name })).toBe(
            flag.default
          );
        }
      })
    );

    test.effect("refuses flips and evidence at the unavailable ledger", () =>
      Effect.gen(function* refuseMutations() {
        const { name } = eventsIdentityMode;

        const flip = yield* Effect.flip(
          flipFeatureFlag.handler({
            authority: "agent",
            name,
            reason: "disable persistence",
            target: FlagTarget.cases.off.make({}),
          })
        );

        const evidence = yield* Effect.flip(
          recordFlagEvidence.handler({
            event: "identity-check",
            name,
            observed: 1,
            read: "visitor identity acceptance report",
            ref: "report",
            rung: "daily",
          })
        );

        for (const error of [flip, evidence]) {
          expect(error).toBeInstanceOf(FlagStorageError);
          expect(error).toMatchObject({
            flag: name,
            operation: "write",
            fallback: null,
          });
        }
      })
    );
  });
};
