import { implement } from "@rat-stack/capability/implement";
import { Context, DateTime, Effect, Match, Option, Schema } from "effect";
import * as Digest from "effect/crypto/Digest";

import { IntakeTicket, TicketSourceSchema } from "./intake-ticket.js";
import { isPublicHttpsUrl, normalizeHost } from "./public-host.js";
import { SOURCE_PROBE_CONCURRENCY } from "./source-probe.js";
import {
  SUGGESTION_REVIEW,
  SUGGESTION_TICKET_SOURCE,
  SUGGESTION_SOURCE_MAX_LENGTH,
  SuggestionSourceUnreachable,
  SuggestionTicketRefused,
  SuggestionsBusy,
  SuggestionsOffline,
  SUGGESTION_TICKET_REFUSED,
  SUGGESTION_TICKET_TTL_MINUTES,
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
  SUGGESTION_TICKET_TTL_MINUTES,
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

export { hostClass, isPublicHttpsUrl, normalizeHost } from "./public-host.js";

export type { HostClass } from "./public-host.js";

export {
  judgeHop,
  SOURCE_PROBE_CONCURRENCY,
  SOURCE_PROBE_MAX_REDIRECTS,
  walkRedirects,
} from "./source-probe.js";

export type { HopResponse, HopVerdict } from "./source-probe.js";

export const SUGGESTION_TICKET_TTL_MILLIS =
  SUGGESTION_TICKET_TTL_MINUTES * 60 * 1000;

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
  readonly available: boolean;
  readonly record: (
    suggestion: QueuedSuggestion
  ) => Effect.Effect<
    { readonly outcome: SuggestionOutput["outcome"] },
    SuggestionsOffline
  >;
}>("@rat-stack/core/SuggestionQueue", {
  defaultValue: () => ({
    available: false,
    record: () =>
      Effect.fail(new SuggestionsOffline({ message: SUGGESTIONS_OFFLINE })),
  }),
});

export const SuggestionGate = Context.Reference<{
  readonly allow: () => Effect.Effect<"allowed" | "limited" | "unavailable">;
  readonly resolve: (source: string) => Effect.Effect<Option.Option<string>>;
}>("@rat-stack/core/SuggestionGate", {
  defaultValue: () => ({
    allow: () => Effect.succeed("unavailable"),
    resolve: () => Effect.succeed(Option.none()),
  }),
});

const trackingParameter = /^(?:utm_.+|fbclid|gclid|mc_cid|mc_eid|ref_src)$/iu;

export const canonicalSource = (value: string) => {
  const url = new URL(value);
  url.hash = "";
  url.hostname = normalizeHost(url.hostname);

  url.search = new URLSearchParams(
    [...url.searchParams].filter(([name]) => !trackingParameter.test(name))
  ).toString();

  return url.href;
};

const isStorableLanding = (landed: string) =>
  isPublicHttpsUrl(landed) &&
  canonicalSource(landed).length <= SUGGESTION_SOURCE_MAX_LENGTH;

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

const encoder = new TextEncoder();

export const suggestionSubmissionId = Effect.fn("suggestionSubmissionId")(
  function* suggestionSubmissionId(
    suggestion: Pick<
      QueuedSuggestion,
      "item" | "kind" | "reason" | "route" | "sources"
    >
  ) {
    const digest = yield* Digest.Digest;

    const hex = yield* digest.digestHex(
      Digest.sha256,
      encoder.encode(
        JSON.stringify([
          suggestion.kind,
          suggestion.item,
          suggestion.sources,
          suggestion.reason,
          suggestion.route ?? null,
        ])
      )
    );

    return `suggest:${hex}`;
  },
  Effect.provide(Digest.layerWebCrypto)
);

const suggestionHandler = (kind: typeof SuggestionKindSchema.Type) =>
  Effect.fn(`suggest.${kind}`)(function* suggest(input: SuggestionInput) {
    const tickets = yield* Effect.serviceOption(IntakeTicket);
    const gate = yield* SuggestionGate;
    const queue = yield* SuggestionQueue;

    if (Option.isNone(tickets) || !queue.available) {
      return yield* offline();
    }

    const allowed = yield* gate.allow();

    yield* Match.value(allowed).pipe(
      Match.when("allowed", () => Effect.void),
      Match.when("limited", () =>
        Effect.logWarning("suggestion rate gate refused").pipe(
          Effect.andThen(
            Effect.fail(new SuggestionsBusy({ message: SUGGESTIONS_BUSY }))
          )
        )
      ),
      Match.when("unavailable", () => Effect.fail(offline())),
      Match.exhaustive
    );

    const { item, sources } = suggestionItem(kind, input);
    const reason = input.reason.trim();
    const route = kind === "lore" ? input.route : undefined;

    yield* tickets.value
      .verify(
        input.ticket,
        yield* suggestionSubmissionId({ item, kind, reason, route, sources }),
        {
          maxAgeMillis: SUGGESTION_TICKET_TTL_MILLIS,
          source: suggestionTicketSource,
        }
      )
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

    const landed = yield* Effect.forEach(
      sources,
      (source) =>
        gate.resolve(source).pipe(
          Effect.map(Option.filter(isStorableLanding)),
          Effect.flatMap(
            Option.match({
              onNone: () =>
                Effect.fail(
                  new SuggestionSourceUnreachable({
                    message: sourceUnreachableMessage(source),
                    source,
                  })
                ),
              onSome: Effect.succeed,
            })
          )
        ),
      { concurrency: SOURCE_PROBE_CONCURRENCY }
    );

    const resolved = suggestionItem(kind, { ...input, sources: landed });

    const { outcome } = yield* queue.record({
      item: resolved.item,
      kind,
      observedAt: yield* DateTime.now,
      reason,
      route,
      sources: resolved.sources,
    });

    return {
      item: resolved.item,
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
