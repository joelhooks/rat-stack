import * as Domain from "@alchemy.run/domain";
import * as Layer from "effect/Layer";

import {
  CatalogIndex,
  CatalogIndexLive,
} from "./Catalog/CatalogIndex.projection.ts";
import {
  RepeatAuthors,
  RepeatAuthorsLive,
} from "./Catalog/RepeatAuthors.query.ts";
import { Rising, RisingLive } from "./Catalog/Rising.query.ts";
import { Suggestions, SuggestionsLive } from "./Catalog/Suggestions.query.ts";
import { Feedback } from "./Feedback/Feedback.aggregate.ts";
import {
  FeedbackInbox,
  FeedbackInboxLive,
} from "./Feedback/FeedbackInbox.query.ts";
import {
  FeedbackIndex,
  FeedbackIndexLive,
} from "./Feedback/FeedbackIndex.projection.ts";
import { Item } from "./Item/Item.aggregate.ts";
import { ItemHistory, ItemHistoryLive } from "./Item/ItemHistory.view.ts";

export class Catalog extends Domain.Model(
  "Catalog",
  {
    aggregates: [Item, Feedback],
    views: [ItemHistory],
    projections: [CatalogIndex, FeedbackIndex],
    queries: [Rising, RepeatAuthors, Suggestions, FeedbackInbox],
  },
  {
    description:
      "Private monitoring history and agent feedback; recording a decision never publishes content.",
  }
) {}

export const CatalogHandlers = Layer.mergeAll(
  ItemHistoryLive,
  CatalogIndexLive,
  RisingLive,
  RepeatAuthorsLive,
  SuggestionsLive,
  FeedbackIndexLive,
  FeedbackInboxLive
);
