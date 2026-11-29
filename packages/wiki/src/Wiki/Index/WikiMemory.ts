import { Effect, Layer, Ref } from "effect";

import type { WikiSitePolicy } from "../Operator.context.ts";
import { checkCandidate } from "../WikiCompiler.ts";
import { applyRevision } from "../WikiEdits.ts";
import { emptyHead } from "../WikiValues.ts";
import type { RevisionDelta } from "../WikiValues.ts";
import { WikiIndexStore } from "./WikiIndexStore.ts";
import type { WikiIndexSnapshot } from "./WikiIndexStore.ts";

export const wikiIndexMemory = (
  sites: Readonly<Record<string, typeof WikiSitePolicy.Type>>
) =>
  Layer.effect(
    WikiIndexStore,
    Effect.gen(function* makeIndex() {
      const index = yield* Ref.make<ReadonlyMap<string, WikiIndexSnapshot>>(
        new Map()
      );

      const record = Effect.fn("WikiIndexStore.record")(function* record(
        site: string,
        delta: typeof RevisionDelta.Type
      ) {
        const current = (yield* Ref.get(index)).get(site)?.head ?? emptyHead();

        if (delta.revision <= current.revision) {
          return;
        }

        const siteConfig = Object.hasOwn(sites, site) ? sites[site] : undefined;

        const policy = yield* siteConfig !== undefined &&
        delta.revision === current.revision + 1
          ? Effect.succeed(siteConfig)
          : Effect.die(
              new Error(
                "The wiki index needs its site policy and the preceding revision. Replay the missing event before continuing."
              )
            );

        const head = applyRevision(current, delta);
        const compiled = yield* checkCandidate(head, policy).pipe(Effect.orDie);

        const row = {
          head,
          titles: new Map(
            compiled.readers.map(({ page }) => [page.routePath, page.title])
          ),
          graph: compiled.snapshot,
          backlinks: compiled.backlinks,
        };

        yield* Ref.update(index, (rows) => {
          if ((rows.get(site)?.head.revision ?? 0) >= delta.revision) {
            return rows;
          }

          return new Map(rows).set(site, row);
        });
      });

      return {
        get: (site) =>
          Ref.get(index).pipe(Effect.map((rows) => rows.get(site))),
        record,
      };
    })
  );
