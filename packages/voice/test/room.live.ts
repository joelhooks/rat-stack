import { expect, it } from "@effect/vitest";
import {
  AudioFrame,
  AudioSource,
  AudioStream,
  LocalAudioTrack,
  RemoteAudioTrack,
  Room,
  RoomEvent,
  TrackPublishOptions,
  TrackSource,
} from "@livekit/rtc-node";
import type { RemoteParticipant } from "@livekit/rtc-node";
import {
  Console,
  Deferred,
  Effect,
  Fiber,
  Option,
  Random,
  Stream,
} from "effect";
import { AccessToken } from "livekit-server-sdk";

import { AvatarSink, LlmProvider, RecallProvider } from "../src/index.js";
import { liveKitTransport, openLiveKitCall } from "../src/livekit.js";
import { promptBuilder } from "../src/prompt.js";
import { recordingStudio } from "../src/testing.js";
import { call, config, turn } from "./fixture.js";
import { speechWire, tone } from "./wire.js";

const connect = Effect.fnUntraced(function* connect(
  name: string,
  identity: string
) {
  const token = new AccessToken("devkey", "secret", { identity });
  token.addGrant({ roomJoin: true, room: name });
  const jwt = yield* Effect.promise(() => token.toJwt());

  const room = yield* Effect.acquireRelease(
    Effect.sync(() => new Room()),
    (client) => Effect.promise(() => client.disconnect())
  );

  yield* Effect.promise(() => room.connect("ws://127.0.0.1:17880", jwt));

  return room;
});

const subscription = (room: Room) => {
  const subscribed = Deferred.makeUnsafe<{
    input: RemoteAudioTrack;
    peer: RemoteParticipant;
  }>();

  room.once(RoomEvent.TrackSubscribed, (input, _, peer) => {
    if (input instanceof RemoteAudioTrack) {
      Deferred.doneUnsafe(subscribed, Effect.succeed({ input, peer }));
    }
  });

  return Deferred.await(subscribed);
};

const publish = Effect.fnUntraced(function* publish(sender: Room) {
  const local = sender.localParticipant;

  if (!local) {
    return yield* Effect.die("Missing local participant");
  }

  const source = yield* Effect.acquireRelease(
    Effect.sync(() => new AudioSource(16_000, 1)),
    (audio) => Effect.promise(() => audio.close())
  );

  const track = yield* Effect.acquireRelease(
    Effect.sync(() => LocalAudioTrack.createAudioTrack("input", source)),
    (audio) => Effect.promise(() => audio.close(false))
  );

  const publication = yield* Effect.promise(() =>
    local.publishTrack(
      track,
      new TrackPublishOptions({ source: TrackSource.SOURCE_MICROPHONE })
    )
  );

  yield* Effect.promise(() => publication.waitForSubscription());

  return source;
});

const pair = Effect.gen(function* pair() {
  const request = { ...call, room: `test-${yield* Random.nextInt}` };
  const room = yield* connect(request.room, "receiver");
  const inbound = subscription(room);
  const sender = yield* connect(request.room, request.connection);
  const outbound = subscription(sender);
  const source = yield* publish(sender);
  const remote = yield* inbound;

  const binding = {
    room,
    ...remote,
    verifyAndReserve: () =>
      Effect.succeed(remote.peer.identity === request.connection),
  };

  return { request, binding, outbound, source, sender };
});

