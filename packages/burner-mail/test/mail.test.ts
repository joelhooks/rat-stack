import { expect, it } from "@effect/vitest";
import { Duration, Effect, Fiber, Schema } from "effect";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as TestClock from "effect/testing/TestClock";

import {
  BurnerCaller,
  CreateInput,
  MemoryInbox,
  WaitInput,
  createAddress,
  deleteAddress,
  deliverInbound,
  extractCodes,
  extractLinks,
  fieldLimit,
  listAddresses,
  listMessages,
  memoryBurnerMailLayer,
  mint,
  parseMail,
  rawLimit,
  readMessage,
  waitForMessage,
} from "../src/index.js";

const owner = (callerId: string) =>
  Effect.provideService(BurnerCaller, { callerId });

const raw = (text: string) =>
  new TextEncoder().encode(
    `From: bot@example.test\r\nSubject: Sign in\r\nContent-Type: text/plain; charset=utf-8\r\n\r\n${
      text
    }`
  );

const accepts = Schema.is(CreateInput);

const acceptsWait = Schema.is(WaitInput);

const format = /^bm-[0-9a-f]{32}@mail\.invalid$/u;

const numbers = Schema.Int.check(
  Schema.isBetween({ minimum: 0, maximum: 999_999 })
);

it.effect.prop(
  "projects every random byte into the address independently of labels",
  {
    label: Schema.String,
    byte: Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 255 })),
  },
  ({ label, byte }) =>
    Effect.gen(function* address() {
      const random = SecureRandom.make((size) =>
        new Uint8Array(size).fill(byte)
      );

      const box = yield* mint("mail.invalid", { label }).pipe(
        Effect.provideService(SecureRandom.SecureRandom, random)
      );

      expect(box.address).toMatch(format);
      expect(box.addressId).toBe(
        `bm-${byte.toString(16).padStart(2, "0").repeat(16)}`
      );
      expect(box.label).toBe(label);
      expect(box.ttlSeconds).toBe(3600);
    })
);

it.effect.prop(
  "rejects out-of-range TTLs on the wire and bounds the storage lifetime",
  { ttlSeconds: Schema.Int },
  ({ ttlSeconds }) =>
    Effect.gen(function* lifetime() {
      const box = yield* mint("mail.invalid", { ttlSeconds }).pipe(
        Effect.provide(SecureRandom.layerWebCrypto)
      );

      expect(accepts({ ttlSeconds })).toBe(
        ttlSeconds >= 60 && ttlSeconds <= 86_400
      );
      expect(box.expiresAt - box.createdAt).toBe(box.ttlSeconds * 1000);
      expect(box.ttlSeconds).toBeGreaterThanOrEqual(60);
      expect(box.ttlSeconds).toBeLessThanOrEqual(86_400);

      if (accepts({ ttlSeconds })) {
        expect(box.ttlSeconds).toBe(ttlSeconds);
      }
    })
);

it.effect.prop(
  "extracts deduplicated verification codes and web links from RFC 5322 messages",
  {
    num: numbers,
    word: Schema.Literals([
      "PIN",
      "otp",
      "verification",
      "login",
      "passcode",
      "code",
    ]),
  },
  ({ num, word }) =>
    Effect.gen(function* extract() {
      const code = String(num).padStart(6, "0");
      const url = `https://example.test/verify?id=${code}`;

      const message = yield* parseMail(
        raw(`${word} is ${code}. ${url} ${url}`)
      ).pipe(Effect.provide(SecureRandom.layerWebCrypto));

      expect(message.codes).toEqual([code]);
      expect(message.links).toEqual([url]);
      expect(extractLinks(url, `<a href="${url}">Go</a>`)).toEqual([url]);
    })
);

