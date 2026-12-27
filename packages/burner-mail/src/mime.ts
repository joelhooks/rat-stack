import { Clock, Effect, Schema } from "effect";
import * as SecureRandom from "effect/crypto/SecureRandom";
import PostalMime from "postal-mime";

import { notice } from "./contracts.js";
import type { ParsedMessage } from "./contracts.js";
import { privateSpan } from "./trace.js";

export const rawLimit = 512 * 1024;

export const fieldLimit = 64 * 1024;

const encoder = new TextEncoder();

const bounded = (value = "", limit = fieldLimit) => {
  const bytes = new Uint8Array(limit);
  const { read, written } = encoder.encodeInto(value, bytes);

  return {
    value: new TextDecoder().decode(bytes.subarray(0, written)),
    trimmed: read < value.length,
  };
};

const urls = /(?<![\w:/])https?:\/\/[^\s<>"'`]+/giu;

const trimLink = (value: string) => {
  let end = value.length;

  while (end > 0 && ".,;!?)}]".includes(value.charAt(end - 1))) {
    end -= 1;
  }

  return value.slice(0, end);
};

const tags = /<[^<>]*>/gu;

const candidates = /(?<![\w#/])\d{4,8}(?![\w/])/gu;

const keyword =
  /\b(?:codes?|verification|verify|otp|login|passcode|pin|one.time password)\b/iu;

const directCode = /\b(?:code|otp|pin|passcode|verification|login)\s*:\s*$/iu;

const year = /^(?:19|20)\d\d$/u;

const amp = /&amp;|&#38;/giu;

export const extractLinks = (text: string, html: string) => {
  const links = new Set<string>();

  for (const source of [text, html.replaceAll(amp, "&")]) {
    for (const [part] of source.matchAll(urls)) {
      const url = trimLink(part);

      if (URL.canParse(url)) {
        links.add(url);
      }
    }
  }

  return [...links];
};

export const extractCodes = (subject: string, text: string, html: string) => {
  const codes = new Set<string>();
  const loose = new Set<string>();

  for (const part of [subject, text, html.replaceAll(tags, " ")]) {
    const source = part.replaceAll(urls, " ");
    const standalone = source.trim();

    for (const match of source.matchAll(candidates)) {
      const [code] = match;
      const before = source.slice(Math.max(0, match.index - 36), match.index);
      const end = match.index + code.length;
      const after = source.slice(end, end + 28);

      if (before.endsWith(":") && !directCode.test(before)) {
        continue;
      }

      if (year.test(code) && !keyword.test(before.slice(-12))) {
        continue;
      }

      if (keyword.test(before) || keyword.test(after)) {
        codes.add(code);
      } else if (code.length === 6 && standalone === code) {
        loose.add(code);
      }
    }
  }

  return [...(codes.size === 0 && loose.size === 1 ? loose : codes)];
};

export class InvalidMail extends Schema.TaggedError<
  InvalidMail,
  { readonly brand: unique symbol }
>()("InvalidMail", { reason: Schema.Literals(["oversized", "malformed"]) }) {}

const malformed = () => new InvalidMail({ reason: "malformed" });

export const parseMail = Effect.fnUntraced(function* parseMail(
  raw: Uint8Array
): Effect.fn.Return<
  typeof ParsedMessage.Type,
  InvalidMail,
  SecureRandom.SecureRandom
> {
  if (raw.byteLength > rawLimit) {
    return yield* new InvalidMail({ reason: "oversized" });
  }

  const mail = yield* Effect.tryPromise({
    try: () =>
      PostalMime.parse(raw, {
        forceRfc822Attachments: true,
        maxHeadersSize: fieldLimit,
      }),
    catch: malformed,
  });

  if (
    mail.from?.address === undefined ||
    !mail.from.address.includes("@") ||
    mail.headers.length === 0
  ) {
    return yield* malformed();
  }

  const from = bounded(mail.from.address, 1024);
  const subject = bounded(mail.subject, 4096);
  const text = bounded(mail.text);
  const html = bounded(mail.html);

  return {
    from: from.value,
    subject: subject.value,
    text: text.value,
    html: html.value,
    truncated: [from, subject, text, html].some((field) => field.trimmed),
    links: extractLinks(text.value, html.value),
    codes: extractCodes(subject.value, text.value, html.value),
    receivedAt: yield* Clock.currentTimeMillis,
    messageId: yield* (yield* SecureRandom.SecureRandom).uuidV4(),
    untrustedNotice: notice,
  };
}, privateSpan("BurnerMail.parse"));
