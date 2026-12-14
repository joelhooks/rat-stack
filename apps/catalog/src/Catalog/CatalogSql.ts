import {
  authorIdentityKey,
  normalizeAuthor,
} from "@rat-stack/catalog/Catalog/AuthorIdentity";
import {
  catalogPage,
  feedbackInboxScope,
  risingScope,
  repeatAuthorsScope,
  suggestionsScope,
  readCatalogCursor,
  validateCatalogPage,
} from "@rat-stack/catalog/Catalog/CatalogPaging";
import { CatalogStore } from "@rat-stack/catalog/Catalog/CatalogStore";
import { CatalogUnavailable } from "@rat-stack/catalog/Catalog/CatalogUnavailable.rejection";
import {
  CatalogEventRow,
  EditorialDecision,
  editorialDecisionOf,
  RepeatAuthorEntry,
  RisingEntry,
  validateCatalogRows,
  validateRepeatAuthorsInput,
  validateRisingInput,
  validateSuggestionsInput,
} from "@rat-stack/catalog/Catalog/CatalogValues";
import type { InvalidCatalogInput } from "@rat-stack/catalog/Catalog/InvalidCatalogInput.rejection";
import {
  FeedbackEventRow,
  FeedbackStatus,
  feedbackStatusOf,
  validateFeedbackInboxInput,
  validateFeedbackRows,
} from "@rat-stack/catalog/Feedback/FeedbackValues";
import { Effect } from "effect";
import * as DateTime from "effect/DateTime";
import * as Layer from "effect/Layer";
import * as Predicate from "effect/Predicate";
import * as Schema from "effect/Schema";

export const CatalogSqlRows = Schema.Array(
  Schema.Record(
    Schema.String,
    Schema.NullOr(Schema.Union([Schema.String, Schema.Finite]))
  )
);

export type CatalogSqlValue = string | number | null;

export interface CatalogSqlStatement {
  readonly sql: string;
  readonly parameters: readonly CatalogSqlValue[];
}

export interface CatalogSql {
  readonly query: (
    operation: "rising" | "repeatAuthors" | "suggestions" | "feedbackInbox",
    statement: CatalogSqlStatement
  ) => Effect.Effect<typeof CatalogSqlRows.Type, CatalogUnavailable>;
  readonly batch: (
    statements: readonly CatalogSqlStatement[]
  ) => Effect.Effect<void, CatalogUnavailable | InvalidCatalogInput>;
}

export const risingSql = (metric: "stars" | "views") => `
WITH ranked AS (
  SELECT item_id, kind, source, observed_at, ${metric} AS metric_value,
    FIRST_VALUE(${metric}) OVER (PARTITION BY item_id, source ORDER BY observed_at, seq, id) AS first_value,
    FIRST_VALUE(observed_at) OVER (PARTITION BY item_id, source ORDER BY observed_at, seq, id) AS first_at,
    ROW_NUMBER() OVER (PARTITION BY item_id, source ORDER BY observed_at DESC, seq DESC, id DESC) AS position,
    COUNT(*) OVER (PARTITION BY item_id, source) AS samples
  FROM catalog_events
  WHERE observed_at >= ? AND observed_at < ? AND ${metric} IS NOT NULL
), candidates AS (
  SELECT *, metric_value - first_value AS gain,
    ROW_NUMBER() OVER (PARTITION BY item_id ORDER BY metric_value - first_value DESC, source) AS chosen
  FROM ranked WHERE position = 1 AND samples >= 2 AND metric_value > first_value
)
SELECT item_id AS item, kind, source, '${metric}' AS metric, first_at AS firstAt,
  observed_at AS lastAt, first_value AS "from", metric_value AS "to", gain,
  CASE WHEN first_value = 0 THEN NULL ELSE (metric_value - first_value) * 1.0 / first_value END AS relativeGain,
  COALESCE((SELECT decision FROM catalog_events AS decisions
    WHERE decisions.item_id = candidates.item_id AND decision IS NOT NULL
    ORDER BY seq DESC LIMIT 1), 'none') AS decision
FROM candidates
WHERE chosen = 1 AND (? IS NULL OR gain < ? OR (gain = ? AND item_id > ?))
ORDER BY gain DESC, item_id LIMIT ?`;

export const repeatAuthorsSql = `
WITH authors AS (
  SELECT source, author, COUNT(DISTINCT item_id) AS items FROM catalog_events
  WHERE observed_at >= ? AND observed_at < ? AND author IS NOT NULL
    AND NOT EXISTS (SELECT 1 FROM json_each(?) AS excluded
      WHERE json_extract(excluded.value, '$.source') = catalog_events.source
        AND json_extract(excluded.value, '$.author') = catalog_events.author)
  GROUP BY source, author HAVING COUNT(DISTINCT item_id) >= ?
), identities AS (
  SELECT source, author, items, json_array(source, author) AS identity FROM authors
)
SELECT source, author, items FROM identities
WHERE (? IS NULL OR items < ? OR (items = ? AND identity > ?))
ORDER BY items DESC, identity LIMIT ?`;

