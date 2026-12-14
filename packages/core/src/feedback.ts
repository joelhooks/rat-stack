import { implement } from "@rat-stack/capability/implement";
import { Context, DateTime, Effect, Match } from "effect";
import * as Digest from "effect/crypto/Digest";
import * as SecureRandom from "effect/crypto/SecureRandom";

import {
  FEEDBACK_BUSY,
  FEEDBACK_OFFLINE,
  FEEDBACK_RECEIVED,
  FeedbackBusy,
  FeedbackOffline,
  sendFeedbackContract,
} from "./feedback-contracts.js";
import type {
  FeedbackUnconfirmed,
  FeedbackReceipt,
  SendFeedbackInput,
} from "./feedback-contracts.js";

export {
  FEEDBACK_AGENT_MAX,
  FEEDBACK_BUSY,
  FEEDBACK_OFFLINE,
  FEEDBACK_RECEIVED,
  FEEDBACK_SUBJECT_MAX,
  FEEDBACK_TEXT_MAX,
  FEEDBACK_WORKAROUND_MAX,
  FeedbackBusy,
  FeedbackFailure,
  FeedbackKind,
  FeedbackOffline,
  FeedbackReceipt,
  FEEDBACK_UNCONFIRMED,
  FeedbackUnconfirmed,
  SendFeedbackInput,
  sendFeedbackContract,
} from "./feedback-contracts.js";

type Report = typeof SendFeedbackInput.Type;

type Receipt = typeof FeedbackReceipt.Type;

export interface QueuedFeedback {
  readonly id: string;
  readonly submission: string;
  readonly report: Report;
  readonly observedAt: DateTime.Utc;
}

export const FeedbackInbox = Context.Reference<{
  readonly available: boolean;
  readonly record: (
    feedback: QueuedFeedback
  ) => Effect.Effect<
    { readonly outcome: Receipt["outcome"] },
    FeedbackOffline | FeedbackUnconfirmed
  >;
}>("@rat-stack/core/FeedbackInbox", {
  defaultValue: () => ({
    available: false,
    record: () =>
      Effect.fail(new FeedbackOffline({ message: FEEDBACK_OFFLINE })),
  }),
});

export const FeedbackGate = Context.Reference<{
  readonly allow: () => Effect.Effect<"allowed" | "limited" | "unavailable">;
}>("@rat-stack/core/FeedbackGate", {
  defaultValue: () => ({ allow: () => Effect.succeed("unavailable") }),
});

const encoder = new TextEncoder();

export const normalizeFeedback = (report: Report): Report => {
  const base: Report = {
    actual: report.actual.trim(),
    expected: report.expected.trim(),
    kind: report.kind,
    subject: report.subject.trim(),
  };

  const withAgent =
    report.agent === undefined ? base : { ...base, agent: report.agent.trim() };

  return report.workaround === undefined
    ? withAgent
    : { ...withAgent, workaround: report.workaround.trim() };
};

export const feedbackId = Effect.fn("feedbackId")(function* feedbackId(
  report: Report
) {
  const digest = yield* Digest.Digest;

  const hex = yield* digest.digestHex(
    Digest.sha256,
    encoder.encode(
      JSON.stringify([
        report.kind,
        report.subject.toLowerCase(),
        report.expected,
        report.actual,
        report.workaround ?? null,
      ])
    )
  );

  return `feedback:${hex}`;
}, Effect.provide(Digest.layerWebCrypto));

const offline = () => new FeedbackOffline({ message: FEEDBACK_OFFLINE });

export const sendFeedback = implement(
  sendFeedbackContract,
  Effect.fn("send_feedback")(function* sendFeedback(input: Report) {
    const gate = yield* FeedbackGate;
    const inbox = yield* FeedbackInbox;

    if (!inbox.available) {
      return yield* offline();
    }

    const allowed = yield* gate.allow();

    yield* Match.value(allowed).pipe(
      Match.when("allowed", () => Effect.void),
      Match.when("limited", () =>
        Effect.logWarning("feedback rate gate refused").pipe(
          Effect.andThen(
            Effect.fail(new FeedbackBusy({ message: FEEDBACK_BUSY }))
          )
        )
      ),
      Match.when("unavailable", () => Effect.fail(offline())),
      Match.exhaustive
    );

    const report = normalizeFeedback(input);
    const id = yield* feedbackId(report);

    const submission = yield* SecureRandom.SecureRandom.pipe(
      Effect.flatMap((random) => random.uuidV7()),
      Effect.provide(SecureRandom.layerWebCrypto)
    );

    const { outcome } = yield* inbox.record({
      id,
      submission,
      observedAt: yield* DateTime.now,
      report,
    });

    return { id, message: FEEDBACK_RECEIVED, outcome } satisfies Receipt;
  })
);

export const agentFeedbackCapabilities = [sendFeedback] as const;
