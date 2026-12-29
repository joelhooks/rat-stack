import { Context, Effect, Layer } from "effect";

import { renderEdition } from "./render.js";
import type { NewsFiles } from "./render.js";
import { readStories } from "./snapshot.js";
import type { Publication } from "./snapshot.js";

export const buildNews = Effect.fn("CreatorNews.build")(function* buildNews(
  input: string,
  publication: Publication
) {
  const stories = yield* readStories(input, publication);

  return renderEdition(stories, publication);
});

export class CreatorNews extends Context.Service<CreatorNews, NewsFiles>()(
  "@rat-stack/creator-news/service/CreatorNews"
) {
  static readonly layer = (input: string, publication: Publication) =>
    Layer.effect(CreatorNews, buildNews(input, publication));
}
