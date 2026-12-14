import { describe, expect, it } from "@effect/vitest";
import { Effect, Ref, Schema } from "effect";
import * as Arbitrary from "effect/Arbitrary";

import {
  FEEDBACK_BUSY,
  FEEDBACK_OFFLINE,
  FEEDBACK_RECEIVED,
  FEEDBACK_UNCONFIRMED,
  FeedbackBusy,
  FeedbackGate,
  FeedbackInbox,
  FeedbackOffline,
  SendFeedbackInput,
  sendFeedback,
  sendFeedbackContract,
} from "../src/feedback.js";
import type { QueuedFeedback } from "../src/feedback.js";
import { fenceMessage } from "./fixtures/fence-message.js";

const Word = Schema.Literals(["search", "read", "The route", "a page", "it"]);

const Padding = Schema.Literals(["", " ", "  ", "\t", "\n"]);

const Report = Schema.Struct({
  kind: Schema.Literals(["bug", "confusing", "missing_capability"]),
  subject: Word,
  expected: Word,
  actual: Word,
  workaround: Schema.optionalKey(Word),
  agent: Schema.optionalKey(Schema.Literals(["codex", "claude-code"])),
});

const padded = (report: typeof Report.Type, pad: string) => ({
  ...report,
  subject: `${pad}${report.subject.toUpperCase()}${pad}`,
  expected: `${pad}${report.expected}${pad}`,
  actual: `${report.actual}${pad}`,
});

const harness = Effect.fnUntraced(function* harness(options: {
  readonly allow?: "allowed" | "limited" | "unavailable";
  readonly available?: boolean;
}) {
  const recorded = yield* Ref.make<readonly QueuedFeedback[]>([]);

  const provide = <A, E, R>(effect: Effect.Effect<A, E, R>) =>
    effect.pipe(
      Effect.provideService(FeedbackGate, {
        allow: () => Effect.succeed(options.allow ?? "allowed"),
      }),
      Effect.provideService(FeedbackInbox, {
        available: options.available ?? true,
        record: (feedback) =>
          Ref.modify(recorded, (all) => [
            {
              outcome: all.some((entry) => entry.id === feedback.id)
                ? ("merged" as const)
                : ("new" as const),
            },
            [...all, feedback],
          ]),
      })
    );

  return { provide, recorded };
});

const send = (input: typeof SendFeedbackInput.Encoded) =>
  Schema.decodeEffect(SendFeedbackInput)(input).pipe(
    Effect.orDie,
    Effect.flatMap(sendFeedback.handler)
  );

describe("send_feedback", () => {
  it.effect.prop(
    "one report sent twice, padded or recased, lands once and merges",
    {
      report: Arbitrary.schema(Report),
      pad: Arbitrary.schema(Padding),
    },
    ({ report, pad }) =>
      Effect.gen(function* sameReport() {
        const { provide, recorded } = yield* harness({});

        const first = yield* provide(send(report));
        const second = yield* provide(send(padded(report, pad)));
        const all = yield* Ref.get(recorded);

        expect(first.outcome).toBe("new");
        expect(second.outcome).toBe("merged");
        expect(second.id).toBe(first.id);
        expect(all[0]?.submission).not.toBe(all[1]?.submission);
        expect(first.message).toBe(FEEDBACK_RECEIVED);
        expect(all.map((entry) => entry.id)).toEqual([first.id, first.id]);
        expect(all[1]?.report.expected).toBe(report.expected);
        expect(all[1]?.report.actual).toBe(report.actual);
      })
  );

  it.effect.prop(
    "reports that differ in what happened get different ids",
    { report: Arbitrary.schema(Report) },
    ({ report }) =>
      Effect.gen(function* differentReport() {
        const { provide } = yield* harness({});

        const first = yield* provide(send(report));

        const second = yield* provide(
          send({ ...report, actual: `${report.actual} again` })
        );

        expect(second.id).not.toBe(first.id);
        expect(second.outcome).toBe("new");
        expect(first.id).toMatch(/^feedback:[0-9a-f]{64}$/u);
      })
  );

  it.effect.prop(
    "records nothing unless the gate allows it and an inbox exists",
    {
      report: Arbitrary.schema(Report),
      allow: Arbitrary.schema(
        Schema.Literals(["allowed", "limited", "unavailable"])
      ),
      available: Arbitrary.schema(Schema.Boolean),
    },
    ({ report, allow, available }) =>
      Effect.gen(function* gated() {
        const { provide, recorded } = yield* harness({ allow, available });

        if (available && allow === "allowed") {
          const receipt = yield* provide(send(report));

          expect(receipt.outcome).toBe("new");
          expect(yield* Ref.get(recorded)).toHaveLength(1);

          return;
        }

        const failure = yield* Effect.flip(provide(send(report)));

        expect(failure).toBeInstanceOf(
          available && allow === "limited" ? FeedbackBusy : FeedbackOffline
        );
        expect(yield* Ref.get(recorded)).toHaveLength(0);
      })
  );

  it.effect("the default inbox is offline", () =>
    Effect.gen(function* defaultInbox() {
      const failure = yield* Effect.flip(
        send({
          actual: "x",
          expected: "y",
          kind: "bug",
          subject: "search",
        })
      );

      expect(failure).toBeInstanceOf(FeedbackOffline);
    })
  );

  it("refuses blank text, control characters and oversized fields", () => {
    const decode = Schema.decodeUnknownOption(SendFeedbackInput);
    const base = { actual: "a", expected: "b", kind: "bug", subject: "c" };

    expect(decode(base)._tag).toBe("Some");
    expect(decode({ ...base, actual: "   " })._tag).toBe("None");
    expect(decode({ ...base, subject: "a\u202Eb" })._tag).toBe("None");
    expect(decode({ ...base, subject: "s".repeat(121) })._tag).toBe("None");
    expect(decode({ ...base, kind: "praise" })._tag).toBe("None");
  });

  it("names the tool send_feedback and writes fence-grammar failures", () => {
    expect(sendFeedbackContract.name).toBe("send_feedback");

    for (const message of [
      FEEDBACK_OFFLINE,
      FEEDBACK_BUSY,
      FEEDBACK_UNCONFIRMED,
    ]) {
      expect(fenceMessage(message), message).toBeDefined();
    }
  });
});
