import {
  SkillBundle,
  skillBundlePath,
} from "@rat-stack/capability/skill-bundle";
import {
  CommunityAdjacency,
  CommunityGraph,
} from "@rat-stack/core/community-graph";
import type { IndexValue } from "@rat-stack/core/community-graph";
import { CafeData, ResourceNotFound } from "@rat-stack/core/contracts";
import type { ContentKindValue } from "@rat-stack/core/contracts";
import { CardSchema } from "@rat-stack/core/learn";
import type { Card } from "@rat-stack/core/learn";
import { SiteGraph, SiteAdjacency } from "@rat-stack/core/site-graph";
import type { SiteIndexValue } from "@rat-stack/core/site-graph";
import { LoreGraph } from "@rat-stack/lore";
import type { LoreGraphService } from "@rat-stack/lore";
import {
  Array as Arr,
  Context,
  Effect,
  Layer,
  Option,
  Ref,
  Schema,
} from "effect";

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
import type { ReadableResource } from "./content-data.js";
import { prepareSearch } from "./search-content.js";
import type { SearchResult } from "./search-content.js";
import { AssetReadError } from "./static-assets-error.js";
import { StaticAssets } from "./static-assets.js";

interface ContentStoreService {
  readonly skills: Effect.Effect<typeof SkillBundle.Type, AssetReadError>;
  readonly tokenmaxx: Effect.Effect<string, AssetReadError>;
  readonly llmsFull: Effect.Effect<string, AssetReadError>;
  readonly readSiteIndex: Effect.Effect<SiteIndexValue, AssetReadError>;
  readonly community: Effect.Effect<IndexValue, AssetReadError>;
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

const readData = Effect.fnUntraced(function* readData<A>(
  assets: StaticAssets["Service"],
  path: string,
  schema: Schema.Codec<A, unknown>,
  generation: string
) {
  const bytes = yield* assets.read(path);

  const envelope = yield* Schema.decodeEffect(
    Schema.fromJsonString(
      Schema.Struct({ data: schema, generation: Schema.String })
    )
  )(new TextDecoder().decode(bytes)).pipe(
    Effect.mapError(
      (cause) => new AssetReadError({ cause, path, reason: "decode" })
    )
  );

  if (envelope.generation !== generation) {
    return yield* new AssetReadError({
      cause: envelope.generation,
      path,
      reason: "generation",
    });
  }

  return envelope.data;
});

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

  const community = yield* cacheCompletedData(
    Effect.gen(function* readCommunity() {
      const graph = yield* readData(
        assets,
        "/_content/community.json",
        CommunityGraph,
        generation
      );

      const adjacency = yield* readData(
        assets,
        "/_content/community-adjacency.json",
        CommunityAdjacency,
        generation
      );

      return { ...graph, adjacency };
    })
  );

  const readSiteIndex = yield* cacheCompletedData(
    Effect.gen(function* loadSiteIndex() {
      const graph = yield* readData(
        assets,
        "/_content/site-graph.json",
        SiteGraph,
        generation
      );

      const adjacency = yield* readData(
        assets,
        "/_content/site-adjacency.json",
        SiteAdjacency,
        generation
      );

      return { ...graph, adjacency };
    })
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

  const readLocated = Effect.fnUntraced(function* readLocated<
    A extends { readonly id: string; readonly digest: string },
  >(
    locator: { readonly id: string; readonly digest: string },
    schema: Schema.Codec<A, unknown>,
    mismatch: string
  ) {
    const path = contentPagePath(locator.id);
    const page = yield* readData(assets, path, schema, generation);

    if (page.id !== locator.id || page.digest !== locator.digest) {
      return yield* new AssetReadError({
        cause: mismatch,
        path,
        reason: "decode",
      });
    }

    return page;
  });

  const readIndexedEntry = Effect.fnUntraced(function* readIndexedEntry(
    id: string
  ) {
    const byKey = yield* indexedEntries;
    const locator = Option.fromNullishOr(byKey.get(id));

    if (Option.isNone(locator)) {
      return yield* new ResourceNotFound({
        id,
        message: `No rat-stack resource has id ${id}. Only the ids and route paths search returns are readable. Fix: call \`search\` and pass a match's \`id\`, such as \`ratstack://lore/cartridges\`.`,
      });
    }

    return yield* readLocated(
      locator.value,
      IndexedEntry,
      "Entry identity differs from its locator"
    );
  });

  const read = Effect.fnUntraced(function* read(id: string) {
    const contents = yield* catalog;

    const resource = Arr.findFirst(
      contents.resources,
      (page) => page.id === id || page.routePath === id
    );

    if (Option.isNone(resource)) {
      return yield* new ResourceNotFound({
        id,
        message: `No rat-stack resource has id ${id}`,
      });
    }

    return yield* readLocated(
      resource.value,
      ContentResourceSchema,
      "Page identity differs from catalog"
    );
  });

  return {
    cafe,
    community,
    readSiteIndex,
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
