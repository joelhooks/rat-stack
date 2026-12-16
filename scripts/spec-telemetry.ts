import { parseArgs } from "node:util";

import { NodeRuntime, NodeServices } from "@effect/platform-node";
import { Console, Effect, FileSystem, Schema } from "effect";

import { buildEpistemicTelemetry } from "../packages/spec/src/telemetry.ts";
import { readSpecSources } from "./spec-sources.ts";

class InvalidArguments extends Schema.TaggedError<
  InvalidArguments,
  { readonly brand: unique symbol }
>()("InvalidArguments", { cause: Schema.Defect() }) {
  override readonly message =
    "Invalid arguments. Only an optional output path is supported. Fix: run `pnpm spec:telemetry [--out FILE]`.";
}

const main = Effect.gen(function* main() {
  const { values } = yield* Effect.try({
    try: () => parseArgs({ options: { out: { type: "string" } } }),
    catch: (cause) => new InvalidArguments({ cause }),
  });

  const sources = yield* readSpecSources();
  const report = yield* buildEpistemicTelemetry(sources);
  const json = JSON.stringify(report);

  if (values.out !== undefined) {
    const fs = yield* FileSystem.FileSystem;
    yield* fs.writeFileString(values.out, `${json}\n`);
  }

  yield* Console.log(json);
});

NodeRuntime.runMain(main.pipe(Effect.provide(NodeServices.layer)));
