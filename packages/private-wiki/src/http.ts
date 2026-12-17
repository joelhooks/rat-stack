import { Effect, Match, Option, Schema } from "effect";

import {
  buildConceptGraph,
  buildSearchIndex,
  buildTaxonomyTree,
  canonicalId,
  healthStatusFor,
  resolveBrowseView,
  resolveHomeView,
  resolvePageById,
  resolveSearchView,
} from "./corpus.js";
import { AccessGate } from "./gate.js";
import type { AccessGateService } from "./gate.js";
import { wikiLinkPath } from "./references.js";
import {
  privateWikiCss,
  renderGateChallengeHtml,
  renderPageHtml,
} from "./render.js";
import {
  HealthStatusSchema,
  MissingViewSchema,
  PageViewSchema,
  SearchIndexSchema,
} from "./schema.js";
import type { CorpusConfig, CorpusSnapshot, PageView } from "./schema.js";
import { PrivateWiki } from "./service.js";
import type { PrivateWikiService } from "./service.js";

const encodePageViewJson = Schema.encodeEffect(
  Schema.fromJsonString(PageViewSchema)
);

const encodeSearchIndexJson = Schema.encodeEffect(
  Schema.fromJsonString(SearchIndexSchema)
);

const encodeHealthJson = Schema.encodeEffect(
  Schema.fromJsonString(HealthStatusSchema)
);

const SAFE_PATH_SEGMENT = /^[\w-]+$/u;

const sanitizeNextPath = (raw: string | null): string => {
  if (raw === null || !raw.startsWith("/") || raw.startsWith("//")) {
    return "/";
  }

  return raw;
};

const wantsJson = (request: Request, pathname: string): boolean => {
  if (pathname.endsWith(".json") || pathname === "/healthz") {
    return true;
  }

  const accept = request.headers.get("accept") ?? "";

  return accept.includes("application/json") && !accept.includes("text/html");
};

const makeResponse = (
  body: string | null,
  status: number,
  contentType: string,
  baseHeaders: Readonly<Record<string, string>>,
  method: string,
  extraHeaders?: Readonly<Record<string, string>>
): Response =>
  new Response(method === "HEAD" ? null : body, {
    headers: {
      ...baseHeaders,
      "content-type": contentType,
      ...extraHeaders,
    },
    status,
  });

const redirectResponse = (
  location: string,
  status: number,
  baseHeaders: Readonly<Record<string, string>>,
  setCookie = ""
): Response => {
  const headers = new Headers(baseHeaders);
  headers.set("location", location);

  if (setCookie !== "") {
    headers.set("set-cookie", setCookie);
  }

  return new Response(null, { headers, status });
};

const decodeSegment = (raw: string): Option.Option<string> => {
  try {
    const decoded = decodeURIComponent(raw);

    return SAFE_PATH_SEGMENT.test(decoded)
      ? Option.some(decoded)
      : Option.none();
  } catch {
    return Option.none();
  }
};

const parseFormLogin = (
  request: Request
): Effect.Effect<{ readonly next: string; readonly passphrase: string }> =>
  Effect.promise(() => request.text()).pipe(
    Effect.map((raw) => {
      const params = new URLSearchParams(raw);

      return {
        next: sanitizeNextPath(params.get("next")),
        passphrase: params.get("passphrase") ?? "",
      };
    })
  );

const handleAuthRoute = (
  request: Request,
  pathname: string,
  method: string,
  wiki: PrivateWikiService,
  gate: AccessGateService
): Effect.Effect<Option.Option<Response>> => {
  const baseHeaders = gate.policy.headers;

  if (pathname === "/_auth/login") {
    if (method !== "POST") {
      return Effect.succeedSome(
        makeResponse(
          null,
          405,
          "text/plain; charset=utf-8",
          baseHeaders,
          method,
          { allow: "POST" }
        )
      );
    }

    return parseFormLogin(request).pipe(
      Effect.flatMap(({ next, passphrase }) =>
        gate.authenticate(passphrase).pipe(
          Effect.match({
            onFailure: () =>
              Option.some(
                makeResponse(
                  renderGateChallengeHtml(wiki.config, next, true),
                  401,
                  "text/html; charset=utf-8",
                  baseHeaders,
                  method
                )
              ),
            onSuccess: (setCookie) =>
              Option.some(redirectResponse(next, 303, baseHeaders, setCookie)),
          })
        )
      )
    );
  }

  if (pathname === "/_auth/logout") {
    if (method !== "POST") {
      return Effect.succeedSome(
        makeResponse(
          null,
          405,
          "text/plain; charset=utf-8",
          baseHeaders,
          method,
          { allow: "POST" }
        )
      );
    }

    return Effect.succeedSome(
      redirectResponse("/", 303, baseHeaders, gate.clearCookie())
    );
  }

  return Effect.succeedNone;
};

