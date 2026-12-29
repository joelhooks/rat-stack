import { Effect, FileSystem, Path } from "effect";

import { buildNews } from "./build.js";
import type { Publication } from "./snapshot.js";

export const writeNews = Effect.fn("CreatorNews.write")(function* writeNews(
  input: string,
  outputDirectory: string,
  publication: Publication,
  edition?: string
) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const files = yield* buildNews(input, publication, edition);
  yield* fs.makeDirectory(outputDirectory);

  for (const [name, file] of files) {
    const destination = path.join(outputDirectory, name);

    yield* file.type === "image/png"
      ? fs.writeFile(destination, file.body)
      : fs.writeFileString(destination, file.body);
  }

  return [...files.keys()];
});
