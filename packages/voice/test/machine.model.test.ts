import { expect, it } from "@effect/vitest";
import { Effect, Option, Schema } from "effect";
import * as Arbitrary from "effect/Arbitrary";
import { TestClock } from "effect/testing";
import { getPathsFromEvents, getShortestPaths } from "xstate/graph";

import { Caller } from "../src/contracts.js";
import { callMachine } from "../src/machine.js";
import { openCall } from "../src/session.js";
import { recordingStudio } from "../src/testing.js";
import { batch, call, config, listen, turn } from "./fixture.js";

const events = [
  { type: "OPEN" },
  { type: "SKIP" },
  { type: "PREPARE", replyId: 1 },
  { type: "COMMIT", replyId: 1 },
  { type: "CUT", replyId: 1 },
  { type: "FAILED", replyId: 1 },
  { type: "CLOSE" },
] as const;

it.effect(
  "reaches every phase through bounded graph paths and replays each on a scoped call",
  () =>
    Effect.gen(function* walk() {
      const paths = getShortestPaths(callMachine, {
        events: [...events],
        limit: 100,
        stopWhen: ({ value }) => value === "closed",
      });

      const reached = new Set<string>();

      for (const { state, steps } of paths) {
        const route = steps.slice(1).map(({ event }) => event);

        const [replayed] = getPathsFromEvents(callMachine, route, {
          limit: 100,
        });

        expect(replayed?.state.value).toBe(state.value);
        const studio = recordingStudio({ admitted: call });

        const session = yield* openCall(call, config).pipe(
          Effect.provide(studio.layer)
        );

        for (const event of route) {
          switch (event.type) {
            case "OPEN": {
              yield* session.startGreeting();
              break;
            }

            case "SKIP": {
              yield* session.skipGreeting();
              break;
            }

            case "PREPARE": {
              yield* session.prepare(turn);
              break;
            }

            case "COMMIT": {
              yield* session.commit(event.replyId, turn);
              break;
            }

            case "CUT": {
              yield* session.interrupt(event.replyId);
              break;
            }

            case "FAILED": {
              yield* session.fail(event.replyId);
              break;
            }

            case "CLOSE": {
              yield* session.close();
              break;
            }

            default: {
              event satisfies never;
            }
          }
        }

        reached.add(session.status().phase);
        expect(session.status().phase).toBe(state.value);
        yield* session.close();
      }

      expect([...reached].toSorted()).toEqual([
        "closed",
        "greeting",
        "listening",
        "prepared",
        "speaking",
        "waiting",
      ]);
    })
);

const actions = Arbitrary.array(
  Arbitrary.schema(
    Schema.Literals(["send", "allow", "replace", "correct", "stale", "wait"])
  ),
  { minLength: 1, maxLength: 24 }
);

it.effect.prop(
  "publishes only the authorized queue under random delays, replacements and stale callbacks",
  { history: actions },
  ({ history }) =>
    Effect.gen(function* playout() {
      const { session, studio } = yield* listen({
        beforePlay: () => Effect.sleep(5),
      });

      const delivered: number[] = [];
      let queued: number[] = [];
      let allowed = false;
      let id = yield* session.prepare(turn);

      for (const [index, action] of history.entries()) {
        const value = index + 1;
        const previous = studio.lips.length;

        switch (action) {
          case "send": {
            yield* session.push(id, batch(value));
            queued.push(value);
            break;
          }

          case "allow": {
            if (!allowed) {
              yield* session.commit(id, turn);
              allowed = true;
            }

            break;
          }

          case "correct":
          case "replace": {
            if (action === "correct" && !allowed) {
              expect(
                yield* Effect.flip(
                  session.commit(id, { ...turn, revision: "changed" })
                )
              ).toMatchObject({ reason: "mismatch" });
            } else {
              yield* session.interrupt(id);
            }

            queued = [];
            allowed = false;
            id = yield* session.prepare(turn);
            break;
          }

          case "stale": {
            yield* session.interrupt(id - 1);
            expect(
              yield* Effect.flip(session.push(id - 1, batch(value)))
            ).toMatchObject({ reason: "stale" });
            expect(
              yield* Effect.flip(session.commit(id - 1, turn))
            ).toMatchObject({ reason: "stale" });
            break;
          }

          case "wait": {
            yield* TestClock.adjust(5);

            if (allowed && queued.length > 0) {
              delivered.push(...queued.splice(0, 1));
            }

            break;
          }

          default: {
            action satisfies never;
          }
        }

        expect(session.status().phase).toBe(allowed ? "speaking" : "prepared");
        expect(studio.frames.map(({ audio }) => audio[0])).toEqual(delivered);

        for (const packet of studio.lips.slice(previous)) {
          expect(allowed).toBe(true);
          expect(packet.replyId).toBe(id);
        }

        expect(
          studio.affects.filter(({ packet }) => packet.kind === "laugh")
        ).toHaveLength(delivered.length);
      }

      const atClose = studio.lips.length;
      yield* session.close();
      yield* TestClock.adjust(150);
      expect(studio.frames.map(({ audio }) => audio[0])).toEqual(delivered);
      expect(studio.lips).toHaveLength(atClose);
      expect(studio.affects.map(({ packet }) => packet.n)).toEqual(
        studio.affects.map((_, index) => index + 1)
      );
    })
);

const reads = Arbitrary.array(Arbitrary.schema(Schema.Boolean), {
  minLength: 1,
  maxLength: 10,
});

it.effect.prop(
  "only verified, successful memory reads can populate a turn across generated outages",
  { history: reads, verified: Schema.Boolean },
  ({ history, verified }) =>
    Effect.gen(function* memory() {
      const { session, studio } = yield* listen(
        { notes: ["saved"] },
        verified ? call : { ...call, caller: Caller.cases.Guest.make({}) }
      );

      for (const [index, available] of history.entries()) {
        const revision = { ...turn, revision: `r${index}` };
        studio.setAvailable(available);
        yield* session.prewarm(revision);
        yield* TestClock.adjust(25);
        expect(studio.queries).toHaveLength(verified ? index + 1 : 0);
        const answer = yield* session.recall(revision);
        expect(Option.isSome(answer)).toBe(verified && available);

        if (Option.isSome(answer)) {
          expect(answer.value.notes).toEqual(["saved"]);
        }
      }
    })
);
