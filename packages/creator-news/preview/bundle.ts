import { NodeServices } from "@effect/platform-node";
import { Effect } from "effect";
import { build } from "rolldown";

import { newsCard } from "../scripts/card.js";
import { buildNews } from "../src/index.js";
import {
  fullPublication,
  fullSnapshot,
  sampleEdition,
} from "../test/curated.js";

const preview = Effect.gen(function* preview() {
  const card = yield* newsCard("https://reader.example/news/");

  const files = yield* buildNews(
    fullSnapshot,
    { ...fullPublication, card },
    sampleEdition
  );

  return [...files].map(
    ([name, file]) =>
      [
        name,
        file.type === "image/png"
          ? { type: file.type, body: Buffer.from(file.body).toString("base64") }
          : file,
      ] as const
  );
});

const prepared = await Effect.runPromise(
  preview.pipe(Effect.provide(NodeServices.layer))
);

export type PreviewFiles = typeof prepared;

await build({
  input: "preview/worker.ts",
  platform: "browser",
  transform: { define: { PREVIEW_FILES: JSON.stringify(prepared) } },
  output: { file: ".rat/reader.mjs", format: "esm", minify: true },
});
