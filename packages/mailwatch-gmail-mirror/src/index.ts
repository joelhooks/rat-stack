import { DatabaseSync } from "node:sqlite";

import {
  MailboxSource,
  MailboxSources,
  SourceUnavailable,
} from "@rat-stack/mailwatch";
import type { Cursor, MailboxPage, Message, Reply } from "@rat-stack/mailwatch";
import { Effect, Layer, Option, Predicate, Schema } from "effect";

export interface GmailMirrorConfig {
  readonly root: string;
  readonly accounts: readonly string[];
  readonly livePageSize?: number;
  readonly replayPageSize?: number;
}

const visible = `deleted = 0
  AND ' ' || coalesce(labels, '') || ' ' NOT LIKE '% SPAM %'
  AND ' ' || coalesce(labels, '') || ' ' NOT LIKE '% TRASH %'
  AND ' ' || coalesce(labels, '') || ' ' NOT LIKE '% DRAFT %'`;

const columns =
  "id, thread_id, internal_date, labels, from_addr, to_addr, subject, attachments, arrival_seq";

const Row = Schema.Struct({
  id: Schema.String,
  thread_id: Schema.NullOr(Schema.String),
  internal_date: Schema.NullOr(Schema.Finite),
  labels: Schema.NullOr(Schema.String),
  from_addr: Schema.NullOr(Schema.String),
  to_addr: Schema.NullOr(Schema.String),
  subject: Schema.NullOr(Schema.String),
  attachments: Schema.NullOr(Schema.String),
  arrival_seq: Schema.Int,
});

const decodeRows = Schema.decodeUnknownSync(Schema.Array(Row));

const ReplayToken = Schema.fromJsonString(
  Schema.Struct({ after: Schema.Int, end: Schema.Int })
);

const decodeReplay = Schema.decodeUnknownSync(ReplayToken);

const encodeReplay = Schema.encodeSync(ReplayToken);

const splitAddresses = (header: string): string[] => {
  const parts: string[] = [];
  let current = "";
  let quoted = false;
  let angle = 0;
  let comment = 0;

  for (let index = 0; index < header.length; index += 1) {
    const char = header.charAt(index);

    if (quoted) {
      if (char === "\\") {
        current += char + header.charAt(index + 1);
        index += 1;
        continue;
      }

      if (char === '"') {
        quoted = false;
      }
    } else if (char === '"') {
      quoted = true;
    } else if (char === "(") {
      comment += 1;
    } else if (char === ")" && comment > 0) {
      comment -= 1;
    } else if (char === "<") {
      angle += 1;
    } else if (char === ">" && angle > 0) {
      angle -= 1;
    } else if (char === "," && angle === 0 && comment === 0) {
      parts.push(current);
      current = "";
      continue;
    }

    current += char;
  }

  parts.push(current);

  return parts;
};

const addressPattern = /[^\s<>"(),;:]+@[^\s<>"(),;:]+/u;

export const bareAddress = (mailbox: string): string => {
  const angled = /<(?<address>[^<>]*)>[^<>]*$/u.exec(mailbox);

  const candidate =
    angled?.groups?.address ??
    mailbox
      .replaceAll(/"(?:[^"\\]|\\.)*"/gu, " ")
      .replaceAll(/\([^)]*\)/gu, " ");

  const match = addressPattern.exec(candidate);

  return match ? match[0].toLowerCase() : "";
};

export const addressList = (header: string | null): string[] =>
  header === null
    ? []
    : splitAddresses(header)
        .map(bareAddress)
        .filter((address) => address !== "" && address.length <= 512);

const hasLabel = (labels: string | null, label: string) =>
  ` ${labels ?? ""} `.includes(` ${label} `);

const decodeParts = Schema.decodeUnknownOption(
  Schema.fromJsonString(
    Schema.Array(
      Schema.Struct({
        type: Schema.optionalKey(Schema.String),
        name: Schema.optionalKey(Schema.String),
      })
    )
  )
);

