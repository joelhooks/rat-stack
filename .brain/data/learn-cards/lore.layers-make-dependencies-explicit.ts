import { Context, Effect, FileSystem, Layer } from "effect";
import type { PlatformError } from "effect/PlatformError";

export class Notes extends Context.Service<
  Notes,
  { readonly read: (path: string) => Effect.Effect<string, PlatformError> }
>()("myapp/Notes") {
  static readonly layer = Layer.effect(
    Notes,
    FileSystem.FileSystem.pipe(
      Effect.map((fs) =>
        Notes.of({
          read: Effect.fn("Notes.read")((path) => fs.readFileString(path)),
        })
      )
    )
  );
}

const files = FileSystem.layerNoop({});

export const notesOnly = Notes.layer.pipe(Layer.provide(files));

export const notesAndFiles = Notes.layer.pipe(Layer.provideMerge(files));