const healthResponse = (
  wiki: PrivateWikiService,
  baseHeaders: Readonly<Record<string, string>>,
  method: string
): Effect.Effect<Response> =>
  Effect.gen(function* renderHealth() {
    const corpus = yield* wiki.snapshot.pipe(Effect.option);

    if (Option.isNone(corpus)) {
      return makeResponse(
        '{"ok":false}',
        503,
        "application/json; charset=utf-8",
        baseHeaders,
        method
      );
    }

    const body = yield* encodeHealthJson(healthStatusFor(corpus.value)).pipe(
      Effect.orDie
    );

    return makeResponse(
      body,
      200,
      "application/json; charset=utf-8",
      baseHeaders,
      method
    );
  });

const serveMarkdownRoute = (
  corpus: CorpusSnapshot,
  rawId: string,
  baseHeaders: Readonly<Record<string, string>>,
  method: string
): Response => {
  const maybeId = decodeSegment(rawId);

  if (Option.isNone(maybeId)) {
    return makeResponse(
      "Not Found",
      404,
      "text/plain; charset=utf-8",
      baseHeaders,
      method
    );
  }

  const maybeRedirect = canonicalId(corpus, maybeId.value);

  if (Option.isSome(maybeRedirect)) {
    return redirectResponse(
      `${wikiLinkPath(maybeRedirect.value)}.md`,
      301,
      baseHeaders
    );
  }

  const source = corpus.bodies.get(maybeId.value);

  if (source === undefined) {
    return makeResponse(
      "Not Found",
      404,
      "text/plain; charset=utf-8",
      baseHeaders,
      method
    );
  }

  return makeResponse(
    source,
    200,
    "text/markdown; charset=utf-8",
    baseHeaders,
    method
  );
};

const normalizeRoutePath = (pathname: string) => {
  if (!pathname.endsWith(".json")) {
    return { isJson: false, routePath: pathname };
  }

  if (pathname === "/index.json") {
    return { isJson: true, routePath: "/" };
  }

  return { isJson: true, routePath: pathname.slice(0, -".json".length) };
};

const resolveViewForPath = (
  corpus: CorpusSnapshot,
  config: CorpusConfig,
  routePath: string,
  query: string
): PageView => {
  if (routePath === "/") {
    return resolveHomeView(corpus, config);
  }

  if (routePath === "/taxonomy") {
    return buildTaxonomyTree(corpus);
  }

  if (routePath === "/graph") {
    return buildConceptGraph(corpus);
  }

  if (routePath === "/search") {
    return resolveSearchView(corpus, config, query);
  }

  const wikiMatch = /^\/wiki\/(?<rawId>[^/]+)$/u.exec(routePath);

  if (wikiMatch !== null) {
    const maybeId = decodeSegment(wikiMatch.groups?.rawId ?? "");

    return Option.isSome(maybeId)
      ? resolvePageById(corpus, config, maybeId.value, routePath)
      : MissingViewSchema.make({ path: routePath });
  }

  const browseMatch = /^\/browse\/(?<rawType>[^/]+)$/u.exec(routePath);

  if (browseMatch !== null) {
    const maybeType = decodeSegment(browseMatch.groups?.rawType ?? "");

    if (Option.isSome(maybeType)) {
      return resolveBrowseView(corpus, config, maybeType.value, routePath);
    }
  }

  return MissingViewSchema.make({ path: routePath });
};