const hasInvite = (parts: string | null) =>
  Option.getOrElse(decodeParts(parts), () => []).some(
    ({ type, name }) =>
      type?.split(";", 1)[0]?.trim().toLowerCase() === "text/calendar" ||
      name?.toLowerCase().endsWith(".ics") === true
  );

const toMessage = (row: typeof Row.Type): typeof Message.Type => {
  const message: typeof Message.Type = {
    messageId: row.id,
    threadId: row.thread_id ?? row.id,
    from: bareAddress(row.from_addr ?? ""),
    to: addressList(row.to_addr),
    date: Math.max(0, Math.trunc(row.internal_date ?? 0)),
    direction: hasLabel(row.labels, "SENT") ? "outbound" : "inbound",
    subject: row.subject ?? "",
  };

  return hasInvite(row.attachments) ? { ...message, invite: true } : message;
};

type Operation = SourceUnavailable["operation"];

const isBodyText = Schema.is(Schema.String);

const decodeMatchingIds = Schema.decodeUnknownSync(
  Schema.Array(Schema.Struct({ id: Schema.NonEmptyString }))
);

export const openIndex = (file: string) =>
  new DatabaseSync(file, { readOnly: true, timeout: 10_000 });

const withIndex = <A>(
  file: string,
  operation: Operation,
  use: (database: DatabaseSync) => A
) =>
  Effect.acquireUseRelease(
    Effect.try({
      try: () => openIndex(file),
      catch: (cause) => new SourceUnavailable({ operation, cause }),
    }),
    (database) =>
      Effect.try({
        try: () => {
          database.exec("BEGIN");

          try {
            return use(database);
          } finally {
            database.exec("COMMIT");
          }
        },
        catch: (cause) => new SourceUnavailable({ operation, cause }),
      }),
    (database) =>
      Effect.sync(() => {
        database.close();
      })
  );

const topSeq = (database: DatabaseSync): number => {
  const row = database
    .prepare("SELECT coalesce(max(arrival_seq), 0) AS top FROM messages")
    .get();

  return Number(row?.top ?? 0);
};

const syncedAt = (database: DatabaseSync): number | null => {
  const row = database.prepare("SELECT v FROM meta WHERE k = 'fresh_at'").get();
  const seconds = Number(row?.v ?? Number.NaN);

  return Number.isFinite(seconds) && seconds > 0
    ? Math.trunc(seconds * 1000)
    : null;
};

const parseSeq = (token: string): number => {
  const value = Number(token);

  if (!/^\d+$/u.test(token) || !Number.isSafeInteger(value)) {
    throw new Error(`Not a mirror arrival cursor: ${token}`);
  }

  return value;
};

const livePage = (database: DatabaseSync, after: number, pageSize: number) => {
  const rows = decodeRows(
    database
      .prepare(
        `SELECT ${columns} FROM messages WHERE arrival_seq > ? AND ${visible}
         ORDER BY arrival_seq LIMIT ?`
      )
      .all(after, pageSize)
  );

  const last = rows.at(-1)?.arrival_seq;

  const next =
    rows.length === pageSize && last !== undefined
      ? last
      : Math.max(after, topSeq(database));

  return { rows, next };
};

const replayPage = (
  database: DatabaseSync,
  since: number,
  continuation: string | null,
  pageSize: number
) => {
  const position =
    continuation === null
      ? { after: 0, end: topSeq(database) }
      : decodeReplay(continuation);

  const rows = decodeRows(
    database
      .prepare(
        `SELECT ${columns} FROM messages
         WHERE internal_date >= ? AND arrival_seq > ? AND arrival_seq <= ? AND ${visible}
         ORDER BY arrival_seq LIMIT ?`
      )
      .all(since, position.after, position.end, pageSize)
  );

  const last = rows.at(-1)?.arrival_seq;

  return {
    rows,
    next: position.end,
    continuation:
      rows.length === pageSize && last !== undefined
        ? encodeReplay({ after: last, end: position.end })
        : null,
  };
};

