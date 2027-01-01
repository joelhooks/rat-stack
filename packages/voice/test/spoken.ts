import { Deferred, Effect, Queue, Stream } from "effect";

import type { Transcript } from "../src/contracts.js";

interface Line {
  readonly transcript: typeof Transcript.Type;
  readonly heard: Deferred.Deferred<boolean>;
}

export const spokenLines = Effect.gen(function* spokenLines() {
  const lines = yield* Queue.unbounded<Line>();

  return {
    listen: () =>
      Stream.fromQueue(lines).pipe(
        Stream.flatMap(({ transcript, heard }) =>
          Stream.concat(
            Stream.succeed(transcript),
            Stream.drain(Stream.fromEffect(Deferred.succeed(heard, true)))
          )
        )
      ),
    say: Effect.fnUntraced(function* say(transcript: typeof Transcript.Type) {
      const heard = yield* Deferred.make<boolean>();
      yield* Queue.offer(lines, { transcript, heard });
      yield* Deferred.await(heard);
    }),
  };
});
