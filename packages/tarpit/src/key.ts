import {
  Bytes,
  Config,
  Context,
  Effect,
  Layer,
  Redacted,
  Result,
} from "effect";
import * as Mac from "effect/crypto/Mac";
import * as Hex from "effect/encoding/Hex";

import {
  CanaryKeyRejected,
  MIN_KEY_BYTES,
  TARPIT_KEY_VARIABLE,
} from "./canary-key-rejected.ts";

export type SigningPurpose =
  | "canary-mac"
  | "canary-mask"
  | "decoy"
  | "game"
  | "maze"
  | "visitor";

const importKey = Effect.fnUntraced(function* importKey(
  bytes: Redacted.Redacted<Uint8Array>
) {
  const material = Redacted.value(bytes);

  if (material.length < MIN_KEY_BYTES) {
    return yield* new CanaryKeyRejected({ reason: "too-short" });
  }

  return yield* Mac.key(Mac.hmacSha256, material).pipe(
    Effect.catchTag("CryptoError", () =>
      Effect.fail(new CanaryKeyRejected({ reason: "unusable" }))
    )
  );
});

const importHex = Effect.fnUntraced(function* importHex(
  text: Redacted.Redacted
) {
  const decoded = Hex.decode(Redacted.value(text));

  return Result.isSuccess(decoded)
    ? yield* importKey(Redacted.make(decoded.success))
    : yield* new CanaryKeyRejected({ reason: "not-hex" });
});

export class CanaryHmacKey extends Context.Service<
  CanaryHmacKey,
  { readonly key: Effect.Effect<Mac.Key, CanaryKeyRejected> }
>()("@rat-stack/tarpit/key/CanaryHmacKey") {
  static readonly fromBytes = (bytes: Redacted.Redacted<Uint8Array>) =>
    Layer.effect(
      CanaryHmacKey,
      importKey(bytes).pipe(
        Effect.map((key) => CanaryHmacKey.of({ key: Effect.succeed(key) }))
      )
    );

  static readonly fromHex = (text: Redacted.Redacted) =>
    Layer.effect(
      CanaryHmacKey,
      importHex(text).pipe(
        Effect.map((key) => CanaryHmacKey.of({ key: Effect.succeed(key) }))
      )
    );

  static readonly fromHexEffect = (text: Effect.Effect<Redacted.Redacted>) =>
    Layer.succeed(
      CanaryHmacKey,
      CanaryHmacKey.of({ key: text.pipe(Effect.flatMap(importHex)) })
    );

  static readonly config = Layer.unwrap(
    Effect.gen(function* readKey() {
      return CanaryHmacKey.fromHex(yield* Config.Redacted(TARPIT_KEY_VARIABLE));
    })
  );
}

const encoder = new TextEncoder();

export const signFor = Effect.fnUntraced(function* signFor(
  purpose: SigningPurpose,
  data: Uint8Array
) {
  const { key } = yield* CanaryHmacKey;
  const mac = yield* Mac.Mac;
  const label = encoder.encode(`rat-stack-tarpit/v1/${purpose}\0`);

  return yield* mac.sign(yield* key, Bytes.concat([label, data]));
});
