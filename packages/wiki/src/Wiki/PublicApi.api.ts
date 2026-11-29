import * as Domain from "@alchemy.run/domain";

import { WikiModel } from "./Wiki.model.ts";

export class WikiPublicApi extends Domain.Api(
  "WikiPublicApi",
  {
    model: WikiModel,
    commands: [],
    views: [],
    streams: [],
    queries: ["WikiPage", "WikiBacklinks", "WikiGraph"],
  },
  { description: "The read-only public wiki contract." }
) {}
