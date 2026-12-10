import { Effect, Schema } from "effect";

export class BodyCancelFailed extends Schema.TaggedError<
  BodyCancelFailed,
  { readonly brand: unique symbol }
>()("BodyCancelFailed", { cause: Schema.Defect() }) {}

export const cancelBody = (body: Response["body"]): Effect.Effect<void> =>
  body === null
    ? Effect.void
    : Effect.tryPromise({
        catch: (cause) => new BodyCancelFailed({ cause }),
        try: () => body.cancel(),
      }).pipe(Effect.ignore);
