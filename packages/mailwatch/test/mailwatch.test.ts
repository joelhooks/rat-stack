import { make } from "@alchemy.run/domain/InMemory";
import { NodeServices } from "@effect/platform-node";
import { expect, it } from "@effect/vitest";
import { spockLayer, TraceChecker } from "@rat-stack/spec";
import {
  Deferred,
  Effect,
  Exit,
  Fiber,
  Option,
  Predicate,
  FileSystem,
  Layer,
  Match,
  Ref,
  Result,
  Schema,
  Tracer,
} from "effect";
import * as Arbitrary from "effect/Arbitrary";
import * as TestClock from "effect/testing/TestClock";
import { getPathsFromEvents } from "xstate/graph";

import {
  DisarmWatch,
  Fire,
  InboundNotice,
  mailwatchModel,
  Watches,
  roster,
} from "../src/mailwatch-model.ts";
import {
  DeliveryUnconfirmed,
  LiveCursor,
  MailboxSource,
  Message,
  SourceUnavailable,
} from "../src/ports.ts";
import type { DeliveryReceipt, DeliveryRequest } from "../src/ports.ts";
import { arm, decodeWatch, replay } from "../src/replay.ts";
import { day } from "../src/rules.ts";
import { sqliteMailwatch } from "../src/sqlite.ts";
import { fakeDelivery, fakeMailbox, fakeMailboxes } from "../src/testing.ts";
import { tickAll, tickMachine, tickWatch } from "../src/tick.ts";

const now = 20 * day;

const account = "sample-inbox";

const second = "second-inbox";

const owner = "sample/desk";

const sender = "watcher@example.test";

const watch = { id: "billing", owner, senders: [sender], sources: [account] };

const mail = (
  messageId: string,
  date: number,
  overrides?: Partial<typeof Message.Type>
): typeof Message.Type => ({
  messageId,
  date,
  threadId: "same-thread",
  from: sender,
  to: ["reader@example.test"],
  subject: "Synthetic invoice",
  direction: "inbound",
  ...overrides,
});

type Request = typeof DeliveryRequest.Type;

type BodyLookup = NonNullable<MailboxSource["Service"]["bodyContains"]>;

const setup = Effect.fnUntraced(function* setup(
  order: "arrival" | "timestamp" = "timestamp"
) {
  yield* TestClock.setTime(now);
  const messages = yield* Ref.make<readonly (typeof Message.Type)[]>([]);
  const secondMessages = yield* Ref.make<readonly (typeof Message.Type)[]>([]);
  const synced = yield* Ref.make<number | null>(now);
  const secondSync = yield* Ref.make<number | null>(now);
  const requests: Request[] = [];

  const snapshot = Effect.all({
    messages: Ref.get(messages),
    syncedAt: Ref.get(synced),
  });

  const sources = fakeMailboxes(
    new Map([
      [account, fakeMailbox(snapshot, 2, order)],
      [
        second,
        fakeMailbox(
          Effect.all({
            messages: Ref.get(secondMessages),
            syncedAt: Ref.get(secondSync),
          }),
          2,
          order
        ),
      ],
    ])
  );

  const delivery = fakeDelivery(
    Effect.fn("TestDelivery.send")(function* send(request) {
      requests.push(request);
      yield* Effect.void;

      return { id: "receipt" };
    })
  );

  return {
    messages,
    synced,
    secondMessages,
    secondSync,
    requests,
    sources,
    delivery,
  };
});

const withMemory = <A, E, R>(effect: Effect.Effect<A, E, R>) =>
  effect.pipe(
    Effect.provide(
      mailwatchModel.pipe(Layer.provide(make({ manual: true }).layer))
    )
  );

const decodeLiveJson = Schema.decodeSync(Schema.fromJsonString(LiveCursor));

const sampleCount = Arbitrary.schema(
  Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 6 }))
);

const untilBoundary = Arbitrary.schema(
  Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 5000 }))
);

it.effect.prop(
  "new inbound ids fire in a known thread even if a late backfill is older than the cursor",
  [sampleCount, untilBoundary],
  ([count, late]) =>
    Effect.gen(function* lateReply() {
      const { messages, synced, requests, sources, delivery } = yield* setup();
      const first = mail("known-message", now + 1);
      yield* Effect.gen(function* runTicks() {
        yield* arm(watch);
        yield* Ref.set(messages, [first]);
        yield* TestClock.setTime(now + 10_000);
        yield* Ref.set(synced, now + 10_000);
        yield* tickWatch(watch.id, account);

        const newer = Array.from({ length: count }, (_, index) =>
          mail(`late-${index}`, now + 10_000 - late)
        );

        yield* Ref.set(messages, [
          first,
          mail("sent", now + 2, { direction: "outbound" }),
          mail("stranger", now + 3, { from: "stranger@example.test" }),
          ...newer,
          ...newer,
        ]);
        yield* tickWatch(watch.id, account);
        yield* tickWatch(watch.id, account);
        expect(requests.map(({ refs }) => refs[0])).toEqual([
          "known-message",
          ...newer.map(({ messageId }) => messageId),
        ]);
        expect(requests.map(({ to }) => to)).toEqual(
          Array.from({ length: count + 1 }, () => owner)
        );
      }).pipe(withMemory, Effect.provide([sources, delivery]));
    }),
  { arbitrary: { runs: 16 } }
);

it.effect.prop(
  "matches exact addresses, apex domains and explicit subdomains without folding them together",
  [untilBoundary],
  ([suffix]) =>
    Effect.gen(function* matchSenders() {
      const { messages, requests, sources, delivery } = yield* setup();

      const definition = {
        ...watch,
        senders: [
          `Reader${suffix}@Exact.Test`,
          `@Domain${suffix}.Test`,
          `@*.Tree${suffix}.Test`,
        ],
      };

      const target = now + suffix;
      yield* Effect.gen(function* matchLivePage() {
        yield* arm(definition);
        yield* Ref.set(messages, [
          mail("exact", target, { from: `reader${suffix}@EXACT.TEST` }),
          mail("different-local", target, {
            from: `other${suffix}@exact.test`,
          }),
          mail("domain", target, { from: `any@domain${suffix}.test` }),
          mail("no-local-part", target, { from: `@domain${suffix}.test` }),
          mail("no-at-sign", target, { from: `domain${suffix}.test` }),
          mail("not-subdomain", target, {
            from: `any@sub.domain${suffix}.test`,
          }),
          mail("wildcard", target, { from: `any@deep.sub.tree${suffix}.test` }),
          mail("not-apex", target, { from: `any@tree${suffix}.test` }),
          mail("not-suffix", target, { from: `any@nottree${suffix}.test` }),
          mail("not-lookalike", target, {
            from: `any@sub.tree${suffix}.test.evil.test`,
          }),
          mail("not-inbound", target, {
            from: `any@domain${suffix}.test`,
            direction: "outbound",
          }),
        ]);
        yield* tickWatch(watch.id, account);
        expect(requests.map(({ refs }) => refs[0])).toEqual([
          "exact",
          "domain",
          "wildcard",
        ]);
      }).pipe(withMemory, Effect.provide([sources, delivery]));
    }),
  { arbitrary: { runs: 10 } }
);

it.effect.prop(
  "sees senderless mail in the baseline and on a fresh tick without creating a fire or candidate",
  [untilBoundary, Arbitrary.schema(Schema.Boolean)],
  ([offset, withReplyKey]) =>
    Effect.gen(function* senderless() {
      const { messages, synced, requests, sources, delivery } =
        yield* setup("arrival");

      const definition = { ...watch, overlapMs: 0, staleAfterMs: offset };
      const baseline = mail("senderless-baseline", now, { from: "" });

      const senderlessMail = mail("senderless-live", now + offset, {
        from: "",
      });

      const later = yield* Schema.decodeEffect(Message)(
        withReplyKey
          ? { ...senderlessMail, replyKey: `<message-${offset}@example.test>` }
          : senderlessMail
      );

      expect(later.replyKey).toBe(
        withReplyKey ? `<message-${offset}@example.test>` : undefined
      );
      yield* Ref.set(messages, [baseline]);
      yield* Effect.gen(function* seeWithoutAlert() {
        yield* arm(definition);
        yield* Ref.set(messages, [baseline, later]);
        yield* TestClock.setTime(now + offset * 2);
        yield* Ref.set(synced, now + offset);
        yield* tickWatch(watch.id, account);
        const [entry] = (yield* rosterState).watches;
        expect(entry?.seen).toEqual([baseline.messageId, later.messageId]);
        expect(entry?.accounts[0]).toMatchObject({
          cursor: '{"arrival":2}',
          stale: false,
        });
        expect(entry?.candidates).toEqual([]);
        expect(requests).toEqual([]);
      }).pipe(withMemory, Effect.provide([sources, delivery]));
    }),
  { arbitrary: { runs: 12 } }
);

