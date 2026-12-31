import { expect, it } from "@effect/vitest";
import { Authorize, CurrentSurface } from "@rat-stack/capability/authorize";
import { Effect, Option } from "effect";
import { TestClock } from "effect/testing";

import {
  claimBody,
  Caller,
  openCall,
  voiceCapabilities,
  VoiceTransport,
} from "../src/index.js";
import { openCall as off } from "../src/off.js";
import { recordingStudio } from "../src/testing.js";
import { batch, call, config, listen, turn } from "./fixture.js";

it.effect(
  "requires the configured principal and a fresh, room-bound, single-use bridge reservation",
  () =>
    Effect.gen(function* verify() {
      const claim = {
        room: "room_example",
        identity: "bridge_example",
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
      const bridge = { roomPrefix: "room_", identityPrefix: "bridge_" };
      const options = { ...config, bridge };
      expect(new TextDecoder().decode(claimBody(claim))).toBe(
        "room_example\nbridge_example\ncaller_a\n200"
      );
      const connect = openCall(request, options).pipe(Effect.provide(layer));
      expect(yield* Effect.flip(connect)).toMatchObject({ reason: "invalid" });
      yield* TestClock.adjust(200_000);

      for (const policy of [
        config,
        { ...config, bridge: { ...bridge, roomPrefix: "other_" } },
        { ...config, bridge: { ...bridge, identityPrefix: "other_" } },
        { ...config, bridge: { ...bridge, roomPrefix: claim.room } },
        { ...config, bridge: { ...bridge, identityPrefix: claim.identity } },
      ]) {
        expect(
          yield* Effect.flip(
            openCall(request, policy).pipe(Effect.provide(layer))
          )
        ).toMatchObject({ reason: "invalid" });
      }

      expect(
        yield* Effect.flip(
          openCall({ ...request, room: "room_other" }, options).pipe(
            Effect.provide(layer)
          )
        )
      ).toMatchObject({ reason: "invalid" });
      expect(
        yield* Effect.flip(
          openCall(request, { ...options, allowlist: [] }).pipe(
            Effect.provide(layer)
          )
        )
      ).toMatchObject({ reason: "unverified" });

      const invalid = Caller.cases.FaceTime.make({
        claim: { ...claim, signature: "b".repeat(64) },
      });

      expect(
        yield* Effect.flip(
          openCall({ ...request, caller: invalid }, options).pipe(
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
  "refuses admission when the connection drops during verification",
  () =>
    Effect.gen(function* disconnected() {
      const studio = recordingStudio({
        admitted: call,
        onReserve: () => {
          studio.disconnect();
        },
      });

      expect(
        yield* Effect.flip(
          openCall(call, config).pipe(Effect.provide(studio.layer))
        )
      ).toMatchObject({ reason: "unverified" });
      expect(studio.queries).toEqual([]);
    })
);

it.effect(
  "keeps the opening protected and requires a live connection at lookup and commit",
  () =>
    Effect.gen(function* opener() {
      const { layer, queries, disconnect, reconnect, frames } = recordingStudio(
        {
          admitted: call,
        }
      );

      expect(
        yield* Effect.flip(off(call, config).pipe(Effect.provide(layer)))
      ).toMatchObject({ reason: "disabled" });
      const session = yield* openCall(call, config).pipe(Effect.provide(layer));
      const greeting = yield* session.startGreeting();
      yield* session.interrupt(greeting);
      yield* session.prewarm(turn);
      expect(yield* Effect.flip(session.prepare(turn))).toMatchObject({
        reason: "out-of-order",
      });
      yield* TestClock.adjust(30);
      expect(session.status().phase).toBe("greeting");
      yield* session.finish(greeting);
      yield* TestClock.adjust(1);
      yield* session.prewarm(turn);
      const id = yield* session.prepare(turn);
      disconnect();
      yield* TestClock.adjust(30);
      expect(session.status().verified).toBe(false);
      reconnect();
      expect(yield* Effect.flip(session.commit(id, turn))).toMatchObject({
        reason: "mismatch",
      });
      expect(queries).toEqual([]);
      expect(frames).toEqual([]);
      expect(session.status().verified).toBe(false);
    })
);

it.effect(
  "hang-up clears both greeting sinks during drain and rejects late audio",
  () =>
    Effect.gen(function* hangup() {
      const studio = recordingStudio({
        admitted: call,
        beforeDrained: () => Effect.never,
      });

      const session = yield* openCall(call, config).pipe(
        Effect.provide(studio.layer)
      );

      const id = yield* session.startGreeting();
      expect(id).toBe(1);
      yield* session.push(id, {
        ...batch(1),
        audio: new Uint8Array(9600),
        sampleRate: 24_000,
        channels: 2,
      });
      yield* session.finish(id);
      yield* TestClock.adjust(1);
      yield* session.interrupt(id);
      expect(session.status().phase).toBe("greeting");
      expect(studio.cleared).toEqual([]);
      expect(studio.lips).toHaveLength(1);
      yield* session.close();
      expect(studio.cleared).toEqual([id]);
      expect(studio.dropped).toEqual([id]);
      expect(session.lastOutcome()).toEqual(
        Option.some({ replyId: id, outcome: "cut", playedMs: 100 })
      );
      expect(studio.affects.map(({ packet }) => packet.kind)).toEqual([
        "speaking",
        "laugh",
      ]);
      expect((yield* Effect.flip(session.push(id, batch(2)))).reason).toBe(
        "stale"
      );
    })
);

it.effect(
  "closes and refuses new replies when the next connection check would throw",
  () =>
    Effect.gen(function* close() {
      const studio = recordingStudio({ admitted: call });
      let failNext = false;

      const session = yield* openCall(call, config).pipe(
        Effect.updateService(VoiceTransport, (transport) => ({
          ...transport,
          connected: () => {
            if (failNext) {
              failNext = false;
              throw new Error("Transport disposed");
            }

            return transport.connected();
          },
        })),
        Effect.provide(studio.layer)
      );

      yield* session.skipGreeting();
      failNext = true;
      yield* session.close();
      expect(session.status().phase).toBe("closed");
      expect(yield* Effect.flip(session.prepare(turn))).toMatchObject({
        reason: "closed",
      });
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