const serveCorpusRoute = (
  corpus: CorpusSnapshot,
  config: CorpusConfig,
  url: URL,
  baseHeaders: Readonly<Record<string, string>>,
  method: string,
  gated: boolean
): Effect.Effect<Response> =>
  Effect.gen(function* serveContent() {
    const { pathname } = url;

    if (pathname === "/llms.txt") {
      return makeResponse(
        corpus.llmsTxt,
        200,
        "text/plain; charset=utf-8",
        baseHeaders,
        method
      );
    }

    if (pathname === "/llms-full.txt") {
      return makeResponse(
        corpus.llmsFullTxt,
        200,
        "text/plain; charset=utf-8",
        baseHeaders,
        method
      );
    }

    if (pathname === "/search-index.json") {
      const body = yield* encodeSearchIndexJson(
        buildSearchIndex(corpus, config)
      );

      return makeResponse(
        body,
        200,
        "application/json; charset=utf-8",
        baseHeaders,
        method
      );
    }

    const markdownMatch = /^\/wiki\/(?<rawId>[^/]+)\.md$/u.exec(pathname);

    if (markdownMatch !== null) {
      return serveMarkdownRoute(
        corpus,
        markdownMatch.groups?.rawId ?? "",
        baseHeaders,
        method
      );
    }

    const { isJson, routePath } = normalizeRoutePath(pathname);
    const wikiMatch = /^\/wiki\/(?<rawId>[^/]+)$/u.exec(routePath);

    if (wikiMatch !== null) {
      const maybeId = decodeSegment(wikiMatch.groups?.rawId ?? "");

      if (Option.isSome(maybeId)) {
        const maybeRedirect = canonicalId(corpus, maybeId.value);

        if (Option.isSome(maybeRedirect)) {
          return redirectResponse(
            `${wikiLinkPath(maybeRedirect.value)}${isJson ? ".json" : ""}`,
            301,
            baseHeaders
          );
        }
      }
    }

    const pageView = resolveViewForPath(
      corpus,
      config,
      routePath,
      url.searchParams.get("q") ?? ""
    );

    const status = Match.value(pageView).pipe(
      Match.tag("Missing", () => 404),
      Match.orElse(() => 200)
    );

    if (isJson) {
      const json = yield* encodePageViewJson(pageView);

      return makeResponse(
        json,
        status,
        "application/json; charset=utf-8",
        baseHeaders,
        method
      );
    }

    return makeResponse(
      renderPageHtml(pageView, corpus, config, gated),
      status,
      "text/html; charset=utf-8",
      baseHeaders,
      method
    );
  }).pipe(Effect.orDie);

export const handlePrivateWikiRequest: (
  request: Request
) => Effect.Effect<Response, never, PrivateWiki | AccessGate> = Effect.fn(
  "PrivateWiki.handleRequest"
)(function* handlePrivateWikiRequest(request: Request) {
  const wiki = yield* PrivateWiki;
  const gate = yield* AccessGate;
  const url = new URL(request.url);
  const { pathname } = url;
  const method = request.method.toUpperCase();
  const baseHeaders = gate.policy.headers;

  if (
    pathname === "/assets/reader.css" &&
    (method === "GET" || method === "HEAD")
  ) {
    return makeResponse(
      privateWikiCss,
      200,
      "text/css; charset=utf-8",
      baseHeaders,
      method
    );
  }

  const authResponse = yield* handleAuthRoute(
    request,
    pathname,
    method,
    wiki,
    gate
  );

  if (Option.isSome(authResponse)) {
    return authResponse.value;
  }

  if (pathname === "/healthz" && gate.policy.publicHealthz) {
    if (method !== "GET" && method !== "HEAD") {
      return makeResponse(
        null,
        405,
        "text/plain; charset=utf-8",
        baseHeaders,
        method,
        { allow: "GET, HEAD" }
      );
    }

    return yield* healthResponse(wiki, baseHeaders, method);
  }

  const decision = yield* gate.check(request);

  const gatedResponse = Match.value(decision).pipe(
    Match.tagsExhaustive({
      Allowed: () => Option.none<Response>(),
      BootstrapRedirect: ({ location, setCookie }) =>
        Option.some(redirectResponse(location, 303, baseHeaders, setCookie)),
      Challenge: ({ reason }) =>
        Option.some(
          wantsJson(request, pathname)
            ? makeResponse(
                JSON.stringify({ error: "unauthorized", reason }),
                401,
                "application/json; charset=utf-8",
                baseHeaders,
                method
              )
            : makeResponse(
                renderGateChallengeHtml(
                  wiki.config,
                  sanitizeNextPath(`${pathname}${url.search}`),
                  reason === "invalid-credentials"
                ),
                401,
                "text/html; charset=utf-8",
                baseHeaders,
                method
              )
        ),
    })
  );

  if (Option.isSome(gatedResponse)) {
    return gatedResponse.value;
  }

  if (method !== "GET" && method !== "HEAD") {
    return makeResponse(
      null,
      405,
      "text/plain; charset=utf-8",
      baseHeaders,
      method,
      { allow: "GET, HEAD" }
    );
  }

  if (pathname === "/healthz") {
    return yield* healthResponse(wiki, baseHeaders, method);
  }

  const corpusResult = yield* wiki.snapshot.pipe(Effect.option);

  if (Option.isNone(corpusResult)) {
    return makeResponse(
      "Private wiki corpus is unavailable.",
      503,
      "text/plain; charset=utf-8",
      baseHeaders,
      method
    );
  }

  return yield* serveCorpusRoute(
    corpusResult.value,
    wiki.config,
    url,
    baseHeaders,
    method,
    gate.policy.gated
  );
});
