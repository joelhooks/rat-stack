import { Clock, Effect, Option, Schema } from "effect";

import {
  HELP_DAY_MILLIS,
  HelpFileOutcome,
  HelpLookup,
  StoredHelpReport,
} from "./store.js";
import type { HelpDeskLimits, HelpListQuery, NewHelpReport } from "./store.js";

export interface HelpDeskStorage {
  readonly alarmAt: Effect.Effect<number | null>;
  readonly deleteAlarm: Effect.Effect<void>;
  readonly exec: (
    query: string,
    ...bindings: readonly (number | string | null)[]
  ) => Effect.Effect<readonly object[]>;
  readonly setAlarm: (at: number) => Effect.Effect<void>;
  readonly transaction: <A>(effect: Effect.Effect<A>) => Effect.Effect<A>;
}

const ReportRow = Schema.Struct({
  answer: Schema.NullOr(Schema.String),
  answered_at: Schema.NullOr(Schema.Finite),
  created_at: Schema.Finite,
  email_hash: Schema.String,
  error_text: Schema.NullOr(Schema.String),
  id: Schema.String,
  matched: Schema.Finite,
  os: Schema.NullOr(Schema.String),
  redacted: Schema.Finite,
  step: Schema.Finite,
  symptom: Schema.String,
  test: Schema.Finite,
});

const decodeRows = Schema.decodeUnknownEffect(Schema.Array(ReportRow));

const decodeReport = Schema.decodeUnknownEffect(StoredHelpReport);

const decodeCounts = Schema.decodeUnknownEffect(
  Schema.Tuple([Schema.Struct({ total: Schema.Finite })])
);

const decodeOldest = Schema.decodeUnknownEffect(
  Schema.Tuple([Schema.Struct({ oldest: Schema.NullOr(Schema.Finite) })])
);

const Cursor = Schema.Struct({
  createdAt: Schema.Finite,
  id: Schema.String,
});

const encodeCursor = Schema.encodeSync(Schema.fromJsonString(Cursor));

const decodeCursor = Schema.decodeUnknownOption(Schema.fromJsonString(Cursor));

const columns =
  "id, email_hash, test, step, symptom, error_text, os, redacted, matched, created_at, answer, answered_at";

const reportOf = (row: typeof ReportRow.Type) =>
  decodeReport({
    answer: row.answer,
    answeredAt: row.answered_at,
    createdAt: row.created_at,
    emailHash: row.email_hash,
    errorText: row.error_text,
    matched: row.matched,
    os: row.os,
    redacted: row.redacted === 1,
    reportId: row.id,
    step: row.step,
    symptom: row.symptom,
    test: row.test === 1,
  });