it.effect.prop(
  "a seeded exact cursor ignores pre-baseline mail and fires post-cursor mail in arrival order regardless of date",
  [untilBoundary],
  ([offset]) =>
    Effect.gen(function* checkArrivalOrder() {
      const { messages, synced, requests, sources, delivery } =
        yield* setup("arrival");

      const definition = { ...watch, overlapMs: 0, replyWithinMs: 40 * day };

      const history = [
        mail("historical", now - 18 * day),
        mail("future-dated-history", now + offset),
        mail("included-in-baseline", now - offset),
      ];

      yield* Ref.set(messages, history);
      yield* Effect.gen(function* runExactTicks() {
        const baseline = yield* arm(definition);
        expect(
          baseline.flatMap(({ fires }) =>
            fires.map(({ request }) => request.refs[0])
          )
        ).toEqual(["included-in-baseline"]);
        yield* TestClock.setTime(now + offset);
        yield* Ref.set(synced, now + offset);
        yield* tickWatch(watch.id, account);
        expect(requests).toEqual([]);

        const arrivals = [
          mail("recent", now + offset),
          mail("delayed", now - 17 * day - offset),
        ];

        yield* Ref.set(messages, [...history, ...arrivals]);
        yield* tickWatch(watch.id, account);
        yield* tickWatch(watch.id, account);
        expect(requests.map(({ refs }) => refs[0])).toEqual([
          "recent",
          "delayed",
        ]);
        expect((yield* rosterState).watches[0]?.accounts[0]?.cursor).toBe(
          '{"arrival":5}'
        );
      }).pipe(withMemory, Effect.provide([sources, delivery]));
    }),
  { arbitrary: { runs: 12 } }
);

it.prop(
  "live accepts an opaque token both without overlap and with explicit zero overlap",
  [untilBoundary, Arbitrary.schema(Schema.Boolean)],
  ([suffix, explicit]) => {
    const cursor = decodeLiveJson(
      explicit
        ? `{"_tag":"Live","after":"opaque-${suffix}","overlapMs":0}`
        : `{"_tag":"Live","after":"opaque-${suffix}"}`
    );

    expect(cursor.after).toBe(`opaque-${suffix}`);
    expect(cursor.overlapMs).toBe(explicit ? 0 : undefined);
  }
);

it.effect.prop(
  "refuses malformed or absent owning desks before storing or delivering",
  [
    Arbitrary.schema(
      Schema.Literals(["", " ", "bad name", "/desk", "Desk!", "absent"])
    ),
  ],
  ([invalid]) =>
    Effect.gen(function* rejects() {
      const { sources, delivery, requests } = yield* setup();

      const candidate =
        invalid === "absent"
          ? { id: watch.id, senders: watch.senders, sources: watch.sources }
          : { ...watch, owner: invalid };

      yield* Effect.gen(function* checkRefusal() {
        expect(Result.isFailure(yield* Effect.result(arm(candidate)))).toBe(
          true
        );
        expect(yield* tickAll()).toEqual([]);
        expect(requests).toEqual([]);
      }).pipe(withMemory, Effect.provide([sources, delivery]));
    }),
  { arbitrary: { runs: 12 } }
);

it.effect.prop(
  "live freshness pages once per transition and stays quiet between transitions",
  [
    Arbitrary.schema(
      Schema.Array(Schema.Boolean).check(Schema.isMaxLength(20))
    ),
  ],
  ([observations]) =>
    Effect.gen(function* staleSequence() {
      const { requests, synced, secondSync, sources, delivery } =
        yield* setup();

      yield* Effect.gen(function* runTicks() {
        yield* arm({
          ...watch,
          sources: [account, second],
          staleAfterMs: 1000,
        });

        const history = [false, ...observations];

        for (const [index, stale] of observations.entries()) {
          const time = now + 1001 + index;
          const before = requests.length;
          yield* TestClock.setTime(time);
          yield* Ref.set(synced, time - (stale ? 1001 : 1000));
          yield* Ref.set(secondSync, time);
          yield* tickAll();

          const expected =
            history[index] === stale
              ? []
              : [
                  {
                    refs: [account],
                    summary: stale
                      ? "Mailbox source stale; check mirror sync"
                      : "Mailbox source recovered",
                  },
                ];

          expect(
            requests
              .slice(before)
              .map(({ refs, summary }) => ({ refs, summary }))
          ).toEqual(expected);
        }

        expect(new Set(requests.map(({ fireId }) => fireId)).size).toBe(
          requests.length
        );
      }).pipe(withMemory, Effect.provide([sources, delivery]));
    }),
  { arbitrary: { runs: 50 } }
);

it.effect.prop(
  "subject selection requires both the sender and any literal term at any position and in any case",
  [sampleCount, Arbitrary.schema(Schema.Boolean)],
  ([length, reversed]) =>
    Effect.gen(function* subjectSelection() {
      const { messages, synced, requests, sources, delivery } = yield* setup();
      const term = `a[${length}].b`;
      const noise = "x".repeat(length);
      const terms = ["absent", term.toUpperCase()];

      const definition = {
        ...watch,
        subjectTerms: reversed ? terms.toReversed() : terms,
      };

      const at = now + 1;

      const matching = [
        term + noise,
        noise + term.toUpperCase() + noise,
        noise + term,
      ].map((subject, index) => mail(`match-${index}`, at, { subject }));

      const expected = matching.map(({ messageId }) => messageId);
      yield* Effect.gen(function* checkSurfaces() {
        yield* arm(definition);
        yield* Ref.set(messages, [
          ...matching,
          mail("wrong-term", at, { subject: `a${length}xb` }),
          mail("wrong-sender", at, {
            from: "other@example.test",
            subject: term,
          }),
        ]);
        yield* TestClock.setTime(at);
        yield* Ref.set(synced, at);
        const history = yield* replay(definition);
        expect(
          history.flatMap(({ fires }) =>
            fires.map(({ request }) => request.refs[0])
          )
        ).toEqual(expected);
        yield* tickWatch(watch.id, account);
        expect(requests.map(({ refs }) => refs[0])).toEqual(expected);
        const preview = yield* arm(definition);
        expect(preview).toEqual(history);
        const [empty] = yield* replay({ ...definition, subjectTerms: [] });
        expect(empty?.fires).toEqual([]);
      }).pipe(withMemory, Effect.provide([sources, delivery]));
    }),
  { arbitrary: { runs: 12 } }
);

