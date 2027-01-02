import type { EditionEntry, NewsItem, Publication } from "../src/index.js";
import { article, publication, tag, version, video } from "./fixture.js";

export const guide = {
  ...article,
  title: "A smaller migration",
  url: "https://journal.example/notes/migration",
};

export const essay = {
  ...article,
  title: "Trimming the queue",
  url: "https://journal.example/notes/queue",
};

export const review = {
  ...article,
  title: "Keyboard focus after navigation",
  url: "https://journal.example/notes/focus",
};

export const previous: NewsItem = {
  ...tag,
  title: "v1.2.2",
  url: "https://code.example/open/loom/releases/tag/v1.2.2",
  published_at: "2025-07-01T12:00:00.000Z",
};

export const fullPublication: Publication = {
  ...publication,
  editor: "Field Desk",
  sources: [
    ...publication.sources,
    {
      author: "River",
      creator: "river",
      host: "journal.example",
      source: "blog",
      accepts: (path) =>
        ["/notes/migration", "/notes/queue", "/notes/focus"].includes(path),
    },
  ],
};

export const fullSnapshot = JSON.stringify([
  version,
  previous,
  video,
  article,
  guide,
  review,
  tag,
  essay,
]);

export const selections: readonly EditionEntry[] = [
  {
    url: guide.url,
    section: "lead",
    headline: "Start with the smallest table",
    take: "The first migration found a date column full of names. I’d rather learn that on twelve rows than twelve million.",
  },
  {
    url: article.url,
    section: "pick",
    headline: "Test the widgets people actually use",
    take: "A mouse-only test will happily sign off on a broken keyboard shortcut.",
  },
  {
    url: video.url,
    section: "pick",
    headline: "An editor in a single file",
    take: "I’m here for the undo stack.",
  },
  {
    url: essay.url,
    section: "pick",
    headline: "The queue was full of retries",
    take: "Giving up after five attempts made room for new work.",
  },
  {
    url: review.url,
    section: "pick",
    headline: "Where did focus go?",
    take: "Try getting to the second page without touching the mouse.",
  },
  {
    url: tag.url,
    section: "shipping",
    headline: "Loom 1.2.3",
    take: "The editor now runs `saveDraft` before closing.",
  },
];

export const sampleEdition = JSON.stringify(selections);