export const gmailMirrorSource = (
  file: string,
  livePageSize: number,
  replayPageSize: number
) =>
  MailboxSource.of({
    listSince: Effect.fn("GmailMirror.listSince")(function* listSince(
      cursor: typeof Cursor.Type
    ) {
      return yield* withIndex(
        file,
        "listSince",
        (database): typeof MailboxPage.Type => {
          const fresh = syncedAt(database);

          if (Predicate.isTagged(cursor, "Live")) {
            const { rows, next } = livePage(
              database,
              parseSeq(cursor.after),
              livePageSize
            );

            return {
              messages: rows.map(toMessage),
              nextCursor: String(next),
              continuation: null,
              syncedAt: fresh,
            };
          }

          const page = replayPage(
            database,
            cursor.since,
            cursor.continuation,
            replayPageSize
          );

          return {
            messages: page.rows.map(toMessage),
            nextCursor: String(page.next),
            continuation: page.continuation,
            syncedAt: fresh,
          };
        }
      );
    }),

    bodyContains: Effect.fn("GmailMirror.bodyContains")(
      function* bodyContains(messageIds, terms) {
        return yield* withIndex(file, "bodyContains", (database) => {
          const folded = terms.map((term) => term.toLowerCase());

          database.function(
            "body_contains_literal",
            { deterministic: true },
            (body) => {
              if (!isBodyText(body)) {
                return 0;
              }

              const text = body.toLowerCase();

              return folded.some((term) => text.includes(term)) ? 1 : 0;
            }
          );

          const rows = database
            .prepare(
              `SELECT DISTINCT m.id FROM json_each(?) AS wanted
           CROSS JOIN messages AS m ON m.id = wanted.value
           CROSS JOIN fts_map AS fm ON fm.id = m.id
           CROSS JOIN fts AS f ON f.rowid = fm.fts_rowid
           WHERE ${visible} AND body_contains_literal(f.body)`
            )
            .all(JSON.stringify(messageIds));

          return decodeMatchingIds(rows).map(({ id }) => id);
        });
      }
    ),

    repliesIn: Effect.fn("GmailMirror.repliesIn")(function* repliesIn(
      threadId: string,
      since: number
    ) {
      return yield* withIndex(
        file,
        "repliesIn",
        (database): readonly (typeof Reply.Type)[] =>
          decodeRows(
            database
              .prepare(
                `SELECT ${columns} FROM messages
                 WHERE thread_id = ? AND internal_date > ?
                   AND ' ' || coalesce(labels, '') || ' ' LIKE '% SENT %'
                   AND ' ' || coalesce(labels, '') || ' ' NOT LIKE '% DRAFT %'
                 ORDER BY internal_date`
              )
              .all(threadId, since)
          ).map((row) => ({
            threadId: row.thread_id ?? threadId,
            date: Math.trunc(row.internal_date ?? 0),
            direction: "outbound" as const,
          }))
      );
    }),
  });

const accountPattern = /^[^/\\\s]+@[^/\\\s]+$/u;

export const gmailMirrorSources = (config: GmailMirrorConfig) => {
  const allowed = new Set(
    config.accounts.filter((account) => accountPattern.test(account))
  );

  const livePageSize = config.livePageSize ?? 5000;
  const replayPageSize = config.replayPageSize ?? 500;

  return Layer.succeed(MailboxSources, {
    forAccount: Effect.fn("GmailMirror.forAccount")(function* forAccount(
      account: string
    ) {
      if (!allowed.has(account)) {
        return yield* new SourceUnavailable({
          operation: "listSince",
          cause: new Error(
            `The account is not configured for this mirror: ${account}`
          ),
        });
      }

      return gmailMirrorSource(
        `${config.root}/${account}/index.sqlite`,
        livePageSize,
        replayPageSize
      );
    }),
  });
};