it.effect.prop(
  "replay, arm and tick select the same sender AND (subject OR body) rows",
  {
    subjectEnabled: Schema.Boolean,
    bodyEnabled: Schema.Boolean,
    upper: Schema.Boolean,
    suffix: untilBoundary,
  },
  ({ subjectEnabled, bodyEnabled, upper, suffix }) =>
    Effect.gen(function* bodySelection() {
      const { delivery, requests } = yield* setup();
      const term = `x${suffix}-Y`;
      const folded = upper ? term.toUpperCase() : term.toLowerCase();
      const text = `private-canary:${folded}:end`;

      const subjectWatch = subjectEnabled
        ? { ...watch, subjectTerms: [`miss-${suffix}`, term] }
        : watch;

      const definition = bodyEnabled
        ? { ...subjectWatch, bodyTerms: [`miss-${suffix}`, term] as const }
        : subjectWatch;

      const rows = (prefix: string) => [
        mail(`${prefix}-neither`, now),
        mail(`${prefix}-subject`, now, { subject: `prefix ${folded}` }),
        mail(`${prefix}-body`, now),
        mail(`${prefix}-both`, now, { subject: term.toLowerCase() }),
        mail(`${prefix}-stranger`, now, {
          from: "stranger@example.test",
          subject: term,
        }),
        mail(`${prefix}-sent`, now, { direction: "outbound", subject: term }),
      ];

      const messages = yield* Ref.make(rows("history"));
      const batches: (readonly string[])[] = [];

      const bodyFor = (id: string) =>
        id.endsWith("-neither") || id.endsWith("-subject") ? "nothing" : text;

      const bodyContains: BodyLookup = Effect.fnUntraced(
        function* lookup(ids, terms) {
          batches.push(ids);
          yield* Effect.void;

          return ids.filter((id) =>
            terms.some((search) =>
              bodyFor(id).toLowerCase().includes(search.toLowerCase())
            )
          );
        }
      );

      const mailbox = fakeMailbox(
        Effect.all({
          messages: Ref.get(messages),
          syncedAt: Effect.succeed(now),
        }),
        2,
        "arrival"
      );

      const sources = fakeMailboxes(
        new Map([[account, { ...mailbox, bodyContains }]])
      );

      const expected = (prefix: string) => {
        if (subjectEnabled && bodyEnabled) {
          return [`${prefix}-subject`, `${prefix}-body`, `${prefix}-both`];
        }

        if (subjectEnabled) {
          return [`${prefix}-subject`, `${prefix}-both`];
        }

        if (bodyEnabled) {
          return [`${prefix}-body`, `${prefix}-both`];
        }

        return [
          `${prefix}-neither`,
          `${prefix}-subject`,
          `${prefix}-body`,
          `${prefix}-both`,
        ];
      };

      const historicalBatches = [
        ["history-neither", "history-subject"],
        ["history-body", "history-both"],
      ];

      yield* Effect.gen(function* checkSelection() {
        const preview = yield* replay(definition);
        expect(
          preview.flatMap(({ fires }) =>
            fires.flatMap(({ request }) => request.refs.slice(0, 1))
          )
        ).toEqual(expected("history"));
        expect(batches).toEqual(bodyEnabled ? historicalBatches : []);
        const armed = yield* arm(definition);
        expect(armed).toEqual(preview);
        expect(requests).toEqual([]);
        yield* Ref.update(messages, (history) => [...history, ...rows("live")]);
        yield* tickWatch(watch.id, account);
        expect(requests.map(({ refs }) => refs[0])).toEqual(expected("live"));
        expect(batches).toEqual(
          bodyEnabled
            ? [
                ...historicalBatches,
                ...historicalBatches,
                ["live-neither", "live-subject", "live-body", "live-both"],
              ]
            : []
        );
        expect(JSON.stringify({ preview, armed, requests })).not.toContain(
          "private-canary"
        );
      }).pipe(withMemory, Effect.provide([sources, delivery]));
    }),
  { arbitrary: { runs: 24 } }
);

it.effect.prop(
  "a failed body lookup leaves the live cursor and fires untouched until a successful retry",
  { count: sampleCount, failures: sampleCount },
  ({ count, failures }) =>
    Effect.gen(function* retryBodyPage() {
      const { delivery, requests } = yield* setup();
      const messages = yield* Ref.make<readonly (typeof Message.Type)[]>([]);
      const remaining = yield* Ref.make(failures);

      const mailbox = fakeMailbox(
        Effect.all({
          messages: Ref.get(messages),
          syncedAt: Effect.succeed(now),
        }),
        2,
        "arrival"
      );

      const bodyContains: BodyLookup = Effect.fnUntraced(function* lookup(ids) {
        const attempts = yield* Ref.getAndUpdate(
          remaining,
          (value) => value - 1
        );

        if (attempts > 0) {
          return yield* new SourceUnavailable({ operation: "bodyContains" });
        }

        return ids;
      });

      const sources = fakeMailboxes(
        new Map([[account, { ...mailbox, bodyContains }]])
      );

      const incoming = Array.from({ length: count }, (_, index) =>
        mail(`new-${index}`, now)
      );

      yield* Effect.gen(function* checkRecovery() {
        yield* arm({ ...watch, bodyTerms: ["Fictional match"] });
        const watches = yield* Watches;
        const baseline = yield* watches.get(roster);
        yield* Ref.set(messages, incoming);

        for (let attempt = 0; attempt < failures; attempt += 1) {
          const failed = yield* Effect.flip(tickWatch(watch.id, account));
          expect(failed.reason).toBe("source-unavailable");
          expect(yield* watches.get(roster)).toEqual(baseline);
          expect(requests).toEqual([]);
        }

        yield* tickWatch(watch.id, account);
        yield* tickWatch(watch.id, account);
        expect(requests.map(({ refs }) => refs[0])).toEqual(
          incoming.map(({ messageId }) => messageId)
        );
      }).pipe(withMemory, Effect.provide([sources, delivery]));
    }),
  { arbitrary: { runs: 20 } }
);

it.effect(
  "refuses arm, replay and tick when a body watch loses source support",
  () =>
    Effect.gen(function* unsupportedBody() {
      const { sources, delivery, requests } = yield* setup();
      const input = { ...watch, bodyTerms: ["Fictional match"] as const };

      const capable = fakeMailboxes(
        new Map([
          [
            account,
            {
              ...fakeMailbox(
                Effect.succeed({ messages: [], syncedAt: now }),
                2
              ),
              bodyContains: () => Effect.succeed([]),
            },
          ],
        ])
      );

      yield* Effect.gen(function* checkRefusals() {
        const watches = yield* Watches;
        const initial = yield* watches.get(roster);
        expect((yield* Effect.flip(arm(input)))._tag).toBe(
          "BodySearchUnsupported"
        );
        expect((yield* Effect.flip(replay(input)))._tag).toBe(
          "BodySearchUnsupported"
        );
        expect(yield* watches.get(roster)).toEqual(initial);
        yield* arm(input).pipe(Effect.provide(capable));
        const armed = yield* watches.get(roster);
        expect((yield* Effect.flip(tickWatch(watch.id, account))).reason).toBe(
          "body-search-unsupported"
        );
        expect(yield* watches.get(roster)).toEqual(armed);
        expect(requests).toEqual([]);
      }).pipe(withMemory, Effect.provide([sources, delivery]));
    })
);

it.effect("body terms require a nonempty list of nonempty strings", () =>
  Effect.gen(function* invalidBodyTerms() {
    for (const bodyTerms of [[], [""]]) {
      const result = yield* Effect.result(decodeWatch({ ...watch, bodyTerms }));
      expect(Result.isFailure(result)).toBe(true);
    }
  })
);

it.effect.prop(
  "an empty subject term cannot cross the watch decode boundary",
  [sampleCount, Arbitrary.schema(Schema.Boolean)],
  ([length, first]) =>
    Effect.gen(function* emptyTerm() {
      const terms = Array.from({ length }, (_, index) => `term-${index}`);
      const subjectTerms = first ? ["", ...terms] : [...terms, ""];

      const decoded = yield* Effect.result(
        decodeWatch({ ...watch, subjectTerms })
      );

      expect(Result.isFailure(decoded)).toBe(true);
    })
);

