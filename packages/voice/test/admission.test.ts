import { expect, it } from "@effect/vitest";
import { Authorize, CurrentSurface } from "@rat-stack/capability/authorize";
import { Effect } from "effect";
import { TestClock } from "effect/testing";

import {
  claimBody,
  Caller,
  openCall,
  voiceCapabilities,
} from "../src/index.js";
import { openCall as off } from "../src/off.js";
import { recordingStudio } from "../src/testing.js";
import { call, config, listen, turn } from "./fixture.js";

it.effect(
  "requires the configured principal and a fresh, room-bound, single-use bridge reservation",
  () =>
    Effect.gen(function* verify() {
      const claim = {
        room: "facetime-example",
        identity: "facetime-bridge-example",
        caller: "caller_a",
        timestamp: 200,
        signature: "a".repeat(64),
      };

      const request = {
        ...call,
        room: claim.room,
        caller: Caller.cases.FaceTime.make({ claim }),
      };

      const { layer } = recordingStudio({ admitted: request });
      expect(new TextDecoder().decode(claimBody(claim))).toBe(
        "facetime-example\nfacetime-bridge-example\ncaller_a\n200"
      );
      const connect = openCall(request, config).pipe(Effect.provide(layer));
      expect(yield* Effect.flip(connect)).toMatchObject({ reason: "invalid" });
      yield* TestClock.adjust(200_000);
      expect(
        yield* Effect.flip(
          openCall({ ...request, room: "facetime-other" }, config).pipe(
            Effect.provide(layer)
          )
        )
      ).toMatchObject({ reason: "invalid" });
      expect(
        yield* Effect.flip(
          openCall(request, { ...config, allowlist: [] }).pipe(
            Effect.provide(layer)
          )
        )
      ).toMatchObject({ reason: "unverified" });

      const invalid = Caller.cases.FaceTime.make({
        claim: { ...claim, signature: "b".repeat(64) },
      });

      expect(
        yield* Effect.flip(
          openCall({ ...request, caller: invalid }, config).pipe(
            Effect.provide(layer)
          )
        )
      ).toMatchObject({ reason: "unverified" });
      const session = yield* connect;
      expect(session.status().verified).toBe(true);
      expect(yield* Effect.flip(connect)).toMatchObject({
        reason: "unverified",
      });
    })
);

it.effect(
  "keeps the opening protected and requires a live connection at lookup and commit",
  () =>
    Effect.gen(function* opener() {
      const { layer, queries, disconnect, frames } = recordingStudio({
        admitted: call,
      });

      expect(
        yield* Effect.flip(off(call, config).pipe(Effect.provide(layer)))
      ).toMatchObject({ reason: "disabled" });
      const session = yield* openCall(call, config).pipe(Effect.provide(layer));
      yield* session.startGreeting();
      yield* session.interrupt(0);
      yield* session.prewarm(turn);
      expect(yield* Effect.flip(session.prepare(turn))).toMatchObject({
        reason: "out-of-order",
      });
      yield* TestClock.adjust(30);
      expect(session.status().phase).toBe("greeting");
      yield* session.greetingPlayed();
      yield* session.prewarm(turn);
      const id = yield* session.prepare(turn);
      disconnect();
      yield* TestClock.adjust(30);
      expect(yield* Effect.flip(session.commit(id, turn))).toMatchObject({
        reason: "mismatch",
      });
      expect(queries).toEqual([]);
      expect(frames).toEqual([]);
      expect(session.status().verified).toBe(false);
    })
);

it.effect(
  "binds private diagnostics to the authorized session with no caller details or egress",
  () =>
    Effect.gen(function* access() {
      const { session, studio } = yield* listen();

      const [inspect, status, profiles, compare, wire] =
        voiceCapabilities(session);

      const read = status.handler({});
      expect(
        yield* Effect.flip(read.pipe(Effect.provide(Authorize.denyAll)))
      ).toMatchObject({ verdict: "forbidden" });
      expect(
        yield* Effect.flip(
          read.pipe(
            Effect.provideService(CurrentSurface, "mcp"),
            Effect.provide(Authorize.allowAll)
          )
        )
      ).toMatchObject({ verdict: "forbidden" });

      const result = yield* Effect.all([
        inspect.handler({}),
        read,
        profiles.handler({}),
        compare.handler({
          prepared: turn,
          confirmed: { ...turn, text: "Check" },
        }),
        wire.handler({ packet: "{}" }),
      ]).pipe(Effect.provide(Authorize.allowAll));

      expect(result).toEqual([
        { recall: true, avatar: true },
        { phase: "listening", replyId: 0, verified: true },
        { stt: config.stt, tts: config.tts },
        { equivalent: false },
        { valid: false },
      ]);
      expect(studio.queries).toEqual([]);
      expect(studio.frames).toEqual([]);
    })
);
