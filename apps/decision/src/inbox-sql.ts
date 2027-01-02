import type * as Domain from "@alchemy.run/domain";
import { AnswerReleased } from "@rat-stack/decision-domain/answer-released.event";
import { shownToPerson } from "@rat-stack/decision-domain/authority";
import { BulletinAcknowledged } from "@rat-stack/decision-domain/bulletin-acknowledged.event";
import { BulletinPosted } from "@rat-stack/decision-domain/bulletin-posted.event";
import { foldBulletin } from "@rat-stack/decision-domain/bulletin-state";
import { emptyCard, foldCard } from "@rat-stack/decision-domain/card-state";
import { DecisionAnnotated } from "@rat-stack/decision-domain/decision-annotated.event";
import { DecisionAnswered } from "@rat-stack/decision-domain/decision-answered.event";
import { DecisionClosed } from "@rat-stack/decision-domain/decision-closed.event";
import { DecisionNoted } from "@rat-stack/decision-domain/decision-noted.event";
import { DecisionOpened } from "@rat-stack/decision-domain/decision-opened.event";
import { DecisionProposed } from "@rat-stack/decision-domain/decision-proposed.event";
import { DecisionRetiered } from "@rat-stack/decision-domain/decision-retiered.event";
import { DecisionSnoozed } from "@rat-stack/decision-domain/decision-snoozed.event";
import { DecisionTriaged } from "@rat-stack/decision-domain/decision-triaged.event";
import { DecisionUndone } from "@rat-stack/decision-domain/decision-undone.event";
import { DecisionWoken } from "@rat-stack/decision-domain/decision-woken.event";
import {
  bulletinPosition,
  cardPosition,
} from "@rat-stack/decision-domain/inbox";
import { InboxStore } from "@rat-stack/decision-domain/inbox-store";
import type { IndexRow } from "@rat-stack/decision-domain/inbox-store";
import { liveCardEvent } from "@rat-stack/decision-domain/inbox-stream";
import { InboxUnavailable } from "@rat-stack/decision-domain/inbox-unavailable.rejection";
import { InvalidInboxInput } from "@rat-stack/decision-domain/invalid-inbox-input.rejection";
import { InvestigationStarted } from "@rat-stack/decision-domain/investigation-started.event";
import { ProgressReported } from "@rat-stack/decision-domain/progress-reported.event";
import { SideChatTied } from "@rat-stack/decision-domain/side-chat-tied.event";
import { SnoozeExpired } from "@rat-stack/decision-domain/snooze-expired.event";
import {
  Bucket,
  BulletinRecord,
  CardRecord,
} from "@rat-stack/decision-domain/values";
import { Cause, Context, Effect, Layer, Schema } from "effect";

import { InboxChange, InboxFeed } from "./inbox-feed.ts";
import type { InboxChangeValue } from "./inbox-feed.ts";

type Card = typeof CardRecord.Type;

type BulletinValue = typeof BulletinRecord.Type;

export interface SqlStatement {
  readonly sql: string;
  readonly parameters: readonly (number | string | null)[];
}

export const SqlRows = Schema.Array(
  Schema.Record(
    Schema.String,
    Schema.Union([Schema.String, Schema.Finite, Schema.Null])
  )
);

export interface InboxSql {
  readonly query: (
    operation: string,
    statement: SqlStatement
  ) => Effect.Effect<typeof SqlRows.Type, InboxUnavailable>;
  readonly batch: (
    statements: readonly SqlStatement[]
  ) => Effect.Effect<void, InboxUnavailable | InvalidInboxInput>;
}

export const inboxWriteFailure = (cause: Cause.Cause<unknown>) => {
  const text = Cause.pretty(cause);

  return [
    "Divergent decision",
    "SQLITE_CONSTRAINT",
    "SQLITE_TOOBIG",
    "CHECK constraint",
  ].some((marker) => text.includes(marker))
    ? new InvalidInboxInput({ cause })
    : new InboxUnavailable({ operation: "batch", cause });
};

const CardEventJson = Schema.fromJsonString(
  Schema.Union([
    AnswerReleased,
    DecisionAnnotated,
    DecisionAnswered,
    DecisionClosed,
    DecisionNoted,
    DecisionOpened,
    DecisionProposed,
    DecisionRetiered,
    DecisionSnoozed,
    DecisionTriaged,
    DecisionUndone,
    DecisionWoken,
    InvestigationStarted,
    ProgressReported,
    SideChatTied,
    SnoozeExpired,
  ])
);

const BulletinEventJson = Schema.fromJsonString(
  Schema.Union([BulletinAcknowledged, BulletinPosted])
);

const EventRows = Schema.Array(
  Schema.Struct({ seq: Schema.Natural, event_json: Schema.String })
);

