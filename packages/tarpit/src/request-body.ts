import { Bytes, Effect, Schema, Stream } from "effect";

export const BODY_PREFIX_BYTES = 4096;

const MAX_CHUNKS = 16;

class BodyUnreadable extends Schema.TaggedError<
  BodyUnreadable,
  { readonly brand: unique symbol }
>()("BodyUnreadable", { cause: Schema.Defect() }) {}

const decoder = new TextDecoder();

export const readBodyPrefix = Effect.fnUntraced(function* readBodyPrefix(
  request: Request
) {
  const { body } = request;

  if (body === null) {
    return "";
  }

  let size = 0;

  const chunks = yield* Stream.fromReadableStream<Uint8Array, BodyUnreadable>({
    evaluate: () => body,
    onError: (cause) => new BodyUnreadable({ cause }),
  }).pipe(
    Stream.take(MAX_CHUNKS),
    Stream.takeUntil((chunk) => {
      size += chunk.length;

      return size >= BODY_PREFIX_BYTES;
    }),
    Stream.runCollect,
    Effect.orElseSucceed(() => [])
  );

  return decoder.decode(Bytes.concat(chunks).slice(0, BODY_PREFIX_BYTES));
});
