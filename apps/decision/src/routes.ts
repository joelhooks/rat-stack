import {
  coldExportOf,
  encodeColdExport,
} from "@rat-stack/decision-domain/cold-export";
import type { DecisionActorTag } from "@rat-stack/decision-domain/decision-actor.context";
import type { HttpEffect } from "alchemy/Http";
import { Cause, Clock, Effect, Option, Predicate, SchemaIssue } from "effect";
import { HttpApiSchemaError } from "effect/http-api/HttpApiError";
import { isHttpServerError } from "effect/http/HttpServerError";
import * as HttpServerRequest from "effect/http/HttpServerRequest";
import * as HttpServerResponse from "effect/http/HttpServerResponse";

import { queryNames } from "./decision-apis.ts";
import type { InboxArchiveService } from "./inbox-sql.ts";
import type { PrincipalsService } from "./principals.ts";
import { sinceOf, urlOf } from "./stream-cursor.ts";
import { webDeskRoutes } from "./web-desk.ts";
import type { WebDeskFiles } from "./web-desk.ts";

type Response = HttpServerResponse.HttpServerResponse;

export interface HubPort {
  readonly cursor: Effect.Effect<number>;
  readonly mintTicket: Effect.Effect<{
    readonly ticket: string;
    readonly expiresAt: number;
  }>;
  readonly redeemTicket: (ticket: string) => Effect.Effect<boolean>;
  readonly socket: (since: number | undefined) => Effect.Effect<Response>;
  readonly stream: (since: number | undefined) => Effect.Effect<Response>;
}

export interface ServedApi {
  readonly http: HttpEffect;
  readonly rpc: HttpEffect;
}

export interface DecisionRoutes {
  readonly principals: PrincipalsService;
  readonly hub: HubPort;
  readonly archive: InboxArchiveService;
  readonly personNotes?: boolean;
  readonly webDesk: WebDeskFiles;
  readonly apis: {
    readonly person: ServedApi;
    readonly switchboard: ServedApi;
    readonly desk: ServedApi;
    readonly sideChat: ServedApi;
  };
}

const readers = ["Person", "Switchboard"] as const;

const refuse = (status: number, error: string, message: string) =>
  HttpServerResponse.jsonUnsafe({ error, message }, { status });

const unauthenticated = HttpServerResponse.setHeader(
  refuse(
    401,
    "unauthenticated",
    "This request has no valid credential. The inbox is private. Fix: send a current token in the `authorization` header, or sign in through Cloudflare Access."
  ),
  "www-authenticate",
  'Bearer realm="decision"'
);

const forbidden = (tag: DecisionActorTag, allowed: readonly string[]) =>
  refuse(
    403,
    "forbidden",
    `A ${tag} credential can't use this route. It belongs to ${allowed.join(" or ")}. Fix: call the route for a \`${tag}\` caller instead.`
  );

const notFound = refuse(
  404,
  "not-found",
  "There is no such route. Nothing was changed. Fix: use a route listed in `apps/decision/README.md`."
);

const unavailable = refuse(
  503,
  "unavailable",
  "The inbox could not finish this request. Saved cards are safe. Fix: send the same request again with the same `submissionKey` or `idempotencyKey`."
);

const formatIssues = SchemaIssue.makeFormatterStandardSchemaV1({
  leafHook: () => "Invalid field",
  checkHook: () => "Invalid field",
});

const publicFields = new Set([
  "target",
  "input",
  "commandId",
  "decisionId",
  "cardRevision",
  "values",
  "submissionKey",
  "idempotencyKey",
  "provenance",
  "tieSideChat",
  "card",
  "contentDigest",
]);

const badRequest = (field: string) =>
  Effect.logWarning("Invalid decision request", { field }).pipe(
    Effect.as(
      refuse(
        400,
        "bad-request",
        `Invalid or missing ${field}. Nothing was recorded. Fix: send valid JSON matching the command or query schema.`
      )
    )
  );

const requestFailure = <E>(cause: Cause.Cause<E>) => {
  const failure = Cause.squash(cause);

  if (
    isHttpServerError(failure) &&
    Predicate.isTagged(failure.reason, "RequestParseError")
  ) {
    return badRequest("request body");
  }

  if (!HttpApiSchemaError.is(failure) || failure.kind !== "Payload") {
    return Effect.failCause(cause);
  }

  const path = formatIssues(failure.cause.issue).issues[0]?.path ?? [];

  const fields = path.filter(
    (key): key is string => Predicate.isString(key) && publicFields.has(key)
  );

  return badRequest(fields.join(".") || "JSON body");
};

const isUpgrade = ({ headers }: HttpServerRequest.HttpServerRequest) =>
  headers.upgrade?.toLowerCase() === "websocket";

const withoutPrefix = (
  request: HttpServerRequest.HttpServerRequest,
  prefix: string
) => {
  const url = request.url.slice(prefix.length);
  const [name = ""] = url.slice(1).split("?");

  return request.method === "POST" && queryNames.has(name)
    ? HttpServerRequest.toWeb(request).pipe(
        Effect.map((web) =>
          web.bodyUsed || web.body?.locked === true
            ? undefined
            : HttpServerRequest.fromWeb(
                new Request(web, { method: "QUERY" })
              ).modify({ url })
        )
      )
    : Effect.succeed(request.modify({ url }));
};

const failureName = (cause: Cause.Cause<unknown>) => {
  const failure = Cause.squash(cause);

  return Predicate.hasProperty(failure, "_tag")
    ? String(failure._tag)
    : "Defect";
};

