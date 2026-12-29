import { Context, Effect, Layer } from "effect";

import { readEdition } from "./edition.js";
import { renderEdition } from "./render.js";
import type { NewsFiles } from "./render.js";
import { readStories } from "./snapshot.js";
import type { Publication } from "./snapshot.js";

export const buildNews = Effect.fn("CreatorNews.build")(function* buildNews(
  input: string,
  publication: Publication,
  edition?: string
) {
  const stories = yield* readStories(input, publication);

  const selected =
    edition === undefined ? undefined : yield* readEdition(edition, stories);

  return renderEdition(stories, publication, selected);
});

export class CreatorNews extends Context.Service<CreatorNews, NewsFiles>()(
  "@rat-stack/creator-news/service/CreatorNews"
) {
  static readonly layer = (
    input: string,
    publication: Publication,
    edition?: string
  ) => Layer.effect(CreatorNews, buildNews(input, publication, edition));
}