it.effect.prop(
  "backstop counts any later outbound reply in the same account and thread up through the check",
  [
    untilBoundary,
    untilBoundary,
    Arbitrary.schema(
      Schema.Literals([
        "at-deadline",
        "before-deadline",
        "after-deadline",
        "at-check",
        "future",
        "same-time",
        "earlier",
        "other-thread",
        "inbound",
      ])
    ),
  ],
  ([window, lag, mode]) =>
    Effect.gen(function* checkBackstop() {
      const {
        messages,
        synced,
        secondMessages,
        secondSync,
        requests,
        sources,
        delivery,
      } = yield* setup();

      yield* Effect.gen(function* runTicks() {
        const definition = {
          ...watch,
          sources: [account, second],
          replyWithinMs: window,
        };

        yield* arm(definition);
        const inboundAt = now + 10_000;
        const deadline = inboundAt + window;
        const checkedAt = deadline + lag;

        const response = mail(
          "reply",
          Match.value(mode).pipe(
            Match.when("earlier", () => inboundAt - 1),
            Match.when("same-time", () => inboundAt),
            Match.when(
              "before-deadline",
              () => inboundAt + Math.min(window, lag)
            ),
            Match.when("after-deadline", () => deadline + Math.ceil(lag / 2)),
            Match.when("at-check", () => checkedAt),
            Match.when("future", () => checkedAt + 1),
            Match.orElse(() => deadline)
          ),
          {
            direction: mode === "inbound" ? "inbound" : "outbound",
            from: "other@example.test",
            threadId: mode === "other-thread" ? "elsewhere" : "same-thread",
          }
        );

        yield* Ref.set(secondMessages, [
          mail("cross-account-reply", deadline, { direction: "outbound" }),
        ]);
        yield* Ref.set(messages, [mail("needs-reply", inboundAt), response]);
        yield* TestClock.setTime(deadline - 1);
        yield* Ref.set(synced, deadline - 1);
        yield* tickWatch(watch.id, account);
        expect(requests).toHaveLength(1);
        yield* TestClock.setTime(checkedAt);
        yield* tickWatch(watch.id, account);
        expect(requests).toHaveLength(1);
        yield* Ref.set(synced, checkedAt);
        yield* Ref.set(secondSync, checkedAt);
        yield* tickWatch(watch.id, account);
        yield* tickWatch(watch.id, account);

        const answered = [
          "before-deadline",
          "at-deadline",
          "after-deadline",
          "at-check",
        ].includes(mode);

        expect(requests).toHaveLength(answered ? 1 : 2);

        if (!answered) {
          expect(requests.at(1)?.summary).toContain("reply deadline");
        }

        const preview = yield* replay(definition);
        expect(
          preview.flatMap(({ fires }) => fires.map(({ notice }) => notice._tag))
        ).toEqual(answered ? ["Inbound"] : ["Inbound", "Unanswered"]);
        expect(yield* arm(definition)).toEqual(preview);
      }).pipe(withMemory, Effect.provide([sources, delivery]));
    }),
  { arbitrary: { runs: 22 } }
);

it.effect.prop(
  "excluded senders never fire and calendar invites only fire inbound",
  {
    offset: untilBoundary,
    exclusion: Schema.Literals(["exact", "domain", "subdomain"]),
  },
  ({ offset, exclusion }) =>
    Effect.gen(function* checkExclusionsAndInvites() {
      const { messages, requests, sources, delivery } = yield* setup();
      const excluded = `billing${offset}@child.example.test`;

      const deny = Match.value(exclusion).pipe(
        Match.when("exact", () => excluded.toUpperCase()),
        Match.when("domain", () => "@CHILD.EXAMPLE.TEST"),
        Match.when("subdomain", () => "@*.EXAMPLE.TEST"),
        Match.exhaustive
      );

      const definition = {
        ...watch,
        senders: [sender, excluded],
        excludeSenders: ["unrelated@example.test", deny],
        replyWithinMs: offset,
      };

      const rows = (prefix: string) => [
        mail(`${prefix}-excluded`, now - offset, { from: excluded }),
        mail(`${prefix}-invite`, now - offset, { invite: true }),
        mail(`${prefix}-normal`, now - offset, { invite: false }),
      ];

      yield* Ref.set(messages, rows("baseline"));

      yield* Effect.gen(function* checkWatches() {
        const preview = yield* replay(definition);
        expect(
          preview.flatMap(({ fires }) =>
            fires.map(({ request, notice }) => [request.refs[0], notice._tag])
          )
        ).toEqual([
          ["baseline-invite", "Inbound"],
          ["baseline-normal", "Inbound"],
          ["baseline-normal", "Unanswered"],
        ]);
        expect(yield* arm(definition)).toEqual(preview);
        yield* Ref.update(messages, (history) => [...history, ...rows("live")]);
        yield* tickWatch(watch.id, account);
        expect(
          requests.map(({ refs, summary }) => [
            refs[0],
            summary.includes("reply deadline"),
          ])
        ).toEqual([
          ["live-invite", false],
          ["live-normal", false],
          ["baseline-normal", true],
          ["live-normal", true],
        ]);
      }).pipe(withMemory, Effect.provide([sources, delivery]));
    }),
  { arbitrary: { runs: 20 } }
);

it.effect(
  "re-arming with an exclusion drops an already tracked backstop candidate",
  () =>
    Effect.gen(function* excludePreviouslyTracked() {
      const { messages, synced, requests, sources, delivery } = yield* setup();
      const definition = { ...watch, replyWithinMs: 10 };
      yield* Ref.set(messages, [mail("tracked", now)]);

      yield* Effect.gen(function* rearmWithExclusion() {
        yield* arm(definition);
        yield* arm({ ...definition, excludeSenders: [sender] });
        yield* TestClock.setTime(now + 10);
        yield* Ref.set(synced, now + 10);
        yield* tickWatch(watch.id, account);
        expect(requests).toEqual([]);
      }).pipe(withMemory, Effect.provide([sources, delivery]));
    })
);

it.effect.prop(
  "replay pages history with an inclusive bounded window and does not deliver or arm",
  [sampleCount],
  ([count]) =>
    Effect.gen(function* checkReplay() {
      const { messages, sources, delivery, requests } = yield* setup();

      const selected = Array.from({ length: count }, (_, index) =>
        mail(`replay-${index}`, now - index)
      );

      yield* Ref.set(messages, [
        mail("too-old", now - 15 * day),
        ...selected,
        ...selected,
        mail("future", now + 1),
      ]);
      yield* Effect.gen(function* runReplay() {
        const history = yield* replay(watch);
        const custom = yield* replay(watch, { since: now, until: now });
        expect(
          history.flatMap(({ fires }) =>
            fires.map(({ request }) => request.refs[0])
          )
        ).toEqual(selected.map(({ messageId }) => messageId));
        expect(
          custom.flatMap(({ fires }) =>
            fires.map(({ request }) => request.refs[0])
          )
        ).toEqual(["replay-0"]);
        expect(yield* tickAll()).toEqual([]);
        expect(requests).toEqual([]);
        yield* arm(watch);
        yield* Ref.set(messages, selected);
        yield* tickAll();
        expect(requests).toEqual([]);
      }).pipe(withMemory, Effect.provide([sources, delivery]));
    }),
  { arbitrary: { runs: 10 } }
);

