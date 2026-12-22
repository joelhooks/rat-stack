import { NodeCrypto, NodeRuntime, NodeServices } from "@effect/platform-node";
import { Effect, Layer, Logger } from "effect";

import { endpointAt, endpointFor, prepareEndpoint } from "./endpoint.js";
import { warmCheckServer } from "./server.js";

const root = process.argv.at(2) ?? process.cwd();

const directory = process.argv.at(3);

const chosenEndpoint =
  directory === undefined ? endpointFor(root) : endpointAt(directory);

const announce = (word: "held" | "ready") =>
  Effect.callback<typeof word>((resume) => {
    process.stdout.write(`${word}\n`, () => {
      resume(Effect.succeed(word));
    });
  });

const fileLogger = Layer.unwrap(
  Effect.gen(function* fileLogger() {
    const endpoint = yield* chosenEndpoint;
    yield* prepareEndpoint(endpoint);

    return Logger.layer([
      Logger.toFile(Logger.formatJson, endpoint.log, {
        flag: "w",
        mode: 0o600,
      }),
    ]);
  })
).pipe(Layer.provide(NodeCrypto.layer));

const program = Effect.gen(function* serve() {
  const { idle } = yield* warmCheckServer({ directory, root });
  yield* announce("ready");
  yield* idle;
}).pipe(
  Effect.catchTag("AlreadyServed", () => announce("held")),
  Effect.scoped,
  Effect.provide(Layer.provideMerge(fileLogger, NodeServices.layer))
);

NodeRuntime.runMain(program);
