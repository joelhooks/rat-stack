import { describe, expect, it } from "@effect/vitest";
import { guideEntry } from "@rat-stack/capability/guide";
import { Effect, Logger, Option, Ref, Schema } from "effect";
import * as Arbitrary from "effect/Arbitrary";
import { TestClock } from "effect/testing";

import { IntakeTicket, TicketSourceSchema } from "../src/intake-ticket.js";
import {
  SUGGESTION_SOURCE_MAX_LENGTH,
  SuggestionReason,
  SuggestionRoute,
  suggestionContracts,
} from "../src/suggest-contracts.js";
import {
  SUGGESTION_REVIEW,
  SUGGESTION_TICKET_REFUSED,
  SUGGESTIONS_BUSY,
  SUGGESTIONS_OFFLINE,
  SuggestionGate,
  SuggestionQueue,
  SuggestionSourceUnreachable,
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
  readonly available?: boolean;
  readonly unreachable?: ReadonlySet<string>;
  readonly landing?: ReadonlyMap<string, string>;
}) =>
  Effect.gen(function* makeHarness() {
    const queued = yield* Ref.make<readonly QueuedSuggestion[]>([]);
    const probed = yield* Ref.make<readonly string[]>([]);
    const gated = yield* Ref.make(0);

    const provide = <A, E, R>(effect: Effect.Effect<A, E, R>) =>
      effect.pipe(
        Effect.provideService(SuggestionGate, {
          allow: () =>
            Ref.update(gated, (count) => count + 1).pipe(
              Effect.as(options.allow ?? "allowed")
            ),
          resolve: (source) =>
            Ref.update(probed, (all) => [...all, source]).pipe(
              Effect.as(
                (options.unreachable ?? new Set()).has(source)
                  ? Option.none()
                  : Option.some(options.landing?.get(source) ?? source)
              )
            ),
        }),
        Effect.provideService(SuggestionQueue, {
          available: options.available ?? true,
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

    return { gated, probed, provide, queued };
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
              resolve: (source) => Effect.succeed(Option.some(source)),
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

      const logs: unknown[] = [];

      const limited = yield* Effect.flip(
        busy.provide(
          suggestNews.handler({
            ...input,
            ticket: yield* tickets.mint(suggestTicket),
          })
        )
      ).pipe(
        Effect.provide(
          Logger.layer([Logger.make(({ message }) => logs.push(message))])
        )
      );

      expect(limited).toMatchObject({ message: SUGGESTIONS_BUSY });
      expect(logs).toEqual([["suggestion rate gate refused"]]);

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

      const rewritten = yield* Effect.flip(
        open.provide(
          suggestNews.handler({ ...input, reason: "another reason", ticket })
        )
      );

      expect(rewritten).toMatchObject({ message: SUGGESTION_TICKET_REFUSED });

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
    "refuses offline before it rates, spends a ticket or probes a source",
    () =>
      Effect.gen(function* offlineFirst() {
        const tickets = yield* IntakeTicket;
        const offlineHarness = yield* harness({ available: false });
        const online = yield* harness({});
        const ticket = yield* tickets.mint(suggestTicket);

        const input = {
          reason: "worth a look",
          sources: ["https://example.com/post"],
          ticket,
        };

        const refused = yield* Effect.flip(
          offlineHarness.provide(suggestNews.handler(input))
        );

        expect(refused).toBeInstanceOf(SuggestionsOffline);
        expect(yield* Ref.get(offlineHarness.gated)).toBe(0);
        expect(yield* Ref.get(offlineHarness.probed)).toEqual([]);

        const later = yield* online.provide(
          suggestNews.handler({
            ...input,
            sources: ["https://example.com/other"],
          })
        );

        expect(later.outcome).toBe("new");
      }).pipe(Effect.provide(ticketLayer))
  );

  it.effect(
    "leaves a foreign ticket unspent and refuses a suggestion ticket after 30 minutes",
    () =>
      Effect.gen(function* foreignAndStale() {
        const tickets = yield* IntakeTicket;
        const open = yield* harness({});
        const page = yield* tickets.mint(pageTicket);
        const stale = yield* tickets.mint(suggestTicket);

        const input = {
          reason: "worth a look",
          sources: ["https://example.com/post"],
        };

        yield* Effect.flip(
          open.provide(suggestNews.handler({ ...input, ticket: page }))
        );

        expect(yield* tickets.verify(page, "page-submission")).toMatchObject({
          source: pageTicket,
        });

        yield* TestClock.adjust("30 minutes");

        const expired = yield* Effect.flip(
          open.provide(suggestNews.handler({ ...input, ticket: stale }))
        );

        expect(expired).toMatchObject({ message: SUGGESTION_TICKET_REFUSED });
        expect(yield* Ref.get(open.probed)).toEqual([]);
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
    "refuses a source that lands on a refused host or past the length limit, and queues nothing",
    () =>
      Effect.gen(function* landsBadly() {
        const tickets = yield* IntakeTicket;
        const base = "https://example.com/";

        for (const [source, target] of [
          [
            "https://example.com/short",
            `${base}${"a".repeat(SUGGESTION_SOURCE_MAX_LENGTH + 1 - base.length)}`,
          ],
          ["https://example.com/inside", "https://box.example-tailnet.ts.net/"],
        ] as const) {
          const { provide, queued } = yield* harness({
            landing: new Map([[source, target]]),
          });

          const failure = yield* Effect.flip(
            provide(
              suggestNews.handler({
                reason: "worth a look",
                sources: [source],
                ticket: yield* tickets.mint(suggestTicket),
              })
            )
          );

          expect(failure).toBeInstanceOf(SuggestionSourceUnreachable);
          expect(failure).toMatchObject({
            message: sourceUnreachableMessage(source),
            source,
          });
          expect(yield* Ref.get(queued)).toEqual([]);
        }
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

  it.effect.prop(
    "variants that redirect to one URL queue as one item; variants that each resolve stay apart",
    {
      path: Arbitrary.schema(
        Schema.String.check(Schema.isPattern(/^[a-z0-9]{1,12}$/u))
      ),
      redirects: Arbitrary.schema(Schema.Boolean),
    },
    ({ path, redirects }) =>
      Effect.gen(function* variants() {
        const tickets = yield* IntakeTicket;
        const bare = `https://Example.com/blog/${path}`;
        const probedBare = `https://example.com/blog/${path}`;
        const slashed = `${probedBare}/`;

        const { provide, queued } = yield* harness({
          landing: redirects
            ? new Map([[probedBare, `${slashed}?utm_source=feed`]])
            : new Map(),
        });

        const suggest = (source: string) =>
          Effect.gen(function* oneSuggestion() {
            return yield* provide(
              suggestNews.handler({
                reason: "worth a look",
                sources: [source],
                ticket: yield* tickets.mint(suggestTicket),
              })
            );
          });

        const first = yield* suggest(slashed);
        const second = yield* suggest(bare);
        const items = (yield* Ref.get(queued)).map(({ item }) => item);

        expect(first).toMatchObject({ item: slashed, outcome: "new" });
        expect(second).toMatchObject(
          redirects
            ? { item: slashed, outcome: "merged" }
            : { item: probedBare, outcome: "new" }
        );
        expect(new Set(items).size).toBe(redirects ? 1 : 2);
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
      const decorated = `${plain}?utm_campaign=${tag}&UTM_Source=${tag}&fbclid=${tag}#${tag}`;

      expect(suggestionItem("news", { sources: [decorated] }).item).toBe(plain);
    }
  );

  it.prop(
    "a reason is plain text: no control or text-direction characters, newlines and tabs allowed",
    {
      characters: Arbitrary.array(
        Arbitrary.schema(
          Schema.Literals([
            "a",
            " ",
            "é",
            "\n",
            "\t",
            "\r",
            "\u0000",
            "\u001B",
            "\u007F",
            "\u0085",
            "\u061C",
            "\u200E",
            "\u200F",
            "\u202A",
            "\u202E",
            "\u2066",
            "\u2069",
            "😀",
          ])
        ),
        { maxLength: 30 }
      ),
    },
    ({ characters }) => {
      const reason = characters.join("");

      const forbidden = new Set([
        "\r",
        "\u0000",
        "\u001B",
        "\u007F",
        "\u0085",
        "\u061C",
        "\u200E",
        "\u200F",
        "\u202A",
        "\u202E",
        "\u2066",
        "\u2069",
      ]);

      expect(Schema.is(SuggestionReason)(reason)).toBe(
        reason.trim().length > 0 &&
          !characters.some((character) => forbidden.has(character))
      );
    }
  );

  it("routes have no empty, trailing or doubled segments", () => {
    for (const [route, accepted] of [
      ["/lore/effect", true],
      ["/lore/effect-4", true],
      ["/lore/effect/", false],
      ["/lore//effect", false],
      ["//lore", false],
      ["/", false],
    ] as const) {
      expect(Schema.is(SuggestionRoute)(route), route).toBe(accepted);
    }
  });

  it("each tool names a review job and an example the guide can show", () => {
    for (const contract of suggestionContracts) {
      const entry = guideEntry(contract, { prefix: "/api" });

      expect(entry.job, contract.name).toMatch(/^Suggest .+ for review$/u);
      expect(entry.example, contract.name).toEqual(contract.guide.example);
      expect(entry.measurable, contract.name).toBe(false);
    }
  });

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
