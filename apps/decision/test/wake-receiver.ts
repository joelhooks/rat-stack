// @effect-diagnostics-next-line nodeBuiltinImport:off -- The receiver checks signatures with a second implementation, not the one that signs.
import { createHmac } from "node:crypto";
// @effect-diagnostics-next-line nodeBuiltinImport:off -- Workerd posts to a real socket, so the receiver has to be a real server.
import { createServer } from "node:http";
// @effect-diagnostics-next-line nodeBuiltinImport:off -- The type belongs to the real server above.
import type { IncomingHttpHeaders } from "node:http";

import { Effect, Queue, Schema } from "effect";

import { tokens } from "./harness.ts";

export interface ReceivedWake {
  readonly body: string;
  readonly headers: IncomingHttpHeaders;
}

const decodeAddress = Schema.decodeUnknownEffect(
  Schema.Struct({ port: Schema.Natural })
);

export const openWakeReceiver = Effect.fnUntraced(function* openWakeReceiver(
  statusOf: (received: number) => number = () => 204
) {
  const received: ReceivedWake[] = [];
  const arrivals = yield* Queue.unbounded<ReceivedWake>();

  const server = yield* Effect.acquireRelease(
    Effect.callback<ReturnType<typeof createServer>>((resume) => {
      const listening = createServer((request, response) => {
        const chunks: Buffer[] = [];

        request.on("data", (chunk: Buffer) => {
          chunks.push(chunk);
        });

        request.on("end", () => {
          const wake = {
            body: Buffer.concat(chunks).toString("utf-8"),
            headers: request.headers,
          };

          received.push(wake);
          Queue.offerUnsafe(arrivals, wake);

          response.writeHead(statusOf(received.length), {
            location: "http://127.0.0.1:1/elsewhere",
          });

          response.end();
        });
      }).listen(0, "127.0.0.1", () => {
        resume(Effect.succeed(listening));
      });
    }),
    (listening) =>
      Effect.sync(() => {
        listening.closeAllConnections();
        listening.close();
      })
  );

  const { port } = yield* decodeAddress(server.address());

  return {
    nextWake: Queue.take(arrivals),
    received,
    url: `http://127.0.0.1:${String(port)}/wake`,
  };
});

export const expectedSignature = ({ body, headers }: ReceivedWake) =>
  `v1=${createHmac("sha256", tokens.wake)
    .update(`${String(headers["decision-timestamp"])}.${body}`)
    .digest("hex")}`;
