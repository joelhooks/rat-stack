import { NodeServices } from "@effect/platform-node";
import { expect, it } from "@effect/vitest";
import { Cursor, MailboxSources } from "@rat-stack/mailwatch";
import type { MailboxPage, Message } from "@rat-stack/mailwatch";
import { Effect, Result, Schema } from "effect";
import * as Arbitrary from "effect/Arbitrary";

import {
  addressList,
  bareAddress,
  gmailMirrorSources,
  openIndex,
} from "../src/index.ts";
import { makeMirror } from "./fixture.ts";
import type { Mirror } from "./fixture.ts";

const [LiveCursor, ReplayCursor] = Cursor.members;

const account = "inbox@example.test";

const now = 1_800_000_000_000;

const withMirror = Effect.fnUntraced(
  function* inMirror<A, E>(
    use: (mirror: Mirror) => Effect.Effect<A, E, MailboxSources>,
    options: { livePageSize?: number; replayPageSize?: number } = {}
  ) {
    const mirror = yield* makeMirror([account]);
    mirror.fresh(account, now);

    return yield* use(mirror).pipe(
      Effect.provide(
        gmailMirrorSources({
          root: mirror.root,
          accounts: [account],
          ...options,
        })
      )
    );
  },
  Effect.scoped,
  Effect.provide(NodeServices.layer)
);

const source = Effect.gen(function* forTestAccount() {
  const sources = yield* MailboxSources;

  return yield* sources.forAccount(account);
});

const live = Effect.fnUntraced(function* listLive(after: string) {
  const mailbox = yield* source;

  return yield* mailbox.listSince(LiveCursor.make({ after }));
});

const ids = (messages: readonly (typeof Message.Type)[]) =>
  messages.map(({ messageId }) => messageId);

const drainLive = Effect.fnUntraced(function* drain(after: string) {
  const seen: string[] = [];
  let cursor = after;

  for (let page = 0; page < 1000; page += 1) {
    const result = yield* live(cursor);
    seen.push(...ids(result.messages));

    if (result.nextCursor === cursor) {
      return { seen, cursor };
    }

    cursor = result.nextCursor;
  }

  throw new Error("live paging did not settle");
});

const drainReplay = Effect.fnUntraced(function* drain(
  since: number,
  between: () => void = () => {}
) {
  const mailbox = yield* source;
  const seen: string[] = [];
  const cursors = new Set<string>();
  let continuation: string | null = null;

  for (let page = 0; page < 1000; page += 1) {
    const result: typeof MailboxPage.Type = yield* mailbox.listSince(
      ReplayCursor.make({ since, continuation })
    );

    seen.push(...ids(result.messages));
    cursors.add(result.nextCursor);

    if (result.continuation === null) {
      return { seen, cursors };
    }

    between();
    ({ continuation } = result);
  }

  throw new Error("replay paging did not settle");
});

it.effect(
  "matches literal body substrings without exposing bodies or reading outside the requested ids",
  () =>
    withMirror((mirror) =>
      Effect.gen(function* literalBody() {
        const literal = 'a"b* OR NEAR(c d)';

        for (const [id, body] of [
          ["literal", `private-canary ${literal.toLowerCase()}`],
          ["other-id", literal],
          ["token-neighbor", "a b OR NEAR c d"],
          ["accent-neighbor", "cafe"],
          ["unicode", "préCAFÉZ"],
          ["substring", "banking"],
        ] as const) {
          mirror.add(account, { id, date: now, body });
        }

        mirror.add(account, {
          id: "hidden",
          date: now,
          labels: "TRASH",
          body: literal,
        });
        const mailbox = yield* source;
        const lookup = mailbox.bodyContains;

        if (!lookup) {
          throw new Error("Fixture mirror did not provide body matching");
        }

        const page = yield* live("0");

        const requested = [
          ...ids(page.messages).filter((id) => id !== "other-id"),
          "hidden",
          "missing",
        ];

        expect(yield* lookup(requested, [literal])).toEqual(["literal"]);
        expect(yield* lookup(requested, ["CAFÉ"])).toEqual(["unicode"]);
        expect(yield* lookup(requested, ["ank"])).toEqual(["substring"]);
        expect(yield* lookup(requested, ["never", "*"])).toEqual(["literal"]);
        expect(JSON.stringify(page)).not.toContain("private-canary");

        mirror.exec(account, "DROP TABLE fts");
        const failure = yield* Effect.flip(lookup(requested, [literal]));
        expect(failure.operation).toBe("bodyContains");
        expect(JSON.stringify(failure)).not.toContain("private-canary");
      })
    )
);