it.effect.prop(
  "denies other principals even with the exact message and address identifiers",
  { suffix: Schema.String },
  ({ suffix }) =>
    Effect.gen(function* isolation() {
      const { addressId } = yield* createAddress.handler({});
      yield* deliverInbound(
        yield* MemoryInbox,
        addressId,
        raw("Login code 128765")
      );
      const { messages } = yield* listMessages.handler({ addressId });
      const { messageId } = yield* Effect.fromNullishOr(messages[0]);
      yield* Effect.gen(function* other() {
        expect(yield* listAddresses.handler({})).toEqual({ addresses: [] });
        expect(
          (yield* Effect.flip(listMessages.handler({ addressId })))._tag
        ).toBe("AddressNotFound");
        expect(
          (yield* Effect.flip(readMessage.handler({ addressId, messageId })))
            ._tag
        ).toBe("AddressNotFound");
        expect(
          (yield* Effect.flip(waitForMessage.handler({ addressId })))._tag
        ).toBe("AddressNotFound");
        expect(
          (yield* Effect.flip(deleteAddress.handler({ addressId })))._tag
        ).toBe("AddressNotFound");
      }).pipe(owner(`other${suffix}`));
      expect(
        (yield* readMessage.handler({ addressId, messageId })).codes
      ).toEqual(["128765"]);
    }).pipe(owner(`self${suffix}`), Effect.provide(memoryBurnerMailLayer()))
);

it("ignores years, unsafe schemes, ports, colors and ambiguous numbers", () => {
  expect(
    extractLinks(
      "mailto:a@example.test javascript:alert(0) data:text/plain,hi",
      "<a href='http://example.test/a?x=1&amp;y=2'>ok</a>"
    )
  ).toEqual(["http://example.test/a?x=1&y=2"]);
  expect(
    extractCodes("", "Copyright 2026. http://example.test:8080/ #123456", "")
  ).toEqual([]);
  expect(extractCodes("", "PIN:093801", "")).toEqual(["093801"]);
  expect(extractCodes("", " 008193 ", "")).toEqual(["008193"]);
  expect(extractCodes("", "001122", "334455")).toEqual([]);
  expect(
    extractCodes(
      "OTP 1234",
      "Your verification code is 12345678",
      "<b>PIN 1234</b>"
    )
  ).toEqual(["1234", "12345678"]);
});

it.live(
  "preserves long punctuation inside multipart links without rescanning each suffix",
  () =>
    Effect.gen(function* multipart() {
      const { addressId } = yield* createAddress.handler({});
      const link = `http://a${"!".repeat(60_000)}a`;

      const bytes = new TextEncoder().encode(
        [
          "From: bot@example.test",
          "Content-Type: multipart/alternative; boundary=q",
          "",
          "--q",
          "Content-Type: text/plain",
          "",
          `${link}/text.,;!?)}]`,
          "--q",
          "Content-Type: text/html",
          "",
          `<a href="${link}/html">Go</a>`,
          "--q--",
          "",
        ].join("\r\n")
      );

      const [elapsed, outcome] = yield* Effect.timed(
        deliverInbound(yield* MemoryInbox, addressId, bytes)
      );

      expect(outcome).toBe("received");
      expect(Duration.toMillis(elapsed)).toBeLessThan(1500);
      const result = yield* waitForMessage.handler({ addressId });
      expect(result.status === "received" && result.message.links).toEqual([
        `${link}/text`,
        `${link}/html`,
      ]);
    }).pipe(owner("self"), Effect.provide(memoryBurnerMailLayer()))
);

it("enforces label and wait limits at the input boundary", () => {
  expect(accepts({ label: "a".repeat(81) })).toBe(false);
  const addressId = `bm-${"b".repeat(32)}`;

  for (const timeoutMs of [99, 25_001]) {
    expect(acceptsWait({ addressId, timeoutMs })).toBe(false);
  }

  for (const timeoutMs of [100, 25_000]) {
    expect(acceptsWait({ addressId, timeoutMs })).toBe(true);
  }
});