it.layer(NodeServices.layer)("SQLite restart", (test) => {
  test.effect("keeps a confirmed stale episode across reopen and re-arm", () =>
    Effect.gen(function* restartFreshness() {
      const fs = yield* FileSystem.FileSystem;
      const path = `${yield* fs.makeTempDirectoryScoped()}/state.sqlite`;
      const { synced, sources, delivery, requests } = yield* setup();
      const definition = { ...watch, staleAfterMs: 1000 };

      const liveTick = tickWatch(watch.id, account).pipe(
        Effect.provide([sqliteMailwatch(path), sources, delivery])
      );

      const armWatch = arm(definition).pipe(
        Effect.provide([sqliteMailwatch(path), sources])
      );

      const preview = replay(definition).pipe(Effect.provide(sources));

      yield* armWatch;
      yield* TestClock.setTime(now + 1001);
      yield* liveTick;
      expect(requests.map(({ summary }) => summary)).toEqual([
        "Mailbox source stale; check mirror sync",
      ]);

      expect(yield* Effect.flip(preview)).toMatchObject({
        reason: "source-stale",
      });
      expect(yield* Effect.flip(armWatch)).toMatchObject({
        reason: "source-stale",
      });
      yield* liveTick;
      expect(requests).toHaveLength(1);

      yield* Ref.set(synced, now + 1);
      expect((yield* preview).flatMap(({ fires }) => fires)).toEqual([]);
      expect((yield* armWatch).flatMap(({ fires }) => fires)).toEqual([]);
      expect(requests).toHaveLength(1);
      yield* liveTick;
      yield* liveTick;
      expect(requests.map(({ summary }) => summary)).toEqual([
        "Mailbox source stale; check mirror sync",
        "Mailbox source recovered",
      ]);

      yield* TestClock.setTime(now + 1002);
      yield* liveTick;
      expect(requests.map(({ summary }) => summary)).toEqual([
        "Mailbox source stale; check mirror sync",
        "Mailbox source recovered",
        "Mailbox source stale; check mirror sync",
      ]);
      expect(new Set(requests.map(({ fireId }) => fireId)).size).toBe(3);
    })
  );

  test.effect.prop(
    "redelivers the same fire after an ambiguous crash, then advances once and never resends after confirmation",
    [Arbitrary.schema(Schema.Boolean), sampleCount],
    ([applied, count]) =>
      Effect.gen(function* restart() {
        const fs = yield* FileSystem.FileSystem;
        const path = `${yield* fs.makeTempDirectoryScoped()}/state.sqlite`;

        const { messages, synced, sources, delivery, requests } =
          yield* setup();

        const crash = fakeDelivery(
          Effect.fn("TestDelivery.crash")(function* crashSend(request) {
            if (applied) {
              requests.push(request);
            }

            return yield* new DeliveryUnconfirmed({
              disposition: applied ? "unknown" : "not-sent",
            });
          })
        );

        yield* arm(watch).pipe(
          Effect.provide([sqliteMailwatch(path), sources])
        );

        const arrives = Array.from({ length: count }, (_, index) =>
          mail(`new-${index}`, now + 1)
        );

        yield* Ref.set(messages, arrives);
        yield* TestClock.setTime(now + 2);
        yield* Ref.set(synced, now + 2);

        const failed = yield* tickWatch(watch.id, account).pipe(
          Effect.result,
          Effect.provide([sqliteMailwatch(path), sources, crash])
        );

        expect(Result.isFailure(failed)).toBe(true);
        const read = Watches.use((watches) => watches.get(roster));
        const cut = yield* read.pipe(Effect.provide(sqliteMailwatch(path)));
        const [entry] = cut.watches;
        expect(entry?.pending).toHaveLength(count);
        expect(entry?.accounts[0]?.cursor).toBe(String(now));

        const busy = yield* Effect.flip(arm(watch)).pipe(
          Effect.provide([sqliteMailwatch(path), sources])
        );

        expect(busy._tag).toBe("WatchBusy");

        const disarm = Watches.use((watches) =>
          watches.send(roster, new DisarmWatch({ id: watch.id }))
        );

        const cannotDisarm = yield* Effect.flip(disarm).pipe(
          Effect.provide(sqliteMailwatch(path))
        );

        expect(cannotDisarm._tag).toBe("WatchBusy");

        for (let kick = 0; kick < 2; kick += 1) {
          yield* tickWatch(watch.id, account).pipe(
            Effect.provide([sqliteMailwatch(path), sources, delivery])
          );
        }

        const final = yield* read.pipe(Effect.provide(sqliteMailwatch(path)));
        expect(final.watches[0]?.accounts[0]?.cursor).toBe(String(now + 2));
        expect(final.watches[0]?.pending).toEqual([]);
        expect(requests.map(({ refs }) => refs[0])).toEqual(
          applied
            ? ["new-0", ...arrives.map(({ messageId }) => messageId)]
            : arrives.map(({ messageId }) => messageId)
        );
        expect(new Set(requests.map(({ fireId }) => fireId)).size).toBe(count);
      }),
    { arbitrary: { runs: 10 } }
  );
});

it.effect(
  "records a stale/stale/recovered sequence and a failed delivery span with no private values",
  () =>
    Effect.gen(function* telemetry() {
      const { messages, synced, sources } = yield* setup();
      const spans: Tracer.Span[] = [];

      const recording = Tracer.make({
        span(options) {
          const span = Tracer.nativeTracer.span(options);
          spans.push(span);

          return span;
        },
      });

      const refusal = fakeDelivery(
        Effect.fn("TestDelivery.refuse")(function* refuse() {
          return yield* new DeliveryUnconfirmed({ disposition: "not-sent" });
        })
      );

      yield* Effect.gen(function* traceTicks() {
        yield* arm({ ...watch, staleAfterMs: 10 });
        yield* Ref.set(messages, [mail("private-id", now + 1)]);
        yield* TestClock.setTime(now + 11);
        yield* Effect.result(tickWatch(watch.id, account));
        yield* Effect.result(tickWatch(watch.id, account));
        yield* Ref.set(synced, now + 11);
        yield* Effect.result(tickWatch(watch.id, account));
      }).pipe(
        withMemory,
        Effect.provide([sources, refusal]),
        Effect.provideService(Tracer.Tracer, recording)
      );
      expect(
        spans.flatMap(({ name, attributes }) =>
          name === "Mailwatch.stage" ? [attributes.get("outcome")] : []
        )
      ).toEqual(["stale", "stale", "recovered"]);
      const failed = spans.find(({ name }) => name === "Mailwatch.deliver");
      expect(
        failed?.status._tag === "Ended" && Exit.isFailure(failed.status.exit)
      ).toBe(true);

      const recorded = JSON.stringify(
        spans.map(({ name, attributes }) => [name, [[...attributes]]])
      );

      for (const value of [
        "private-id",
        "Synthetic invoice",
        "same-thread",
        sender,
        owner,
        account,
      ]) {
        expect(recorded).not.toContain(value);
      }
    })
);

it.layer(Layer.merge(NodeServices.layer, spockLayer))(
  "Spock conformance",
  (test) => {
    test.effect(
      "accepts a durable restart and rejects a changed key or lost pending record",
      () =>
        Effect.gen(function* traceRestart() {
          const fs = yield* FileSystem.FileSystem;

          const spec = yield* fs.readFileString(
            `${import.meta.dirname}/../spec/Mailwatch.spock`
          );

          const store = sqliteMailwatch(
            `${yield* fs.makeTempDirectoryScoped()}/trace.sqlite`
          );

          const { messages, synced, requests, sources, delivery } =
            yield* setup();

          const read = Watches.use((watches) => watches.get(roster));

          const cursor = (token: string | undefined) =>
            Number(token === String(now + 2));

          const crash = fakeDelivery(
            Effect.fn("TestDelivery.crashAfterApply")(
              function* crashAfterApply(request) {
                requests.push(request);

                return yield* new DeliveryUnconfirmed({
                  disposition: "unknown",
                });
              }
            )
          );

          yield* arm(watch).pipe(Effect.provide([store, sources]));
          yield* Ref.set(messages, [mail("protocol-message", now + 1)]);
          yield* TestClock.setTime(now + 2);
          yield* Ref.set(synced, now + 2);

          const failed = yield* tickWatch(watch.id, account).pipe(
            Effect.result,
            Effect.provide([store, sources, crash])
          );

          expect(Result.isFailure(failed)).toBe(true);
          const before = yield* read.pipe(Effect.provide(store));
          const pending = before.watches[0]?.pending[0]?.request.fireId;
          const first = requests[0]?.fireId;
          expect(pending).toBeDefined();
          expect(pending).toBe(first);
          const afterRestart = yield* read.pipe(Effect.provide(store));
          const alive = afterRestart.watches[0]?.pending.length === 1;
          yield* tickWatch(watch.id, account).pipe(
            Effect.provide([store, sources, delivery])
          );
          const final = yield* read.pipe(Effect.provide(store));
          const keys = new Set(requests.map(({ fireId }) => fireId));

          const start = [
            {
              state: { online: true, pending: false, cursor: 0, deliveries: 0 },
            },
            {
              action: "stage",
              state: {
                pending: pending !== undefined,
                cursor: cursor(before.watches[0]?.accounts[0]?.cursor),
              },
            },
            {
              action: "deliver",
              state: { deliveries: Number(first !== undefined), keys: [1] },
            },
          ];

          const end = [
            {
              action: "deliver",
              state: {
                deliveries: requests.length,
                keys: Array.from(keys, (_, index) => index + 1),
              },
            },
            {
              action: "confirm",
              state: { pending: final.watches[0]?.pending.length !== 0 },
            },
            {
              action: "advance",
              state: { cursor: cursor(final.watches[0]?.accounts[0]?.cursor) },
            },
          ];

          const middle = [
            { action: "crash", state: { online: false, pending: alive } },
            { action: "restart", state: { online: true } },
          ];

          const trace = Effect.fnUntraced(function* traceRows(
            rows: readonly object[]
          ) {
            const checker = yield* TraceChecker;

            return yield* checker.trace({
              budget: "10 seconds",
              spec,
              module: "Mailwatch",
              model: "safe",
              trace: rows.map((row) => JSON.stringify(row)).join("\n"),
            });
          });

          expect((yield* trace([...start, ...middle, ...end])).kind).toBe(
            "matched"
          );
          expect(
            (yield* trace([
              ...start,
              ...middle,
              { action: "deliver", state: { deliveries: 2, keys: [1, 2] } },
            ])).kind
          ).toBe("diverged");
          expect(
            (yield* trace([
              ...start,
              { action: "crash", state: { online: false, pending: false } },
            ])).kind
          ).toBe("diverged");
        })
    );
  }
);

