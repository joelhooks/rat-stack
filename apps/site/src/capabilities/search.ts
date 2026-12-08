import { implement } from "@rat-stack/capability/implement";
import { searchContract } from "@rat-stack/core/contracts";

import { ContentStore } from "../content-store.js";

export const search = implement(searchContract, ({ kind, limit, query }) =>
  ContentStore.use((store) => store.search(query, limit, kind))
);
