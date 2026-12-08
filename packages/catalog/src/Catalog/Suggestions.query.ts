import * as Domain from "@alchemy.run/domain";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";

import { Operator } from "../Operator.context.ts";
import { OperatorToken, Unauthorized } from "../Operator.middleware.ts";
import { CatalogIndex } from "./CatalogIndex.projection.ts";
import { CatalogStore } from "./CatalogStore.ts";
import { CatalogUnavailable } from "./CatalogUnavailable.rejection.ts";
import {
  queryTake,
  SuggestionEntry,
  SuggestionsInput,
} from "./CatalogValues.ts";
import { InvalidCatalogCursor } from "./InvalidCatalogCursor.rejection.ts";
import { InvalidCatalogInput } from "./InvalidCatalogInput.rejection.ts";
import { InvalidWindow } from "./InvalidWindow.rejection.ts";

export class Suggestions extends Domain.Query(
  "Suggestions",
  {
    input: SuggestionsInput.fields,
    success: SuggestionEntry,
    paged: true,
    waitsFor: [CatalogIndex],
    middleware: [OperatorToken],
    rejects: [
      Unauthorized,
      CatalogUnavailable,
      InvalidWindow,
      InvalidCatalogCursor,
      InvalidCatalogInput,
    ],
  },
  {
    description:
      "List items with outside suggestions observed within at most 30 UTC days, most recent first, with the latest suggestion's kind, reason, sources and route, the suggestion count and the current editorial decision. Decide each with Keep or Drop.",
  }
) {}

export const SuggestionsLive = Suggestions.toLayer(
  Effect.gen(function* suggestionsHandler() {
    const store = yield* CatalogStore;

    return Effect.fn("Suggestions.handle")(function* handle(input, page) {
      if (Option.isNone(yield* Effect.serviceOption(Operator))) {
        return yield* new Unauthorized();
      }

      return yield* store.suggestions(input, page);
    });
  }),
  { take: queryTake }
);