it.effect(
  "refuses invalid or stale replays and stops delivering after disarm",
  () =>
    Effect.gen(function* replayAndDisarm() {
      const { messages, synced, requests, sources, delivery } = yield* setup();
      yield* Effect.gen(function* refusals() {
        const malformed = yield* Effect.flip(replay({ ...watch, owner: "" }));
        expect(Schema.isSchemaError(malformed)).toBe(true);
        expect(
          yield* Effect.flip(replay(watch, { since: now, until: now - 1 }))
        ).toMatchObject({ reason: "invalid-window" });
        expect(
          yield* Effect.flip(replay({ ...watch, sources: ["missing"] }))
        ).toMatchObject({ operation: "listSince" });
        expect(
          yield* Effect.flip(arm({ ...watch, sources: ["missing"] }))
        ).toMatchObject({ operation: "listSince" });
        yield* Ref.set(synced, now - 7_200_001);
        expect(yield* Effect.flip(arm(watch))).toMatchObject({
          reason: "source-stale",
        });
        expect(yield* Effect.flip(replay(watch))).toMatchObject({
          reason: "source-stale",
        });
        expect(yield* tickAll()).toEqual([]);
        yield* Ref.set(synced, now);
        yield* arm(watch);
        const watches = yield* Watches;
        yield* watches.send(roster, new DisarmWatch({ id: watch.id }));
        yield* Ref.set(messages, [mail("disarmed", now + 1)]);
        yield* TestClock.setTime(now + 1);
        yield* Ref.set(synced, now + 1);
        expect(yield* tickAll()).toEqual([]);
        expect(requests).toEqual([]);
      }).pipe(withMemory, Effect.provide([sources, delivery]));
    })
);

it.effect(
  "refuses a missing watch instead of reporting a successful tick",
  () =>
    Effect.gen(function* missingWatch() {
      const { sources, delivery, requests } = yield* setup();

      const failure = yield* Effect.flip(tickWatch(watch.id, account)).pipe(
        withMemory,
        Effect.provide([sources, delivery])
      );

      expect(failure.reason).toBe("watch-changed");
      expect(requests).toEqual([]);
    })
);

it.effect(
  "preserves source errors in the fake and sends a stale alarm on a failed live read",
  () =>
    Effect.gen(function* failedLive() {
      const { delivery, requests } = yield* setup();
      const outage = new SourceUnavailable({ operation: "listSince" });
      const failed = fakeMailbox(Effect.fail(outage), 2);
      expect(
        yield* Effect.flip(
          failed.listSince(
            LiveCursor.make({ after: String(now), overlapMs: 1000 })
          )
        )
      ).toBe(outage);
      expect(yield* Effect.flip(failed.repliesIn("same-thread", now))).toBe(
        outage
      );

      const healthy = fakeMailbox(
        Effect.succeed({ messages: [], syncedAt: now }),
        2
      );

      const sources = fakeMailboxes(
        new Map([
          [
            account,
            MailboxSource.of({
              listSince: Effect.fn("TestMailbox.listSince")((cursor) =>
                Predicate.isTagged(cursor, "Live")
                  ? failed.listSince(cursor)
                  : healthy.listSince(cursor)
              ),
              repliesIn: healthy.repliesIn,
            }),
          ],
        ])
      );

      yield* Effect.gen(function* runLiveFailure() {
        yield* arm(watch);
        const failure = yield* Effect.flip(tickWatch(watch.id, account));
        expect(failure.reason).toBe("source-unavailable");
        expect(requests).toHaveLength(1);
        expect(requests[0]?.summary).toContain("stale");
      }).pipe(withMemory, Effect.provide([sources, delivery]));
    })
);

it.effect(
  "refuses to arm over a competing revision and disarms only the selected watch",
  () =>
    Effect.gen(function* competingRevision() {
      const { sources, delivery, requests } = yield* setup();
      const other = { ...watch, id: "other", owner: "other/desk" };
      yield* Effect.gen(function* raceRearm() {
        const watches = yield* Watches;
        yield* arm(watch);
        yield* arm(other);
        const disarm = watches.send(roster, new DisarmWatch({ id: watch.id }));

        const healthy = fakeMailbox(
          Effect.succeed({ messages: [], syncedAt: now }),
          2
        );

        const raced = fakeMailboxes(
          new Map([
            [
              account,
              MailboxSource.of({
                listSince: Effect.fn("TestMailbox.listSince")((cursor) =>
                  disarm.pipe(
                    Effect.orDie,
                    Effect.andThen(healthy.listSince(cursor))
                  )
                ),
                repliesIn: healthy.repliesIn,
              }),
            ],
          ])
        );

        const failure = yield* Effect.flip(
          arm({ ...watch, owner: "changed/desk" })
        ).pipe(Effect.provide(raced));

        expect(failure._tag).toBe("WatchChanged");
        const state = yield* watches.get(roster);
        expect(
          state.watches.map(({ watch: definition, active }) => [
            definition.id,
            definition.owner,
            active,
          ])
        ).toEqual([
          [watch.id, owner, false],
          [other.id, other.owner, true],
        ]);
        expect(requests).toEqual([]);
      }).pipe(withMemory, Effect.provide([sources, delivery]));
    })
);

it.effect(
  "returns a typed failure if rearm races the live read or disarm races the pending read",
  () =>
    Effect.gen(function* concurrentRevision() {
      const { sources, delivery, requests } = yield* setup();
      yield* Effect.gen(function* raceReads() {
        const watches = yield* Watches;
        yield* arm(watch);
        const disarm = watches.send(roster, new DisarmWatch({ id: watch.id }));

        const healthy = fakeMailbox(
          Effect.succeed({ messages: [], syncedAt: now }),
          2
        );

        const raced = fakeMailboxes(
          new Map([
            [
              account,
              MailboxSource.of({
                listSince: Effect.fn("TestMailbox.listSince")((cursor) =>
                  arm({ ...watch, owner: "replacement/desk" }).pipe(
                    Effect.provideService(Watches, watches),
                    Effect.provide(sources),
                    Effect.orDie,
                    Effect.andThen(healthy.listSince(cursor))
                  )
                ),
                repliesIn: healthy.repliesIn,
              }),
            ],
          ])
        );

        const duringStage = yield* Effect.flip(
          tickWatch(watch.id, account)
        ).pipe(Effect.provide(raced));

        expect(duringStage.reason).toBe("watch-changed");
        expect((yield* watches.get(roster)).watches[0]?.active).toBe(true);
        const reads = yield* Ref.make(0);

        const racingGet: typeof watches.get = Effect.fn("TestWatch.get")(
          function* get(id) {
            const read = yield* Ref.updateAndGet(reads, (count) => count + 1);

            if (read === 3) {
              yield* disarm.pipe(Effect.orDie);
            }

            return yield* watches.get(id);
          }
        );

        const duringPending = yield* Effect.flip(
          tickWatch(watch.id, account)
        ).pipe(Effect.provideService(Watches, { ...watches, get: racingGet }));

        expect(duringPending.reason).toBe("watch-changed");
        expect(requests).toEqual([]);
      }).pipe(withMemory, Effect.provide([sources, delivery]));
    })
);

