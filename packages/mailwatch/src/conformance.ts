import { Clock, Effect, Layer, Result, Schema } from "effect";

import { Watch } from "./mailwatch-model.ts";
import {
  Identifier,
  MailboxSources,
  Message,
  SourceUnavailable,
  Timestamp,
} from "./ports.ts";
import type { MailboxSource } from "./ports.ts";
import { replay, ReplayUnavailable, ReplayWindow } from "./replay.ts";

const Mailbox = Schema.Struct({
  account: Identifier,
  syncedAt: Schema.NullOr(Timestamp),
  messages: Schema.Array(
    Schema.Struct({
      ...Message.fields,
      body: Schema.optionalKey(Schema.String),
    })
  ),
});

const Notice = Schema.Struct({
  account: Identifier,
  kind: Schema.Literals(["Inbound", "Unanswered"]),
  messageId: Identifier,
});

const Fires = Schema.TaggedStruct("Fires", { notices: Schema.Array(Notice) });

const Refused = Schema.TaggedStruct("Refused", {
  reason: ReplayUnavailable.fields.reason,
});

const Observation = Schema.Union([Fires, Refused]);

export const MailwatchReplayVector = Schema.Struct({
  id: Schema.NonEmptyString,
  now: Timestamp,
  input: Schema.Struct({
    watch: Watch,
    window: Schema.optionalKey(ReplayWindow),
    mailboxes: Schema.NonEmptyArray(Mailbox),
  }),
  expect: Observation,
});

export const MailwatchReplayVectors = Schema.Struct({
  version: Schema.Literal(1),
  cases: Schema.NonEmptyArray(MailwatchReplayVector),
});

const sameObservation = Schema.toEquivalence(Observation);

export const runMailwatchReplayVectors = Effect.fn("Mailwatch.conformance.run")(
  function* runMailwatchReplayVectors<E, R>(
    vectors: typeof MailwatchReplayVectors.Type,
    open: (
      mailbox: typeof Mailbox.Type
    ) => Effect.Effect<MailboxSource["Service"], E, R>
  ) {
    const clock = yield* Clock.Clock;
    const ids = new Set<string>();

    return yield* Effect.forEach(
      vectors.cases,
      Effect.fnUntraced(function* runVector({
        id,
        now,
        input,
        expect,
      }: typeof MailwatchReplayVector.Type) {
        const failures: string[] = ids.has(id) ? ["duplicate id"] : [];
        ids.add(id);
        const sources = new Map<string, MailboxSource["Service"]>();

        for (const mailbox of input.mailboxes) {
          sources.set(mailbox.account, yield* open(mailbox));
        }

        const registry = Layer.succeed(MailboxSources, {
          forAccount: Effect.fn("MailwatchVectors.forAccount")(
            function* forAccount(account: string) {
              const source = sources.get(account);

              if (source === undefined) {
                return yield* new SourceUnavailable({ operation: "listSince" });
              }

              return source;
            }
          ),
        });

        const attempt = yield* replay(input.watch, input.window).pipe(
          Effect.map((accounts) =>
            Fires.make({
              notices: accounts.flatMap(({ account, fires }) =>
                fires.flatMap(({ notice }) =>
                  "messageId" in notice
                    ? [
                        {
                          account,
                          kind: notice._tag,
                          messageId: notice.messageId,
                        },
                      ]
                    : []
                )
              ),
            })
          ),
          Effect.catchTag("ReplayUnavailable", ({ reason }) =>
            Effect.succeed(Refused.make({ reason }))
          ),
          Effect.provide(registry),
          Effect.provideService(Clock.Clock, {
            currentTimeMillis: Effect.succeed(now),
            currentTimeMillisUnsafe: () => now,
            currentTimeNanos: clock.currentTimeNanos,
            currentTimeNanosUnsafe: clock.currentTimeNanosUnsafe.bind(clock),
            sleep: clock.sleep.bind(clock),
            monotonicTimeNanos: clock.monotonicTimeNanos,
            monotonicTimeNanosUnsafe:
              clock.monotonicTimeNanosUnsafe.bind(clock),
          }),
          Effect.result
        );

        if (Result.isFailure(attempt)) {
          failures.push(attempt.failure._tag);
        } else if (!sameObservation(attempt.success, expect)) {
          failures.push("expect");
        }

        return { id, failures };
      }),
      { concurrency: 1 }
    );
  }
);