it.effect(
  "marks calendar MIME parts and .ics attachments but not ordinary filenames",
  () =>
    withMirror((mirror) =>
      Effect.gen(function* detectInvites() {
        mirror.add(account, {
          id: "mime",
          date: now,
          parts: [
            { name: "invite.ics", type: "Text/Calendar; method=REQUEST" },
          ],
        });
        mirror.add(account, {
          id: "extension",
          date: now,
          parts: [{ name: "Meeting.ICS", type: "application/ics" }],
        });
        mirror.add(account, {
          id: "ordinary",
          date: now,
          parts: [{ name: "backup.ics.txt", type: "text/plain" }],
        });
        mirror.add(account, { id: "no-parts", date: now });
        const page = yield* live("0");
        expect(
          page.messages.map(({ messageId, invite }) => [
            messageId,
            invite === true,
          ])
        ).toEqual([
          ["mime", true],
          ["extension", true],
          ["ordinary", false],
          ["no-parts", false],
        ]);
      })
    )
);

it.effect(
  "Live returns visible mail in arrival order and advances past hidden mail",
  () =>
    withMirror((mirror) =>
      Effect.gen(function* liveOrder() {
        mirror.add(account, { id: "a", date: now - 5 });
        mirror.add(account, { id: "spam", date: now - 4, labels: "SPAM" });
        mirror.add(account, {
          id: "trash",
          date: now - 4,
          labels: "INBOX TRASH",
        });
        mirror.add(account, { id: "draft", date: now - 4, labels: "DRAFT" });
        mirror.add(account, { id: "gone", date: now - 4, deleted: true });
        const top = mirror.add(account, { id: "b", date: now - 9 });

        const page = yield* live("0");
        expect(ids(page.messages)).toEqual(["a", "b"]);
        expect(page.nextCursor).toBe(String(top));
        expect(page.continuation).toBeNull();
        expect(page.syncedAt).toBe(now);

        mirror.add(account, { id: "hidden-tail", date: now, labels: "SPAM" });
        const tail = yield* live(page.nextCursor);
        expect(tail.messages).toEqual([]);
        expect(Number(tail.nextCursor)).toBe(top + 1);
      })
    )
);

it.effect("an old Gmail date with a new arrival is still new", () =>
  withMirror((mirror) =>
    Effect.gen(function* lateArrival() {
      mirror.add(account, { id: "recent", date: now - 1 });
      const first = yield* live("0");
      mirror.add(account, { id: "backfilled", date: now - 365 * 86_400_000 });
      const second = yield* live(first.nextCursor);
      expect(ids(second.messages)).toEqual(["backfilled"]);
    })
  )
);

it.effect(
  "a refetch or relabel does not arrive again; a rescue from spam does",
  () =>
    withMirror((mirror) =>
      Effect.gen(function* relabels() {
        mirror.add(account, { id: "kept", date: now - 2 });
        mirror.add(account, { id: "caught", date: now - 2, labels: "SPAM" });
        const first = yield* live("0");
        expect(ids(first.messages)).toEqual(["kept"]);

        mirror.relabel(account, "kept", "INBOX STARRED IMPORTANT");
        expect((yield* live(first.nextCursor)).messages).toEqual([]);

        mirror.rescue(account, "caught", "INBOX");
        expect(ids((yield* live(first.nextCursor)).messages)).toEqual([
          "caught",
        ]);
      })
    )
);

it.effect(
  "a full Live page stops at its last row, so a backlog drains in order",
  () =>
    withMirror(
      (mirror) =>
        Effect.gen(function* capped() {
          for (let index = 0; index < 7; index += 1) {
            mirror.add(account, { id: `m${index}`, date: now - index });
          }

          const first = yield* live("0");
          expect(ids(first.messages)).toEqual(["m0", "m1", "m2"]);
          expect(first.nextCursor).toBe("3");
          const { seen, cursor } = yield* drainLive("0");
          expect(seen).toEqual(["m0", "m1", "m2", "m3", "m4", "m5", "m6"]);
          expect(cursor).toBe("7");
        }),
      { livePageSize: 3 }
    )
);