const CardRows = Schema.Array(
  Schema.Struct({ record_json: Schema.fromJsonString(CardRecord) })
);

const BulletinRows = Schema.Array(
  Schema.Struct({ record_json: Schema.fromJsonString(BulletinRecord) })
);

const CountRows = Schema.Array(
  Schema.Struct({ bucket: Bucket, total: Schema.Natural })
);

const encodeCardEvent = Schema.encodeEffect(CardEventJson);

const decodeCardEvent = Schema.decodeUnknownEffect(CardEventJson);

const encodeBulletinEvent = Schema.encodeEffect(BulletinEventJson);

const decodeBulletinEvent = Schema.decodeUnknownEffect(BulletinEventJson);

const encodeCard = Schema.encodeEffect(Schema.fromJsonString(CardRecord));

const encodeBulletin = Schema.encodeEffect(
  Schema.fromJsonString(BulletinRecord)
);

const decodeEventRows = Schema.decodeUnknownEffect(EventRows);

const decodeCardRows = Schema.decodeUnknownEffect(CardRows);

const decodeBulletinRows = Schema.decodeUnknownEffect(BulletinRows);

const decodeCountRows = Schema.decodeUnknownEffect(CountRows);

const unavailable = (operation: string) => (cause: unknown) =>
  new InboxUnavailable({ operation, cause });

const invalid = (cause: unknown) => new InvalidInboxInput({ cause });

const statement = (
  sql: string,
  ...parameters: SqlStatement["parameters"]
): SqlStatement => ({ sql, parameters });

export const dueAtOf = ({ answer, releasedAt, snoozedUntil, state }: Card) => {
  if (state === "snoozed") {
    return snoozedUntil ?? null;
  }

  return state === "answered" && releasedAt === undefined
    ? (answer?.executableAt ?? null)
    : null;
};

const upsertCard = (record: Card, seq: number, json: string) =>
  statement(
    `INSERT INTO decision_cards (id, seq, state, shown, owner_desk, bucket, position, due_at, record_json)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT (id) DO UPDATE SET
       seq = excluded.seq, state = excluded.state, shown = excluded.shown,
       owner_desk = excluded.owner_desk, bucket = excluded.bucket,
       position = excluded.position, due_at = excluded.due_at,
       record_json = excluded.record_json
     WHERE excluded.seq >= decision_cards.seq`,
    record.id,
    seq,
    record.state,
    shownToPerson(record) ? 1 : 0,
    record.ownerDesk,
    record.bucket,
    cardPosition(record),
    dueAtOf(record),
    json
  );

const upsertBulletin = (record: BulletinValue, seq: number, json: string) =>
  statement(
    `INSERT INTO decision_bulletins (id, seq, acknowledged, position, record_json)
     VALUES (?, ?, ?, ?, ?)
     ON CONFLICT (id) DO UPDATE SET
       seq = excluded.seq, acknowledged = excluded.acknowledged,
       position = excluded.position, record_json = excluded.record_json
     WHERE excluded.seq >= decision_bulletins.seq`,
    record.id,
    seq,
    record.acknowledgedAt === undefined ? 0 : 1,
    bulletinPosition(record),
    json
  );

interface Folded<Event, Entry> {
  readonly seq: number;
  readonly event: Event;
  readonly record: Entry;
}

interface EntityKind<Id, Event, State, Entry> {
  readonly kind: "bulletin" | "card";
  readonly initial: State;
  readonly encode: (event: Event) => Effect.Effect<string, Schema.SchemaError>;
  readonly decode: (json: string) => Effect.Effect<Event, Schema.SchemaError>;
  readonly fold: (
    state: State,
    event: Event,
    key: { readonly id: Id }
  ) => State;
  readonly recordOf: (state: State) => Entry | null;
  readonly store: (
    record: Entry,
    seq: number
  ) => Effect.Effect<SqlStatement, Schema.SchemaError>;
  readonly change: (
    folded: Folded<Event, Entry>,
    stream: string
  ) => readonly InboxChangeValue[];
}

const cardKind: EntityKind<
  Card["id"],
  typeof CardEventJson.Type,
  typeof emptyCard,
  Card
> = {
  kind: "card",
  initial: emptyCard,
  encode: encodeCardEvent,
  decode: decodeCardEvent,
  fold: foldCard,
  recordOf: ({ record }) => record,
  store: (record, seq) =>
    encodeCard(record).pipe(
      Effect.map((json) => upsertCard(record, seq, json))
    ),
  change: ({ event, record, seq }, stream) => {
    const name = liveCardEvent(event._tag);

    return name === null
      ? []
      : [InboxChange.cases.Card.make({ event: name, record, seq, stream })];
  },
};

