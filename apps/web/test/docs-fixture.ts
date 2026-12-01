import type { ReadOutput, SearchOutput } from "@rat-stack/core/contracts";

import { Message } from "../src/client/docs/message.js";

export const changedUrl = (path: string) =>
  Message.ChangedUrl({ href: `https://ratstack.sh${path}` });

export const docsResult = (title: string) =>
  ({
    matches: [
      {
        description: "A shared contract.",
        digest: "fixture",
        excerpt: "Define one contract.",
        id: `lore:${title}`,
        kind: "lore",
        routePath: `/lore/${title}`,
        score: 1,
        title,
      },
    ],
    total: 1,
  }) satisfies typeof SearchOutput.Type;

export const docsDocument = {
  description: "A shared contract exposes the same behavior on every surface.",
  digest: "fixture",
  id: "lore:one-capability-every-surface",
  kind: "lore",
  routePath: "/lore/one-capability-every-surface",
  sourcePath: ".brain/resources/lore/one-capability-every-surface.mdfx",
  text: "Define one contract. Project every surface.",
  title: "One capability, every surface",
} satisfies typeof ReadOutput.Type;

export const readPath = `/search?id=${encodeURIComponent(docsDocument.id)}`;