export const suggestionsSql = `
WITH suggested AS (
  SELECT item_id, observed_at, event_json,
    ROW_NUMBER() OVER (PARTITION BY item_id ORDER BY observed_at DESC, seq DESC, id DESC) AS position,
    COUNT(*) OVER (PARTITION BY item_id) AS suggestions,
    MIN(observed_at) OVER (PARTITION BY item_id) AS first_at
  FROM catalog_events
  WHERE observed_at >= ? AND observed_at < ?
    AND source LIKE 'suggestion:%'
    AND json_extract(event_json, '$.event.suggestion') IS NOT NULL
)
SELECT item_id AS item, event_json AS row, suggestions, first_at AS firstAt,
  observed_at AS lastAt,
  COALESCE((SELECT decision FROM catalog_events AS decisions
    WHERE decisions.item_id = suggested.item_id AND decision IS NOT NULL
    ORDER BY seq DESC LIMIT 1), 'none') AS decision
FROM suggested
WHERE position = 1 AND (? IS NULL OR observed_at < ? OR (observed_at = ? AND item_id > ?))
ORDER BY observed_at DESC, item_id LIMIT ?`;

export const feedbackInboxSql = `
WITH reported AS (
  SELECT feedback_id, reported_at, event_json,
    ROW_NUMBER() OVER (PARTITION BY feedback_id ORDER BY reported_at DESC, seq DESC) AS position,
    COUNT(*) OVER (PARTITION BY feedback_id) AS reports,
    MIN(reported_at) OVER (PARTITION BY feedback_id) AS first_at
  FROM feedback_events
  WHERE reported_at IS NOT NULL
), summaries AS (
  SELECT feedback_id, event_json, reports, first_at, reported_at AS last_at,
    (SELECT status FROM feedback_events AS latest
      WHERE latest.feedback_id = reported.feedback_id
      ORDER BY seq DESC LIMIT 1) AS status
  FROM reported
  WHERE position = 1
)
SELECT event_json AS row, reports, first_at AS firstReportedAt,
  last_at AS lastReportedAt, status
FROM summaries
WHERE status = ? AND (? IS NULL OR last_at < ? OR (last_at = ? AND feedback_id > ?))
ORDER BY last_at DESC, feedback_id LIMIT ?`;

const SqlFeedbackRow = Schema.Struct({
  row: Schema.fromJsonString(FeedbackEventRow),
  reports: Schema.Int.check(Schema.isGreaterThan(0)),
  firstReportedAt: Schema.DateTimeUtcFromMillis,
  lastReportedAt: Schema.DateTimeUtcFromMillis,
  status: FeedbackStatus,
});

const decodeFeedbackRows = Schema.decodeUnknownEffect(
  Schema.Array(SqlFeedbackRow)
);

const encodeFeedbackEventRowJson = Schema.encodeEffect(
  Schema.fromJsonString(FeedbackEventRow)
);

const insertFeedbackSql = `INSERT INTO feedback_events
(id, feedback_id, stream, seq, recorded_at, event_json, reported_at, status)
VALUES (?, ?, ?, ?, ?, ?, ?, ?)
ON CONFLICT(id) DO NOTHING`;

const SqlSuggestionRow = Schema.Struct({
  row: Schema.fromJsonString(CatalogEventRow),
  suggestions: Schema.Int.check(Schema.isGreaterThan(0)),
  firstAt: Schema.DateTimeUtcFromMillis,
  lastAt: Schema.DateTimeUtcFromMillis,
  decision: EditorialDecision,
});

const SqlRisingEntry = Schema.Struct({
  ...RisingEntry.fields,
  firstAt: Schema.DateTimeUtcFromMillis,
  lastAt: Schema.DateTimeUtcFromMillis,
});

const encodeCatalogEventRowJson = Schema.encodeEffect(
  Schema.fromJsonString(CatalogEventRow)
);

const decodeRisingEntries = Schema.decodeUnknownEffect(
  Schema.Array(SqlRisingEntry)
);

const decodeSuggestionRows = Schema.decodeUnknownEffect(
  Schema.Array(SqlSuggestionRow)
);

const decodeRepeatAuthorEntries = Schema.decodeUnknownEffect(
  Schema.Array(RepeatAuthorEntry)
);

const insertSql = `INSERT INTO catalog_events
(id, item_id, stream, seq, recorded_at, event_json, kind, source, observed_at, author, stars, views, decision)
VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
ON CONFLICT(id) DO NOTHING`;

