import {
  addressIdPattern,
  deliverInbound,
  InvalidMail,
  rawLimit,
} from "@rat-stack/burner-mail";
import type { Directory } from "@rat-stack/burner-mail";
import { Effect } from "effect";

export interface Incoming {
  readonly to: string;
  readonly bodySize: number;
  readonly body: {
    readonly getReader: () => {
      readonly read: () => Promise<{
        readonly done: boolean;
        readonly value?: Uint8Array | undefined;
      }>;
    };
  };
  readonly setReject: (reason: string) => Effect.Effect<void>;
}

const readBody = Effect.fnUntraced(function* readBody(message: Incoming) {
  const reader = message.body.getReader();
  const buffer = new Uint8Array(message.bodySize);
  let offset = 0;

  for (;;) {
    const { done, value } = yield* Effect.tryPromise({
      try: () => reader.read(),
      catch: () => new InvalidMail({ reason: "malformed" }),
    });

    if (done) {
      return buffer.subarray(0, offset);
    }

    if (!value || offset + value.length > buffer.length) {
      return yield* new InvalidMail({ reason: "oversized" });
    }

    buffer.set(value, offset);
    offset += value.length;
  }
});

const inspect = Effect.fnUntraced(function* inspect(
  directory: Directory,
  domain: string,
  message: Incoming
) {
  const [id, host, ...rest] = message.to.toLowerCase().split("@");

  if (
    id === undefined ||
    !addressIdPattern.test(id) ||
    host !== domain ||
    rest.length !== 0
  ) {
    return "unavailable" as const;
  }

  if (message.bodySize > rawLimit) {
    return "oversized" as const;
  }

  if (!Number.isSafeInteger(message.bodySize) || message.bodySize <= 0) {
    return "malformed" as const;
  }

  return yield* deliverInbound(directory, id, yield* readBody(message));
});

export const receiveEmail =
  (directory: Directory, domain: string) => (message: Incoming) =>
    Effect.gen(function* receive() {
      const reason = yield* inspect(directory, domain, message).pipe(
        Effect.catchTag("InvalidMail", (error) => Effect.succeed(error.reason)),
        Effect.catchCause(() => Effect.succeed("storage" as const))
      );

      if (reason === "received") {
        return yield* Effect.logInfo({ event: "burner_mail_received", reason });
      }

      yield* Effect.suspend(() =>
        message.setReject("Mailbox unavailable")
      ).pipe(
        Effect.catchCause(() =>
          Effect.logError({ event: "burner_mail_error", reason: "reject" })
        )
      );
      yield* Effect.logInfo({
        event:
          reason === "storage" ? "burner_mail_error" : "burner_mail_rejected",
        reason,
      });

      return yield* Effect.fail(reason);
    }).pipe(
      Effect.withSpan("BurnerMail.receive"),
      Effect.catchCause(() => Effect.void)
    );