const bulletinKind: EntityKind<
  BulletinValue["id"],
  typeof BulletinEventJson.Type,
  Parameters<typeof foldBulletin>[0],
  BulletinValue
> = {
  kind: "bulletin",
  initial: { record: null, writes: [] },
  encode: encodeBulletinEvent,
  decode: decodeBulletinEvent,
  fold: foldBulletin,
  recordOf: ({ record }) => record,
  store: (record, seq) =>
    encodeBulletin(record).pipe(
      Effect.map((json) => upsertBulletin(record, seq, json))
    ),
  change: ({ event, record, seq }, stream) => [
    InboxChange.cases.Bulletin.make({
      bulletin: record,
      event: event._tag,
      seq,
      stream,
    }),
  ],
};

const pageOf = <Entry>(
  entries: readonly Entry[],
  positionOf: (entry: Entry) => string,
  take: number
): Domain.Query.Page<Entry> => {
  const page = entries.slice(0, take);
  const last = page.at(-1);

  return {
    entries: page,
    cursor:
      last === undefined || entries.length <= take ? null : positionOf(last),
  };
};

const deskFilter = (desk: string | null) =>
  desk === null ? [] : [["owner_desk", desk] as const];

const exportBatch = 100;

const dueBatch = 100;

export interface InboxArchiveService {
  readonly cards: Effect.Effect<readonly Card[], InboxUnavailable>;
  readonly bulletins: Effect.Effect<readonly BulletinValue[], InboxUnavailable>;
  readonly due: (
    now: number
  ) => Effect.Effect<readonly Card[], InboxUnavailable>;
}

export class InboxArchive extends Context.Service<
  InboxArchive,
  InboxArchiveService
>()("@rat-stack/decision-server/inbox-sql/InboxArchive") {}