it.effect("messages carry bare senders, parsed recipients and direction", () =>
  withMirror((mirror) =>
    Effect.gen(function* messageFields() {
      mirror.add(account, {
        id: "in",
        thread: "t-in",
        date: now - 3,
        from: '"Billing, Team" <Billing@Example.TEST>',
        to: '"Doe, Jane" <jane@example.test>, ops@example.test, undisclosed-recipients:;',
        subject: "Invoice",
      });
      mirror.add(account, { id: "self", date: now - 2, labels: "SENT INBOX" });
      mirror.add(account, {
        id: "blank",
        date: now - 1,
        from: "",
        to: null,
        subject: null,
      });
      mirror.add(account, {
        id: "nulls",
        thread: null,
        date: null,
        from: null,
      });

      const page = yield* live("0");
      expect(page.messages).toEqual([
        {
          messageId: "in",
          threadId: "t-in",
          from: "billing@example.test",
          to: ["jane@example.test", "ops@example.test"],
          date: now - 3,
          direction: "inbound",
          subject: "Invoice",
        },
        expect.objectContaining({ messageId: "self", direction: "outbound" }),
        expect.objectContaining({
          messageId: "blank",
          from: "",
          to: [],
          subject: "",
        }),
        expect.objectContaining({
          messageId: "nulls",
          threadId: "nulls",
          from: "",
          date: 0,
        }),
      ]);
    })
  )
);

it.effect(
  "replay snapshots at the top, pages in arrival order and ignores later arrivals",
  () =>
    withMirror(
      (mirror) =>
        Effect.gen(function* replaySnapshot() {
          mirror.add(account, { id: "too-old", date: now - 100 });

          for (let index = 0; index < 5; index += 1) {
            mirror.add(account, { id: `r${index}`, date: now - 10 + index });
          }

          mirror.add(account, { id: "late", date: now - 50 });
          mirror.add(account, { id: "draft", date: now - 5, labels: "DRAFT" });
          const end = 8;

          let landed = 0;

          const { seen, cursors } = yield* drainReplay(now - 10, () => {
            landed += 1;
            mirror.add(account, { id: `during-${landed}`, date: now });
          });

          expect(seen).toEqual(["r0", "r1", "r2", "r3", "r4"]);
          expect([...cursors]).toEqual([String(end)]);
          expect(landed).toBeGreaterThan(0);

          const after = yield* drainLive(String(end));
          expect(after.seen).toEqual(
            Array.from({ length: landed }, (_, index) => `during-${index + 1}`)
          );
        }),
      { replayPageSize: 2 }
    )
);

it.effect(
  "repliesIn counts sent mail after the date, even if later trashed, and never drafts",
  () =>
    withMirror((mirror) =>
      Effect.gen(function* replies() {
        mirror.add(account, { id: "ask", thread: "t", date: now - 10 });
        mirror.add(account, {
          id: "before",
          thread: "t",
          date: now - 11,
          labels: "SENT",
        });
        mirror.add(account, {
          id: "draft",
          thread: "t",
          date: now - 5,
          labels: "DRAFT SENT",
        });
        mirror.add(account, {
          id: "trashed",
          thread: "t",
          date: now - 4,
          labels: "SENT TRASH",
        });
        mirror.add(account, {
          id: "deleted",
          thread: "t",
          date: now - 3,
          labels: "SENT",
          deleted: true,
        });
        mirror.add(account, {
          id: "other",
          thread: "u",
          date: now - 2,
          labels: "SENT",
        });
        mirror.add(account, { id: "theirs", thread: "t", date: now - 1 });

        const mailbox = yield* source;
        expect(yield* mailbox.repliesIn("t", now - 10)).toEqual([
          { threadId: "t", date: now - 4, direction: "outbound" },
          { threadId: "t", date: now - 3, direction: "outbound" },
        ]);
        expect(yield* mailbox.repliesIn("none", 0)).toEqual([]);
      })
    )
);