for (const tts of [config.tts, { model: "eleven_flash_v2_5" }] as const) {
  it.live(
    `${tts.model} delivers a protected greeting, holds eager speech, cuts audible output and drains Flux on hang-up`,
    () =>
      Effect.gen(function* duplex() {
        const wire = yield* speechWire;
        const { binding, request, sender, source, outbound } = yield* pair;
        const states: string[] = [];
        const listening = yield* Deferred.make<boolean>();
        const cut = yield* Deferred.make<boolean>();

        const avatar = AvatarSink.of({
          lips: () => {
            states.push("lips");
          },
          clear: () => {
            states.push("clear");
          },
          affect: (id, packet) => {
            states.push(packet.kind);

            if (packet.kind === "listening") {
              Deferred.doneUnsafe(
                id === 1 ? listening : cut,
                Effect.succeed(true)
              );
            }
          },
        });

        const { session, run } = yield* openLiveKitCall(
          binding,
          request,
          { ...config, tts },
          wire.options
        ).pipe(
          Effect.provideService(AvatarSink, avatar),
          Effect.provideService(RecallProvider, {
            lookup: () => Effect.succeed([]),
          })
        );

        const { input } = yield* outbound;
        const opening = yield* Deferred.make<boolean>();
        const reply = yield* Deferred.make<boolean>();
        let replySamples = 0;
        const times: Record<string, number> = {};
        const started = performance.now();

        const mark = (event: string) => {
          times[event] = Math.round(performance.now() - started);
        };

        const receive = Stream.fromAsyncIterable(
          new AudioStream(input, 16_000, 1),
          () => new Error("Audio input failed")
        );

        yield* receive.pipe(
          Stream.runForEach(({ data }) =>
            Effect.sync(() => {
              if (!data.some((sample) => sample > 2500)) {
                return;
              }

              const crossings = data.reduce(
                (count, sample, i) =>
                  count + ((data[i - 1] ?? 0) < 0 && sample >= 0 ? 1 : 0),
                0
              );

              if (crossings >= 7) {
                replySamples += data.length;
                Deferred.doneUnsafe(reply, Effect.succeed(true));
              }

              if (crossings >= 2 && crossings <= 5) {
                Deferred.doneUnsafe(opening, Effect.succeed(true));
              }
            })
          ),
          Effect.forkScoped
        );

        const worker = yield* run({
          greeting: "Ready.",
          prompt: promptBuilder("Example", []),
          revision: () => "1",
          clock: () => "now",
        }).pipe(
          Effect.provideService(LlmProvider, {
            generate: () => Stream.make("O[clears ", "throat]K."),
          }),
          Effect.forkScoped
        );

        yield* Deferred.await(opening);
        mark("greeting");
        yield* Effect.promise(() =>
          source.captureFrame(new AudioFrame(tone(4800, 440), 16_000, 1, 4800))
        );
        yield* wire.spoken;
        mark("microphone");
        yield* wire.send("StartOfTurn");
        yield* wire.send("EndOfTurn");
        expect(session.status()).toMatchObject({
          phase: "greeting",
          replyId: 1,
        });
        yield* Deferred.await(listening);
        mark("listening");
        expect(session.lastOutcome()).toEqual(
          Option.some({ replyId: 1, outcome: "finished", playedMs: 800 })
        );
        yield* wire.send("StartOfTurn");
        yield* wire.send("EagerEndOfTurn");
        yield* wire.prepared;
        mark("prepared");
        yield* Effect.promise(() =>
          source.captureFrame(new AudioFrame(tone(3200, 440), 16_000, 1, 3200))
        );
        yield* Effect.promise(() => source.waitForPlayout());
        expect(session.status()).toMatchObject({
          phase: "prepared",
          replyId: 2,
        });
        expect(Deferred.isDoneUnsafe(reply)).toBe(false);
        mark("final");
        yield* wire.send("EndOfTurn");
        yield* Deferred.await(reply);
        mark("reply");
        yield* wire.send("StartOfTurn");
        yield* Deferred.await(cut);
        mark("cut");
        const outcome = Option.getOrThrow(session.lastOutcome());
        expect(outcome).toMatchObject({ replyId: 2, outcome: "cut" });
        expect(outcome.playedMs).toBeGreaterThan(0);
        expect(outcome.playedMs).toBeLessThan(2000);
        expect(states).toEqual([
          "speaking",
          "listening",
          "thinking",
          "speaking",
          "clear",
          "barge_in",
          "listening",
        ]);
        expect(wire.inputs).toEqual(["Ready.", "O K."]);
        expect(
          wire.requests
            .filter((params) => params.get("model_id") === tts.model)
            .map((params) => params.get("enable_logging"))
        ).toEqual(["false", "false"]);

        yield* Effect.promise(() =>
          source.captureFrame(new AudioFrame(tone(8000, 440), 16_000, 1, 8000))
        );
        yield* Effect.promise(() => source.waitForPlayout());
        expect(replySamples).toBeGreaterThan(0);
        expect(replySamples).toBeLessThan(8000);
        mark("hangup");
        yield* Effect.promise(() => sender.disconnect());
        const draining = yield* wire.closeRequested;
        expect(worker.pollUnsafe()).toBeUndefined();
        expect(draining.readyState).toBe(draining.OPEN);
        draining.send(JSON.stringify({ type: "Metadata" }));
        draining.close(1000);
        yield* Fiber.join(worker);
        expect(yield* wire.closed).toBe(1000);
        mark("closed");
        expect(session.status().phase).toBe("closed");
        expect((yield* Effect.flip(session.prepare(turn))).reason).toBe(
          "closed"
        );
        expect(wire.state().audioBytes).toBeGreaterThan(0);
        expect(wire.state().closeRequests).toBe(1);
        expect(
          wire.requests
            .find((params) => params.has("mip_opt_out"))
            ?.get("mip_opt_out")
        ).toBe("true");
        yield* Console.log({
          times,
          replySamples,
          playedMs: outcome.playedMs,
          ...wire.state(),
        });
      })
  );
}

it.live(
  "reports failed synthesis, drains recognition and closes without playing the greeting",
  () =>
    Effect.gen(function* refused() {
      const wire = yield* speechWire;
      wire.refuseSpeech();
      const { binding, request } = yield* pair;
      const studio = recordingStudio({});

      const { session, run } = yield* openLiveKitCall(
        binding,
        request,
        config,
        wire.options
      ).pipe(Effect.provide(studio.layer));

      const worker = yield* run({
        greeting: "Ready.",
        prompt: promptBuilder("Example", []),
        revision: () => "1",
        clock: () => "now",
      }).pipe(Effect.provide(studio.layer), Effect.flip, Effect.forkScoped);

      const draining = yield* wire.closeRequested;
      draining.close(1000);
      expect((yield* Fiber.join(worker)).reason).toBe("synthesis");
      expect(session.lastOutcome()).toEqual(
        Option.some({ replyId: 1, outcome: "failed", playedMs: 0 })
      );
      expect(session.status().phase).toBe("closed");
      expect(
        studio.affects.some(({ packet }) => packet.kind === "speaking")
      ).toBe(false);
    })
);

it.live(
  "remembers roster loss even after the extra participant has left before the first poll",
  () =>
    Effect.gen(function* lost() {
      const { binding, request } = yield* pair;
      const { transport, disconnected } = yield* liveKitTransport(binding);
      const started = performance.now();
      const joined = yield* connect(request.room, "extra");
      yield* publish(joined);
      yield* disconnected;
      const noticed = performance.now();
      const left = Deferred.makeUnsafe<boolean>();
      binding.room.once(RoomEvent.ParticipantDisconnected, () => {
        Deferred.doneUnsafe(left, Effect.succeed(true));
      });
      yield* Effect.promise(() => joined.disconnect());
      yield* Deferred.await(left);
      yield* Console.log({
        joinMs: Math.round(noticed - started),
        leaveMs: Math.round(performance.now() - noticed),
      });
      expect(binding.room.remoteParticipants.size).toBe(1);
      expect(transport.connected()).toBe(false);
    })
);
