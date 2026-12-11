import { parentPort, workerData } from "node:worker_threads";

import * as Schema from "effect/Schema";

import type { OgWorkerReply } from "../../scripts/og-worker-protocol.ts";

const FakeInput = Schema.Struct({
  pages: Schema.Array(
    Schema.Struct({
      index: Schema.Int,
      routePath: Schema.String,
      title: Schema.String,
    })
  ),
});

const input = Schema.decodeUnknownSync(FakeInput)(workerData);

const port = parentPort;

const post = (message: OgWorkerReply) => port?.postMessage(message);

const run = () => {
  for (const page of input.pages) {
    if (page.title === "exit") {
      process.exit(3);
    }

    if (page.title === "silent") {
      return;
    }

    if (page.title === "hang") {
      port?.ref();

      return;
    }

    if (page.title === "fail") {
      post({
        cause: {
          message: "satori could not lay out the title",
          name: "RangeError",
        },
        kind: "failed",
        routePath: page.routePath,
        step: "svg",
      });

      return;
    }

    if (page.title === "input") {
      post({
        cause: { message: "workerData is not a batch", name: "SchemaError" },
        kind: "failed",
        step: "input",
      });

      return;
    }

    if (page.title === "garbage") {
      port?.postMessage({ kind: "card", routePath: page.routePath });

      return;
    }

    post({
      index: page.index,
      kind: "card",
      png: Uint8Array.of(page.index % 256),
      routePath: page.routePath,
    });
  }

  post({ kind: "done" });
};

run();