it.effect(
  "freshness is null until the mirror has synced, then milliseconds",
  () =>
    Effect.gen(function* freshness() {
      const mirror = yield* makeMirror([account]);

      yield* Effect.gen(function* syncedAt() {
        expect((yield* live("0")).syncedAt).toBeNull();
        mirror.fresh(account, 1_234_567);
        expect((yield* live("0")).syncedAt).toBe(1_234_567);
        mirror.exec(account, "UPDATE meta SET v = 'soon' WHERE k = 'fresh_at'");
        expect((yield* live("0")).syncedAt).toBeNull();
      }).pipe(
        Effect.provide(
          gmailMirrorSources({ root: mirror.root, accounts: [account] })
        )
      );
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer))
);

it.effect(
  "refuses unconfigured accounts, bad cursors and unmigrated or missing indexes",
  () =>
    withMirror((mirror) =>
      Effect.gen(function* refusals() {
        const sources = yield* MailboxSources;

        const missing = yield* Effect.flip(
          sources.forAccount("other@example.test")
        );

        expect(missing.operation).toBe("listSince");

        for (const bad of ["-1", "1.5", "abc", "1e3", "99999999999999999999"]) {
          const error = yield* Effect.flip(live(bad));
          expect(error._tag).toBe("SourceUnavailable");
          expect(error.operation).toBe("listSince");
        }

        const mailbox = yield* source;

        const garbled = yield* Effect.flip(
          mailbox.listSince(
            ReplayCursor.make({ since: 0, continuation: "{not json" })
          )
        );

        expect(garbled.operation).toBe("listSince");

        mirror.exec(
          account,
          "ALTER TABLE messages RENAME COLUMN arrival_seq TO legacy_seq"
        );
        expect((yield* Effect.flip(live("0"))).operation).toBe("listSince");

        mirror.exec(account, "DROP TABLE messages");
        expect((yield* Effect.flip(mailbox.repliesIn("t", 0))).operation).toBe(
          "repliesIn"
        );
      })
    )
);

it.effect("a path outside the root is never configured", () =>
  Effect.gen(function* traversal() {
    const sources = yield* MailboxSources;

    for (const candidate of [
      "../x@example.test",
      "a/b@example.test",
      "no-at-sign",
      "x@y z",
    ]) {
      expect(
        Result.isFailure(yield* Effect.result(sources.forAccount(candidate)))
      ).toBe(true);
    }
  }).pipe(
    Effect.provide(
      gmailMirrorSources({
        root: "/nonexistent",
        accounts: [
          "../x@example.test",
          "a/b@example.test",
          "no-at-sign",
          "x@y z",
        ],
      })
    )
  )
);

it.effect("a missing index is unavailable, not empty", () =>
  Effect.gen(function* missingFile() {
    const sources = yield* MailboxSources;
    const mailbox = yield* sources.forAccount(account);

    const error = yield* Effect.flip(
      mailbox.listSince(LiveCursor.make({ after: "0", overlapMs: 1 }))
    );

    expect(error.operation).toBe("listSince");
  }).pipe(
    Effect.provide(
      gmailMirrorSources({ root: "/nonexistent", accounts: [account] })
    )
  )
);

it.effect("the adapter's handle cannot write to the mirror", () =>
  Effect.gen(function* readOnly() {
    const mirror = yield* makeMirror([account]);
    mirror.add(account, { id: "a", date: now });
    const database = openIndex(mirror.file(account));

    try {
      expect(() => {
        database.exec("UPDATE messages SET labels = 'TRASH'");
      }).toThrow(/readonly/u);
      expect(() => {
        database.exec("CREATE TABLE intrusion (x)");
      }).toThrow(/readonly/u);
    } finally {
      database.close();
    }
  }).pipe(Effect.scoped, Effect.provide(NodeServices.layer))
);

it.effect("the adapter waits out a brief mirror lock instead of failing", () =>
  Effect.gen(function* busyTimeout() {
    const mirror = yield* makeMirror([account]);
    mirror.add(account, { id: "a", date: now });
    const database = openIndex(mirror.file(account));

    try {
      expect(database.prepare("PRAGMA busy_timeout").get()).toEqual({
        timeout: 10_000,
      });
    } finally {
      database.close();
    }
  }).pipe(Effect.scoped, Effect.provide(NodeServices.layer))
);

