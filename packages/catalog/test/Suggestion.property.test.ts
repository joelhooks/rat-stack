import { make } from "@alchemy.run/domain/InMemory";
import { expect, it } from "@effect/vitest";
import * as Arbitrary from "effect/Arbitrary";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import * as TestClock from "effect/testing/TestClock";

import { Catalog, CatalogHandlers } from "../src/Catalog.model.ts";
import { CatalogMemory } from "../src/Catalog/CatalogMemory.ts";
import { CatalogStore } from "../src/Catalog/CatalogStore.ts";
import { Drop } from "../src/Item/Drop.command.ts";
import { Item } from "../src/Item/Item.aggregate.ts";
import { ItemId } from "../src/Item/Item.id.ts";
import { Keep } from "../src/Item/Keep.command.ts";
import { RecordSighting } from "../src/Item/RecordSighting.command.ts";
import { RecordSuggestion } from "../src/Item/RecordSuggestion.command.ts";
import { SuggestionKind } from "../src/Item/Sighting.ts";
import type { ItemKind, SuggestionDetail } from "../src/Item/Sighting.ts";
import { Operator } from "../src/Operator.context.ts";

const epoch = 1_767_225_600_000;

const hour = 3_600_000;

const itemIndex = Schema.Int.check(
  Schema.isBetween({ minimum: 0, maximum: 2 })
);

const at = Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 71 }));

const Step = Schema.Union([
  Schema.Struct({
    op: Schema.Literal("suggest"),
    item: itemIndex,
    kind: SuggestionKind,
    hour: at,
    reason: Schema.Literals(["first reason", "second reason"]),
  }),
  Schema.Struct({
    op: Schema.Literal("sight"),
    item: itemIndex,
    kind: Schema.Literals(["repo", "post"]),
    hour: at,
  }),
  Schema.Struct({ op: Schema.Literal("keep"), item: itemIndex }),
  Schema.Struct({ op: Schema.Literal("drop"), item: itemIndex }),
]);

const History = Schema.Array(Step).check(
  Schema.isMinLength(1),
  Schema.isMaxLength(24)
);

const itemKindOf = {
  news: "news",
  project: "project",
  person: "person",
  lore: "page",
  video: "video",
} as const;

interface ModelSuggestion {
  readonly at: number;
  readonly order: number;
  readonly kind: typeof ItemKind.Type;
  readonly detail: typeof SuggestionDetail.Type;
}

interface ModelItem {
  kind: typeof ItemKind.Type | null;
  sighted: boolean;
  readonly keys: Set<string>;
  decision: "none" | "kept" | "dropped";
  readonly suggestions: ModelSuggestion[];
}

const urlOf = (index: number) =>
  ItemId.make(`https://example.test/suggested/${index}`);

const world = () => {
  const { control, layer } = make({ manual: true });

  return {
    drain: control.drain,
    layer: Catalog.layer(CatalogHandlers).pipe(
      Layer.provideMerge(Layer.mergeAll(layer, CatalogMemory))
    ),
  };
};

it.effect.prop(
  "suggestion histories collapse per canonical URL and day, never block a later sighting's kind, and list with the operator's decision",
  { history: Arbitrary.schema(History) },
  ({ history }) => {
    const { drain, layer } = world();

    return Effect.gen(function* replaySuggestionHistory() {
      const items = yield* Item;
      const store = yield* CatalogStore;
      const model = new Map<number, ModelItem>();
      let order = 0;

      for (const step of history) {
        const current = model.get(step.item) ?? {
          kind: null,
          sighted: false,
          keys: new Set<string>(),
          decision: "none",
          suggestions: [],
        };

        model.set(step.item, current);
        const id = urlOf(step.item);

        if (step.op === "suggest") {
          const detail = {
            kind: step.kind,
            reason: step.reason,
            sources: [`https://source.example/${step.kind}`],
          };

          const day = Math.floor(step.hour / 24);
          const key = `suggestion:${step.kind}/${day}`;
          const expected = current.keys.size === 0 ? "new" : "merged";

          const receipt = yield* items.send(
            id,
            new RecordSuggestion({
              suggestion: detail,
              observedAt: DateTime.makeUnsafe(epoch + step.hour * hour),
            })
          );

          expect(receipt.reply.outcome).toBe(
            current.keys.has(key) ? "merged" : expected
          );

          if (!current.keys.has(key)) {
            current.keys.add(key);
            const kind = current.kind ?? itemKindOf[step.kind];
            current.kind = kind;
            order += 1;
            current.suggestions.push({ at: step.hour, order, kind, detail });
          }
        }

        if (step.op === "sight") {
          const day = Math.floor(step.hour / 24);
          const key = `synthetic/${day}`;

          const exit = yield* Effect.exit(
            items.send(
              id,
              new RecordSighting({
                kind: step.kind,
                source: "synthetic",
                observedAt: DateTime.makeUnsafe(epoch + step.hour * hour),
                metrics: {},
              })
            )
          );

          if (current.sighted && current.kind !== step.kind) {
            expect(Exit.isFailure(exit)).toBe(true);
          } else {
            expect(Exit.isSuccess(exit)).toBe(true);
            current.kind = step.kind;
            current.sighted = true;
            current.keys.add(key);
          }
        }

        if (step.op === "keep" || step.op === "drop") {
          const exit = yield* Effect.exit(
            items.send(
              id,
              step.op === "keep"
                ? new Keep({ why: "desk keep" })
                : new Drop({ why: "desk drop" })
            )
          );

          if (current.kind === null) {
            expect(Exit.isFailure(exit)).toBe(true);
          } else {
            expect(Exit.isSuccess(exit)).toBe(true);
            current.decision = step.op === "keep" ? "kept" : "dropped";
          }
        }
      }

      yield* drain;

      const listed = yield* store.suggestions(
        {
          from: DateTime.makeUnsafe(epoch),
          until: DateTime.makeUnsafe(epoch + 3 * 24 * hour),
        },
        { take: 200, after: undefined }
      );

      const expected = [...model.entries()]
        .flatMap(([index, entry]) => {
          const ordered = entry.suggestions.toSorted(
            (left, right) => left.at - right.at || left.order - right.order
          );

          const first = ordered.at(0);
          const last = ordered.at(-1);

          return first === undefined || last === undefined
            ? []
            : [
                {
                  item: urlOf(index),
                  kind: last.kind,
                  latest: last.detail,
                  suggestions: ordered.length,
                  firstAt: DateTime.makeUnsafe(epoch + first.at * hour),
                  lastAt: DateTime.makeUnsafe(epoch + last.at * hour),
                  decision: entry.decision,
                },
              ];
        })
        .toSorted(
          (left, right) =>
            DateTime.toEpochMillis(right.lastAt) -
              DateTime.toEpochMillis(left.lastAt) ||
            (left.item < right.item ? -1 : 1)
        );

      expect(listed.entries).toEqual(expected);
      expect(listed.cursor).toBeNull();
    }).pipe(
      Effect.provideService(Operator, { authenticated: true }),
      Effect.provide(layer),
      TestClock.withLive
    );
  },
  { arbitrary: { runs: 100 } }
);
