import {
  Clock,
  Context,
  Effect,
  FileSystem,
  Layer,
  Option,
  Path,
  Schema,
} from "effect";
import type { PlatformError } from "effect";

import { BadModel, BadPicture, NameTaken } from "./failures.js";
import { decodePart, encodePart, toObj } from "./part.js";
import type { SavedPart } from "./part.js";

export class BenchFiles extends Context.Service<
  BenchFiles,
  {
    readonly readPicture: (
      name: string
    ) => Effect.Effect<Uint8Array, BadPicture>;
    readonly keepPicture: (
      name: string,
      bytes: Uint8Array
    ) => Effect.Effect<string | null>;
    readonly readModel: (
      name: string
    ) => Effect.Effect<Option.Option<typeof SavedPart.Type>, BadModel>;
    readonly writeModel: (
      name: string,
      part: typeof SavedPart.Type,
      replace: boolean
    ) => Effect.Effect<readonly string[], NameTaken | BadModel>;
  }
>()("@rat-stack/box-modeling/files/BenchFiles") {}

export const AUTOSAVE = "autosave";

export const FolderConfig = Schema.Struct({
  pictures: Schema.String,
  models: Schema.String,
  looks: Schema.optionalKey(Schema.String),
});

const isPictureName = Schema.is(
  Schema.String.check(
    Schema.isPattern(/^[A-Za-z0-9][A-Za-z0-9._-]{0,120}\.png$/u)
  )
);

export const benchFilesLayer = (config: typeof FolderConfig.Type) =>
  Layer.effect(
    BenchFiles,
    Effect.gen(function* makeBenchFiles() {
      const files = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;

      const put = Effect.fnUntraced(function* put(file: string, text: string) {
        const draft = `${file}.writing`;

        yield* files.writeFileString(draft, text);
        yield* files.rename(draft, file);
      });

      const setAside = Effect.fnUntraced(function* setAside(name: string) {
        const now = yield* Clock.currentTimeMillis;
        const attic = path.join(config.models, "earlier");

        yield* files.makeDirectory(attic, { recursive: true });
        yield* files.copyFile(
          path.join(config.models, `${name}.json`),
          path.join(attic, `${name}-${now.toString(36)}.json`)
        );
      });

      return BenchFiles.of({
        readPicture: Effect.fn("BenchFiles.readPicture")(
          function* readPicture(name) {
            if (!isPictureName(name)) {
              return yield* new BadPicture({
                file: name,
                why: "pictures are named, not given as paths, and must be PNG. Fix: put it in the host's pictures folder and pass its file name.",
              });
            }

            return yield* files.readFile(path.join(config.pictures, name)).pipe(
              Effect.mapError(
                (cause) =>
                  new BadPicture({
                    file: name,
                    cause,
                    why: "it isn't in the host's pictures folder.",
                  })
              )
            );
          }
        ),
        keepPicture: Effect.fn("BenchFiles.keepPicture")(
          function* keepPicture(name, bytes) {
            if (config.looks === undefined) {
              return null;
            }

            const target = path.join(config.looks, name);

            return yield* files
              .makeDirectory(config.looks, { recursive: true })
              .pipe(
                Effect.andThen(files.writeFile(target, bytes)),
                Effect.as(target),
                Effect.orElseSucceed(() => null)
              );
          }
        ),
        readModel: Effect.fn("BenchFiles.readModel")(function* readModel(name) {
          const target = path.join(config.models, `${name}.json`);

          const there = yield* files
            .exists(target)
            .pipe(Effect.orElseSucceed(() => false));

          if (!there) {
            return Option.none();
          }

          const text = yield* files
            .readFileString(target)
            .pipe(
              Effect.mapError(
                (cause) =>
                  new BadModel({ model: name, cause, why: "it can't be read." })
              )
            );

          return yield* decodePart(text).pipe(
            Effect.asSome,
            Effect.mapError(
              ({ message }) =>
                new BadModel({ model: name, why: message.slice(0, 400) })
            )
          );
        }),
        writeModel: Effect.fn("BenchFiles.writeModel")(
          function* writeModel(name, part, replace) {
            const target = path.join(config.models, `${name}.json`);
            const drawing = path.join(config.models, `${name}.obj`);

            const failed = (cause: PlatformError.PlatformError) =>
              new BadModel({
                model: name,
                cause,
                why: "the host's models folder can't be written.",
              });

            const there = yield* files
              .makeDirectory(config.models, { recursive: true })
              .pipe(
                Effect.andThen(files.exists(target)),
                Effect.mapError(failed)
              );

            if (there && !replace) {
              return yield* new NameTaken({ model: name });
            }

            const text = yield* encodePart(part).pipe(Effect.orDie);

            if (name === AUTOSAVE) {
              yield* put(target, text).pipe(Effect.mapError(failed));

              return [target];
            }

            if (there) {
              yield* setAside(name).pipe(Effect.mapError(failed));
            }

            yield* put(target, text).pipe(
              Effect.andThen(put(drawing, toObj(part))),
              Effect.mapError(failed)
            );

            return [target, drawing];
          }
        ),
      });
    })
  );
