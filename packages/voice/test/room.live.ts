import { NodeHttpServer } from "@effect/platform-node";
import { assert, expect, it } from "@effect/vitest";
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
import type {
  RemoteParticipant,
  RemoteTrackPublication,
} from "@livekit/rtc-node";
import {
  Console,
  Deferred,
  Effect,
  Fiber,
  Option,
  Queue,
  Random,
  Redacted,
  Stream,
} from "effect";
import {
  HttpClient,
  HttpClientRequest,
  HttpServer,
  HttpServerRequest,
  HttpServerResponse,
} from "effect/http";
import { TestClock } from "effect/testing";
import { AccessToken } from "livekit-server-sdk";

import { AvatarSink, LlmProvider, RecallProvider } from "../src/index.js";
import { lipTopic, liveKitTransport, openLiveKitCall } from "../src/livekit.js";
import { promptBuilder } from "../src/prompt.js";
import { recordingStudio } from "../src/testing.js";
import { batch, call, config, turn } from "./fixture.js";
import { readPacket } from "./lip-packet.js";
import { speechWire, tone } from "./wire.js";

const connect = Effect.fnUntraced(function* connect(
  name: string,
  identity: string,
  autoSubscribe?: boolean
) {
  const token = new AccessToken("devkey", "secret", { identity });
  token.addGrant({ roomJoin: true, room: name });
  const jwt = yield* Effect.promise(() => token.toJwt());

  const room = yield* Effect.acquireRelease(
    Effect.sync(() => new Room()),
    (client) => Effect.promise(() => client.disconnect())
  );

  yield* Effect.promise(() =>
    room.connect("ws://127.0.0.1:17880", jwt, {
      autoSubscribe: autoSubscribe ?? true,
      dynacast: false,
    })
  );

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

const tonePowerFraction = (data: Int16Array, hz: number) => {
  const radians = (2 * Math.PI * hz) / 16_000;
  let sine = 0;
  let cosine = 0;
  let energy = 0;

  for (const [i, sample] of data.entries()) {
    sine += sample * Math.sin(radians * i);
    cosine += sample * Math.cos(radians * i);
    energy += sample * sample;
  }

  return energy === 0
    ? 0
    : (2 * (sine * sine + cosine * cosine)) / (energy * data.length);
};

const connectPair = Effect.fnUntraced(function* connectPair(
  autoSubscribe: boolean
) {
  const request = { ...call, room: `test-${yield* Random.nextInt}` };
  const room = yield* connect(request.room, "receiver");
  const inbound = subscription(room);

  const sender = yield* connect(
    request.room,
    request.connection,
    autoSubscribe
  );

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

const pair = connectPair(true);

it.live("rejects a zero subscription timeout before publishing audio", () =>
  Effect.gen(function* invalidSubscriptionTimeout() {
    const { binding } = yield* pair;

    const result = yield* liveKitTransport({
      ...binding,
      subscriptionTimeoutMs: 0,
    }).pipe(
      Effect.match({
        onSuccess: () => "accepted",
        onFailure: ({ reason }) => reason,
      })
    );

    expect(result).toBe("invalid");
    expect(binding.room.localParticipant?.trackPublications.size).toBe(0);
  })
);

for (const action of ["timeout", "close"]) {
  it.effect(
    `a peer with subscriptions disabled releases the greeting on ${action}`,
    () =>
      Effect.gen(function* unsubscribed() {
        const { binding, request } = yield* connectPair(false);
        const wire = yield* speechWire;
        const studio = recordingStudio({});

        const { session } = yield* openLiveKitCall(
          { ...binding, subscriptionTimeoutMs: 100 },
          request,
          config,
          wire.options
        ).pipe(Effect.provide(studio.layer));

        const id = yield* session.startGreeting();
        yield* session.push(id, batch(1));
        yield* session.finish(id);
        yield* TestClock.adjust(99);
        expect(session.status().phase).toBe("greeting");

        if (action === "close") {
          yield* session.close();
          expect(session.status().phase).toBe("closed");
        }

        yield* TestClock.adjust(1);
        expect(session.status().phase).toBe("closed");
        expect(Option.getOrThrow(session.lastOutcome())).toEqual(
          action === "close"
            ? { replyId: id, outcome: "cut", playedMs: 0 }
            : {
                replyId: id,
                outcome: "failed",
                playedMs: 0,
                reason: "subscription-timeout",
                errorType: "TimeoutException",
              }
        );
      })
  );
}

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
        const local = binding.room.localParticipant;
        assert.isDefined(local);
        const published: number[] = [];
        const received: ReturnType<typeof readPacket>[] = [];
        sender.on(RoomEvent.DataReceived, (data, participant, _kind, topic) => {
          if (topic === lipTopic && participant?.identity === local.identity) {
            received.push(readPacket(data));
          }
        });

        const avatar = AvatarSink.of({
          lips: (id, packet) => {
            published.push(id);

            return local.publishData(packet, {
              destination_identities: [request.connection],
              reliable: false,
              topic: lipTopic,
            });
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

              const greetingPower = tonePowerFraction(data, 330);
              const replyPower = tonePowerFraction(data, 880);

              if (replyPower > 0.5 && replyPower > 4 * greetingPower) {
                replySamples += data.length;
                Deferred.doneUnsafe(reply, Effect.succeed(true));
              }

              if (greetingPower > 0.5 && greetingPower > 4 * replyPower) {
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
        yield* wire.send("StartOfTurn", "");
        yield* wire.send("EndOfTurn", "...");
        expect(session.status()).toMatchObject({
          phase: "greeting",
          replyId: 1,
        });
        yield* Deferred.await(listening);
        mark("listening");
        expect(session.lastOutcome()).toEqual(
          Option.some({ replyId: 1, outcome: "finished", playedMs: 800 })
        );
        yield* wire.send("StartOfTurn", "");
        yield* wire.send("EagerEndOfTurn", "Test.");
        yield* wire.prepared;
        mark("prepared");
        yield* wire.send("Update", "Test.");
        yield* wire.send("Update", "Test.");
        yield* Effect.promise(() =>
          source.captureFrame(new AudioFrame(tone(3200, 440), 16_000, 1, 3200))
        );
        yield* Effect.promise(() => source.waitForPlayout());
        expect(session.status()).toMatchObject({
          phase: "prepared",
          replyId: 2,
        });
        expect(replySamples).toBe(0);
        expect(published).toContain(1);
        expect(published).not.toContain(2);
        expect(received[0]).toMatchObject({
          to: request.connection,
          n: 1,
          hop: 0,
        });
        expect(received.at(-1)?.end).toBe(1);
        const openingLine = received[0]?.line;
        expect(received.every((packet) => packet.line === openingLine)).toBe(
          true
        );
        mark("final");
        yield* wire.send("EndOfTurn", "Test.");
        yield* Deferred.await(reply);
        mark("reply");
        yield* wire.send("StartOfTurn", "");
        yield* Deferred.await(cut);
        const sentAtCut = published.length;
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
        expect(published).toContain(2);
        expect(published).toHaveLength(sentAtCut);
        const lips = received.filter((packet) => packet.line !== openingLine);
        expect(lips[0]).toMatchObject({ to: request.connection, n: 1, hop: 0 });
        expect(lips.some((packet) => packet.loud.length > 0)).toBe(true);
        expect(lips.some((packet) => packet.end === 1)).toBe(false);
        expect(lips.flatMap((packet) => packet.words ?? [])).toMatchObject([
          [0, tts.model === "eleven_flash_v2_5" ? 70 : 120, expect.any(Array)],
        ]);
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
  "a failed greeting releases the next turn without closing recognition",
  () =>
    Effect.gen(function* refused() {
      const wire = yield* speechWire;
      wire.refuseSpeech();
      const { binding, request } = yield* pair;
      const listening = yield* Deferred.make<boolean>();
      const answered = yield* Deferred.make<boolean>();

      const studio = recordingStudio({
        reply: ["OK."],
        onOutput: (event, id) => {
          if (event === "listening") {
            Deferred.doneUnsafe(
              id === 1 ? listening : answered,
              Effect.succeed(true)
            );
          }
        },
      });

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
      }).pipe(Effect.provide(studio.layer), Effect.forkScoped);

      yield* Deferred.await(listening);
      expect(session.lastOutcome()).toEqual(
        Option.some({
          replyId: 1,
          outcome: "failed",
          reason: "synthesis",
          errorType: "CallRefused",
          playedMs: 0,
        })
      );
      expect(session.status().phase).toBe("listening");
      expect(
        studio.affects.some(({ packet }) => packet.kind === "speaking")
      ).toBe(false);
      yield* wire.send("StartOfTurn", "");
      yield* wire.send("EndOfTurn", "Test.");
      yield* Deferred.await(answered);
      expect(Option.getOrThrow(session.lastOutcome())).toMatchObject({
        replyId: 2,
        outcome: "finished",
      });
      yield* session.close();
      const draining = yield* wire.closeRequested;
      draining.close(1000);
      yield* Fiber.join(worker);
      expect(session.status().phase).toBe("closed");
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

const user = (content: string) => ({ role: "user", content });

const assistant = (content: string) => ({ role: "assistant", content });

for (const scenario of [
  "one final",
  "two finals",
  "still speaking",
  "self-interrupt",
]) {
  it.live(`answers speech over the greeting in order with ${scenario}`, () =>
    Effect.gen(function* overlap() {
      const wire = yield* speechWire;
      wire.setOpeningSamples(19_200);
      wire.setReplySamples(3200);
      const { binding, request, source } = yield* pair;
      const listening = yield* Queue.unbounded<number>();
      const playing = yield* Deferred.make<boolean>();
      const requests: unknown[] = [];

      const studio = recordingStudio({
        onOutput: (event, id) => {
          if (event === "speaking" && id === 1) {
            Deferred.doneUnsafe(playing, Effect.succeed(true));
          }

          if (event === "listening") {
            Queue.offerUnsafe(listening, id);
          }
        },
      });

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
      }).pipe(
        Effect.provideService(LlmProvider, {
          generate: ({ messages }) => {
            requests.push(Redacted.value(messages));

            return scenario === "self-interrupt" && requests.length === 1
              ? Stream.fromEffect(Effect.interrupt)
              : Stream.succeed("OK.");
          },
        }),
        Effect.forkScoped
      );

      const talk = Effect.promise(() =>
        source.captureFrame(new AudioFrame(tone(3200, 440), 16_000, 1, 3200))
      );

      yield* Deferred.await(playing);
      yield* talk;
      yield* wire.spoken;
      yield* wire.send("StartOfTurn", "");
      yield* wire.send("EndOfTurn", "First.");

      if (scenario === "two finals" || scenario === "still speaking") {
        yield* wire.send("StartOfTurn", "");
        yield* wire.send("Update", "Sec");

        if (scenario === "two finals") {
          yield* wire.send("EndOfTurn", "Second.");
        }
      }

      yield* Effect.promise(() => source.waitForPlayout());
      expect(session.status().phase).toBe("greeting");
      expect(requests).toEqual([]);
      expect(yield* Queue.take(listening)).toBe(1);
      expect(Option.getOrThrow(session.lastOutcome())).toEqual({
        replyId: 1,
        outcome: "finished",
        playedMs: 1200,
      });

      if (scenario === "still speaking") {
        yield* wire.send("EagerEndOfTurn", "Second guess.");
        yield* talk;
        yield* Effect.promise(() => source.waitForPlayout());
        expect(session.status().phase).toBe("listening");
        expect(requests).toEqual([]);
        yield* wire.send("EndOfTurn", "Second.");
      }

      expect(yield* Queue.take(listening)).toBe(2);

      const first = [
        { role: "system", content: "Example" },
        assistant("Ready."),
        user(
          scenario === "two finals" || scenario === "still speaking"
            ? "First. Second."
            : "First."
        ),
      ];

      expect(requests).toEqual([first]);

      if (scenario === "self-interrupt") {
        expect(Option.getOrThrow(session.lastOutcome())).toMatchObject({
          outcome: "failed",
          reason: "model",
          errorType: "Interrupt",
          playedMs: 0,
        });
        expect(session.status().phase).toBe("listening");
        yield* wire.send("StartOfTurn", "");
        yield* wire.send("EndOfTurn", "Next.");
        expect(yield* Queue.take(listening)).toBe(3);
        expect(requests).toEqual([first, [...first, user("Next.")]]);
      }

      expect(Option.getOrThrow(session.lastOutcome()).outcome).toBe("finished");
      expect(wire.inputs).toEqual(["Ready.", "OK."]);
      yield* session.close();
      const draining = yield* wire.closeRequested;
      draining.close(1000);
      yield* Fiber.join(worker);
    })
  );
}

const modelWire = Effect.gen(function* modelWire() {
  const seen: unknown[] = [];

  const replies = [
    "Discarded.",
    "[laughs] Good.",
    "Now later.",
    "Silent.",
    "OK.",
  ];

  const requested = yield* Deferred.make<boolean>();

  yield* HttpServer.serveEffect(
    Effect.gen(function* respond() {
      const request = yield* HttpServerRequest.HttpServerRequest;
      seen.push(yield* request.json);

      if (seen.length === 3) {
        yield* Deferred.succeed(requested, true);
      }

      return HttpServerResponse.text(replies[seen.length - 1] ?? "");
    })
  );

  const client = yield* HttpClient.HttpClient;

  const model = LlmProvider.of({
    generate: ({ messages }) =>
      Stream.fromEffect(
        client
          .execute(
            HttpClientRequest.post("/chat").pipe(
              HttpClientRequest.bodyJsonUnsafe({
                messages: Redacted.value(messages),
              })
            )
          )
          .pipe(
            Effect.flatMap((response) => response.text),
            Effect.orDie
          )
      ),
  });

  return { model, seen, requested: Deferred.await(requested) };
});

it.live(
  "sends only committed caller turns and heard speech to the next model request",
  () =>
    Effect.gen(function* history() {
      const { model, seen, requested } = yield* modelWire;
      const wire = yield* speechWire;
      wire.setOpeningSamples(3200);
      wire.setReplySamples(3200);
      const { binding, request, outbound } = yield* pair;
      const listening = yield* Queue.unbounded<number>();
      const audible = yield* Deferred.make<boolean>();
      let playing = 0;

      const studio = recordingStudio({
        onOutput: (event, id) => {
          if (event === "listening") {
            Queue.offerUnsafe(listening, id);
          }

          if (event === "speaking") {
            playing = id;
          }
        },
      });

      const { session, run } = yield* openLiveKitCall(
        binding,
        request,
        config,
        wire.options
      ).pipe(Effect.provide(studio.layer));

      const { input } = yield* outbound;
      let samples = 0;

      yield* Stream.fromAsyncIterable(
        new AudioStream(input, 16_000, 1),
        () => new Error("Audio input failed")
      ).pipe(
        Stream.runForEach(({ data }) =>
          Effect.sync(() => {
            if (playing === 4 && tonePowerFraction(data, 880) > 0.5) {
              samples += data.length;

              if (samples >= 4800) {
                Deferred.doneUnsafe(audible, Effect.succeed(true));
              }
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
      }).pipe(Effect.provideService(LlmProvider, model), Effect.forkScoped);

      const idle = Queue.take(listening);
      expect(yield* idle).toBe(1);
      yield* wire.send("StartOfTurn", "");
      yield* wire.send("EagerEndOfTurn", "Guess.");
      yield* wire.prepared;
      yield* wire.send("EndOfTurn", "First.");
      expect(yield* idle).toBe(2);
      expect(yield* idle).toBe(3);
      wire.setReplySamples(32_000);
      wire.alignNext([
        ["Now ", 0, 150],
        ["later.", 150, 1350],
      ]);
      yield* wire.send("StartOfTurn", "");
      yield* wire.send("EagerEndOfTurn", "Next.");
      yield* requested;
      expect(session.status().phase).toBe("prepared");
      yield* wire.send("EndOfTurn", "Next.");
      yield* Deferred.await(audible);
      yield* wire.send("StartOfTurn", "");
      expect(yield* idle).toBe(4);
      const cut = Option.getOrThrow(session.lastOutcome());
      expect(cut.outcome).toBe("cut");
      expect(cut.playedMs).toBeGreaterThanOrEqual(150);
      expect(cut.playedMs).toBeLessThan(1500);
      wire.setReplySamples(3200);
      wire.refuseSpeech();
      yield* wire.send("EndOfTurn", "Fail.");
      expect(yield* idle).toBe(5);
      expect(Option.getOrThrow(session.lastOutcome())).toMatchObject({
        outcome: "failed",
        reason: "synthesis",
        playedMs: 0,
      });
      yield* wire.send("StartOfTurn", "");
      yield* wire.send("EndOfTurn", "Again.");
      expect(yield* idle).toBe(6);
      yield* session.close();
      const draining = yield* wire.closeRequested;
      draining.close(1000);
      yield* Fiber.join(worker);

      const opening = [
        { role: "system", content: "Example" },
        assistant("Ready."),
      ];

      const first = [...opening, user("First."), assistant("Good.")];
      const interrupted = [...first, user("Next."), assistant("Now")];
      expect(seen).toEqual([
        { messages: [...opening, user("Guess.")] },
        { messages: [...opening, user("First.")] },
        { messages: [...first, user("Next.")] },
        { messages: [...interrupted, user("Fail.")] },
        { messages: [...interrupted, user("Fail."), user("Again.")] },
      ]);
    }).pipe(Effect.provide(NodeHttpServer.layerTest))
);

it.live(
  "publishes and subscribes while ringing past subscriptionTimeoutMs, then plays lips and greeting on pick-up",
  () =>
    Effect.gen(function* liveRinging() {
      const wire = yield* speechWire;
      wire.setOpeningSamples(16_000);
      const { binding, request, sender, outbound } = yield* pair;
      const local = binding.room.localParticipant;
      assert.isDefined(local);

      const pickedUp = yield* Deferred.make<boolean>();
      const listening = yield* Queue.unbounded<number>();
      const receivedLips: ReturnType<typeof readPacket>[] = [];
      let loudBeforePickup = false;
      let picked = false;
      const heardAfterPickup = yield* Deferred.make<boolean>();
      const clearCounts: number[] = [];

      sender.on(RoomEvent.DataReceived, (data, participant, _kind, topic) => {
        if (topic === lipTopic && participant?.identity === local.identity) {
          receivedLips.push(readPacket(data));
        }
      });

      const avatar = AvatarSink.of({
        lips: (_id, packet) =>
          local.publishData(packet, {
            destination_identities: [request.connection],
            reliable: false,
            topic: lipTopic,
          }),
        affect: (id, packet) => {
          if (packet.kind === "listening") {
            Queue.offerUnsafe(listening, id);
          }
        },
        clear: (id) => {
          clearCounts.push(id);
        },
      });

      const { session, run } = yield* openLiveKitCall(
        { ...binding, subscriptionTimeoutMs: 150 },
        request,
        config,
        wire.options
      ).pipe(
        Effect.provideService(AvatarSink, avatar),
        Effect.provideService(RecallProvider, {
          lookup: () => Effect.succeed([]),
        })
      );

      const { input: agentTrack } = yield* outbound;

      yield* Stream.fromAsyncIterable(
        new AudioStream(agentTrack, 16_000, 1),
        () => new Error("audio")
      ).pipe(
        Stream.runForEach(({ data }) =>
          Effect.sync(() => {
            if (tonePowerFraction(data, 330) > 0.5) {
              if (picked) {
                Deferred.doneUnsafe(heardAfterPickup, Effect.succeed(true));
              } else {
                loudBeforePickup = true;
              }
            }
          })
        ),
        Effect.forkScoped
      );

      const worker = yield* run({
        greeting: "Hey, it's ShitRat. What's up?",
        prompt: promptBuilder("Example", []),
        revision: () => "1",
        clock: () => "now",
        pickedUp: Deferred.await(pickedUp),
      }).pipe(
        Effect.provideService(LlmProvider, {
          generate: () => Stream.succeed("OK."),
        }),
        Effect.forkScoped
      );

      yield* wire.synthesisClosed;
      expect(session.status().phase).toBe("greeting");
      expect(loudBeforePickup).toBe(false);
      expect(receivedLips).toEqual([]);
      expect(wire.state().audioBytes).toBe(0);

      picked = true;
      yield* Deferred.succeed(pickedUp, true);
      expect(yield* Deferred.await(heardAfterPickup)).toBe(true);
      expect(yield* Queue.take(listening)).toBe(1);
      expect(loudBeforePickup).toBe(false);
      expect(receivedLips.length).toBeGreaterThan(0);
      expect(receivedLips[0]).toMatchObject({ line: "1", n: 1, hop: 0 });
      expect(receivedLips.at(-1)?.end).toBe(1);
      expect(clearCounts).toEqual([]);

      yield* session.close();
      const closing = yield* wire.closeRequested;
      closing.close(1000);
      yield* Fiber.join(worker);
    })
);

it.effect(
  "survives a 60 s ringing wait well past subscriptionTimeoutMs without aborting",
  () =>
    Effect.gen(function* ringingPastSubscriptionTimeout() {
      const { binding, request, outbound } = yield* pair;
      const wire = yield* speechWire;
      const studio = recordingStudio({});
      const pickedUp = yield* Deferred.make<boolean>();

      const { session } = yield* openLiveKitCall(
        { ...binding, subscriptionTimeoutMs: 100 },
        request,
        config,
        wire.options
      ).pipe(Effect.provide(studio.layer));

      yield* outbound;
      const id = yield* session.startGreeting(Deferred.await(pickedUp));
      yield* session.push(id, batch(1));
      yield* session.finish(id);
      yield* TestClock.adjust(60_000);

      expect(session.status().phase).toBe("greeting");
      expect(studio.lips).toEqual([]);
      expect(studio.affects).toEqual([]);

      yield* Deferred.succeed(pickedUp, true);
      yield* session.greetingDone;
      expect(session.status().phase).toBe("listening");
      expect(Option.getOrThrow(session.lastOutcome())).toMatchObject({
        replyId: id,
        outcome: "finished",
      });

      yield* session.close();
    })
);

it.effect(
  "does not abort when the bridge subscribes only after more than 10 s of ringing",
  () =>
    Effect.gen(function* lateBridgeSubscription() {
      const { binding, request, sender, outbound } = yield* connectPair(false);
      const wire = yield* speechWire;
      const studio = recordingStudio({});
      const pickedUp = yield* Deferred.make<boolean>();
      const published = Deferred.makeUnsafe<RemoteTrackPublication>();

      const onPublished = (pub: RemoteTrackPublication) => {
        Deferred.doneUnsafe(published, Effect.succeed(pub));
      };

      sender.on(RoomEvent.TrackPublished, onPublished);
      yield* Effect.addFinalizer(() =>
        Effect.sync(() => {
          sender.off(RoomEvent.TrackPublished, onPublished);
        })
      );

      const { session } = yield* openLiveKitCall(
        { ...binding, subscriptionTimeoutMs: 10_000 },
        request,
        config,
        wire.options
      ).pipe(Effect.provide(studio.layer));

      const id = yield* session.startGreeting(Deferred.await(pickedUp));
      yield* session.push(id, batch(1));
      yield* session.finish(id);
      yield* TestClock.adjust(15_000);

      expect(session.status().phase).toBe("greeting");
      expect(studio.lips).toEqual([]);
      expect(studio.affects).toEqual([]);

      for (const participant of sender.remoteParticipants.values()) {
        for (const pub of participant.trackPublications.values()) {
          onPublished(pub);
        }
      }

      const agentPub = yield* Deferred.await(published);
      agentPub.setSubscribed(true);
      yield* outbound;
      yield* Deferred.succeed(pickedUp, true);
      yield* session.greetingDone;
      expect(session.status().phase).toBe("listening");
      expect(Option.getOrThrow(session.lastOutcome())).toMatchObject({
        replyId: id,
        outcome: "finished",
      });

      yield* session.close();
    })
);
