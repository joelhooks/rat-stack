import { describe, expect, it } from "@effect/vitest";
import { Effect, Ref, Schema } from "effect";
import * as Arbitrary from "effect/Arbitrary";

import { IntakeTicket, TicketSourceSchema } from "../src/intake-ticket.js";
import {
  SUGGESTION_REVIEW,
  SUGGESTION_TICKET_REFUSED,
  SUGGESTIONS_BUSY,
  SUGGESTIONS_OFFLINE,
  SuggestionGate,
  SuggestionQueue,
  SuggestionsOffline,
  sourceUnreachableMessage,
  suggestionItem,
  suggestLore,
  suggestNews,
  suggestVideo,
} from "../src/suggest.js";
import type { QueuedSuggestion } from "../src/suggest.js";
import { fenceMessage } from "./fixtures/fence-message.js";

const suggestTicket = Schema.decodeSync(TicketSourceSchema)("suggest");

const pageTicket = Schema.decodeSync(TicketSourceSchema)("page");

const harness = (options: {
  readonly allow?: "allowed" | "limited" | "unavailable";
  readonly unreachable?: ReadonlySet<string>;
}) =>
  Effect.gen(function* makeHarness() {
    const queued = yield* Ref.make<readonly QueuedSuggestion[]>([]);

    const provide = <A, E, R>(effect: Effect.Effect<A, E, R>) =>
      effect.pipe(
        Effect.provideService(SuggestionGate, {
          allow: () => Effect.succeed(options.allow ?? "allowed"),
          resolves: (source) =>
            Effect.succeed(!(options.unreachable ?? new Set()).has(source)),
        }),
        Effect.provideService(SuggestionQueue, {
          record: (suggestion) =>
            Ref.modify(queued, (all) => [
              {
                outcome: all.some((entry) => entry.item === suggestion.item)
                  ? ("merged" as const)
                  : ("new" as const),
              },
              [...all, suggestion],
            ]),
        })
      );

    return { provide, queued };
  });

const ticketLayer = IntakeTicket.testLayer;

describe("suggestion guard", () => {
  it.effect("fails closed as offline without tickets or a queue", () =>
    Effect.gen(function* offline() {
      const input = {
        reason: "worth a look",
        sources: ["https://example.com/post"],
      };

      const withoutTickets = yield* Effect.flip(
        suggestNews.handler({ ...input, ticket: "anything" })
      );

      expect(withoutTickets).toBeInstanceOf(SuggestionsOffline);
      expect(withoutTickets.message).toBe(SUGGESTIONS_OFFLINE);

      const withoutQueue = yield* Effect.gen(function* defaultQueue() {
        const tickets = yield* IntakeTicket;
        const ticket = yield* tickets.mint(suggestTicket);

        return yield* Effect.flip(
          suggestNews.handler({ ...input, ticket }).pipe(
            Effect.provideService(SuggestionGate, {
              allow: () => Effect.succeed("allowed"),
              resolves: () => Effect.succeed(true),
            })
          )
        );
      }).pipe(Effect.provide(ticketLayer));

      expect(withoutQueue).toBeInstanceOf(SuggestionsOffline);
      expect(withoutQueue.message).toBe(SUGGESTIONS_OFFLINE);
    })
  );

  it.effect("names the rate limit and refuses foreign or reused tickets", () =>
    Effect.gen(function* refusals() {
      const tickets = yield* IntakeTicket;
      const busy = yield* harness({ allow: "limited" });
      const open = yield* harness({});

      const input = {
        reason: "worth a look",
        sources: ["https://example.com/post"],
      };

      const limited = yield* Effect.flip(
        busy.provide(
          suggestNews.handler({
            ...input,
            ticket: yield* tickets.mint(suggestTicket),
          })
        )
      );

      expect(limited).toMatchObject({ message: SUGGESTIONS_BUSY });

      const foreign = yield* Effect.flip(
        open.provide(
          suggestNews.handler({
            ...input,
            ticket: yield* tickets.mint(pageTicket),
          })
        )
      );

      expect(foreign).toMatchObject({ message: SUGGESTION_TICKET_REFUSED });

      const ticket = yield* tickets.mint(suggestTicket);

      const first = yield* open.provide(
        suggestNews.handler({ ...input, ticket })
      );

      const retry = yield* open.provide(
        suggestNews.handler({ ...input, ticket })
      );

      expect(first).toEqual({
        item: "https://example.com/post",
        message: SUGGESTION_REVIEW,
        outcome: "new",
      });
      expect(retry.outcome).toBe("merged");

      const reused = yield* Effect.flip(
        open.provide(
          suggestNews.handler({
            ...input,
            sources: ["https://example.com/other"],
            ticket,
          })
        )
      );

      expect(reused).toMatchObject({ message: SUGGESTION_TICKET_REFUSED });
    }).pipe(Effect.provide(ticketLayer))
  );

  it.effect(
    "checks every source and queues nothing when one does not resolve",
    () =>
      Effect.gen(function* unreachable() {
        const tickets = yield* IntakeTicket;
        const missing = "https://example.com/missing";

        const { provide, queued } = yield* harness({
          unreachable: new Set([missing]),
        });

        const failure = yield* Effect.flip(
          provide(
            suggestVideo.handler({
              reason: "a good talk",
              sources: ["https://videos.example.com/talk", missing],
              ticket: yield* tickets.mint(suggestTicket),
            })
          )
        );

        expect(failure).toMatchObject({
          message: sourceUnreachableMessage(missing),
          source: missing,
        });
        expect(yield* Ref.get(queued)).toEqual([]);
      }).pipe(Effect.provide(ticketLayer))
  );

  it.effect(
    "keys a correction by its route and queues trimmed reasons and canonical sources",
    () =>
      Effect.gen(function* correction() {
        const tickets = yield* IntakeTicket;
        const { provide, queued } = yield* harness({});

        const receipt = yield* provide(
          suggestLore.handler({
            reason: "  the pin moved  ",
            route: "/lore/effect",
            sources: [
              "https://effect.website/docs?utm_source=x#top",
              "https://effect.website/docs",
            ],
            ticket: yield* tickets.mint(suggestTicket),
          })
        );

        expect(receipt.item).toBe("https://ratstack.sh/lore/effect");
        expect(yield* Ref.get(queued)).toMatchObject([
          {
            item: "https://ratstack.sh/lore/effect",
            kind: "lore",
            reason: "the pin moved",
            route: "/lore/effect",
            sources: ["https://effect.website/docs"],
          },
        ]);
      }).pipe(Effect.provide(ticketLayer))
  );

  it.prop(
    "canonical items ignore fragments and tracking parameters",
    {
      path: Arbitrary.schema(
        Schema.String.check(Schema.isPattern(/^[a-z0-9]{1,12}$/u))
      ),
      tag: Arbitrary.schema(
        Schema.String.check(Schema.isPattern(/^[a-z]{1,8}$/u))
      ),
    },
    ({ path, tag }) => {
      const plain = `https://example.com/${path}`;
      const decorated = `${plain}?utm_campaign=${tag}&fbclid=${tag}#${tag}`;

      expect(suggestionItem("news", { sources: [decorated] }).item).toBe(plain);
    }
  );

  it("writes every refusal in fence-message grammar", () => {
    for (const message of [
      SUGGESTIONS_OFFLINE,
      SUGGESTIONS_BUSY,
      SUGGESTION_TICKET_REFUSED,
      sourceUnreachableMessage("https://example.com/missing"),
    ]) {
      expect(fenceMessage(message), message).toBeDefined();
    }
  });
});
