import {
  AudioFrame,
  AudioSource,
  ConnectionState,
  LocalAudioTrack,
  RoomEvent,
  TrackPublishOptions,
  TrackSource,
} from "@livekit/rtc-node";
import type {
  Track,
  RemoteAudioTrack,
  RemoteParticipant,
  Room,
} from "@livekit/rtc-node";
import { Deferred, Effect } from "effect";

import { validTimeoutMs } from "./contracts.js";
import { CallRefused } from "./errors.js";
import { VoiceTransport } from "./ports.js";

export interface RoomBinding {
  readonly subscriptionTimeoutMs?: number;
  readonly room: Room;
  readonly peer: RemoteParticipant;
  readonly input: RemoteAudioTrack;
  readonly verifyAndReserve: Effect.Success<
    typeof VoiceTransport
  >["verifyAndReserve"];
}

const capture = (completion: Promise<void>) => {
  const result = Promise.allSettled([completion]);

  return Effect.promise(() => result);
};

const disconnected = () => new CallRefused({ reason: "disconnected" });

export const liveKitTransport = Effect.fn("Voice.liveKitTransport")(
  function* liveKitTransport({
    room,
    peer,
    input,
    subscriptionTimeoutMs = 10_000,
    verifyAndReserve,
  }: RoomBinding) {
    if (!validTimeoutMs(subscriptionTimeoutMs)) {
      return yield* new CallRefused({ reason: "invalid" });
    }

    const dropped = yield* Deferred.make<boolean>();

    const drop = () => {
      Deferred.doneUnsafe(dropped, Effect.succeed(true));
    };

    const events = [
      RoomEvent.ParticipantDisconnected,
      RoomEvent.ParticipantConnected,
      RoomEvent.Reconnecting,
      RoomEvent.Disconnected,
    ] as const;

    for (const event of events) {
      room.on(event, drop);
    }

    const unsubscribed = (track: Track) => {
      if (track === input) {
        drop();
      }
    };

    const connectionChanged = (state: ConnectionState) => {
      if (state !== ConnectionState.CONN_CONNECTED) {
        drop();
      }
    };

    room.on(RoomEvent.ConnectionStateChanged, connectionChanged);
    room.on(RoomEvent.TrackUnsubscribed, unsubscribed);
    yield* Effect.addFinalizer(() =>
      Effect.sync(() => {
        for (const event of events) {
          room.off(event, drop);
        }

        room.off(RoomEvent.ConnectionStateChanged, connectionChanged);
        room.off(RoomEvent.TrackUnsubscribed, unsubscribed);
        drop();
      })
    );

    const connected = () => {
      if (
        room.connectionState !== ConnectionState.CONN_CONNECTED ||
        room.remoteParticipants.size !== 1 ||
        room.remoteParticipants.get(peer.identity) !== peer ||
        input.sid === undefined ||
        peer.trackPublications.get(input.sid)?.track !== input
      ) {
        drop();
      }

      return !Deferred.isDoneUnsafe(dropped);
    };

    const local = room.localParticipant;

    if (!local || !connected()) {
      return yield* disconnected();
    }

    const source = yield* Effect.acquireRelease(
      Effect.sync(() => new AudioSource(16_000, 1, 100)),
      (audio) => Effect.promise(() => audio.close())
    );

    const track = yield* Effect.acquireRelease(
      Effect.sync(() => LocalAudioTrack.createAudioTrack("speech", source)),
      (audio) => Effect.promise(() => audio.close(false))
    );

    const publication = yield* Effect.acquireRelease(
      Effect.tryPromise({
        try: () =>
          local.publishTrack(
            track,
            new TrackPublishOptions({ source: TrackSource.SOURCE_MICROPHONE })
          ),
        catch: disconnected,
      }),
      (pub) =>
        pub.sid !== undefined &&
        room.isConnected &&
        local.trackPublications.has(pub.sid)
          ? Effect.tryPromise({
              try: () => local.unpublishTrack(pub.sid ?? "", false),
              catch: disconnected,
            }).pipe(Effect.ignore)
          : Effect.void
    );

    const lostOutput = () => {
      if (
        publication.sid === undefined ||
        !local.trackPublications.has(publication.sid)
      ) {
        drop();
      }
    };

    room.on(RoomEvent.LocalTrackUnpublished, lostOutput);
    yield* Effect.addFinalizer(() =>
      Effect.sync(() => {
        room.off(RoomEvent.LocalTrackUnpublished, lostOutput);
      })
    );

    const transport = sourceTransport(
      source,
      publication.waitForSubscription(),
      connected,
      Effect.fn("Voice.reserveRoom")((request) =>
        request.room === room.name &&
        request.connection === peer.identity &&
        connected()
          ? verifyAndReserve(request)
          : Effect.succeed(false)
      ),
      subscriptionTimeoutMs
    );

    return { transport, disconnected: Deferred.await(dropped) };
  }
);

export const sourceTransport = (
  source: AudioSource,
  subscribed: Promise<void>,
  connected: () => boolean,
  verifyAndReserve: RoomBinding["verifyAndReserve"],
  subscriptionTimeoutMs: number
) => {
  let writing = capture(subscribed).pipe(
    Effect.timeoutOrElse({
      duration: subscriptionTimeoutMs,
      orElse: () =>
        Effect.fail(new CallRefused({ reason: "subscription-timeout" })),
    })
  );

  let current = 0;

  const ready = Effect.fnUntraced(function* ready() {
    if (
      !connected() ||
      (yield* writing)[0].status === "rejected" ||
      !connected()
    ) {
      return yield* disconnected();
    }

    return yield* Effect.void;
  });

  return VoiceTransport.of({
    verifyAndReserve,
    connected,
    ready: Effect.fn("Voice.ready")((_id, frame) =>
      frame.sampleRate === source.sampleRate &&
      frame.channels === source.numChannels
        ? ready()
        : Effect.fail(new CallRefused({ reason: "invalid" }))
    ),
    queuedMs: (id) => (current === id ? source.queuedDuration : 0),
    play: (id, { audio, sampleRate, channels }) => {
      current = id;

      const data = new Int16Array(
        audio.buffer,
        audio.byteOffset,
        audio.byteLength / 2
      );

      writing = capture(
        source.captureFrame(
          new AudioFrame(data, sampleRate, channels, data.length / channels)
        )
      );
    },
    drained: Effect.fnUntraced(function* drained() {
      yield* ready();
      yield* Effect.tryPromise({
        try: () => source.waitForPlayout(),
        catch: disconnected,
      });

      if (!connected()) {
        return yield* disconnected();
      }

      return yield* Effect.void;
    }),
    clear: (id) => {
      if (current === id) {
        source.clearQueue();
      }
    },
  });
};
