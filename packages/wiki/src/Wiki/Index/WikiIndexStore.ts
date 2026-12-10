import type { LoreGraphSnapshot } from "@rat-stack/lore";
import { Context } from "effect";
import type { Effect } from "effect";

import type { WikiRevisionPublished } from "../WikiRevisionPublished.event.ts";
import type { WikiHead } from "../WikiValues.ts";

export interface WikiIndexSnapshot {
  readonly head: typeof WikiHead.Type;
  readonly titles: ReadonlyMap<string, string>;
  readonly graph: LoreGraphSnapshot;
  readonly backlinks: ReadonlyMap<string, ReadonlyMap<string, string>>;
}

export class WikiIndexStore extends Context.Service<
  WikiIndexStore,
  {
    readonly get: (
      site: string
    ) => Effect.Effect<WikiIndexSnapshot | undefined>;
    readonly record: (
      site: string,
      event: WikiRevisionPublished
    ) => Effect.Effect<void>;
  }
>()("@rat-stack/wiki/Wiki/Index/WikiIndexStore") {}
