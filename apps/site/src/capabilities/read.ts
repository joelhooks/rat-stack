import { implement } from "@rat-stack/capability/implement";
import { readContract } from "@rat-stack/core/contracts";
import { Effect } from "effect";

import type { ReadableResource } from "../content-data.js";
import { ContentStore } from "../content-store.js";
import { readText } from "../page-chrome.js";

const agentText = (resource: ReadableResource) => {
  if (!("bodyMarkdown" in resource)) {
    return resource.text;
  }

  return resource.agentText ?? readText(resource);
};

export const read = implement(readContract, ({ id }) =>
  ContentStore.use((store) => store.readIndexed(id)).pipe(
    Effect.map((resource) => ({
      description: resource.description,
      digest: resource.digest,
      id: resource.id,
      kind: resource.kind,
      routePath: resource.routePath,
      sourcePath: resource.sourcePath,
      text: agentText(resource),
      title: resource.title,
    }))
  )
);
