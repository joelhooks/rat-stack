import * as Cloudflare from "@alchemy.run/cloudflare";
import * as DomainCloudflare from "@alchemy.run/domain/Cloudflare";
import * as Test from "@alchemy.run/test/Vitest";
import { expect } from "@effect/vitest";
import { InboxStreamFrame } from "@rat-stack/decision-domain/inbox-stream";
import { ConfigProvider, Effect, Layer, Queue, Schema, Stream } from "effect";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientRequest from "effect/http/HttpClientRequest";

import { as } from "./harness.ts";
import type { CallBody } from "./harness.ts";

export const workerd = (suffix: string) =>
  Test.make({
    dev: true,
    providers: Layer.mergeAll(
      Cloudflare.providers(),
      DomainCloudflare.providers()
    ),
    sidecar: false,
    stage: `decision_boot_${process.pid}_${suffix}`,
  }).test;

const decodeFrame = Schema.decodeUnknownEffect(
  Schema.fromJsonString(InboxStreamFrame)
);

export const decodeTicket = Schema.decodeUnknownEffect(
  Schema.fromJsonString(Schema.Struct({ ticket: Schema.String }))
);

type Frame = typeof InboxStreamFrame.Type;

export const openSocket = Effect.fnUntraced(function* openSocket(
  address: string,
  headers: Record<string, string> = {}
) {
  const messages = yield* Queue.unbounded<string>();

  yield* Effect.acquireRelease(
    Effect.sync(() => {
      const socket = new WebSocket(
        address,
        // @ts-expect-error -- Node's WebSocket takes request headers. The DOM types describe the browser's, which does not.
        { headers }
      );

      socket.addEventListener("message", ({ data }) => {
        Queue.offerUnsafe(messages, String(data));
      });

      socket.addEventListener("error", () => {
        Queue.offerUnsafe(messages, "refused");
      });

      return socket;
    }),
    (socket) =>
      Effect.sync(() => {
        socket.close();
      })
  );

  return {
    first: Queue.take(messages),
    next: Queue.take(messages).pipe(Effect.flatMap(decodeFrame)),
  };
});

export const nameOf = InboxStreamFrame.match({
  SnapshotResync: ({ counts, cursor }) => [
    "SnapshotResync",
    cursor,
    counts.urgent,
  ],
  InboxChanged: ({ counts, cursor, event }) => [event, cursor, counts.urgent],
});

export const recordOf = (frame: Frame) =>
  Effect.fromNullishOr("record" in frame ? frame.record : undefined);

export const bootDecisions = Effect.fnUntraced(function* bootDecisions(
  deployed: Effect.Effect<{ readonly url?: string | undefined }>
) {
  const { url: address } = yield* deployed;
  const url = yield* Effect.fromNullishOr(address).pipe(Effect.orDie);
  const root = url.replace(/\/$/u, "");
  const http = yield* HttpClient.HttpClient;

  const send = Effect.fnUntraced(function* send(
    path: string,
    headers: Record<string, string> = {},
    body?: CallBody
  ) {
    const request =
      body === undefined
        ? HttpClientRequest.get(`${root}${path}`)
        : HttpClientRequest.post(`${root}${path}`).pipe(
            HttpClientRequest.bodyText(JSON.stringify(body), "application/json")
          );

    const response = yield* http.execute(
      request.pipe(HttpClientRequest.setHeaders(headers))
    );

    return { status: response.status, text: yield* response.text };
  });

  const events = Effect.fnUntraced(function* events(
    headers: Record<string, string>,
    count: number
  ) {
    const response = yield* http.execute(
      HttpClientRequest.get(`${root}/stream?since=0`).pipe(
        HttpClientRequest.setHeaders({ ...as.person, ...headers })
      )
    );

    expect(response.headers["content-type"]).toContain("text/event-stream");

    const lines = yield* response.stream.pipe(
      Stream.decodeText,
      Stream.splitLines,
      Stream.filter(
        (line) => line.startsWith("id: ") || line.startsWith("data: ")
      ),
      Stream.take(count * 2),
      Stream.runCollect
    );

    const frames = yield* Effect.forEach(
      lines.filter((line) => line.startsWith("data: ")),
      (line) => decodeFrame(line.slice("data: ".length)),
      { concurrency: 1 }
    );

    expect(lines.filter((line) => line.startsWith("id: "))).toEqual(
      frames.map(({ cursor }) => `id: ${String(cursor)}`)
    );

    return frames.map((frame) => nameOf(frame));
  });

  return { events, root, send, sockets: root.replace(/^http/u, "ws") };
});

export const configured = (values: Record<string, string>) =>
  Effect.provideService(
    ConfigProvider.ConfigProvider,
    ConfigProvider.fromUnknown(values)
  );
