import { Context, Layer } from "effect";

import type { NewsFiles } from "./render.js";

export class CreatorNews extends Context.Service<CreatorNews, NewsFiles>()(
  "@rat-stack/creator-news/service/CreatorNews"
) {
  static readonly memory = (files: NewsFiles) =>
    Layer.succeed(CreatorNews, files);
}
