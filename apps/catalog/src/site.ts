import type * as Cloudflare from "@alchemy.run/cloudflare";
import { FeedbackInbox } from "@rat-stack/core/feedback";
import { SuggestionQueue } from "@rat-stack/core/suggest";
import { Option, Predicate, Redacted, Schema } from "effect";

import { catalogFeedbackInbox } from "./catalog-inbox.ts";
import { catalogSuggestionQueue } from "./catalog-queue.ts";
import type { ServiceFetcher } from "./catalog-queue.ts";

const decodeBindings = Schema.decodeUnknownOption(
  Schema.Struct({
    CATALOG: Schema.declare<ServiceFetcher>(
      (value): value is ServiceFetcher =>
        Predicate.isObject(value) &&
        "fetch" in value &&
        Predicate.isFunction(value.fetch)
    ),
    CATALOG_OPERATOR_TOKEN: Schema.NonEmptyString,
  })
);

export const catalogOptions = (
  environment: Cloudflare.WorkerEnvironment["Service"]
) =>
  Option.match(decodeBindings(environment), {
    onNone: () => ({
      suggestions: { queue: SuggestionQueue.defaultValue() },
      agentFeedback: { inbox: FeedbackInbox.defaultValue() },
    }),
    onSome: ({ CATALOG, CATALOG_OPERATOR_TOKEN }) => {
      const token = Redacted.make(CATALOG_OPERATOR_TOKEN);

      return {
        suggestions: { queue: catalogSuggestionQueue(CATALOG, token) },
        agentFeedback: { inbox: catalogFeedbackInbox(CATALOG, token) },
      };
    },
  });
