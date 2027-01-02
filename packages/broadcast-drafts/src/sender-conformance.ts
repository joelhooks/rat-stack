import { Effect } from "effect";
import type { Scope } from "effect";

import type { Sender } from "./ports.ts";
import { checksum, tolerance } from "./values.ts";
import type { RequestValue } from "./values.ts";

export type OpenSender<E = never, R = never> = (controls: {
  readonly now: Effect.Effect<number>;
  readonly count: Effect.Effect<number>;
  readonly beforeLock: Effect.Effect<void>;
}) => Effect.Effect<
  {
    readonly sender: Sender;
    readonly accepted: Effect.Effect<readonly string[]>;
  },
  E,
  R | Scope.Scope
>;

const verify = (ok: boolean, rule: string) => {
  if (!ok) {
    throw new Error(`Sender conformance failed: ${rule}`);
  }
};

export const runSenderSuite = Effect.fn("BroadcastDrafts.conformance.sender")(
  function* runSenderSuite<E, R>(open: OpenSender<E, R>) {
    const mail = {
      subject: "Lake",
      preview: "Report",
      html: "<p>Rain</p>",
      plain: "Rain",
    };

    const destination = {
      name: "Observers",
      reference: "pool",
      min: 1,
      max: 10,
    };

    const due = 2_000_000;
    const deadline = due + tolerance;

    const request = Effect.fnUntraced(function* request(id: string) {
      const digest = yield* checksum(id, mail, destination);

      return {
        key: JSON.stringify([id, 1, digest]),
        person: "reviewer",
        channel: "desk",
        version: 1,
        revision: 0,
        checksum: digest,
        due,
        deadline,
        zone: "UTC",
        mail,
        destination,
      } satisfies RequestValue;
    });

    const env = { time: due, count: 3, delay: 0 };

    const pending = yield* request("shared-key-prefix-pending");
    const first = yield* request("shared-key-prefix-first");
    const check = { during: Effect.void };

    const { sender, accepted } = yield* open({
      now: Effect.sync(() => env.time),
      count: Effect.sync(() => env.count),
      beforeLock: Effect.suspend(() => check.during).pipe(
        Effect.andThen(
          Effect.sync(() => {
            env.time += env.delay;
            env.delay = 0;
          })
        )
      ),
    });

    check.during = sender.lookup(pending.key, deadline).pipe(
      Effect.tap((answer) =>
        Effect.sync(() => {
          verify(answer === "silent", "undecided offer must be silent");
        })
      ),
      Effect.asVoid
    );
    verify((yield* sender.offer(pending)) === "accepted", "pending offer");
    check.during = Effect.void;

    const replies = yield* Effect.all(
      [sender.offer(first), sender.offer(structuredClone(first))],
      { concurrency: 2 }
    );

    verify(
      replies.every((answer) => answer === "accepted"),
      "repeat decision"
    );
    verify(
      (yield* sender.lookup(first.key, deadline)) === "accepted",
      "acceptance not immediately visible"
    );
    verify(
      (yield* sender.offer({ ...first, mail: { ...mail, plain: "Other" } })) ===
        "refused",
      "key accepted other content"
    );
    verify(
      (yield* sender.offer(first)) === "accepted",
      "conflict changed prior decision"
    );

    for (const conflict of [
      { ...first, due: due - 1 },
      { ...first, deadline: deadline + 1 },
      { ...first, destination: { ...destination, reference: "other" } },
    ]) {
      verify(
        (yield* sender.offer(conflict)) === "refused",
        "key accepted different time or destination"
      );
    }

    env.time = deadline + 1;
    verify(
      (yield* sender.lookup(first.key, deadline)) === "accepted",
      "lost acceptance after deadline"
    );
    verify(
      (yield* sender.offer(first)) === "accepted",
      "time checked before replay"
    );

    const refusal = Effect.fnUntraced(function* refusal(id: string) {
      const attempt = yield* request(id);
      verify((yield* sender.offer(attempt)) === "refused", id);
      env.time = due;
      env.count = 3;
      verify(
        (yield* sender.lookup(attempt.key, deadline)) === "refused",
        "missing stored refusal"
      );
      verify(
        (yield* sender.offer(attempt)) === "refused",
        "refusal changed on retry"
      );
      verify(
        (yield* sender.offer({
          ...attempt,
          mail: { ...mail, plain: "Other" },
        })) === "refused",
        "reused refused key"
      );
    });

    env.time = due - 1;
    yield* refusal("early");
    check.during = Effect.sync(() => {
      env.count = 11;
    });
    yield* refusal("count changed before lock");
    check.during = Effect.void;
    env.count = 11;
    yield* refusal("too many");
    env.count = 0;
    yield* refusal("too few");
    env.time = deadline;
    env.delay = 1;
    yield* refusal("expired waiting for lock");
    env.time = deadline;
    const inclusive = yield* request("inclusive");
    verify(
      (yield* sender.offer(inclusive)) === "accepted",
      "deadline is inclusive"
    );
    env.time = deadline + 9 * 60 * 60 * 1000;
    verify(
      (yield* sender.lookup(first.key, deadline)) === "accepted",
      "forgot acceptance hours later"
    );
    verify(
      (yield* sender.lookup((yield* request("too few")).key, deadline)) ===
        "refused",
      "forgot refusal hours later"
    );
    const keys = yield* accepted;
    verify(
      keys.length === 3 &&
        keys.includes(pending.key) &&
        keys.includes(first.key) &&
        keys.includes(inclusive.key),
      "duplicate or unauthorized delivery"
    );
  },
  Effect.scoped
);
