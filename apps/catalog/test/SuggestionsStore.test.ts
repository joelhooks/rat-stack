import { it } from "@effect/vitest";
import { CatalogMemory } from "@rat-stack/catalog/Catalog/CatalogMemory";
import { CatalogStore } from "@rat-stack/catalog/Catalog/CatalogStore";
import type {
  CatalogEventRow,
  SuggestionEntry,
} from "@rat-stack/catalog/Catalog/CatalogValues";
import { editorialDecisionOf } from "@rat-stack/catalog/Catalog/CatalogValues";
import { ItemDropped } from "@rat-stack/catalog/Item/Drop.command";
import { ItemId } from "@rat-stack/catalog/Item/Item.id";
import { ItemKept } from "@rat-stack/catalog/Item/Keep.command";
import { SightingRecorded } from "@rat-stack/catalog/Item/RecordSighting.command";
import { SuggestionKind } from "@rat-stack/catalog/Item/Sighting";
import * as Arbitrary from "effect/Arbitrary";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Predicate from "effect/Predicate";
import * as Schema from "effect/Schema";
import { expect } from "vitest";

import { SqliteCatalog } from "./SqliteCatalog.ts";

const epoch = 1_767_225_600_000;

const hour = 3_600_000;

const from = DateTime.makeUnsafe(epoch);

const until = DateTime.makeUnsafe(epoch + 48 * hour);

const Event = Schema.Struct({
  item: Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 3 })),
  hour: Schema.Int.check(Schema.isBetween({ minimum: -6, maximum: 54 })),
  change: Schema.Union([
    Schema.Struct({
      tag: Schema.Literal("suggestion"),
      kind: SuggestionKind,
      reason: Schema.Literals(["alpha", "beta"]),
    }),
    Schema.Struct({ tag: Schema.Literal("sighting") }),
    Schema.Struct({
      tag: Schema.Literal("decision"),
      decision: Schema.Literals(["kept", "dropped"]),
    }),
  ]),
});

const Events = Schema.Array(Event).check(Schema.isMaxLength(24));

const urlOf = (index: number) =>
  ItemId.make(`https://example.test/suggestion-store/${index}`);

const rowsOf = (events: typeof Events.Type) =>
  events.map((event, index): typeof CatalogEventRow.Type => {
    const item = urlOf(event.item);
    const observedAt = DateTime.makeUnsafe(epoch + event.hour * hour);

    const base = {
      item,
      stream: `Item/${item}`,
      seq: index + 1,
      recordedAt: DateTime.makeUnsafe(epoch + 100 * hour),
    };

    if (event.change.tag === "decision") {
      return {
        ...base,
        event:
          event.change.decision === "kept"
            ? new ItemKept({ why: "desk" })
            : new ItemDropped({ why: "desk" }),
      };
    }

    const sighting = {
      kind: "news" as const,
      source:
        event.change.tag === "suggestion"
          ? `suggestion:${event.change.kind}`
          : "synthetic",
      observedAt,
      metrics: {},
      sightingKey: `key-${index}`,
    };

    return {
      ...base,
      event: new SightingRecorded(
        event.change.tag === "suggestion"
          ? {
              ...sighting,
              suggestion: {
                kind: event.change.kind,
                reason: event.change.reason,
                sources: [`https://source.example/${index}`],
              },
            }
          : sighting
      ),
    };
  });

const observedMillis = (row: typeof CatalogEventRow.Type) =>
  Predicate.isTagged(row.event, "SightingRecorded")
    ? DateTime.toEpochMillis(row.event.observedAt)
    : 0;

const suggestedSighting = (row: typeof CatalogEventRow.Type | undefined) =>
  row !== undefined &&
  Predicate.isTagged(row.event, "SightingRecorded") &&
  row.event.suggestion !== undefined
    ? Option.some({ event: row.event, suggestion: row.event.suggestion })
    : Option.none();

const expectedOf = (rows: readonly (typeof CatalogEventRow.Type)[]) => {
  const byItem = new Map<string, (typeof CatalogEventRow.Type)[]>();
  const decisions = new Map<string, "kept" | "dropped">();

  for (const row of rows) {
    const decision = editorialDecisionOf(row.event);
    const at = observedMillis(row);

    if (decision !== null) {
      decisions.set(row.item, decision);
    } else if (
      Option.isSome(suggestedSighting(row)) &&
      at >= DateTime.toEpochMillis(from) &&
      at < DateTime.toEpochMillis(until)
    ) {
      byItem.set(row.item, [...(byItem.get(row.item) ?? []), row]);
    }
  }

  return [...byItem.entries()]
    .flatMap(([item, group]): (typeof SuggestionEntry.Type)[] => {
      const ordered = group.toSorted(
        (left, right) =>
          observedMillis(left) - observedMillis(right) || left.seq - right.seq
      );

      const [firstRow] = ordered;
      const first = suggestedSighting(firstRow);
      const last = suggestedSighting(ordered.at(-1));

      return Option.isSome(first) && Option.isSome(last)
        ? [
            {
              item: ItemId.make(item),
              kind: last.value.event.kind,
              latest: last.value.suggestion,
              suggestions: ordered.length,
              firstAt: first.value.event.observedAt,
              lastAt: last.value.event.observedAt,
              decision: decisions.get(item) ?? "none",
            },
          ]
        : [];
    })
    .toSorted(
      (left, right) =>
        DateTime.toEpochMillis(right.lastAt) -
          DateTime.toEpochMillis(left.lastAt) ||
        (left.item < right.item ? -1 : 1)
    );
};

for (const { name, layer } of [
  { name: "memory", layer: CatalogMemory },
  { name: "D1 SQL on SQLite", layer: SqliteCatalog },
]) {
  it.effect.prop(
    `${name}: Suggestions lists suggested items in the window, newest first, across replay and keyset pages`,
    { events: Arbitrary.schema(Events) },
    ({ events }) =>
      Effect.gen(function* listGeneratedSuggestions() {
        const store = yield* CatalogStore;
        const rows = rowsOf(events);

        yield* store.record(rows.toReversed());
        yield* store.record(rows);

        const listed: (typeof SuggestionEntry.Type)[] = [];
        let after: string | undefined;

        for (let page = 0; page < 10; page += 1) {
          const result = yield* store.suggestions(
            { from, until },
            { take: 2, after }
          );

          listed.push(...result.entries);

          if (result.cursor === null) {
            break;
          }

          after = result.cursor;
        }

        expect(listed).toEqual(expectedOf(rows));
      }).pipe(Effect.provide(layer)),
    { arbitrary: { runs: 100 } }
  );
}
