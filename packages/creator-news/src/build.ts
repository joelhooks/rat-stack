import { Effect } from "effect";

import { readEdition } from "./edition.js";
import { renderEdition } from "./render.js";
import { buildCard } from "./share.js";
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

  const card =
    publication.card === undefined
      ? undefined
      : yield* buildCard(publication.card, publication, selected?.lead.entry);

  return renderEdition(stories, publication, selected, card);
});
