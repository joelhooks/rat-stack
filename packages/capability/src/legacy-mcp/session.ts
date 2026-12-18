import { Effect, Option, Ref, Schema } from "effect";
import * as HttpServerRequest from "effect/http/HttpServerRequest";
import * as HttpServerResponse from "effect/http/HttpServerResponse";

export interface StoredSession {
  readonly body: string;
  readonly headers: Readonly<Record<string, string>>;
}

export interface SessionStorage<R = never> {
  readonly load: Effect.Effect<StoredSession | undefined, never, R>;
  readonly save: (session: StoredSession) => Effect.Effect<void, never, R>;
}

export interface LegacySessionOptions<R = never> {
  readonly forward: (request: Request) => Effect.Effect<Response, never, R>;
  readonly storage: SessionStorage<R>;
}

export const LEGACY_SESSION_HEADER = "x-ratstack-mcp-session";

const SESSION_HEADER = "mcp-session-id";

const replayHeaders = ["accept", "content-type", "mcp-protocol-version"];

const JsonRpcEnvelope = Schema.fromJsonString(
  Schema.Struct({
    id: Schema.optional(
      Schema.Union([Schema.String, Schema.Finite, Schema.Null])
    ),
    method: Schema.optional(Schema.String),
  })
);

const envelopeOf = (body: string) =>
  Schema.decodeEffect(JsonRpcEnvelope)(body).pipe(Effect.option);

const withSessionId = (
  request: Request,
  body: string,
  sessionId: Option.Option<string>
) => {
  const headers = new Headers(request.headers);
  headers.delete(LEGACY_SESSION_HEADER);

  if (Option.isSome(sessionId)) {
    headers.set(SESSION_HEADER, sessionId.value);
  } else {
    headers.delete(SESSION_HEADER);
  }

  return new Request(request.url, {
    body: request.method === "GET" || request.method === "HEAD" ? null : body,
    headers,
    method: request.method,
  });
};

const presentAs = (response: Response, externalId: string): Response => {
  if (!response.headers.has(SESSION_HEADER)) {
    return response;
  }

  const headers = new Headers(response.headers);
  headers.set(SESSION_HEADER, externalId);

  return new Response(response.body, {
    headers,
    status: response.status,
    statusText: response.statusText,
  });
};

export const legacySessionNotFound = (
  id: string | number | null | undefined
): Response =>
  Response.json(
    {
      error: { code: -32_001, message: "Session not found" },
      id: id ?? null,
      jsonrpc: "2.0",
    },
    { status: 404 }
  );

const initializedNotification = JSON.stringify({
  jsonrpc: "2.0",
  method: "notifications/initialized",
});

export const openLegacySession = Effect.fn("openLegacySession")(
  function* openLegacySession<R = never>(
    options: LegacySessionOptions<R>
  ): Effect.fn.Return<{
    readonly handle: (
      request: Request,
      externalId: string
    ) => Effect.Effect<Response, never, R>;
  }> {
    const { forward, storage } = options;
    const runtimeId = yield* Ref.make(Option.none<string>());

    const open = Effect.fn("LegacySession.open")(function* open(
      request: Request,
      body: string
    ) {
      const response = yield* forward(
        withSessionId(request, body, Option.none())
      );

      const id = response.headers.get(SESSION_HEADER);

      if (response.ok && id !== null) {
        yield* Ref.set(runtimeId, Option.some(id));
      }

      return response;
    });

    const restore = Effect.fn("LegacySession.restore")(function* restore(
      request: Request
    ) {
      const stored = yield* storage.load;

      if (stored === undefined) {
        return Option.none<string>();
      }

      const replay = new Request(request.url, {
        body: stored.body,
        headers: stored.headers,
        method: "POST",
      });

      yield* open(replay, stored.body);
      const id = yield* Ref.get(runtimeId);

      if (Option.isSome(id)) {
        yield* forward(
          withSessionId(
            new Request(request.url, {
              headers: stored.headers,
              method: "POST",
            }),
            initializedNotification,
            id
          )
        );
      }

      return id;
    });

    const remember = (request: Request, body: string) => {
      const headers: Record<string, string> = {};

      for (const name of replayHeaders) {
        const value = request.headers.get(name);

        if (value !== null) {
          headers[name] = value;
        }
      }

      return storage.save({ body, headers });
    };

    const handle = Effect.fn("LegacySession.handle")(function* handle(
      request: Request,
      externalId: string
    ) {
      const body =
        request.method === "POST"
          ? yield* Effect.promise(request.text.bind(request))
          : "";

      const envelope = Option.getOrUndefined(yield* envelopeOf(body));

      if (envelope?.method === "initialize") {
        const response = yield* open(request, body);

        if (response.ok) {
          yield* remember(request, body);
        }

        return presentAs(response, externalId);
      }

      const known = yield* Ref.get(runtimeId);
      const id = Option.isSome(known) ? known : yield* restore(request);

      if (Option.isNone(id)) {
        return legacySessionNotFound(envelope?.id);
      }

      const response = yield* forward(withSessionId(request, body, id));

      if (response.status !== 404 || Option.isNone(known)) {
        return presentAs(response, externalId);
      }

      yield* Ref.set(runtimeId, Option.none());
      const rebuilt = yield* restore(request);

      if (Option.isNone(rebuilt)) {
        return legacySessionNotFound(envelope?.id);
      }

      return presentAs(
        yield* forward(withSessionId(request, body, rebuilt)),
        externalId
      );
    });

    return { handle };
  }
);

export const legacySessionFetch = <R = never>(
  options: LegacySessionOptions<R>
) =>
  openLegacySession(options).pipe(
    Effect.map((session) => ({
      fetch: Effect.gen(function* serveSession() {
        const request = yield* HttpServerRequest.HttpServerRequest;
        const web = yield* HttpServerRequest.toWeb(request).pipe(Effect.orDie);
        const id = web.headers.get(LEGACY_SESSION_HEADER) ?? "";

        return HttpServerResponse.fromWeb(yield* session.handle(web, id));
      }),
    }))
  );
