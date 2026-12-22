import { Context, Effect, Schema } from "effect";

export class ClipboardFailure extends Schema.TaggedError<
  ClipboardFailure,
  { readonly brand: unique symbol }
>()("ClipboardFailure", { cause: Schema.Unknown }) {}

export interface ReaderClipboardService {
  readonly available: Effect.Effect<boolean>;
  readonly write: (text: string) => Effect.Effect<void, ClipboardFailure>;
}

const browserClipboard: ReaderClipboardService = {
  available: Effect.sync(() => navigator.clipboard !== undefined),
  write: Effect.fn("ReaderClipboard.write")((text: string) =>
    Effect.tryPromise({
      catch: (cause) => new ClipboardFailure({ cause }),
      try: () => navigator.clipboard.writeText(text),
    })
  ),
};

export const ReaderClipboard = Context.Reference<ReaderClipboardService>(
  "@rat-stack/web/ReaderClipboard",
  { defaultValue: () => browserClipboard }
);
