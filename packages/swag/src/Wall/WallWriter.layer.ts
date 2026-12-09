import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Predicate from "effect/Predicate";
import * as Schema from "effect/Schema";

import { sha256Hex } from "../Contact/ContactEnvelope.ts";
import {
  canonicalWallEntry,
  EntryDigest,
  WallEntry,
} from "../Shelf/Qualification.ts";
import { RequestId } from "../Shelf/SwagValues.ts";
import { WallWriter } from "../Wall.middleware.ts";
import { SwagWallStore } from "./SwagWallStore.ts";

const Published = Schema.Struct({
  requestId: RequestId,
  entry: WallEntry,
  entryDigest: EntryDigest,
});

const TakenDown = Schema.Struct({ requestId: RequestId });

const decodePublished = Schema.decodeUnknownEffect(
  Schema.Struct({ input: Published })
);

const decodeTakenDown = Schema.decodeUnknownEffect(
  Schema.Struct({ input: TakenDown })
);

export class WallEntryDigestMismatch extends Schema.TaggedError<
  WallEntryDigestMismatch,
  { readonly brand: unique symbol }
>()("WallEntryDigestMismatch", { requestId: RequestId }) {
  override get message() {
    return `The wall entry for ${this.requestId} does not hash to its entryDigest. The wall serves only rows whose text matches the digest Shelf records, so a mismatch would publish nothing. Fix: compute \`entryDigest\` as the SHA-256 of \`canonicalWallEntry(entry)\` and send again.`;
  }
}

const encoder = new TextEncoder();

export const WallWriterLive = Layer.effect(
  WallWriter,
  Effect.gen(function* makeWallWriter() {
    const wall = yield* SwagWallStore;

    const publishAfter = Effect.fnUntraced(function* publishConfession<A, E, R>(
      effect: Effect.Effect<A, E, R>,
      input: typeof Published.Type
    ) {
      const entry = canonicalWallEntry(input.entry);
      const digest = yield* sha256Hex(encoder.encode(entry));

      if (digest !== input.entryDigest) {
        return yield* Effect.die(
          new WallEntryDigestMismatch({ requestId: input.requestId })
        );
      }

      const result = yield* effect;

      yield* wall.put({ requestId: input.requestId, entry, digest });

      return result;
    });

    const takeDownAfter = Effect.fnUntraced(function* unpublishConfession<
      A,
      E,
      R,
    >(effect: Effect.Effect<A, E, R>, input: typeof TakenDown.Type) {
      const result = yield* effect;

      yield* wall.remove([input.requestId]);

      return result;
    });

    return (effect, { payload, rpc }) => {
      if (Predicate.isTagged(rpc, "PublishConfession")) {
        return decodePublished(payload).pipe(
          Effect.orDie,
          Effect.flatMap(({ input }) => publishAfter(effect, input))
        );
      }

      if (Predicate.isTagged(rpc, "UnpublishConfession")) {
        return decodeTakenDown(payload).pipe(
          Effect.orDie,
          Effect.flatMap(({ input }) => takeDownAfter(effect, input))
        );
      }

      return effect;
    };
  })
);