it.effect(
  "returns a typed failure if the reply lookup races a newer revision",
  () =>
    Effect.gen(function* concurrentBackstop() {
      const { messages, synced, sources, delivery, requests } = yield* setup();
      const definition = { ...watch, replyWithinMs: 2 };
      yield* Effect.gen(function* raceLookup() {
        const watches = yield* Watches;
        yield* Ref.set(messages, [mail("candidate", now)]);
        yield* arm(definition);
        yield* TestClock.setTime(now + 2);

        const healthy = fakeMailbox(
          Effect.succeed({ messages: [], syncedAt: now + 2 }),
          2
        );

        const raced = fakeMailboxes(
          new Map([
            [
              account,
              MailboxSource.of({
                listSince: Effect.fn("TestMailbox.listSince")((cursor) =>
                  healthy.listSince(cursor).pipe(
                    Effect.map((page) => ({
                      ...page,
                      nextCursor: String(now),
                    }))
                  )
                ),
                repliesIn: Effect.fn("TestMailbox.repliesIn")(() =>
                  arm({ ...definition, owner: "replacement/desk" }).pipe(
                    Effect.provideService(Watches, watches),
                    Effect.provide(sources),
                    Effect.orDie,
                    Effect.as([])
                  )
                ),
              }),
            ],
          ])
        );

        yield* Ref.set(synced, now + 2);

        const duringBackstop = yield* Effect.flip(
          tickWatch(watch.id, account)
        ).pipe(Effect.provide(raced));

        expect(duringBackstop.reason).toBe("watch-changed");
        expect(requests).toEqual([]);
      }).pipe(withMemory, Effect.provide([sources, delivery]));
    })
);

it.effect(
  "keeps an unanswered candidate when reply lookup fails and checks it again after recovery",
  () =>
    Effect.gen(function* failedReplies() {
      const { messages, synced, sources, delivery, requests } = yield* setup();
      yield* Effect.gen(function* retryLookup() {
        yield* Ref.set(messages, [mail("retry-candidate", now)]);
        yield* arm({ ...watch, replyWithinMs: 2 });
        yield* TestClock.setTime(now + 2);
        yield* Ref.set(synced, now + 2);

        const healthy = fakeMailbox(
          Effect.succeed({ messages: [], syncedAt: now + 2 }),
          2
        );

        const failed = fakeMailbox(
          Effect.fail(new SourceUnavailable({ operation: "repliesIn" })),
          2
        );

        const outage = fakeMailboxes(
          new Map([
            [
              account,
              MailboxSource.of({
                listSince: healthy.listSince,
                repliesIn: failed.repliesIn,
              }),
            ],
          ])
        );

        const failure = yield* Effect.flip(tickWatch(watch.id, account)).pipe(
          Effect.provide(outage)
        );

        expect(failure.reason).toBe("reply-lookup-unavailable");
        expect(requests).toEqual([]);
        yield* tickWatch(watch.id, account);
        yield* tickWatch(watch.id, account);
        expect(requests).toHaveLength(1);
        expect(requests[0]?.summary).toContain("reply deadline");
        expect(requests[0]?.refs[0]).toBe("retry-candidate");
      }).pipe(withMemory, Effect.provide([sources, delivery]));
    })
);

it.layer(NodeServices.layer)("SQLite invocation custody", (test) => {
  test.effect(
    "reports a missing parent as a typed open error and refuses an overlapping tick",
    () =>
      Effect.gen(function* lockCustody() {
        const fs = yield* FileSystem.FileSystem;
        const folder = yield* fs.makeTempDirectoryScoped();
        const { sources, delivery, requests } = yield* setup();
        const missing = sqliteMailwatch(`${folder}/missing/watch.sqlite`);

        const openFailure = yield* Effect.flip(
          arm(watch).pipe(Effect.provide([missing, sources]))
        );

        expect(openFailure).toMatchObject({ operation: "open" });
        const path = `${folder}/watch.sqlite`;
        const ready = yield* Deferred.make<boolean>();
        const release = yield* Deferred.make<boolean>();

        const first = yield* Effect.gen(function* holdInvocation() {
          yield* arm(watch);
          yield* Deferred.succeed(ready, true);
          yield* Deferred.await(release);
          yield* tickAll();
        }).pipe(
          Effect.provide([sqliteMailwatch(path), sources, delivery]),
          Effect.forkScoped
        );

        yield* Deferred.await(ready);

        const concurrent = yield* Effect.flip(
          tickAll().pipe(
            Effect.provide([sqliteMailwatch(path), sources, delivery])
          )
        );

        expect(concurrent).toMatchObject({ operation: "lock" });
        expect(requests).toEqual([]);
        yield* Deferred.succeed(release, true);
        yield* Fiber.join(first);

        const after = yield* tickAll().pipe(
          Effect.provide([sqliteMailwatch(path), sources, delivery])
        );

        expect(after).toHaveLength(1);
      })
  );
});

const rosterState = Watches.use((watches) => watches.get(roster));

it.effect.prop(
  "a changed sender baselines matching history without forgetting seen ids",
  [untilBoundary],
  ([offset]) =>
    Effect.gen(function* changedSender() {
      const { messages, synced, sources, delivery, requests } = yield* setup();
      const nextSender = "alternate@example.test";
      yield* Effect.gen(function* changeDefinition() {
        yield* arm(watch);
        const known = mail("seen-id", now + offset);

        const oldMatch = mail("new-query-old-mail", now + offset, {
          from: nextSender,
        });

        yield* Ref.set(messages, [known, oldMatch]);
        yield* TestClock.setTime(now + offset);
        yield* Ref.set(synced, now + offset);
        yield* tickWatch(watch.id, account);
        yield* arm({ ...watch, senders: [nextSender] });

        const fresh = mail("new-query-new-mail", now + offset + 1, {
          from: nextSender,
        });

        yield* Ref.set(messages, [
          { ...known, from: nextSender },
          oldMatch,
          fresh,
        ]);
        yield* TestClock.setTime(now + offset + 1);
        yield* Ref.set(synced, now + offset + 1);
        yield* tickWatch(watch.id, account);
        expect(requests.map(({ refs }) => refs[0])).toEqual([
          known.messageId,
          fresh.messageId,
        ]);
        expect((yield* rosterState).watches[0]?.seen).toEqual([
          known.messageId,
          oldMatch.messageId,
          fresh.messageId,
        ]);
      }).pipe(withMemory, Effect.provide([sources, delivery]));
    }),
  { arbitrary: { runs: 12 } }
);

it.effect.prop(
  "the baseline covers live overlap even when the mirror watermark lags the clock",
  [untilBoundary],
  ([lag]) =>
    Effect.gen(function* quietBaseline() {
      const { messages, synced, sources, delivery, requests } = yield* setup();
      const overlapMs = 15 * day;
      const watermark = now - lag;
      const oldMatch = mail("overlap-edge-history", watermark - overlapMs);
      yield* Ref.set(messages, [oldMatch]);
      yield* Ref.set(synced, watermark);
      yield* Effect.gen(function* quietFirstTick() {
        yield* arm({ ...watch, overlapMs, replyWithinMs: overlapMs + day });
        yield* tickWatch(watch.id, account);
        expect((yield* rosterState).watches[0]?.seen).toContain(
          oldMatch.messageId
        );
        expect(requests).toEqual([]);
      }).pipe(withMemory, Effect.provide([sources, delivery]));
    }),
  { arbitrary: { runs: 12 } }
);

it.effect(
  "re-arm seeds a fresh token even when the previous cursor predates the replay window",
  () =>
    Effect.gen(function* rebaseDormantCursor() {
      const { messages, synced, sources, delivery, requests } = yield* setup();
      yield* Effect.gen(function* rebase() {
        yield* arm(watch);
        const historical = mail("before-replay-window", now + 1);
        yield* Ref.set(messages, [historical]);
        yield* Ref.set(synced, now + 16 * day);
        yield* TestClock.setTime(now + 16 * day);
        yield* arm(watch);
        yield* tickWatch(watch.id, account);
        expect(requests).toEqual([]);
        expect((yield* rosterState).watches[0]?.accounts[0]?.cursor).toBe(
          String(now + 16 * day)
        );
      }).pipe(withMemory, Effect.provide([sources, delivery]));
    })
);

const operation = Schema.Literals([
  "arm",
  "rearm",
  "disarm",
  "tick",
  "replay",
  "restart",
]);

const operationHistory = Arbitrary.schema(
  Schema.Array(operation).check(Schema.isMinLength(1), Schema.isMaxLength(12))
);

const expectNoBackstop = (
  accounts: readonly { readonly fires: readonly (typeof Fire.Type)[] }[]
) =>
  Effect.sync(() => {
    expect(
      accounts.flatMap(({ fires }) => fires.map(({ notice }) => notice._tag))
    ).not.toContain("Unanswered");
  });

