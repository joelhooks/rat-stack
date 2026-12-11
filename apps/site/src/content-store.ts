import {
  SkillBundle,
  skillBundlePath,
} from "@rat-stack/capability/skill-bundle";
import { CafeData, ResourceNotFound } from "@rat-stack/core/contracts";
import type { ContentKindValue } from "@rat-stack/core/contracts";
import { CardSchema } from "@rat-stack/core/learn";
import type { Card } from "@rat-stack/core/learn";
import { LoreGraph } from "@rat-stack/lore";
import type { LoreGraphService } from "@rat-stack/lore";
import { Context, Effect, Layer, Option, Ref, Schema } from "effect";

import { staticAssetGeneration } from "./bundled-content.generated.js";
import {
  ContentCatalog,
  ContentResourceSchema,
  GraphSnapshot,
  IndexedEntry,
  IndexedEntryLocator,
  SearchResource,
  contentPagePath,
  indexedEntriesPath,
} from "./content-data.js";
import type { IndexedEntryData, ReadableResource } from "./content-data.js";
import { prepareSearch } from "./search-content.js";
import type { SearchResult } from "./search-content.js";
import { AssetReadError } from "./static-assets-error.js";
import { StaticAssets } from "./static-assets.js";

interface ContentStoreService {
  readonly skills: Effect.Effect<typeof SkillBundle.Type, AssetReadError>;
  readonly tokenmaxx: Effect.Effect<string, AssetReadError>;
  readonly llmsFull: Effect.Effect<string, AssetReadError>;
  readonly cafe: Effect.Effect<typeof CafeData.Type, AssetReadError>;
  readonly learnDeck: Effect.Effect<readonly Card[], AssetReadError>;
  readonly catalog: Effect.Effect<typeof ContentCatalog.Type, AssetReadError>;
  readonly graph: Effect.Effect<LoreGraphService, AssetReadError>;
  readonly search: (
    query: string,
    limit?: number,
    kind?: ContentKindValue
  ) => Effect.Effect<SearchResult, AssetReadError>;
  readonly read: (
    id: string
  ) => Effect.Effect<
    typeof ContentResourceSchema.Type,
    AssetReadError | ResourceNotFound
  >;
  readonly readIndexed: (
    id: string
  ) => Effect.Effect<ReadableResource, AssetReadError | ResourceNotFound>;
}

const readData = <A>(
  assets: StaticAssets["Service"],
  path: string,
  schema: Schema.Codec<A, unknown>,
  generation: string
) =>
  assets.read(path).pipe(
    Effect.flatMap((bytes) =>
      Schema.decodeEffect(
        Schema.fromJsonString(
          Schema.Struct({
            data: schema,
            generation: Schema.String,
          })
        )
      )(new TextDecoder().decode(bytes))
    ),
    Effect.mapError((cause) =>
      Schema.is(AssetReadError)(cause)
        ? cause
        : new AssetReadError({ cause, path, reason: "decode" })
    ),
    Effect.flatMap((envelope) =>
      envelope.generation === generation
        ? Effect.succeed(envelope.data)
        : Effect.fail(
            new AssetReadError({
              cause: envelope.generation,
              path,
              reason: "generation",
            })
          )
    )
  );

export const cacheCompletedWhen = <A, E>(
  effect: Effect.Effect<A, E>,
  complete: (value: A) => boolean
) =>
  Ref.make<Option.Option<A>>(Option.none()).pipe(
    Effect.map((completed) =>
      Effect.gen(function* readCompletedData() {
        const cached = yield* Ref.get(completed);

        if (Option.isSome(cached)) {
          return cached.value;
        }

        const value = yield* effect;

        if (complete(value)) {
          yield* Ref.set(completed, Option.some(value));
        }

        return value;
      })
    )
  );

export const cacheCompletedData = <A, E>(effect: Effect.Effect<A, E>) =>
  cacheCompletedWhen(effect, () => true);