it("bareAddress and addressList handle display names, comments and groups", () => {
  expect(bareAddress("Plain@Example.TEST")).toBe("plain@example.test");
  expect(bareAddress('"a@b.test" <real@example.test>')).toBe(
    "real@example.test"
  );
  expect(bareAddress("real@example.test (Some Name)")).toBe(
    "real@example.test"
  );
  expect(bareAddress('"Quoted" real@example.test')).toBe("real@example.test");
  expect(bareAddress("Name <>")).toBe("");
  expect(bareAddress("")).toBe("");
  expect(bareAddress("Mailer Daemon")).toBe("");
  expect(addressList(null)).toEqual([]);
  expect(addressList("  ")).toEqual([]);
  expect(
    addressList(
      '"Last, First" <a@example.test>, (x, y) b@example.test, "q\\"," <c@example.test>'
    )
  ).toEqual(["a@example.test", "b@example.test", "c@example.test"]);
  expect(
    addressList(`${"x".repeat(600)}@example.test, ok@example.test`)
  ).toEqual(["ok@example.test"]);
});

const Visibility = Schema.Literals([
  "INBOX",
  "SPAM",
  "TRASH",
  "DRAFT",
  "deleted",
  "SENT INBOX",
]);

const Mail = Schema.Struct({
  date: Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 1000 })),
  visibility: Visibility,
});

const Mailbox = Schema.Array(Mail).check(Schema.isMaxLength(40));

const PageSize = Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 7 }));

const fill = (mirror: Mirror, mails: readonly (typeof Mail.Type)[]) =>
  mails.map(({ date, visibility }, index) => {
    const id = `p${index}`;
    const labels = visibility === "deleted" ? "INBOX" : visibility;
    mirror.add(account, {
      id,
      date: now - 1000 + date,
      labels,
      deleted: visibility === "deleted",
    });

    return {
      id,
      labels,
      date: now - 1000 + date,
      visible: !["SPAM", "TRASH", "DRAFT", "deleted"].includes(visibility),
    };
  });

it.effect.prop(
  "Live paging yields every visible arrival exactly once, in arrival order, whatever the dates",
  [Arbitrary.schema(Mailbox), Arbitrary.schema(PageSize)],
  ([mails, pageSize]) =>
    withMirror(
      (mirror) =>
        Effect.gen(function* livePaging() {
          const rows = fill(mirror, mails);
          const { seen, cursor } = yield* drainLive("0");
          expect(seen).toEqual(
            rows.filter(({ visible }) => visible).map(({ id }) => id)
          );
          expect(cursor).toBe(String(rows.length));
          expect((yield* drainLive(cursor)).seen).toEqual([]);
        }),
      { livePageSize: pageSize }
    ),
  { arbitrary: { runs: 40 } }
);

it.effect.prop(
  "Replay yields each visible message in the window once, and a relabel storm cannot extend it",
  [
    Arbitrary.schema(Mailbox),
    Arbitrary.schema(PageSize),
    Arbitrary.schema(
      Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 1000 }))
    ),
  ],
  ([mails, pageSize, offset]) =>
    withMirror(
      (mirror) =>
        Effect.gen(function* replayPaging() {
          const rows = fill(mirror, mails);
          const since = now - 1000 + offset;
          let pages = 0;

          const { seen, cursors } = yield* drainReplay(since, () => {
            pages += 1;

            for (const { id, labels } of rows) {
              mirror.relabel(account, id, `${labels} IMPORTANT`);
            }

            mirror.add(account, { id: `new-${pages}`, date: since });
          });

          expect(seen).toEqual(
            rows
              .filter(({ visible, date }) => visible && date >= since)
              .map(({ id }) => id)
          );
          expect([...cursors]).toEqual([String(rows.length)]);
          expect(pages).toBeLessThanOrEqual(Math.ceil(rows.length / pageSize));
        }),
      { replayPageSize: pageSize }
    ),
  { arbitrary: { runs: 40 } }
);
