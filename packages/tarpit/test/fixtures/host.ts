import { Effect, Layer, Logger, Option, Tracer } from "effect";

import { fakePorts } from "../../src/fake.ts";
import { mountTarpit } from "../../src/tarpit.ts";
import type {
  ClientFacts,
  Tarpit,
  TarpitOptions,
  TarpitReply,
} from "../../src/tarpit.ts";

export const HOST_ORIGIN = "https://host.example.invalid";

export const DAY_MILLIS = 86_400_000;

export const START_DAY = 20_000;

export const visitor: ClientFacts = {
  address: Option.some("203.0.113.9"),
  addressTrust: "trusted",
  forwarded: [],
};

export const mount = (options: Partial<TarpitOptions> = {}) =>
  mountTarpit({
    routes: { exact: [], prefixes: [] },
    stage: "game",
    ...options,
  });

export const hostRequest = (path: string, init?: RequestInit) =>
  new Request(new URL(path, HOST_ORIGIN), init);

export const post = (path: string, body: string) =>
  hostRequest(path, { body, method: "POST" });

const readReply = Effect.fnUntraced(function* readReply({
  background,
  response,
}: TarpitReply) {
  return {
    background,
    body: yield* Effect.promise(() => response.text()),
    headers: response.headers,
    status: response.status,
  };
});

export const ask = Effect.fnUntraced(function* ask(
  { handle }: Tarpit,
  request: Request,
  client: ClientFacts = visitor
) {
  const reply = yield* handle(request, client);

  return yield* readReply(Option.getOrThrow(reply));
});

export const askAndSettle = Effect.fnUntraced(function* askAndSettle(
  tarpit: Tarpit,
  request: Request,
  client: ClientFacts = visitor
) {
  const reply = yield* ask(tarpit, request, client);
  yield* reply.background;

  return reply;
});

export const listeningDecoys = [
  ["GET", "/.git/HEAD"],
  ["GET", "/.git/config"],
  ["GET", "/.git/logs/HEAD"],
  ["GET", "/.git/refs/heads/main"],
  ["GET", "/.env"],
  ["GET", "/.env.local"],
  ["GET", "/.env.production"],
  ["GET", "/terraform.tfstate"],
  ["GET", "/v1/sys/seal-status"],
  ["POST", "/v1/sys/unseal"],
  ["PUT", "/v1/sys/unseal"],
  ["GET", "/internal/archive"],
] as const;

export const freshPorts = (limits?: Parameters<typeof fakePorts>[0]) =>
  Effect.provide(Layer.fresh(fakePorts(limits)));

export const recordTelemetry = () => {
  const logs: string[] = [];
  const spans: Tracer.NativeSpan[] = [];

  const layer = Layer.merge(
    Logger.layer([
      Logger.make(({ cause, message }) => {
        logs.push(JSON.stringify([message, cause]));
      }),
    ]),
    Layer.succeed(
      Tracer.Tracer,
      Tracer.make({
        span: (options) => {
          const span = new Tracer.NativeSpan(options);
          spans.push(span);

          return span;
        },
      })
    )
  );

  return { layer, logs, spans };
};