const makeInboxSql = Effect.fnUntraced(function* makeInboxSql(sql: InboxSql) {
  const feed = yield* InboxFeed;

  const refold = Effect.fnUntraced(
    function* refold<Id, Event, State, Entry>(
      entity: EntityKind<Id, Event, State, Entry>,
      id: Id,
      stream: string
    ) {
      const rows = yield* sql
        .query(
          "replay",
          statement(
            "SELECT seq, event_json FROM decision_events WHERE stream = ? ORDER BY seq",
            stream
          )
        )
        .pipe(Effect.flatMap(decodeEventRows));

      let state = entity.initial;
      const folded: Folded<Event, Entry>[] = [];

      for (const { event_json, seq } of rows) {
        const event = yield* entity.decode(event_json);

        state = entity.fold(state, event, { id });
        const record = entity.recordOf(state);

        if (record !== null) {
          folded.push({ event, record, seq });
        }
      }

      return folded;
    },
    Effect.mapError(unavailable("replay"))
  );

  const record = <Id extends string, Event, State, Entry>(
    entity: EntityKind<Id, Event, State, Entry>
  ) =>
    Effect.fn("InboxSql.record")(function* recordRows(
      rows: readonly IndexRow<Id, Event>[]
    ) {
      const inserts = yield* Effect.forEach(
        rows,
        ({ event, id, seq, stream }) =>
          entity.encode(event).pipe(
            Effect.map((json) =>
              statement(
                `INSERT INTO decision_events (id, kind, entity_id, stream, seq, event_json)
               VALUES (?, ?, ?, ?, ?, ?) ON CONFLICT (id) DO NOTHING`,
                `${stream}:${String(seq)}`,
                entity.kind,
                id,
                stream,
                seq,
                json
              )
            ),
            Effect.mapError(invalid)
          ),
        { concurrency: 1 }
      );

      yield* sql.batch(inserts);

      const streams = new Map(rows.map(({ id, stream }) => [stream, id]));

      for (const [stream, id] of streams) {
        const folded = yield* refold(entity, id, stream);
        const latest = folded.at(-1);

        if (latest !== undefined) {
          yield* sql.batch([
            yield* entity
              .store(latest.record, latest.seq)
              .pipe(Effect.mapError(invalid)),
          ]);

          const wanted = new Set(
            rows.flatMap((row) => (row.stream === stream ? [row.seq] : []))
          );

          yield* feed.publish(
            folded.flatMap((entry) =>
              wanted.has(entry.seq) ? entity.change(entry, stream) : []
            )
          );
        }
      }
    });

  const cardsWhere = Effect.fnUntraced(function* cardsWhere(
    where: string,
    parameters: SqlStatement["parameters"],
    order: string,
    limit: number
  ) {
    const rows = yield* sql
      .query(
        "cards",
        statement(
          `SELECT record_json FROM decision_cards WHERE ${where} ORDER BY ${order} LIMIT ?`,
          ...parameters,
          limit
        )
      )
      .pipe(
        Effect.flatMap(decodeCardRows),
        Effect.mapError(unavailable("cards"))
      );

    return rows.map(({ record_json }) => record_json);
  });

  const bulletinsWhere = Effect.fnUntraced(function* bulletinsWhere(
    where: string,
    parameters: SqlStatement["parameters"],
    order: string,
    limit: number
  ) {
    const rows = yield* sql
      .query(
        "bulletins",
        statement(
          `SELECT record_json FROM decision_bulletins WHERE ${where} ORDER BY ${order} LIMIT ?`,
          ...parameters,
          limit
        )
      )
      .pipe(
        Effect.flatMap(decodeBulletinRows),
        Effect.mapError(unavailable("bulletins"))
      );

    return rows.map(({ record_json }) => record_json);
  });

  const cardPage = Effect.fnUntraced(function* cardPage(
    filters: readonly (readonly [string, number | string])[],
    { after = "", take }: Domain.Query.PageRequest
  ) {
    const found = yield* cardsWhere(
      [...filters.map(([column]) => `${column} = ?`), "position > ?"].join(
        " AND "
      ),
      [...filters.map(([, value]) => value), after],
      "position",
      take + 1
    );

    return pageOf(found, cardPosition, take);
  });

  const everyPage = Effect.fnUntraced(function* everyPage<
    Entry extends { readonly id: string },
  >(
    read: (after: string) => Effect.Effect<readonly Entry[], InboxUnavailable>
  ) {
    const all: Entry[] = [];
    let last: string | undefined = "";

    while (last !== undefined) {
      const page: readonly Entry[] = yield* read(last);
      all.push(...page);
      last = page.length < exportBatch ? undefined : page.at(-1)?.id;
    }

    return all;
  });

  const store = InboxStore.of({
    recordCards: record(cardKind),
    recordBulletins: record(bulletinKind),
    quarantine: Effect.fn("InboxSql.quarantine")(function* quarantine(
      { seq, stream },
      reason
    ) {
      yield* Effect.logError("An inbox event was set aside", { stream, seq });

      yield* sql
        .batch([
          statement(
            `INSERT INTO decision_quarantine (id, stream, seq, reason)
             VALUES (?, ?, ?, ?) ON CONFLICT (id) DO NOTHING`,
            `${stream}:${String(seq)}`,
            stream,
            seq,
            reason
          ),
        ])
        .pipe(Effect.mapError(unavailable("quarantine")));
    }),
    inbox: Effect.fn("InboxSql.inbox")(
      ({ bucket, view = "open" }, desk, page) =>
        cardPage(
          [
            ["shown", 1],
            ["state", view],
            ...(bucket === undefined ? [] : [["bucket", bucket] as const]),
            ...deskFilter(desk),
          ],
          page
        )
    ),
    proposals: Effect.fn("InboxSql.proposals")((desk, page) =>
      cardPage([["state", "proposed"], ...deskFilter(desk)], page)
    ),
    bulletins: Effect.fn("InboxSql.bulletins")(function* bulletins(
      { acknowledged = false },
      { after = "", take }
    ) {
      const found = yield* bulletinsWhere(
        "acknowledged = ? AND position > ?",
        [acknowledged ? 1 : 0, after],
        "position",
        take + 1
      );

      return pageOf(found, bulletinPosition, take);
    }),
    counts: Effect.gen(function* counts() {
      const rows = yield* sql
        .query(
          "counts",
          statement(
            "SELECT bucket, count(*) AS total FROM decision_cards WHERE state = 'open' GROUP BY bucket"
          )
        )
        .pipe(
          Effect.flatMap(decodeCountRows),
          Effect.mapError(unavailable("counts"))
        );

      const countOf = (wanted: typeof Bucket.Type) =>
        rows.find(({ bucket }) => bucket === wanted)?.total ?? 0;

      return {
        urgent: countOf("urgent"),
        waiting: countOf("waiting"),
        someday: countOf("someday"),
      };
    }),
  });

  const archive = InboxArchive.of({
    cards: everyPage((after) =>
      cardsWhere("id > ?", [after], "id", exportBatch)
    ),
    bulletins: everyPage((after) =>
      bulletinsWhere("id > ?", [after], "id", exportBatch)
    ),
    due: Effect.fn("InboxArchive.due")((now: number) =>
      cardsWhere(
        "due_at IS NOT NULL AND due_at <= ?",
        [now],
        "due_at",
        dueBatch
      )
    ),
  });

  return Context.make(InboxStore, store).pipe(
    Context.add(InboxArchive, archive)
  );
});

export const inboxSqlLayer = <E, R>(driver: Effect.Effect<InboxSql, E, R>) =>
  Layer.effectContext(driver.pipe(Effect.flatMap(makeInboxSql)));
