import { Effect, FileSystem, Path, Schema } from "effect";

import { cartridgeDirectory } from "../../../../scripts/cartridge-seams.ts";

const dependencies = Schema.Record(Schema.String, Schema.String);

export const readManifest = Schema.decodeEffect(
  Schema.fromJsonString(
    Schema.Struct({
      name: Schema.String,
      type: Schema.String,
      exports: Schema.optionalKey(Schema.Json),
      imports: Schema.optionalKey(Schema.Json),
      dependencies: dependencies.pipe(
        Schema.withDecodingDefaultKey(Effect.succeed({}))
      ),
      devDependencies: dependencies.pipe(
        Schema.withDecodingDefaultKey(Effect.succeed({}))
      ),
    })
  )
);

export const linkDependency = Effect.fnUntraced(function* linkDependency(
  source: string,
  target: string,
  name: string
) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const link = path.join(target, "node_modules", name);
  yield* fs.makeDirectory(path.dirname(link), { recursive: true });
  yield* fs.symlink(path.join(source, "node_modules", name), link);
});

export const readFallback = Effect.fnUntraced(function* readFallback(
  root: string,
  removed: string
) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;

  const readme = yield* fs.readFileString(
    path.join(root, cartridgeDirectory(removed), "README.md")
  );

  const [, recipe] = readme.split("## Remove the cartridge");

  const [replacement, ...extraReplacements] = [
    ...(recipe?.split("\n## ")[0] ?? "").matchAll(
      /```ts\n(?<source>[\s\S]*?)```/gu
    ),
  ].flatMap((match) => match.groups?.source ?? []);

  if (replacement === undefined) {
    return yield* Effect.die(
      `Missing TypeScript fallback in ${cartridgeDirectory(removed)}/README.md`
    );
  }

  return { extraReplacements, readme, replacement };
});