it.effect("bounds decoded UTF-8 by bytes and refuses oversized input", () =>
  Effect.gen(function* size() {
    const message = yield* parseMail(raw("あ".repeat(30_000)));
    expect(message.truncated).toBe(true);
    expect(new TextEncoder().encode(message.text).length).toBeLessThanOrEqual(
      fieldLimit
    );
    expect(message.text).not.toContain("�");
    expect(
      (yield* Effect.flip(parseMail(new Uint8Array(rawLimit + 1)))).reason
    ).toBe("oversized");
  }).pipe(Effect.provide(SecureRandom.layerWebCrypto))
);

it.effect(
  "wakes on a matching delivery, honors cursors and times out cleanly",
  () =>
    Effect.gen(function* waiting() {
      const { addressId } = yield* createAddress.handler({});
      const inbox = yield* MemoryInbox;

      const first = yield* waitForMessage
        .handler({ addressId, fromContains: "BOT", subjectContains: "Sign" })
        .pipe(Effect.forkChild);

      yield* TestClock.adjust(1);
      yield* deliverInbound(inbox, addressId, raw("first"));
      const result = yield* Fiber.join(first);

      if (result.status !== "received") {
        return yield* Effect.die("Expected mail");
      }

      const cursor = { addressId, afterMessageId: result.message.messageId };

      const timed = yield* waitForMessage
        .handler({ ...cursor, timeoutMs: 100 })
        .pipe(Effect.forkChild);

      yield* TestClock.adjust(100);
      expect(yield* Fiber.join(timed)).toEqual({
        status: "timeout",
        waitedMs: 100,
        detail: "No matching message arrived before the timeout.",
      });
      yield* deliverInbound(inbox, addressId, raw("second"));
      const second = yield* waitForMessage.handler(cursor);
      expect(second.status === "received" && second.message.text.trim()).toBe(
        "second"
      );

      return yield* Effect.void;
    }).pipe(owner("self"), Effect.provide(memoryBurnerMailLayer()))
);

it.effect(
  "rejects expired and deleted addresses including outstanding waits and late mail",
  () =>
    Effect.gen(function* forget() {
      const inbox = yield* MemoryInbox;

      for (const action of ["delete", "expire"]) {
        const { addressId } = yield* createAddress.handler({ ttlSeconds: 60 });
        yield* TestClock.adjust(59_000);

        const pending = yield* waitForMessage
          .handler({ addressId })
          .pipe(Effect.flip, Effect.forkChild);

        yield* TestClock.adjust(1);

        yield* action === "delete"
          ? deleteAddress.handler({ addressId })
          : TestClock.adjust(999);

        expect((yield* Fiber.join(pending))._tag).toBe("AddressNotFound");
        expect(yield* deliverInbound(inbox, addressId, raw("late"))).toBe(
          "unavailable"
        );
        expect(yield* listAddresses.handler({})).toEqual({ addresses: [] });
        expect(
          (yield* Effect.flip(listMessages.handler({ addressId })))._tag
        ).toBe("AddressNotFound");
      }
    }).pipe(owner("self"), Effect.provide(memoryBurnerMailLayer()))
);

it.effect(
  "refuses message 21 and mailbox 26 without evicting existing messages",
  () =>
    Effect.gen(function* limits() {
      const inbox = yield* MemoryInbox;
      const { addressId } = yield* createAddress.handler({});

      for (let i = 1; i < 25; i += 1) {
        yield* createAddress.handler({});
      }

      expect((yield* Effect.flip(createAddress.handler({})))._tag).toBe(
        "MailboxLimitReached"
      );

      for (let i = 0; i < 20; i += 1) {
        expect(yield* deliverInbound(inbox, addressId, raw("valid"))).toBe(
          "received"
        );
      }

      expect(yield* deliverInbound(inbox, addressId, raw("late"))).toBe("full");
      expect(
        (yield* listMessages.handler({ addressId })).messages
      ).toHaveLength(20);
      yield* deleteAddress.handler({ addressId });
      yield* createAddress.handler({});
    }).pipe(owner("self"), Effect.provide(memoryBurnerMailLayer()))
);