it.layer(NodeServices.layer)("baseline persistence", (test) => {
  test.effect.prop(
    "no-deadline histories never produce Unanswered and preserve seen IDs across SQLite restarts",
    [operationHistory, untilBoundary],
    ([steps, age]) =>
      Effect.gen(function* monotoneSeen() {
        const fs = yield* FileSystem.FileSystem;
        const path = `${yield* fs.makeTempDirectoryScoped()}/history.sqlite`;

        const { messages, synced, sources, delivery, requests } =
          yield* setup();

        const alternate = { ...watch, senders: ["alternate@example.test"] };
        const store = () => sqliteMailwatch(path);
        const seeded = mail("seed", now - day - age);

        yield* Ref.set(messages, [seeded]);
        yield* replay(watch).pipe(
          Effect.provide(sources),
          Effect.tap(expectNoBackstop)
        );
        yield* arm(watch).pipe(
          Effect.provide([store(), sources]),
          Effect.tap(expectNoBackstop)
        );
        const seen = new Set([seeded.messageId]);
        const history: readonly (typeof operation.Type)[] = ["tick", ...steps];

        for (const [index, action] of history.entries()) {
          const timestamp = now + (index + 1) * day;
          yield* TestClock.setTime(timestamp);
          yield* Ref.set(synced, timestamp);

          const entry = mail(`next-${index}`, timestamp, {
            from: index % 2 === 0 ? sender : "alternate@example.test",
          });

          yield* Ref.update(messages, (prior) => [...prior, entry]);
          yield* Match.value(action).pipe(
            Match.when("arm", () =>
              arm(watch).pipe(
                Effect.provide([store(), sources]),
                Effect.tap(expectNoBackstop),
                Effect.asVoid
              )
            ),
            Match.when("rearm", () =>
              arm(alternate).pipe(
                Effect.provide([store(), sources]),
                Effect.tap(expectNoBackstop),
                Effect.asVoid
              )
            ),
            Match.when("disarm", () =>
              Watches.use((watches) =>
                watches.send(roster, new DisarmWatch({ id: watch.id }))
              ).pipe(Effect.provide(store()), Effect.asVoid)
            ),
            Match.when("tick", () =>
              tickAll().pipe(
                Effect.provide([store(), sources, delivery]),
                Effect.asVoid
              )
            ),
            Match.when("replay", () =>
              replay(alternate).pipe(
                Effect.provide(sources),
                Effect.tap(expectNoBackstop),
                Effect.asVoid
              )
            ),
            Match.when("restart", () =>
              rosterState.pipe(Effect.provide(store()), Effect.asVoid)
            ),
            Match.exhaustive
          );
          const state = yield* rosterState.pipe(Effect.provide(store()));
          const [current] = state.watches;
          expect(current?.seen).toEqual(expect.arrayContaining([...seen]));
          expect(current?.candidates).toEqual([]);
          expect(
            requests.some(({ summary }) => summary.includes("reply deadline"))
          ).toBe(false);

          for (const id of current?.seen ?? []) {
            seen.add(id);
          }
        }
      }),
    { arbitrary: { runs: 30 } }
  );

  test.effect.prop(
    "replay does not change any stored cursor, seen ID, or pending fire",
    [
      untilBoundary,
      Arbitrary.schema(Schema.Boolean),
      Arbitrary.schema(Schema.Boolean),
    ],
    ([offset, related, custom]) =>
      Effect.gen(function* dryReplay() {
        const fs = yield* FileSystem.FileSystem;
        const path = `${yield* fs.makeTempDirectoryScoped()}/replay.sqlite`;
        const { messages, synced, sources, requests } = yield* setup();
        const other = { ...watch, id: "other-watch" };
        const store = () => sqliteMailwatch(path);
        yield* arm(watch).pipe(Effect.provide([store(), sources]));
        yield* arm(other).pipe(Effect.provide([store(), sources]));
        const inbound = mail("pending-dry-replay", now + offset);
        yield* Ref.set(messages, [inbound]);
        yield* TestClock.setTime(now + offset);
        yield* Ref.set(synced, now + offset);

        const refusal = fakeDelivery(
          Effect.fn("TestDelivery.notSent")(function* notSent() {
            return yield* new DeliveryUnconfirmed({ disposition: "not-sent" });
          })
        );

        const failed = yield* Effect.flip(tickWatch(watch.id, account)).pipe(
          Effect.provide([store(), sources, refusal])
        );

        expect(failed.reason).toBe("delivery-unconfirmed");
        const before = yield* rosterState.pipe(Effect.provide(store()));
        expect(before.watches).toHaveLength(2);
        expect(before.watches[0]?.pending).toHaveLength(1);

        const candidate = related
          ? watch
          : { ...watch, id: "unrelated", sources: [second] };

        const window = custom ? { since: now, until: now + offset } : undefined;

        const previewResult = yield* replay(candidate, window).pipe(
          Effect.provide([store(), sources, refusal]),
          Effect.result
        );

        expect(Result.isFailure(previewResult)).toBe(!related && custom);
        const after = yield* rosterState.pipe(Effect.provide(store()));
        expect(JSON.stringify(after)).toBe(JSON.stringify(before));
        expect(requests).toEqual([]);
      }),
    { arbitrary: { runs: 12 } }
  );
});

const done = (
  state: keyof typeof tickMachine.states,
  output?: typeof Fire.Type | typeof DeliveryReceipt.Type | Option.Option<never>
) => ({
  type: "xstate.done.actor",
  actorId: tickMachine.states[state]?.invoke[0]?.id ?? "missing",
  output,
});

it.effect(
  "replays the graph's late-arrival path against two ticks and an overlapping retry",
  () =>
    Effect.gen(function* modelLateArrival() {
      const late = mail("model-late", now - 1);
      const target = { id: watch.id, account };

      const request = {
        to: owner,
        fireId: "example-fire",
        summary: "Synthetic inbound",
        refs: [late.messageId],
      };

      const fire = Fire.make({
        account,
        request,
        notice: InboundNotice.make({
          messageId: late.messageId,
          threadId: late.threadId,
        }),
      });

      const history: { type: string }[] = [
        done("readingAndStaging", Option.none()),
        done("readingPending", fire),
        done("sending", { id: "receipt" }),
        done("confirming"),
        done("readingPending"),
        done("advancing"),
      ];

      const paths = getPathsFromEvents(tickMachine, history, {
        input: target,
        limit: 8,
        stopWhen: ({ status }) => status === "done",
      });

      expect(paths).toHaveLength(1);
      const [path] = paths;
      expect(path?.state.status).toBe("done");
      expect(path?.steps.map(({ state }) => state.value)).toEqual([
        "readingAndStaging",
        "readingPending",
        "sending",
        "confirming",
        "readingPending",
        "advancing",
        "finished",
      ]);
      const { messages, synced, requests, sources, delivery } = yield* setup();

      const tracked = new Set([
        "Mailwatch.stage",
        "Mailwatch.deliver",
        "Mailwatch.confirm",
        "Mailwatch.advance",
      ]);

      const invoked: string[] = [];

      const recording = Tracer.make({
        span(options) {
          if (tracked.has(options.name)) {
            invoked.push(options.name);
          }

          return Tracer.nativeTracer.span(options);
        },
      });

      yield* Effect.gen(function* runGraph() {
        yield* arm(watch);
        yield* TestClock.setTime(now + 1);
        yield* Ref.set(synced, now + 1);
        yield* tickWatch(watch.id, account);
        expect(invoked.splice(0)).toEqual([
          "Mailwatch.stage",
          "Mailwatch.advance",
        ]);
        yield* Ref.set(messages, [late]);
        yield* tickWatch(watch.id, account);
        expect(invoked.splice(0)).toEqual([
          "Mailwatch.stage",
          "Mailwatch.deliver",
          "Mailwatch.confirm",
          "Mailwatch.advance",
        ]);
        yield* tickWatch(watch.id, account);
        expect(invoked).toEqual(["Mailwatch.stage", "Mailwatch.advance"]);
        expect(requests.map(({ refs }) => refs[0])).toEqual([late.messageId]);
      }).pipe(
        withMemory,
        Effect.provide([sources, delivery]),
        Effect.provideService(Tracer.Tracer, recording)
      );
    })
);
