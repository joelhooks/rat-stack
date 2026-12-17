import { Context, Effect, Layer } from "effect";

import { loadCorpusFromSources, normalizeCorpusConfig } from "./corpus.js";
import type {
  CorpusConfig,
  CorpusLoadError,
  CorpusSnapshot,
  CorpusSources,
} from "./schema.js";

export interface PrivateWikiService {
  readonly config: CorpusConfig;
  readonly snapshot: Effect.Effect<CorpusSnapshot, CorpusLoadError>;
}

export class PrivateWiki extends Context.Service<
  PrivateWiki,
  PrivateWikiService
>()("@rat-stack/private-wiki/service/PrivateWiki") {
  static readonly memory = (
    corpus: CorpusSnapshot,
    config?: Partial<CorpusConfig>
  ): Layer.Layer<PrivateWiki> =>
    Layer.succeed(
      PrivateWiki,
      PrivateWiki.of({
        config: normalizeCorpusConfig(config),
        snapshot: Effect.succeed(corpus).pipe(
          Effect.withSpan("PrivateWiki.snapshot")
        ),
      })
    );

  static readonly fromSources = (
    sources: CorpusSources,
    config?: Partial<CorpusConfig>
  ): Layer.Layer<PrivateWiki> =>
    PrivateWiki.memory(loadCorpusFromSources(sources), config);
}
