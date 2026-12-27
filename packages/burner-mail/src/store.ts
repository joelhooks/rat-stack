import { Clock, Context, Effect, Layer } from "effect";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as Hex from "effect/encoding/Hex";

import {
  AddressNotFound,
  BurnerCaller,
  BurnerMail,
  MailboxLimitReached,
  MailUnavailable,
  MessageNotFound,
  maxAddresses,
} from "./contracts.js";
import type {
  Address,
  Operations,
  ParsedMessage,
  CreateInput,
} from "./contracts.js";
import { openMailbox, summary } from "./mailbox.js";
import type { OwnedAddress, Mailbox } from "./mailbox.js";
import { parseMail } from "./mime.js";
import { privateSpan } from "./trace.js";

export const mint = Effect.fnUntraced(function* mint(
  domain: string,
  input: typeof CreateInput.Type
): Effect.fn.Return<typeof Address.Type, never, SecureRandom.SecureRandom> {
  const addressId = `bm-${Hex.encode(
    yield* (yield* SecureRandom.SecureRandom).randomBytes(16)
  )}`;

  const createdAt = yield* Clock.currentTimeMillis;
  const ttlSeconds = Math.min(86_400, Math.max(60, input.ttlSeconds ?? 3600));

  return {
    ...input,
    addressId,
    address: `${addressId}@${domain}`,
    createdAt,
    ttlSeconds,
    expiresAt: createdAt + ttlSeconds * 1000,
  };
}, privateSpan("BurnerMail.mint"));

export interface Directory {
  readonly mailbox: (id: string) => Effect.Effect<Omit<Mailbox, "alarm">>;
  readonly reserve: (
    owner: string,
    id: string,
    expiresAt: number
  ) => Effect.Effect<boolean>;
  readonly list: (owner: string) => Effect.Effect<readonly string[]>;
}

export const operations = (domain: string, dir: Directory): Operations => ({
  createAddress: Effect.fnUntraced(function* createAddress(input) {
    const { callerId } = yield* BurnerCaller;

    const address = yield* mint(domain, input).pipe(
      Effect.provide(SecureRandom.layerWebCrypto)
    );

    if (!(yield* dir.reserve(callerId, address.addressId, address.expiresAt))) {
      return yield* new MailboxLimitReached();
    }

    const box = yield* dir.mailbox(address.addressId);

    if (!(yield* box.initialize({ ...address, owner: callerId }))) {
      return yield* new MailUnavailable();
    }

    return address;
  }),
  listAddresses: Effect.fnUntraced(function* listAddresses() {
    const { callerId } = yield* BurnerCaller;
    const ids = yield* dir.list(callerId);

    const overview = Effect.fnUntraced(function* overview(id: string) {
      return yield* (yield* dir.mailbox(id)).overview(callerId);
    });

    const entries = yield* Effect.forEach(overview)(ids);

    return { addresses: entries.filter((entry) => entry !== null) };
  }),
  listMessages: Effect.fnUntraced(function* listMessages({ addressId }) {
    const { callerId } = yield* BurnerCaller;
    const messages = yield* (yield* dir.mailbox(addressId)).messages(callerId);

    return messages === null
      ? yield* new AddressNotFound()
      : { addressId, messages };
  }),
  readMessage: Effect.fnUntraced(function* readMessage({
    addressId,
    messageId,
  }) {
    const { callerId } = yield* BurnerCaller;

    const result = yield* (yield* dir.mailbox(addressId)).read(
      callerId,
      messageId
    );

    if (!result) {
      return yield* new AddressNotFound();
    }

    return result.message ?? (yield* new MessageNotFound());
  }),
  waitForMessage: Effect.fnUntraced(function* waitForMessage(input) {
    const { callerId } = yield* BurnerCaller;

    return (
      (yield* (yield* dir.mailbox(input.addressId)).wait(callerId, input)) ??
      (yield* new AddressNotFound())
    );
  }),
  deleteAddress: Effect.fnUntraced(function* deleteAddress({ addressId }) {
    const { callerId } = yield* BurnerCaller;

    if (!(yield* (yield* dir.mailbox(addressId)).remove(callerId))) {
      return yield* new AddressNotFound();
    }

    return { deleted: true as const, addressId };
  }),
});

export const deliverInbound = Effect.fnUntraced(function* deliverInbound(
  directory: Directory,
  id: string,
  raw: Uint8Array
) {
  const box = yield* directory.mailbox(id);

  if (!(yield* box.available())) {
    return "unavailable" as const;
  }

  const message = yield* parseMail(raw).pipe(
    Effect.provide(SecureRandom.layerWebCrypto)
  );

  return yield* box.ingest(message);
});

export class MemoryInbox extends Context.Service<MemoryInbox, Directory>()(
  "@rat-stack/burner-mail/store/MemoryInbox"
) {}

export const memoryBurnerMailLayer = (domain = "mail.invalid") =>
  Layer.effectContext(
    Effect.sync(() => {
      const boxes = new Map<string, Mailbox>();
      const index = new Map<string, OwnedAddress>();

      const list = Effect.fnUntraced(function* list(owner: string) {
        const now = yield* Clock.currentTimeMillis;

        return [...index.values()].flatMap((box) =>
          box.owner === owner && box.expiresAt > now ? [box.addressId] : []
        );
      });

      const directory: Directory = {
        list,
        reserve: Effect.fnUntraced(function* reserve(owner) {
          return (yield* list(owner)).length < maxAddresses;
        }),
        mailbox: Effect.fnUntraced(function* mailbox(id) {
          const existing = boxes.get(id);

          if (existing) {
            return existing;
          }

          const messages: (typeof ParsedMessage.Type)[] = [];

          const box = yield* openMailbox({
            address: Effect.sync(() => index.get(id) ?? null),
            insert: (address) =>
              Effect.sync(() => {
                index.set(id, address);
              }),
            append: (message) =>
              Effect.sync(() => {
                messages.push(message);
              }),
            read: (key) =>
              Effect.sync(() =>
                messages.find((message) => message.messageId === key)
              ),
            summaries: Effect.sync(() => messages.map(summary)),
            schedule: () => Effect.void,
            purge: () =>
              Effect.sync(() => {
                messages.length = 0;
                index.delete(id);
                boxes.delete(id);
              }),
          });

          boxes.set(id, box);

          return box;
        }),
      };

      return Context.make(MemoryInbox, directory).pipe(
        Context.add(BurnerMail, operations(domain, directory))
      );
    })
  );