export const helpDeskOver = Effect.fn("HelpDesk.open")(function* helpDeskOver(
  storage: HelpDeskStorage,
  limits: HelpDeskLimits
) {
  const write = (
    query: string,
    ...bindings: readonly (number | string | null)[]
  ) => storage.exec(query, ...bindings).pipe(Effect.asVoid);

  const rows = (
    query: string,
    ...bindings: readonly (number | string | null)[]
  ) =>
    storage
      .exec(query, ...bindings)
      .pipe(
        Effect.flatMap(decodeRows),
        Effect.flatMap(Effect.forEach(reportOf)),
        Effect.orDie
      );

  const count = (
    query: string,
    ...bindings: readonly (number | string | null)[]
  ) =>
    storage.exec(query, ...bindings).pipe(
      Effect.flatMap(decodeCounts),
      Effect.map(([{ total }]) => total),
      Effect.orDie
    );

  yield* write(
    "create table if not exists help_reports (id text primary key, email_hash text not null, test integer not null, step integer not null, symptom text not null, error_text text, os text, redacted integer not null, matched integer not null, created_at integer not null, answer text, answered_at integer)"
  );

  yield* write(
    "create index if not exists help_reports_by_attendee on help_reports (email_hash, created_at)"
  );

  yield* write(
    "create index if not exists help_reports_by_age on help_reports (created_at, id)"
  );

  const freshSince = Clock.currentTimeMillis.pipe(
    Effect.map((now) => now - limits.retentionMillis)
  );

  const lookup = Effect.fn("HelpDesk.lookup")(function* lookup(
    reportId: string
  ) {
    const since = yield* freshSince;

    const [report] = yield* rows(
      `select ${columns} from help_reports where id = ? and created_at > ?`,
      reportId,
      since
    );

    return report === undefined
      ? HelpLookup.cases.Missing.make({})
      : HelpLookup.cases.Found.make({ report });
  });

  const armExpiry = Effect.gen(function* armExpiry() {
    const [{ oldest }] = yield* storage
      .exec("select min(created_at) as oldest from help_reports")
      .pipe(Effect.flatMap(decodeOldest), Effect.orDie);

    yield* oldest === null
      ? storage.deleteAlarm
      : storage.setAlarm(oldest + limits.retentionMillis);
  });

  const fileReport = Effect.fn("HelpDesk.fileReport")(function* fileReport(
    report: typeof NewHelpReport.Type
  ) {
    const existing = yield* lookup(report.reportId);

    if (HelpLookup.guards.Found(existing)) {
      return HelpFileOutcome.cases.Filed.make({
        report: existing.report,
      });
    }

    const now = yield* Clock.currentTimeMillis;
    const since = yield* freshSince;

    const recent = yield* count(
      "select count(*) as total from help_reports where email_hash = ? and created_at > ?",
      report.emailHash,
      Math.max(since, now - HELP_DAY_MILLIS)
    );

    if (recent >= limits.perAttendeePerDay) {
      return HelpFileOutcome.cases.LimitReached.make({
        limit: "per-attendee",
      });
    }

    const stored = yield* count(
      "select count(*) as total from help_reports where created_at > ?",
      since
    );

    if (stored >= limits.total) {
      return HelpFileOutcome.cases.LimitReached.make({
        limit: "total",
      });
    }

    yield* write(
      `insert into help_reports (${columns}) values (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, null, null)`,
      report.reportId,
      report.emailHash,
      report.test ? 1 : 0,
      report.step,
      report.symptom,
      report.errorText,
      report.os,
      report.redacted ? 1 : 0,
      report.matched,
      now
    );

    if ((yield* storage.alarmAt) === null) {
      yield* armExpiry;
    }

    return HelpFileOutcome.cases.Filed.make({
      report: {
        ...report,
        answer: null,
        answeredAt: null,
        createdAt: now,
      },
    });
  });

  const answerReport = Effect.fn("HelpDesk.answerReport")(
    function* answerReport(reportId: string, text: string) {
      const found = yield* lookup(reportId);

      if (HelpLookup.guards.Missing(found)) {
        return found;
      }

      const now = yield* Clock.currentTimeMillis;

      yield* write(
        "update help_reports set answer = ?, answered_at = ? where id = ?",
        text,
        now,
        reportId
      );

      return HelpLookup.cases.Found.make({
        report: { ...found.report, answer: text, answeredAt: now },
      });
    }
  );

  const listReports = Effect.fn("HelpDesk.listReports")(function* listReports(
    query: typeof HelpListQuery.Type
  ) {
    const since = yield* freshSince;

    const after =
      query.cursor === null
        ? undefined
        : Option.getOrUndefined(decodeCursor(query.cursor));

    const conditions = [
      "created_at > ?",
      ...(query.unansweredOnly ? ["answer is null"] : []),
      ...(query.tests === "include"
        ? []
        : [query.tests === "only" ? "test = 1" : "test = 0"]),
      ...(after === undefined
        ? []
        : ["(created_at < ? or (created_at = ? and id < ?))"]),
    ];

    const page = yield* rows(
      `select ${columns} from help_reports where ${conditions.join(" and ")} order by created_at desc, id desc limit ?`,
      since,
      ...(after === undefined
        ? []
        : [after.createdAt, after.createdAt, after.id]),
      query.limit + 1
    );

    const reports = page.slice(0, query.limit);
    const last = reports.at(-1);

    return {
      cursor:
        page.length > query.limit && last !== undefined
          ? encodeCursor({
              createdAt: last.createdAt,
              id: last.reportId,
            })
          : null,
      reports,
    };
  });

  const expireReports = Effect.gen(function* expireReports() {
    const since = yield* freshSince;

    yield* write("delete from help_reports where created_at <= ?", since);
    yield* armExpiry;
  });

  return {
    alarm: expireReports,
    answer: (reportId: string, text: string) =>
      storage.transaction(answerReport(reportId, text)),
    file: (report: typeof NewHelpReport.Type) =>
      storage.transaction(fileReport(report)),
    find: lookup,
    list: listReports,
  };
});
