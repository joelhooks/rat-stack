import * as Domain from "@alchemy.run/domain";
import * as Clock from "effect/Clock";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";

import { sha256Hex } from "../Contact/ContactEnvelope.ts";
import { Intake } from "../Intake.context.ts";
import { IntakeToken } from "../Intake.middleware.ts";
import {
  canonicalWallEntry,
  MutantGenre,
  WallEntry,
} from "../Shelf/Qualification.ts";
import { Shelf } from "../Shelf/Shelf.aggregate.ts";
import { SHELF } from "../Shelf/Shelf.id.ts";
import { statusAt } from "../Shelf/ShelfState.ts";
import { Unauthorized } from "../Unauthorized.rejection.ts";
import { SwagWallStore } from "./SwagWallStore.ts";

export const WALL_LIMIT = 200;

export const WallReport = Schema.Struct({
  entries: Schema.Array(WallEntry).check(Schema.isMaxLength(WALL_LIMIT)),
  mutantsKilled: Schema.Struct({
    total: Schema.Int,
    byGenre: Schema.Array(
      Schema.Struct({ genre: MutantGenre, count: Schema.Int })
    ),
  }),
});

const EntryJson = Schema.fromJsonString(WallEntry);

const encoder = new TextEncoder();

export class SwagWallEntries extends Domain.Query(
  "SwagWallEntries",
  {
    input: {},
    success: WallReport,
    middleware: [IntakeToken],
    rejects: [Unauthorized],
  },
  {
    description: `The published wall, newest month first, at most ${WALL_LIMIT} entries. An entry shows only while its request is published and not hidden, and only when its row's SHA-256 matches the digest the Shelf committed.`,
  }
) {}

export const SwagWallEntriesLive = SwagWallEntries.toLayer(
  Effect.gen(function* swagWallEntriesHandler() {
    const shelves = yield* Shelf;
    const wall = yield* SwagWallStore;

    return Effect.fn("SwagWallEntries.handle")(function* handle() {
      if (Option.isNone(yield* Effect.serviceOption(Intake))) {
        return yield* new Unauthorized();
      }

      const state = yield* shelves.get(SHELF);
      const nowMillis = yield* Clock.currentTimeMillis;
      const rows = yield* wall.list();
      const entries: (typeof WallEntry.Type)[] = [];

      for (const row of rows) {
        const request = state.requests[row.requestId];

        if (
          request?.published === undefined ||
          request.wallHidden === true ||
          request.published.entryDigest !== row.digest
        ) {
          continue;
        }

        const entry = Schema.decodeUnknownOption(EntryJson)(row.entry);

        if (
          Option.isSome(entry) &&
          (yield* sha256Hex(
            encoder.encode(canonicalWallEntry(entry.value))
          )) === row.digest
        ) {
          entries.push(entry.value);
        }
      }

      const killed = Object.values(state.requests).flatMap((request) => {
        const status = statusAt(request, nowMillis);

        return request.mutantGenre !== undefined &&
          (status === "approved" || status === "shipped")
          ? [request.mutantGenre]
          : [];
      });

      const byGenre = new Map<typeof MutantGenre.Type, number>();

      for (const genre of killed) {
        byGenre.set(genre, (byGenre.get(genre) ?? 0) + 1);
      }

      return {
        entries: entries
          .toSorted(
            (left, right) =>
              right.month.localeCompare(left.month) ||
              left.excerpt.localeCompare(right.excerpt)
          )
          .slice(0, WALL_LIMIT),
        mutantsKilled: {
          total: killed.length,
          byGenre: [...byGenre]
            .map(([genre, count]) => ({ genre, count }))
            .toSorted(
              (left, right) =>
                right.count - left.count ||
                left.genre.localeCompare(right.genre)
            ),
        },
      };
    });
  })
);
