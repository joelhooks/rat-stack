import { NodeRuntime, NodeServices } from "@effect/platform-node";
import { Console, Effect, Layer } from "effect";

import { boxStdio, loadHost } from "./stdio.js";

const file = process.argv.at(2);

const program =
  file === undefined
    ? Console.error(
        "No host config was given. The server needs one to find its engine and folders. Fix: run `node dist/main.js config.json`."
      ).pipe(Effect.andThen(Effect.sync(() => (process.exitCode = 1))))
    : loadHost(file).pipe(
        Effect.provide(NodeServices.layer),
        Effect.flatMap((config) => Layer.launch(boxStdio(config)))
      );

NodeRuntime.runMain(program);