const makeCatalogSqlStore = (sql: CatalogSql) =>
  CatalogStore.of({
    quarantine: Effect.fn("CatalogStore.quarantine")((row, reason) =>
      sql
        .batch([
          {
            sql: `INSERT INTO catalog_quarantine (id, stream, seq, reason) VALUES (?, ?, ?, ?)
        ON CONFLICT(id) DO UPDATE SET reason = excluded.reason`,
            parameters: [
              `${row.stream}:${row.seq}`,
              row.stream,
              row.seq,
              reason,
            ],
          },
        ])
        .pipe(
          Effect.mapError(
            (cause) => new CatalogUnavailable({ operation: "record", cause })
          )
        )
    ),
    record: Effect.fn("CatalogSql.record")(function* record(rows) {
      const parsed = yield* validateCatalogRows(rows);

      const statements = yield* Effect.forEach(
        (row: typeof CatalogEventRow.Type) =>
          encodeCatalogEventRowJson(row).pipe(
            Effect.mapError(
              (cause) => new CatalogUnavailable({ operation: "record", cause })
            ),
            Effect.map((encoded): CatalogSqlStatement => {
              const sighting = Predicate.isTagged(row.event, "SightingRecorded")
                ? row.event
                : null;

              return {
                sql: insertSql,
                parameters: [
                  `${row.stream}:${row.seq}`,
                  row.item,
                  row.stream,
                  row.seq,
                  DateTime.toEpochMillis(row.recordedAt),
                  encoded,
                  sighting?.kind ?? null,
                  sighting?.source ?? null,
                  sighting === null
                    ? null
                    : DateTime.toEpochMillis(sighting.observedAt),
                  sighting?.author === undefined
                    ? null
                    : normalizeAuthor(sighting.author),
                  sighting?.metrics.stars ?? null,
                  sighting?.metrics.views ?? null,
                  editorialDecisionOf(row.event),
                ],
              };
            })
          )
      )(parsed);

      if (statements.length > 0) {
        for (let start = 0; start < statements.length; start += 25) {
          yield* sql.batch(statements.slice(start, start + 25));
        }
      }
    }),
    recordFeedback: Effect.fn("CatalogSql.recordFeedback")(
      function* recordFeedback(rows) {
        const parsed = yield* validateFeedbackRows(rows);

        const statements = yield* Effect.forEach(
          (row: typeof FeedbackEventRow.Type) =>
            encodeFeedbackEventRowJson(row).pipe(
              Effect.mapError(
                (cause) =>
                  new CatalogUnavailable({ operation: "record", cause })
              ),
              Effect.map((encoded): CatalogSqlStatement => ({
                sql: insertFeedbackSql,
                parameters: [
                  `${row.stream}:${row.seq}`,
                  row.feedback,
                  row.stream,
                  row.seq,
                  DateTime.toEpochMillis(row.recordedAt),
                  encoded,
                  Predicate.isTagged(row.event, "FeedbackReported")
                    ? DateTime.toEpochMillis(row.event.observedAt)
                    : null,
                  feedbackStatusOf(row.event),
                ],
              }))
            )
        )(parsed);

        for (let start = 0; start < statements.length; start += 25) {
          yield* sql.batch(statements.slice(start, start + 25));
        }
      }
    ),
    feedbackInbox: Effect.fn("CatalogSql.feedbackInbox")(
      function* feedbackInbox(input, page) {
        yield* validateFeedbackInboxInput(input);
        yield* validateCatalogPage(page, "feedbackInbox");
        const scope = feedbackInboxScope(input);

        const cursor = yield* readCatalogCursor(
          "FeedbackInbox",
          scope,
          page.after
        );

        const rank = cursor?.rank ?? null;

        const rows = yield* sql.query("feedbackInbox", {
          sql: feedbackInboxSql,
          parameters: [
            input.status ?? "open",
            rank,
            rank,
            rank,
            cursor?.key ?? null,
            page.take + 1,
          ],
        });

        const decoded = yield* decodeFeedbackRows(rows).pipe(
          Effect.mapError(
            (cause) =>
              new CatalogUnavailable({ operation: "feedbackInbox", cause })
          )
        );

        const entries = yield* Effect.forEach(
          ({
            row,
            reports,
            firstReportedAt,
            lastReportedAt,
            status,
          }: (typeof decoded)[number]) =>
            Predicate.isTagged(row.event, "FeedbackReported")
              ? Effect.succeed({
                  id: row.feedback,
                  detail: row.event.feedback,
                  reports,
                  firstReportedAt,
                  lastReportedAt,
                  status,
                })
              : Effect.fail(
                  new CatalogUnavailable({
                    operation: "feedbackInbox",
                    cause: new Error(
                      `Indexed feedback row for ${row.feedback} is not a report`
                    ),
                  })
                )
        )(decoded);

        return catalogPage("FeedbackInbox", scope, entries, page, (entry) => ({
          rank: DateTime.toEpochMillis(entry.lastReportedAt),
          key: entry.id,
        }));
      }
    ),
    rising: Effect.fn("CatalogSql.rising")(function* rising(input, page) {
      yield* validateRisingInput(input);
      yield* validateCatalogPage(page, "rising");
      const scope = risingScope(input);
      const cursor = yield* readCatalogCursor("Rising", scope, page.after);
      const rank = cursor?.rank ?? null;

      const rows = yield* sql.query("rising", {
        sql: risingSql(input.metric),
        parameters: [
          DateTime.toEpochMillis(input.from),
          DateTime.toEpochMillis(input.until),
          rank,
          rank,
          rank,
          cursor?.key ?? null,
          page.take + 1,
        ],
      });

      const entries = yield* decodeRisingEntries(rows).pipe(
        Effect.mapError(
          (cause) => new CatalogUnavailable({ operation: "rising", cause })
        )
      );

      return catalogPage("Rising", scope, entries, page, (entry) => ({
        rank: entry.gain,
        key: entry.item,
      }));
    }),
    suggestions: Effect.fn("CatalogSql.suggestions")(
      function* suggestions(input, page) {
        yield* validateSuggestionsInput(input);
        yield* validateCatalogPage(page, "suggestions");
        const scope = suggestionsScope(input);

        const cursor = yield* readCatalogCursor(
          "Suggestions",
          scope,
          page.after
        );

        const rank = cursor?.rank ?? null;

        const rows = yield* sql.query("suggestions", {
          sql: suggestionsSql,
          parameters: [
            DateTime.toEpochMillis(input.from),
            DateTime.toEpochMillis(input.until),
            rank,
            rank,
            rank,
            cursor?.key ?? null,
            page.take + 1,
          ],
        });

        const decoded = yield* decodeSuggestionRows(rows).pipe(
          Effect.mapError(
            (cause) =>
              new CatalogUnavailable({ operation: "suggestions", cause })
          )
        );

        const entries = yield* Effect.forEach(
          ({
            row,
            suggestions: count,
            firstAt,
            lastAt,
            decision,
          }: (typeof decoded)[number]) =>
            Predicate.isTagged(row.event, "SightingRecorded") &&
            row.event.suggestion !== undefined
              ? Effect.succeed({
                  item: row.item,
                  kind: row.event.kind,
                  latest: row.event.suggestion,
                  suggestions: count,
                  firstAt,
                  lastAt,
                  decision,
                })
              : Effect.fail(
                  new CatalogUnavailable({
                    operation: "suggestions",
                    cause: new Error(
                      `Indexed suggestion row for ${row.item} is not a suggested sighting`
                    ),
                  })
                )
        )(decoded);

        return catalogPage("Suggestions", scope, entries, page, (entry) => ({
          rank: DateTime.toEpochMillis(entry.lastAt),
          key: entry.item,
        }));
      }
    ),
    repeatAuthors: Effect.fn("CatalogSql.repeatAuthors")(
      function* repeatAuthors(input, page) {
        yield* validateRepeatAuthorsInput(input);
        yield* validateCatalogPage(page, "repeatAuthors");
        const scope = repeatAuthorsScope(input);

        const cursor = yield* readCatalogCursor(
          "RepeatAuthors",
          scope,
          page.after
        );

        const rank = cursor?.rank ?? null;

        const rows = yield* sql.query("repeatAuthors", {
          sql: repeatAuthorsSql,
          parameters: [
            DateTime.toEpochMillis(input.from),
            DateTime.toEpochMillis(input.until),
            JSON.stringify(
              input.excludedAuthors.map((identity) => ({
                source: identity.source,
                author: normalizeAuthor(identity.author),
              }))
            ),
            input.minimumItems,
            rank,
            rank,
            rank,
            cursor?.key ?? null,
            page.take + 1,
          ],
        });

        const entries = yield* decodeRepeatAuthorEntries(rows).pipe(
          Effect.mapError(
            (cause) =>
              new CatalogUnavailable({ operation: "repeatAuthors", cause })
          )
        );

        return catalogPage("RepeatAuthors", scope, entries, page, (entry) => ({
          rank: entry.items,
          key: authorIdentityKey(entry),
        }));
      }
    ),
  });

export const catalogSqlLayer = <E, R>(build: Effect.Effect<CatalogSql, E, R>) =>
  Layer.effect(CatalogStore, build.pipe(Effect.map(makeCatalogSqlStore)));
