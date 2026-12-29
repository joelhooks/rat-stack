import type { NewsItem, Publication } from "../src/index.js";

export const article: NewsItem = {
  creator_slug: "river",
  published_at: "2026-03-01T00:00:00.000Z",
  source: "blog",
  title: "Testing <widgets> & other tools",
  url: "https://journal.example/notes/tools",
};

export const video: NewsItem = {
  creator_slug: "lark",
  published_at: "2026-02-28T23:59:59.999Z",
  source: "youtube",
  title: "Building an editor",
  url: "https://video.example/watch?v=editor&lang=en",
};

export const tag: NewsItem = {
  creator_slug: "river",
  published_at: "2025-07-30T12:00:00.000Z",
  source: "github",
  title: "v1.2.3",
  url: "https://code.example/open/loom/releases/tag/v1.2.3",
};

export const version: NewsItem = {
  creator_slug: "river",
  published_at: "2025-07-30T07:00:00.000Z",
  source: "npm",
  title: "loom@1.2.3",
  url: "https://registry.example/package/loom/v/1.2.3",
};

export const publication: Publication = {
  name: "Field",
  feedId: "https://journal.example/news",
  updated: "2026-03-01T18:00:00.000Z",
  sources: [
    {
      creator: "river",
      author: "River",
      source: "blog",
      host: "journal.example",
      accepts: (path) => path === "/notes/tools",
    },
    {
      creator: "lark",
      author: "Lark",
      source: "youtube",
      host: "video.example",
      accepts: (path) => path === "/watch?v=editor&lang=en",
    },
    {
      creator: "river",
      author: "River",
      source: "github",
      host: "code.example",
      accepts: (path) => /^\/open\/loom\/releases\/tag\/v[\d.]+$/u.test(path),
      project: "Loom",
      sample: "release",
    },
    {
      creator: "river",
      author: "River",
      source: "npm",
      host: "registry.example",
      accepts: (path) => /^\/package\/loom\/v\/[\d.]+$/u.test(path),
      project: "Loom",
      sample: "release",
    },
  ],
};

export const snapshot = JSON.stringify([video, version, article, tag]);
