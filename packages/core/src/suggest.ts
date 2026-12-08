import { implement } from "@rat-stack/capability/implement";
import { Context, DateTime, Effect, Option, Schema } from "effect";

import { IntakeTicket, TicketSourceSchema } from "./intake-ticket.js";
import {
  SUGGESTION_REVIEW,
  SUGGESTION_TICKET_SOURCE,
  SuggestionSourceUnreachable,
  SuggestionTicketRefused,
  SuggestionsBusy,
  SuggestionsOffline,
  SUGGESTION_TICKET_REFUSED,
  SUGGESTIONS_BUSY,
  SUGGESTIONS_OFFLINE,
  sourceUnreachableMessage,
  suggestLoreContract,
  suggestNewsContract,
  suggestPersonContract,
  suggestProjectContract,
  suggestVideoContract,
} from "./suggest-contracts.js";
import type {
  SuggestionInput,
  SuggestionKind as SuggestionKindSchema,
  SuggestionOutput,
} from "./suggest-contracts.js";

export {
  SUGGESTION_REASON_MAX,
  SUGGESTION_REVIEW,
  SUGGESTION_SOURCES_MAX,
  SUGGESTION_TICKET_REFUSED,
  SUGGESTION_TICKET_SOURCE,
  SUGGESTIONS_BUSY,
  SUGGESTIONS_OFFLINE,
  SuggestionFailure,
  SuggestionKind,
  SuggestionReceipt,
  SuggestionSourceUnreachable,
  SuggestionTicketRefused,
  SuggestionsBusy,
  SuggestionsOffline,
  sourceUnreachableMessage,
  suggestionContracts,
  suggestLoreContract,
  suggestNewsContract,
  suggestPersonContract,
  suggestProjectContract,
  suggestVideoContract,
} from "./suggest-contracts.js";

export type { SuggestionInput, SuggestionOutput } from "./suggest-contracts.js";

export const suggestionTicketSource = Schema.decodeSync(TicketSourceSchema)(
  SUGGESTION_TICKET_SOURCE
);

export interface QueuedSuggestion {
  readonly item: string;
  readonly kind: typeof SuggestionKindSchema.Type;
  readonly reason: string;
  readonly sources: readonly string[];
  readonly route: string | undefined;
  readonly observedAt: DateTime.Utc;
}

export const SuggestionQueue = Context.Reference<{
  readonly record: (
    suggestion: QueuedSuggestion
  ) => Effect.Effect<
    { readonly outcome: SuggestionOutput["outcome"] },
    SuggestionsOffline
  >;
}>("@rat-stack/core/SuggestionQueue", {
  defaultValue: () => ({
    record: () =>
      Effect.fail(new SuggestionsOffline({ message: SUGGESTIONS_OFFLINE })),
  }),
});

export const SuggestionGate = Context.Reference<{
  readonly allow: () => Effect.Effect<"allowed" | "limited" | "unavailable">;
  readonly resolves: (source: string) => Effect.Effect<boolean>;
}>("@rat-stack/core/SuggestionGate", {
  defaultValue: () => ({
    allow: () => Effect.succeed("unavailable"),
    resolves: () => Effect.succeed(false),
  }),
});

const trackingParameter = /^(?:utm_.+|fbclid|gclid|mc_cid|mc_eid|ref_src)$/u;

export const canonicalSource = (value: string) => {
  const url = new URL(value);
  url.hash = "";

  url.search = new URLSearchParams(
    [...url.searchParams].filter(([name]) => !trackingParameter.test(name))
  ).toString();

  return url.href;
};

export const suggestionItem = (
  kind: typeof SuggestionKindSchema.Type,
  input: Pick<SuggestionInput, "route" | "sources">
) => {
  const sources = [...new Set(input.sources.map(canonicalSource))];

  return {
    item:
      kind === "lore" && input.route !== undefined
        ? `https://ratstack.sh${input.route}`
        : (sources[0] ?? ""),
    sources,
  };
};

const offline = () => new SuggestionsOffline({ message: SUGGESTIONS_OFFLINE });

const suggestionHandler = (kind: typeof SuggestionKindSchema.Type) =>
  Effect.fn(`suggest.${kind}`)(function* suggest(input: SuggestionInput) {
    const tickets = yield* Effect.serviceOption(IntakeTicket);
    const gate = yield* SuggestionGate;
    const queue = yield* SuggestionQueue;

    if (Option.isNone(tickets)) {
      return yield* offline();
    }

    const allowed = yield* gate.allow();

    if (allowed === "limited") {
      return yield* new SuggestionsBusy({ message: SUGGESTIONS_BUSY });
    }

    if (allowed !== "allowed") {
      return yield* offline();
    }

    const { item, sources } = suggestionItem(kind, input);

    const claims = yield* tickets.value
      .verify(input.ticket, `suggest:${kind}:${item}`)
      .pipe(
        Effect.tapError((refusal) =>
          Effect.logWarning("suggestion ticket refused", {
            reason: refusal.reason,
          })
        ),
        Effect.mapError(
          () =>
            new SuggestionTicketRefused({ message: SUGGESTION_TICKET_REFUSED })
        )
      );

    if (claims.source !== SUGGESTION_TICKET_SOURCE) {
      return yield* new SuggestionTicketRefused({
        message: SUGGESTION_TICKET_REFUSED,
      });
    }

    yield* Effect.forEach(
      sources,
      (source) =>
        gate.resolves(source).pipe(
          Effect.flatMap((resolves) =>
            resolves
              ? Effect.void
              : Effect.fail(
                  new SuggestionSourceUnreachable({
                    message: sourceUnreachableMessage(source),
                    source,
                  })
                )
          )
        ),
      { concurrency: sources.length, discard: true }
    );

    const { outcome } = yield* queue.record({
      item,
      kind,
      observedAt: yield* DateTime.now,
      reason: input.reason.trim(),
      route: kind === "lore" ? input.route : undefined,
      sources,
    });

    return {
      item,
      message: SUGGESTION_REVIEW,
      outcome,
    } satisfies SuggestionOutput;
  });

export const suggestNews = implement(
  suggestNewsContract,
  suggestionHandler("news")
);

export const suggestProject = implement(
  suggestProjectContract,
  suggestionHandler("project")
);

export const suggestPerson = implement(
  suggestPersonContract,
  suggestionHandler("person")
);

export const suggestLore = implement(
  suggestLoreContract,
  suggestionHandler("lore")
);

export const suggestVideo = implement(
  suggestVideoContract,
  suggestionHandler("video")
);

export const suggestionCapabilities = [
  suggestNews,
  suggestProject,
  suggestPerson,
  suggestLore,
  suggestVideo,
] as const;