const makeStore = Effect.fn("ContentStore.make")(function* makeStore(
  generation: string
) {
  const assets = yield* StaticAssets;

  const learnDeck = yield* cacheCompletedData(
    readData(
      assets,
      "/_content/learn.json",
      Schema.Struct({
        cards: Schema.Array(CardSchema),
        version: Schema.Literal(1),
      }),
      generation
    ).pipe(Effect.map((deck) => deck.cards))
  );

  const catalog = yield* cacheCompletedData(
    readData(assets, "/_content/catalog.json", ContentCatalog, generation)
  );

  const skills = yield* cacheCompletedData(
    readData(assets, skillBundlePath, SkillBundle, generation)
  );

  const tokenmaxx = yield* cacheCompletedData(
    readData(assets, "/_content/tokenmaxx.json", Schema.String, generation)
  );

  const cafe = yield* cacheCompletedData(
    readData(assets, "/_content/cafe.json", CafeData, generation)
  );

  const searchIndex = yield* cacheCompletedData(
    readData(
      assets,
      "/_content/search.json",
      Schema.Array(SearchResource),
      generation
    ).pipe(Effect.map(prepareSearch))
  );

  const graph = yield* cacheCompletedData(
    readData(assets, "/_content/graph.json", GraphSnapshot, generation).pipe(
      Effect.flatMap((snapshot) =>
        LoreGraph.pipe(Effect.provide(LoreGraph.layer(snapshot)))
      )
    )
  );

  const indexedEntries = yield* cacheCompletedData(
    readData(
      assets,
      indexedEntriesPath,
      Schema.Array(IndexedEntryLocator),
      generation
    ).pipe(
      Effect.map((locators) => {
        const byKey = new Map<string, typeof IndexedEntryLocator.Type>();

        for (const locator of locators) {
          for (const key of [locator.id, locator.routePath]) {
            if (!byKey.has(key)) {
              byKey.set(key, locator);
            }
          }
        }

        return byKey;
      })
    )
  );

  const readIndexedEntry = (
    id: string
  ): Effect.Effect<IndexedEntryData, ResourceNotFound | AssetReadError> =>
    indexedEntries.pipe(
      Effect.flatMap(
        (
          byKey
        ): Effect.Effect<
          IndexedEntryData,
          ResourceNotFound | AssetReadError
        > => {
          const locator = byKey.get(id);

          return locator === undefined
            ? Effect.fail(
                new ResourceNotFound({
                  id,
                  message: `No rat-stack resource has id ${id}. Only the ids and route paths search returns are readable. Fix: call \`search\` and pass a match's \`id\`, such as \`ratstack://lore/cartridges\`.`,
                })
              )
            : readData(
                assets,
                contentPagePath(locator.id),
                IndexedEntry,
                generation
              ).pipe(
                Effect.filterOrFail(
                  (entry) =>
                    entry.id === locator.id && entry.digest === locator.digest,
                  () =>
                    new AssetReadError({
                      cause: "Entry identity differs from its locator",
                      path: contentPagePath(locator.id),
                      reason: "decode",
                    })
                )
              );
        }
      )
    );

  const read = (
    id: string
  ): Effect.Effect<
    typeof ContentResourceSchema.Type,
    ResourceNotFound | AssetReadError
  > =>
    catalog.pipe(
      Effect.flatMap(
        (
          contents
        ): Effect.Effect<
          typeof ContentResourceSchema.Type,
          ResourceNotFound | AssetReadError
        > => {
          const resource = contents.resources.find(
            (page) => page.id === id || page.routePath === id
          );

          return resource === undefined
            ? Effect.fail(
                new ResourceNotFound({
                  id,
                  message: `No rat-stack resource has id ${id}`,
                })
              )
            : readData(
                assets,
                contentPagePath(resource.id),
                ContentResourceSchema,
                generation
              ).pipe(
                Effect.filterOrFail(
                  (page) =>
                    page.id === resource.id && page.digest === resource.digest,
                  () =>
                    new AssetReadError({
                      cause: "Page identity differs from catalog",
                      path: contentPagePath(resource.id),
                      reason: "decode",
                    })
                )
              );
        }
      )
    );

  return {
    cafe,
    catalog,
    graph,
    learnDeck,
    read,
    readIndexed: (id) =>
      read(id).pipe(
        Effect.catchTag("ResourceNotFound", () => readIndexedEntry(id))
      ),
    search: (query, limit, kind) =>
      searchIndex.pipe(Effect.map((search) => search(query, limit, kind))),
    skills,
    llmsFull: readData(
      assets,
      "/_content/llms-full.json",
      Schema.String,
      generation
    ),
    tokenmaxx,
  } satisfies ContentStoreService;
});

export class ContentStore extends Context.Service<
  ContentStore,
  ContentStoreService
>()("@rat-stack/site/content-store/ContentStore") {
  static readonly layerForGeneration = (generation: string) =>
    Layer.effect(ContentStore, makeStore(generation));

  static readonly layer = ContentStore.layerForGeneration(
    staticAssetGeneration
  );
}
