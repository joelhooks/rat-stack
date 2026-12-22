import { expect, it } from "@effect/vitest";
import { Effect, Schema } from "effect";

import {
  MailwatchReplayVectors,
  runMailwatchReplayVectors,
} from "../src/conformance.ts";
import type { MailwatchReplayVector } from "../src/conformance.ts";
import { MailboxSource } from "../src/ports.ts";
import { fakeMailbox } from "../src/testing.ts";
import vectors from "../vectors/replay.v1.json" with { type: "json" };

const decodeVectors = Schema.decodeUnknownEffect(MailwatchReplayVectors, {
  onExcessProperty: "error",
});

type Mailbox =
  (typeof MailwatchReplayVector.Type)["input"]["mailboxes"][number];

const openFake = Effect.fnUntraced(function* openFake({
  messages,
  syncedAt,
}: Mailbox) {
  const envelopes = messages.map(({ body: _body, ...envelope }) => envelope);

  return yield* Effect.succeed(
    MailboxSource.of({
      ...fakeMailbox(Effect.succeed({ messages: envelopes, syncedAt }), 2),
      bodyContains: Effect.fnUntraced(
        function* bodyContains(messageIds, terms) {
          return yield* Effect.succeed(
            messages.flatMap(({ messageId, body = "" }) =>
              messageIds.includes(messageId) &&
              terms.some((term) =>
                body.toLowerCase().includes(term.toLowerCase())
              )
                ? [messageId]
                : []
            )
          );
        }
      ),
    })
  );
});

const failing = (
  results: readonly {
    readonly id: string;
    readonly failures: readonly string[];
  }[]
) => results.filter(({ failures }) => failures.length > 0);

it.effect("the fake mailbox passes every published replay vector", () =>
  Effect.gen(function* fakeConformance() {
    const suite = yield* decodeVectors(vectors);
    const results = yield* runMailwatchReplayVectors(suite, openFake);

    expect(results.map(({ id }) => id)).toEqual(
      suite.cases.map(({ id }) => id)
    );
    expect(failing(results)).toEqual([]);
  })
);

it.effect(
  "names the vectors broken by a mirror that drops replies, invites and body text",
  () =>
    Effect.gen(function* faultyMirror() {
      const suite = yield* decodeVectors(vectors);

      const results = yield* runMailwatchReplayVectors(
        suite,
        ({ messages, ...mailbox }) =>
          openFake({
            ...mailbox,
            messages: messages.flatMap(
              ({ body: _body, invite: _invite, ...message }) =>
                message.direction === "inbound" ? [message] : []
            ),
          })
      );

      expect(failing(results).map(({ id }) => id)).toEqual([
        "body-term-matches-without-a-subject-match",
        "body-term-widens-an-empty-subject-list",
        "invite-fires-inbound-but-never-unanswered",
        "reply-before-the-deadline-answers",
        "late-reply-before-the-check-answers",
      ]);
    })
);
