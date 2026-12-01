import { NodeRuntime, NodeServices } from "@effect/platform-node";
import { HtmlServer } from "@effect/ui/html";
import { Console, Effect, FileSystem, Schema } from "effect";

import { readerHomeFlags } from "../../site/scripts/reader-home-flags.ts";
import { ReaderPage } from "../src/client/reader-effect-ui/component.ts";
import { ReaderFlags } from "../src/client/reader/model.ts";
import { readerProps } from "../src/server/reader-effect-ui-props.ts";
import { compileLegacyReaderPage } from "./reader-effect-ui-legacy.ts";

const program = Effect.gen(function* renderHomePrototype() {
  const fs = yield* FileSystem.FileSystem;
  const input = yield* readerHomeFlags("https://reader-prototype.invalid");
  const flags = yield* Schema.decodeUnknownEffect(ReaderFlags)(input);

  const home = yield* compileLegacyReaderPage(flags);

  const rendered = yield* HtmlServer.renderToHtml(
    ReaderPage,
    readerProps(home)
  );

  yield* fs.writeFileString("/tmp/effect-ui-home.html", rendered.html);
  yield* Console.log(
    `Effect UI home: ${rendered.html.length} bytes; ${flags.blocks.length} typed human-source blocks; generation ${flags.page.generation}`
  );

  return rendered;
}).pipe(Effect.provide(NodeServices.layer));

NodeRuntime.runMain(program);
