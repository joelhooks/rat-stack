import { Effect, Layer, Ref } from "effect";

import { applyRevision } from "../WikiEdits.ts";
import type { WikiRevisionPublished } from "../WikiRevisionPublished.event.ts";
import { emptyHead } from "../WikiValues.ts";
import { WikiIndexStore } from "./WikiIndexStore.ts";
import type { WikiIndexSnapshot } from "./WikiIndexStore.ts";

export const wikiIndexMemory = () =>
  Layer.effect(
    WikiIndexStore,
    Effect.gen(function* makeIndex() {
      const index = yield* Ref.make<ReadonlyMap<string, WikiIndexSnapshot>>(
        new Map()
      );

      const record = Effect.fn("WikiIndexStore.record")(function* record(
        site: string,
        { delta, read }: WikiRevisionPublished
      ) {
        const gap = yield* Ref.modify(index, (rows) => {
          const current = rows.get(site)?.head ?? emptyHead();

          if (delta.revision <= current.revision) {
            return [false, rows];
          }

          if (delta.revision !== current.revision + 1) {
            return [true, rows];
          }

          const row = {
            head: applyRevision(current, delta),
            titles: new Map(read.titles),
            graph: read.graph,
            backlinks: new Map(
              read.backlinks.map(([route, links]) => [route, new Map(links)])
            ),
          };

          return [false, new Map(rows).set(site, row)];
        });

        return yield* gap
          ? Effect.die(
              new Error(
                "The wiki index needs the preceding revision. Replay the missing event before continuing."
              )
            )
          : Effect.void;
      });

      return {
        get: Effect.fn("WikiIndexStore.get")((site) =>
          Ref.get(index).pipe(Effect.map((rows) => rows.get(site)))
        ),
        record,
      };
    })
  );