const isMissingRoute = (cause: Cause.Cause<unknown>) => {
  const failure = Cause.squash(cause);

  return (
    Predicate.isTagged(failure, "HttpServerError") &&
    Predicate.hasProperty(failure, "reason") &&
    Predicate.isTagged(failure.reason, "RouteNotFound")
  );
};

export const decisionRoutes = ({
  apis,
  archive,
  hub,
  principals,
  personNotes = false,
  webDesk,
}: DecisionRoutes): HttpEffect => {
  const surfaces = [
    { prefix: "/person", allowed: ["Person"], api: apis.person },
    { prefix: "/switchboard", allowed: ["Switchboard"], api: apis.switchboard },
    { prefix: "/desk", allowed: ["Desk"], api: apis.desk },
    { prefix: "/side-chat", allowed: ["SideChatAgent"], api: apis.sideChat },
  ] as const;

  const desk = webDeskRoutes(webDesk);

  const serveApi = Effect.fnUntraced(function* serveApi(
    { http, rpc }: ServedApi,
    prefix: string,
    pathname: string
  ) {
    if (pathname === prefix || pathname === `${prefix}/`) {
      return yield* rpc;
    }

    const request = yield* HttpServerRequest.HttpServerRequest;

    const local = yield* withoutPrefix(request, prefix);

    if (local === undefined) {
      return yield* badRequest("request body");
    }

    return yield* http.pipe(
      Effect.provideService(HttpServerRequest.HttpServerRequest, local),
      Effect.catchCause(requestFailure)
    );
  }, Effect.orDie);

  const exportInbox = Effect.gen(function* exportInbox() {
    const cursor = yield* hub.cursor;

    const json = yield* encodeColdExport(
      coldExportOf({
        exportedAt: yield* Clock.currentTimeMillis,
        cursor,
        cards: yield* archive.cards,
        bulletins: yield* archive.bulletins,
      })
    );

    return HttpServerResponse.text(json, { contentType: "application/json" });
  });

  const mintTicket = hub.mintTicket.pipe(
    Effect.map((ticket) =>
      HttpServerResponse.jsonUnsafe(ticket, { status: 201 })
    )
  );

  const signedIn = Effect.fnUntraced(function* signedIn(
    allowed: readonly DecisionActorTag[],
    serve: HttpEffect
  ) {
    const { headers } = yield* HttpServerRequest.HttpServerRequest;
    const actor = yield* principals.resolve(headers);

    if (Option.isNone(actor)) {
      return unauthenticated;
    }

    const { _tag: tag } = actor.value;

    return allowed.includes(tag) ? yield* serve : forbidden(tag, allowed);
  });

  const joinSocket = Effect.gen(function* joinSocket() {
    const request = yield* HttpServerRequest.HttpServerRequest;
    const since = sinceOf(request);
    const ticket = urlOf(request).searchParams.get("ticket");
    const join = hub.socket(since);

    if (!isUpgrade(request)) {
      return yield* signedIn(
        readers,
        Effect.succeed(HttpServerResponse.empty({ status: 426 }))
      );
    }

    if (ticket !== null) {
      return (yield* hub.redeemTicket(ticket)) ? yield* join : unauthenticated;
    }

    return request.headers.authorization === undefined
      ? unauthenticated
      : yield* signedIn(readers, join);
  });

  const route = Effect.gen(function* route() {
    const request = yield* HttpServerRequest.HttpServerRequest;
    const { pathname } = urlOf(request);
    const call = `${request.method} ${pathname}`;

    if (call === "GET /healthz") {
      return HttpServerResponse.jsonUnsafe({
        status: "ok",
        service: "decision",
      });
    }

    if (call === "GET /person/capabilities") {
      return yield* signedIn(
        ["Person"],
        Effect.succeed(
          HttpServerResponse.jsonUnsafe({
            personNotes,
            sideChatAnswers: principals.sideChatAnswers === true,
            sideChatEdits: principals.sideChatEdits === true,
            sideChatClose: principals.sideChatClose === true,
            sideChatTie: principals.sideChatTie === true,
          })
        )
      );
    }

    if (call === "GET /ws") {
      return yield* joinSocket;
    }

    if (call === "GET /stream") {
      return yield* signedIn(readers, hub.stream(sinceOf(request)));
    }

    if (call === "POST /ws-ticket") {
      return yield* signedIn(readers, mintTicket);
    }

    if (call === "GET /export") {
      return yield* signedIn(readers, exportInbox.pipe(Effect.orDie));
    }

    const deskFile = desk.get(call);

    if (deskFile !== undefined) {
      return yield* signedIn(["Person"], deskFile);
    }

    const surface = surfaces.find(
      ({ prefix }) => pathname === prefix || pathname.startsWith(`${prefix}/`)
    );

    return surface === undefined
      ? yield* signedIn(
          ["Person", "Switchboard", "Desk", "SideChatAgent"],
          Effect.succeed(notFound)
        )
      : yield* signedIn(
          surface.allowed,
          serveApi(surface.api, surface.prefix, pathname)
        );
  });

  return route.pipe(
    Effect.catchCause((cause) => {
      if (Cause.hasInterruptsOnly(cause)) {
        return Effect.interrupt;
      }

      return isMissingRoute(cause)
        ? Effect.succeed(notFound)
        : Effect.logError("A decision request failed", {
            failure: failureName(cause),
          }).pipe(Effect.as(unavailable));
    }),
    Effect.map((response) =>
      response.status === 101
        ? response
        : HttpServerResponse.setHeaders(response, {
            "cache-control": "private, no-store",
            "x-content-type-options": "nosniff",
            "x-robots-tag": "noindex, nofollow",
          })
    )
  );
};
