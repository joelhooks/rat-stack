import { Clock, Deferred, Effect, Semaphore } from "effect";

import { maxMessages, timeoutDetail } from "./contracts.js";
import type {
  Address,
  MessageSummary,
  ParsedMessage,
  WaitInput,
  WaitResult,
} from "./contracts.js";

export type OwnedAddress = typeof Address.Type & { readonly owner: string };

type Message = typeof ParsedMessage.Type;

type Summary = typeof MessageSummary.Type;

export interface MailboxStorage {
  readonly address: Effect.Effect<OwnedAddress | null>;
  readonly insert: (address: OwnedAddress) => Effect.Effect<void>;
  readonly summaries: Effect.Effect<readonly Summary[]>;
  readonly append: (message: Message) => Effect.Effect<void>;
  readonly read: (id: string) => Effect.Effect<Message | undefined>;
  readonly purge: (address: OwnedAddress) => Effect.Effect<void>;
  readonly schedule: (at: number) => Effect.Effect<void>;
}

export const summary = ({
  messageId,
  from,
  subject,
  receivedAt,
  links,
  codes,
}: Message): Summary => ({
  messageId,
  from,
  subject,
  receivedAt,
  linkCount: links.length,
  codeCount: codes.length,
});

const matching = (
  messages: readonly Summary[],
  input: typeof WaitInput.Type
) => {
  const after =
    input.afterMessageId === undefined
      ? -1
      : messages.findIndex((m) => m.messageId === input.afterMessageId);

  if (input.afterMessageId !== undefined && after === -1) {
    return null;
  }

  return messages.find(
    (message, index) =>
      index > after &&
      message.from
        .toLowerCase()
        .includes(input.fromContains?.toLowerCase() ?? "") &&
      message.subject
        .toLowerCase()
        .includes(input.subjectContains?.toLowerCase() ?? "")
  );
};

export const openMailbox = Effect.fnUntraced(function* openMailbox(
  db: MailboxStorage
) {
  const mutex = yield* Semaphore.make(1);
  let changed = yield* Deferred.make<boolean>();

  const wake = Effect.gen(function* wake() {
    const previous = changed;
    changed = yield* Deferred.make<boolean>();
    yield* Deferred.succeed(previous, true);
  });

  const active = Effect.fnUntraced(function* active(owner?: string) {
    const box = yield* db.address;

    if (
      !box ||
      (owner !== undefined && box.owner !== owner) ||
      box.expiresAt <= (yield* Clock.currentTimeMillis)
    ) {
      return null;
    }

    return box;
  });

  const purge = Effect.fnUntraced(function* purge(box: OwnedAddress) {
    yield* db.purge(box).pipe(Effect.ensuring(wake));
  });

  const locked = <A>(effect: Effect.Effect<A>) => mutex.withPermit(effect);

  const wait = Effect.fnUntraced(function* wait(
    owner: string,
    input: typeof WaitInput.Type
  ): Effect.fn.Return<typeof WaitResult.Type | null> {
    const start = yield* Clock.currentTimeMillis;

    const timeoutMs = Math.max(
      100,
      Math.min(25_000, input.timeoutMs ?? 15_000)
    );

    const deadline = start + timeoutMs;

    const inspectMessages = locked(
      Effect.gen(function* inspect() {
        const box = yield* active(owner);

        if (!box) {
          return null;
        }

        const now = yield* Clock.currentTimeMillis;

        if (now >= deadline) {
          return {
            status: "timeout",
            waitedMs: timeoutMs,
            detail: timeoutDetail,
          } as const;
        }

        const match = matching(yield* db.summaries, input);

        if (match) {
          const message = yield* db.read(match.messageId);

          if (message && (yield* Clock.currentTimeMillis) < box.expiresAt) {
            return { status: "received", message } as const;
          }

          return null;
        }

        return { signal: changed, until: Math.min(box.expiresAt, deadline) };
      })
    );

    for (;;) {
      const result = yield* inspectMessages;

      if (!result || result.status !== undefined) {
        return result;
      }

      const remaining = result.until - (yield* Clock.currentTimeMillis);

      if (remaining > 0) {
        yield* Deferred.await(result.signal).pipe(
          Effect.timeoutOption(remaining)
        );
      }
    }
  });

  return {
    initialize: Effect.fnUntraced(function* initialize(box: OwnedAddress) {
      if ((yield* db.address) !== null) {
        return false;
      }

      yield* db.insert(box);

      return true;
    }, locked),
    overview: Effect.fnUntraced(function* overview(owner: string) {
      const box = yield* active(owner);

      if (!box) {
        return null;
      }

      const { addressId, address, label, createdAt, expiresAt } = box;

      const entry = {
        addressId,
        address,
        createdAt,
        expiresAt,
        messageCount: (yield* db.summaries).length,
      };

      return label === undefined ? entry : { ...entry, label };
    }, locked),
    messages: Effect.fnUntraced(function* messages(owner: string) {
      return (yield* active(owner)) ? yield* db.summaries : null;
    }, locked),
    read: Effect.fnUntraced(function* read(owner: string, id: string) {
      if (!(yield* active(owner))) {
        return null;
      }

      return { message: (yield* db.read(id)) ?? null };
    }, locked),
    available: Effect.fnUntraced(function* available() {
      return (yield* active()) !== null;
    }, locked),
    ingest: Effect.fnUntraced(function* ingest(message: Message) {
      if (!(yield* active())) {
        return "unavailable" as const;
      }

      if ((yield* db.summaries).length >= maxMessages) {
        return "full" as const;
      }

      yield* db.append(message);
      yield* wake;

      return "received" as const;
    }, locked),
    wait,
    remove: Effect.fnUntraced(function* remove(owner: string) {
      const box = yield* active(owner);

      if (!box) {
        return false;
      }

      yield* purge(box);

      return true;
    }, locked),
    alarm: Effect.fnUntraced(function* alarm() {
      const box = yield* db.address;

      if (box) {
        yield* box.expiresAt <= (yield* Clock.currentTimeMillis)
          ? purge(box)
          : db.schedule(box.expiresAt);
      }
    }, locked),
  };
});

export type Mailbox = Effect.Success<ReturnType<typeof openMailbox>>;
