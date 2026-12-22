import { Array as Arr, Effect, Option, Schema } from "effect";
import * as Mac from "effect/crypto/Mac";
import * as Base64 from "effect/encoding/Base64";
import { getSuccess } from "effect/Option";

import {
  bitsBytes,
  bitsNumber,
  bytesBits,
  maskBits,
  numberBits,
} from "./bits.ts";
import { signFor } from "./key.ts";

const ALPHABET = "0123456789abcdefghjkmnpqrtuvwxyz";

const SYMBOL_BITS = 5;

const TAG_BITS = 45;

const VERSION = 1;

const VERSION_BITS = 4;

const KIND_BITS = 5;

const DAY_BITS = 16;

const NONCE_BITS = 30;

const PAYLOAD_BITS = VERSION_BITS + KIND_BITS + DAY_BITS + NONCE_BITS;

const MAX_CANDIDATES = 4;

const GROUPS = /.{5}/gu;

const TOKEN = /\b(?:rly|stt|ops)(?:-[\da-hjkmnp-rt-z]{5}){4}\b/giu;

const BASIC = /^basic\s+(?<encoded>[\w+/=-]+)\s*$/iu;

export const CANARY_MARKER = "relay-ring-tp1";

export const CANARY_NONCE_LIMIT = 2 ** NONCE_BITS;

export const CanaryKind = Schema.Literals(["relay", "state", "ops"]);

export const Canary = Schema.Struct({
  day: Schema.Natural,
  kind: CanaryKind,
  nonce: Schema.Natural,
});

export type CanaryFacts = typeof Canary.Type;

const kinds = [
  { kind: "relay", prefix: "rly" },
  { kind: "state", prefix: "stt" },
  { kind: "ops", prefix: "ops" },
] as const;

const encodeBase32 = (bits: string) =>
  Array.from({ length: bits.length / SYMBOL_BITS }, (_, index) =>
    ALPHABET.charAt(
      bitsNumber(bits.slice(index * SYMBOL_BITS, (index + 1) * SYMBOL_BITS))
    )
  ).join("");

const decodeBase32 = (text: string) =>
  Array.from(text, (symbol) =>
    numberBits(ALPHABET.indexOf(symbol), SYMBOL_BITS)
  ).join("");

const tagFor = (payload: string) =>
  signFor("canary-mac", bitsBytes(payload)).pipe(
    Effect.map((bytes) => bytesBits(bytes).slice(0, TAG_BITS))
  );

const maskFor = (tag: string) =>
  signFor("canary-mask", bitsBytes(tag)).pipe(
    Effect.map((bytes) => bytesBits(bytes).slice(0, PAYLOAD_BITS))
  );

export const mintCanary = Effect.fnUntraced(function* mintCanary({
  day,
  kind,
  nonce,
}: CanaryFacts) {
  const index = kinds.findIndex((entry) => entry.kind === kind);

  const payload = [
    numberBits(VERSION, VERSION_BITS),
    numberBits(index, KIND_BITS),
    numberBits(day, DAY_BITS),
    numberBits(nonce, NONCE_BITS),
  ].join("");

  const tag = yield* tagFor(payload);
  const core = encodeBase32(tag + maskBits(payload, yield* maskFor(tag)));

  return [kinds[index]?.prefix, ...(core.match(GROUPS) ?? [])].join("-");
});

export const readCanary = Effect.fnUntraced(function* readCanary(
  candidate: string
) {
  const [prefix, ...groups] = candidate.toLowerCase().split("-");
  const bits = decodeBase32(groups.join(""));
  const tag = bits.slice(0, TAG_BITS);
  const payload = maskBits(bits.slice(TAG_BITS), yield* maskFor(tag));
  const expected = yield* tagFor(payload);

  if (!Mac.timingSafeEqual(bitsBytes(expected), bitsBytes(tag))) {
    return Option.none<CanaryFacts>();
  }

  const field = (start: number, width: number) =>
    bitsNumber(payload.slice(start, start + width));

  const entry = kinds[field(VERSION_BITS, KIND_BITS)];

  return field(0, VERSION_BITS) === VERSION && entry?.prefix === prefix
    ? Option.fromUndefinedOr(entry).pipe(
        Option.map(({ kind }) => ({
          day: field(VERSION_BITS + KIND_BITS, DAY_BITS),
          kind,
          nonce: field(VERSION_BITS + KIND_BITS + DAY_BITS, NONCE_BITS),
        }))
      )
    : Option.none<CanaryFacts>();
});

const withBasicCredentials = (header: string) =>
  Option.fromNullishOr(BASIC.exec(header)?.groups?.encoded).pipe(
    Option.flatMap((encoded) => getSuccess(Base64.decodeString(encoded))),
    Option.match({
      onNone: () => header,
      onSome: (credentials) => `${header} ${credentials}`,
    })
  );

export const canaryCandidates = (sources: readonly string[]) =>
  Arr.dedupe(
    sources.flatMap(
      (source) => withBasicCredentials(source).toLowerCase().match(TOKEN) ?? []
    )
  ).slice(0, MAX_CANDIDATES);

export const findCanaries = Effect.fnUntraced(function* findCanaries(
  sources: readonly string[]
) {
  const read = yield* Effect.forEach(canaryCandidates(sources), (candidate) =>
    readCanary(candidate)
  );

  return Arr.getSomes(read);
});
