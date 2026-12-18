import type { RequirementsOf } from "@rat-stack/capability/contract";
import { measureGuide, toGuide } from "@rat-stack/capability/guide";
import { toHttpApi } from "@rat-stack/capability/http-api";
import { CafeDirectory } from "@rat-stack/core/cafe-directory";
import { personProfile } from "@rat-stack/core/cafe-people";
import { AssetReadError } from "@rat-stack/core/contracts";
import type { ResourceNotFound } from "@rat-stack/core/contracts";
import { Flags } from "@rat-stack/core/flags";
import { IntakeTicket } from "@rat-stack/core/intake";
import type { InterestTokens } from "@rat-stack/core/interest";
import { webCryptoLayer } from "@rat-stack/core/web-crypto";
import { Learner } from "@rat-stack/learn/learner";
import * as AlchemyHttp from "alchemy/Http";
import {
  Cause,
  Context,
  Effect,
  Layer,
  Option,
  Predicate,
  Schema,
} from "effect";
import * as HttpApiBuilder from "effect/http-api/HttpApiBuilder";
import * as HttpApiSchema from "effect/http-api/HttpApiSchema";
import * as HttpHeaders from "effect/http/Headers";
import * as HttpEffect from "effect/http/HttpEffect";
import * as HttpRouter from "effect/http/HttpRouter";
import * as HttpServerRequest from "effect/http/HttpServerRequest";
import * as HttpServerResponse from "effect/http/HttpServerResponse";

import { a2aError, decodeA2aRequest, handleA2aRequest } from "./a2a.js";
import { feedbackRequestMiddleware } from "./agent-feedback/feedback-request.js";
import type { AgentFeedbackOptions } from "./agent-feedback/feedback-request.js";
import {
  llmsText,
  resourcesIndexMarkdown,
  searchResultsMarkdown,
  sitemapMarkdown,
} from "./agent-router.js";
import { apiDecodeRefusal } from "./api-refusal.js";
import { cafeDirectoryLayer } from "./cafe-directory.js";
import { cafeAtomFeed } from "./cafe-feed.js";
import {
  authenticatedCapabilities,
  capabilities,
  contentCapabilities,
  listCafeNews,
  search,
} from "./capabilities/index.js";
import { learnLayer } from "./capabilities/learn.js";
import type { ContentCatalogData as ContentCatalog } from "./content-data.js";
import { contentWithOrigin } from "./content-origin.js";
import { cacheCompletedWhen, ContentStore } from "./content-store.js";
import {
  a2aAgentCard,
  agentSkillPath,
  agentSkillsIndex,
  apiCatalog,
  ardManifest,
  authMarkdown,
  linkHeaderForPage,
  mcpServerCard,
  mcpVersionText,
  robotsText,
  sitemapXml,
  staticContentVersion,
  staticAssetGeneration,
} from "./content.js";
import { ErrorPageRenderer } from "./error-page-renderer.js";
import { renderErrorPage } from "./error-page.js";
import type { ErrorPage } from "./error-page.js";
import {
  executorSkillRoutes,
  executorSkillsIndexPath,
} from "./executor-skills.js";
import { flagsLayer } from "./flags.js";
import { privateHttpTracingLayer } from "./http-privacy.js";
import { joinRequestMiddleware } from "./interest/join-request.js";
import { withAvailablePageTicket } from "./interest/page-ticket.js";
import { retiredInterestRoutes } from "./interest/retired-routes.js";
import { interestRoutes } from "./interest/routes.js";
import type { InterestOptions } from "./interest/routes.js";
import { UNSUBSCRIBE_PATH, unsubscribeRoutes } from "./interest/unsubscribe.js";
import { disabledFeedbackRequests } from "./learn-feedback-off.js";
import {
  inspectMcpRequest,
  legacySessionOf,
  MODERN_MCP_VERSION,
  routeLegacyMcp,
} from "./legacy-mcp/routing.js";
import type { LegacyMcpRouter, JsonRpcEnvelope } from "./legacy-mcp/routing.js";
import type { modernMcpLayer } from "./mcp-surface.js";
import { acceptedMediaTypes, acceptsHtml } from "./negotiation.js";
import { logRequestIncident } from "./observability.js";
import { promptLibraryLayer } from "./prompt-library.js";
import type { RateLimitName, RateLimits } from "./rate-limits.js";
import { IncidentDetails, NoVerifyDetails } from "./reader-error-page.js";
import {
  hasSearchInput,
  searchKindOf,
  searchQueryOf,
} from "./search-request.js";
import {
  contentSecurityPolicy,
  readerPagePolicy,
  secureResponse,
} from "./security.js";
import { StaticAssets } from "./static-assets.js";
import {
  suggestRequestMiddleware,
  suggestRoutes,
} from "./suggestions/suggest-request.js";
import type { SuggestionOptions } from "./suggestions/suggest-request.js";
import { swagRequestMiddleware, swagRoutes } from "./swag/swag-request.js";
import type { SwagOptions } from "./swag/swag-request.js";
import { decodeEd25519PrivateJwk, publicKeyDirectory } from "./web-bot-auth.js";

export type { LegacyMcpRouter } from "./legacy-mcp/routing.js";

class EdgeCacheFailed extends Schema.TaggedError<
  EdgeCacheFailed,
  { readonly brand: unique symbol }
>()("EdgeCacheFailed", {
  cause: Schema.Defect(),
  operation: Schema.Literals(["match", "put"]),
}) {}

const markdown = (body: string) =>
  HttpServerResponse.text(body, {
    contentType: "text/markdown; charset=utf-8",
  });

const json = (body: Schema.Json, contentType = "application/json") =>
  HttpServerResponse.jsonUnsafe(body, {
    contentType,
    headers: { "access-control-allow-origin": "*" },
  });

const originOf = (request: HttpServerRequest.HttpServerRequest) =>
  new URL(request.url, "https://ratstack.sh").origin;

const pathQuery = (pathname: string) => {
  const segments = pathname.split("/").filter((segment) => segment !== "");
  const last = segments.pop() ?? "";
  const extensionless = last.replace(/\.[^.]+$/u, "");

  return [...segments, extensionless]
    .flatMap((segment) => segment.split(/[._-]+/u))
    .filter((segment) => segment !== "")
    .join(" ");
};

const errorResponse = (
  request: HttpServerRequest.HttpServerRequest,
  page: ErrorPage,
  isHtml = acceptsHtml(request)
) =>
  isHtml
    ? ErrorPageRenderer.pipe(
        Effect.flatMap((renderer) => renderer.html(page, originOf(request)))
      )
    : Effect.succeed(
        HttpServerResponse.text(
          renderErrorPage(page, originOf(request), false),
          {
            contentType: "text/markdown; charset=utf-8",
            status: page.code,
          }
        )
      );

const searchNotFound = (request: HttpServerRequest.HttpServerRequest) => {
  const { pathname } = new URL(request.url, "https://ratstack.sh");
  const query = pathQuery(pathname);

  return search.handler({ limit: 3, query }).pipe(
    Effect.flatMap(({ matches }) =>
      errorResponse(request, {
        code: 404,
        matches,
        message: "That bin got pulled out.",
        path: pathname,
        title: "Not found",
      })
    )
  );
};

const machinePath = (pathname: string) =>
  pathname === UNSUBSCRIBE_PATH ||
  pathname === "/api" ||
  pathname.startsWith("/api/") ||
  pathname === "/mcp" ||
  pathname.startsWith("/mcp/") ||
  pathname === "/openapi.json" ||
  pathname.startsWith("/openapi.json/") ||
  pathname === "/a2a" ||
  pathname.startsWith("/a2a/") ||
  pathname.startsWith("/.well-known/");

export interface StaticResponseCache {
  readonly match: (request: Request) => Promise<Response | undefined>;
  readonly put: (request: Request, response: Response) => Promise<void>;
}

const staticPaths = new Set([
  "/auth.md",
  "/news.xml",
  "/community.xml",
  "/llms.txt",
  "/llms-full.txt",
  "/openapi.json",
  "/resources",
  "/resources.md",
  "/robots.txt",
  "/sitemap.md",
  "/sitemap.xml",
  "/.well-known/agent-card.json",
  "/.well-known/agent.json",
  "/.well-known/agent-skills/index.json",
  "/.well-known/ai-catalog.json",
  "/.well-known/api-catalog",
  "/.well-known/mcp.json",
]);

const staticCacheControl =
  "public, max-age=60, s-maxage=31536000, stale-while-revalidate=86400";

const assetCacheControl =
  "public, max-age=14400, s-maxage=31536000, stale-while-revalidate=86400";

const staticRepresentation = () => "default";

const staticEtag = (path: string, representation: string) =>
  `W/"${staticContentVersion}:${representation}:${encodeURIComponent(path)}"`;

const assetEtag = (path: string) =>
  `W/"${staticAssetGeneration}:default:${encodeURIComponent(path)}"`;

const matchesEtag = (requestValue: string | undefined, etag: string) =>
  requestValue
    ?.split(",")
    .map((value) => value.trim())
    .some((value) => value === etag || value === "*") === true;

const staticAssetPagePath = (path: string, catalog: ContentCatalog) => {
  if (catalog.pageRoutes.includes(path)) {
    return path;
  }

  if (path === "/index.md") {
    return "/";
  }

  const canonical = path.endsWith(".md") ? path.slice(0, -3) : undefined;

  return canonical !== undefined && catalog.pageRoutes.includes(canonical)
    ? canonical
    : undefined;
};

const staticHeaders = (
  path: string,
  etag: string,
  cacheStatus: "HIT" | "MISS" | "REVALIDATED"
) => {
  const headers = HttpHeaders.fromInput({
    "cache-control": staticCacheControl,
    etag,
    "x-ratstack-cache": cacheStatus,
  });

  return headers;
};

const assetImageContentType = (path: string) => {
  if (path.endsWith(".md")) {
    return "text/markdown; charset=utf-8";
  }

  if (path.endsWith(".json")) {
    return "application/json; charset=utf-8";
  }

  if (path.endsWith(".cjs") || path.endsWith("/LICENSE")) {
    return "text/plain; charset=utf-8";
  }

  if (path.endsWith(".jpg")) {
    return "image/jpeg";
  }

  if (path.endsWith(".webp")) {
    return "image/webp";
  }

  if (path.endsWith(".ico")) {
    return "image/x-icon";
  }

  if (path.endsWith(".svg")) {
    return "image/svg+xml; charset=utf-8";
  }

  return "image/png";
};

const assetImageResponse = (
  request: HttpServerRequest.HttpServerRequest,
  path: string,
  bytes: Uint8Array
) => {
  const etag = assetEtag(path);
  const revalidated = matchesEtag(request.headers["if-none-match"], etag);

  let headers = HttpHeaders.set(
    staticHeaders(path, etag, revalidated ? "REVALIDATED" : "MISS"),
    "cache-control",
    path.endsWith(".jpg") || path.endsWith(".webp")
      ? "public, max-age=86400"
      : assetCacheControl
  );

  if (path.startsWith("/tokenmaxx/")) {
    headers = HttpHeaders.set(headers, "x-robots-tag", "noindex");
  }

  if (revalidated) {
    return HttpServerResponse.empty({ headers, status: 304 });
  }

  return HttpServerResponse.uint8Array(bytes, {
    contentType: assetImageContentType(path),
    headers,
  });
};

const assetPageResponse = (
  request: HttpServerRequest.HttpServerRequest,
  path: string,
  bytes: Uint8Array
) => {
  const etag = assetEtag(path);
  const revalidated = matchesEtag(request.headers["if-none-match"], etag);

  const headers = HttpHeaders.fromInput({
    "cache-control": assetCacheControl,
    etag,
    vary: "Accept",
    "x-ratstack-cache": revalidated ? "REVALIDATED" : "MISS",
  });

  if (revalidated) {
    return HttpServerResponse.empty({ headers, status: 304 });
  }

  return HttpServerResponse.text(
    contentWithOrigin(new TextDecoder().decode(bytes), originOf(request)),
    { contentType: "text/markdown; charset=utf-8", headers }
  );
};

const searchPageLimit = 10;

const requestUrl = (request: HttpServerRequest.HttpServerRequest) =>
  new URL(request.url, "https://ratstack.sh");

const isSearchQuery = (request: HttpServerRequest.HttpServerRequest) =>
  hasSearchInput(requestUrl(request));

const searchRefusal = (message: string) =>
  HttpServerResponse.text(`${message}\n`, {
    contentType: "text/markdown; charset=utf-8",
    headers: { "cache-control": "no-store", vary: "Accept" },
    status: 400,
  });

const unavailableResponse = (request: HttpServerRequest.HttpServerRequest) =>
  errorResponse(
    request,
    {
      code: 503,
      message: "Static content is unavailable. Retry shortly.",
      path: new URL(request.url, "https://ratstack.sh").pathname,
      title: "Service unavailable",
    },
    !new URL(request.url, "https://ratstack.sh").pathname.endsWith(".md") &&
      acceptsHtml(request)
  ).pipe(
    Effect.map(
      HttpServerResponse.setHeaders({
        "cache-control": "no-store",
        vary: "Accept",
      })
    )
  );

const pageAliases = new Map([
  ["/rattube", "/tube"],
  ["/rat-tube", "/tube"],
  ["/all-stars", "/community"],
  ["/allstars", "/community"],
  ["/humans", "/community"],
  ["/all-stars.md", "/community.md"],
  ["/all-stars.svx", "/community"],
  ["/all-stars.xml", "/community.xml"],
]);

const legacyAllStarsProfile = /^\/all-stars\/(?<slug>[^/]+?)(?:\.svx)?$/u;

const pageRedirect = (path: string) => {
  const profile = legacyAllStarsProfile.exec(path)?.groups?.slug;

  return profile === undefined
    ? pageAliases.get(path)
    : `/community/${profile}`;
};

const assetRoutes = (
  assets: StaticAssets["Service"],
  store: ContentStore["Service"]
) =>
  HttpRouter.middleware(
    (httpEffect) =>
      Effect.gen(function* serveStaticAsset() {
        const request = yield* HttpServerRequest.HttpServerRequest;

        const { pathname: path, search: query } = new URL(
          request.url,
          "https://ratstack.sh"
        );

        if (
          (request.method !== "GET" && request.method !== "HEAD") ||
          machinePath(path) ||
          path === "/tokenmaxx" ||
          isSearchQuery(request)
        ) {
          return yield* httpEffect;
        }

        const redirect = pageRedirect(path);

        if (redirect !== undefined) {
          return HttpServerResponse.empty({
            headers: { location: `${redirect}${query}` },
            status: 301,
          });
        }

        return yield* Effect.gen(function* readStaticAsset() {
          if (path === "/tokenmaxx/setup.md") {
            return HttpServerResponse.uint8Array(yield* assets.read(path), {
              contentType: "text/markdown; charset=utf-8",
              headers: { "cache-control": assetCacheControl },
            });
          }

          const catalog = yield* store.catalog;

          if (
            path.endsWith(".svx") &&
            catalog.pageRoutes.includes(path.slice(0, -4))
          ) {
            return HttpServerResponse.empty({
              headers: { location: `${path.slice(0, -4)}${query}` },
              status: 301,
            });
          }

          const page = staticAssetPagePath(path, catalog);
          const image = catalog.imagePaths.includes(path);

          if (page === undefined && !image) {
            return yield* httpEffect;
          }

          const stem = page === "/" ? "/index" : page;
          const assetPath = page === undefined ? path : `${stem}.md`;
          const bytes = yield* assets.read(assetPath);

          return page === undefined
            ? assetImageResponse(request, path, bytes)
            : assetPageResponse(request, path, bytes);
        }).pipe(
          Effect.catchTag("AssetReadError", (error) =>
            Effect.logError(error).pipe(
              Effect.andThen(unavailableResponse(request))
            )
          )
        );
      }),
    { global: true }
  );

const staticCacheKey = (
  request: HttpServerRequest.HttpServerRequest,
  representation: string
) => {
  const url = new URL(request.url, "https://ratstack.sh");
  url.hash = "";
  url.search = "";
  url.searchParams.set("__ratstack_content", staticContentVersion);
  url.searchParams.set("__ratstack_representation", representation);

  return new Request(url, { method: "GET" });
};

const staticCaching = (cache: StaticResponseCache) =>
  HttpRouter.middleware(
    (httpEffect) =>
      Effect.gen(function* cacheStaticResponse() {
        const request = yield* HttpServerRequest.HttpServerRequest;
        const path = new URL(request.url, "https://ratstack.sh").pathname;

        if (
          request.method !== "GET" ||
          path === "/tokenmaxx" ||
          !staticPaths.has(path)
        ) {
          return yield* httpEffect;
        }

        const representation = staticRepresentation();
        const etag = staticEtag(path, representation);

        const revalidated = matchesEtag(request.headers["if-none-match"], etag);

        if (revalidated) {
          return HttpServerResponse.empty({
            headers: staticHeaders(path, etag, "REVALIDATED"),
            status: 304,
          });
        }

        const key = staticCacheKey(request, representation);

        const cached = yield* Effect.tryPromise({
          catch: (cause) => new EdgeCacheFailed({ cause, operation: "match" }),
          try: () => cache.match(key),
        }).pipe(Effect.orElseSucceed(() => null));

        if (cached !== null && cached !== undefined) {
          const headers = new Headers(cached.headers);
          headers.set("x-ratstack-cache", "HIT");

          return HttpServerResponse.fromWeb(
            new Response(cached.body, {
              headers,
              status: cached.status,
              statusText: cached.statusText,
            })
          );
        }

        const original = yield* httpEffect;

        if (original.status !== 200) {
          return original;
        }

        const response = original.pipe(
          HttpServerResponse.setHeaders(staticHeaders(path, etag, "MISS"))
        );

        if (response.status === 200) {
          const webResponse = HttpServerResponse.toWeb(response);
          yield* Effect.tryPromise({
            catch: (cause) => new EdgeCacheFailed({ cause, operation: "put" }),
            try: () => cache.put(key, webResponse),
          }).pipe(Effect.orElseSucceed(() => null));
        }

        return response;
      }),
    { global: true }
  );

const RateLimited = Schema.String.annotate({
  description:
    "Rate limit exceeded for this IP or for execute globally. Retry after the number of seconds in Retry-After.",
  httpApiStatus: 429,
  identifier: "RateLimited",
}).pipe(HttpApiSchema.asText({ contentType: "text/plain" }));

export const apiProjection = toHttpApi("ratstack.sh", capabilities, {
  decodeRefusal: apiDecodeRefusal,
  errors: [RateLimited],
  prefix: "/api",
});

const authenticatedApiProjection = toHttpApi(
  "ratstack.sh",
  authenticatedCapabilities,
  {
    decodeRefusal: apiDecodeRefusal,
    errors: [RateLimited],
    prefix: "/api",
  }
);

const apiRoutes = HttpApiBuilder.layer(apiProjection.api, {
  openapiPath: "/openapi.json",
}).pipe(
  Layer.provide(apiProjection.layer),
  Layer.provide(AlchemyHttp.Platform)
);

const authenticatedApiRoutes = HttpApiBuilder.layer(
  authenticatedApiProjection.api,
  {
    openapiPath: "/openapi.json",
  }
).pipe(
  Layer.provide(authenticatedApiProjection.layer),
  Layer.provide(AlchemyHttp.Platform)
);

const loadMcpSurface = Effect.promise(() => import("./mcp-surface.js"));

const lazyMcpRoutes = (feedback: boolean) =>
  HttpRouter.use(
    Effect.fnUntraced(function* registerLazyMcp(router) {
      const services =
        yield* Effect.context<
          Layer.Services<ReturnType<typeof modernMcpLayer>>
        >();

      const scope = yield* Effect.scope;
      const memoMap = yield* Layer.makeMemoMap;

      // oxlint-disable-next-line rat-stack-patterns/no-shared-pending-cache -- The Mischief router's layer scope owns this cache: one dynamic import and one MCP sub-router build over services captured at router construction, with no request-bound I/O.
      const mcp = yield* Effect.cached(
        loadMcpSurface.pipe(
          Effect.flatMap((surface) =>
            Layer.buildWithMemoMap(
              Layer.provideMerge(
                surface.modernMcpLayer(feedback),
                HttpRouter.layer
              ),
              memoMap,
              scope
            )
          ),
          Effect.map((context) =>
            // @effect-diagnostics-next-line anyUnknownInErrorContext:off -- HttpRouter declares asHttpEffect's error as unknown upstream; the MCP transport answers every request itself, so a failure here is a defect.
            Context.get(context, HttpRouter.HttpRouter)
              .asHttpEffect()
              .pipe(Effect.orDie)
          ),
          Effect.provideContext(services),
          Effect.orDie
        )
      );

      yield* router.add("*", "/mcp", Effect.flatten(mcp));
    })
  );

const noVerifyResponse = (request: HttpServerRequest.HttpServerRequest) =>
  errorResponse(request, {
    code: 403,
    details: NoVerifyDetails.make({}),
    message: "The rat looks disappointed.",
    path: new URL(request.url, "https://ratstack.sh").pathname,
    title: "Forbidden",
  });

export const tokenmaxxResponse = Effect.gen(function* tokenmaxxPage() {
  const source = yield* ContentStore.use((store) => store.tokenmaxx);
  const body = yield* withAvailablePageTicket(source);

  return HttpServerResponse.text(body, {
    contentType: "text/markdown; charset=utf-8",
    headers: {
      "cache-control": "no-store",
      vary: "Accept",
    },
  });
});

const sitemapResponse = (body: string) =>
  HttpServerResponse.text(body, {
    contentType: "application/xml; charset=utf-8",
  });

const sitemapRoutes = (store: ContentStore["Service"]) =>
  Layer.mergeAll(
    HttpRouter.add(
      "GET",
      "/robots.txt",
      HttpServerResponse.text(robotsText, {
        contentType: "text/plain; charset=utf-8",
      })
    ),
    HttpRouter.add("GET", "/sitemap.xml", (request) =>
      store.catalog.pipe(
        Effect.map((catalog) =>
          sitemapResponse(sitemapXml(originOf(request), catalog))
        )
      )
    )
  );

const contentRoutes = Layer.unwrap(
  Effect.gen(function* buildContentRoutes() {
    const tickets = yield* Effect.serviceOption(IntakeTicket);
    const store = yield* ContentStore;
    const cafe = yield* CafeDirectory;

    const capabilityServices =
      yield* Effect.context<RequirementsOf<typeof contentCapabilities>>();

    const tools = toGuide(capabilities, { prefix: "/api" });

    const codeModeTools = new Set<string>(
      contentCapabilities.map((capability) => capability.contract.name)
    );

    const measuredTools = toGuide(contentCapabilities).filter(
      (entry) => entry.measurable && entry.example !== undefined
    ).length;

    const toolBytes = yield* cacheCompletedWhen(
      measureGuide(contentCapabilities).pipe(
        Effect.provideContext(capabilityServices)
      ),
      (sizes) => sizes.size === measuredTools
    );

    return Layer.mergeAll(
      HttpRouter.add("GET", "/llms.txt", (request) =>
        Effect.gen(function* renderAgentGuide() {
          const catalog = yield* store.catalog;

          return markdown(
            llmsText(originOf(request), catalog, {
              codeModeTools,
              toolBytes: yield* toolBytes,
              tools,
            })
          );
        })
      ),
      ...(["/tokenmaxx", "/tokenmaxx.md"] as const).map((path) =>
        HttpRouter.add("GET", path, () =>
          Option.isSome(tickets)
            ? tokenmaxxResponse.pipe(
                Effect.provideService(IntakeTicket, tickets.value)
              )
            : tokenmaxxResponse
        )
      ),
      HttpRouter.add("GET", "/llms-full.txt", (request) =>
        store.llmsFull.pipe(
          Effect.map((text) =>
            markdown(contentWithOrigin(text, originOf(request)))
          )
        )
      ),
      ...(["/sitemap.md"] as const).map((path) =>
        HttpRouter.add("GET", path, () =>
          store.catalog.pipe(
            Effect.map((catalog) => markdown(sitemapMarkdown(catalog)))
          )
        )
      ),
      ...(["/resources", "/resources.md"] as const).map((path) =>
        HttpRouter.add("GET", path, () =>
          store.catalog.pipe(
            Effect.map((catalog) => markdown(resourcesIndexMarkdown(catalog)))
          )
        )
      ),
      ...(["/search", "/search.md"] as const).map((path) =>
        HttpRouter.add("GET", path, (request) => {
          const url = requestUrl(request);
          const query = searchQueryOf(url);

          return Effect.gen(function* serveSearchResults() {
            const filter = yield* searchKindOf(url);
            const kind = Option.getOrUndefined(filter);

            const input = yield* Schema.decodeEffect(search.contract.input)({
              kind,
              limit: searchPageLimit,
              query,
            });

            const found = yield* search.handler(input);

            const results = searchResultsMarkdown(
              originOf(request),
              query,
              found,
              kind
            );

            return HttpServerResponse.setHeaders(markdown(results), {
              "cache-control": "no-store",
              vary: "Accept",
            });
          }).pipe(
            Effect.catchTags({
              SchemaError: (invalid) =>
                Effect.succeed(
                  searchRefusal(
                    `Search query is not valid. ${invalid.message} Fix: send \`/search?q=<words>\`.`
                  )
                ),
              SeveralSearchKinds: (refused) =>
                Effect.succeed(searchRefusal(refused.message)),
              UnknownSearchKind: (refused) =>
                Effect.succeed(searchRefusal(refused.message)),
            })
          );
        })
      ),
      HttpRouter.add("GET", "/news.xml", (request) =>
        listCafeNews.handler({ limit: 50, sort: "newest" }).pipe(
          Effect.provideService(CafeDirectory, cafe),
          Effect.map((list) =>
            HttpServerResponse.text(cafeAtomFeed(originOf(request), list), {
              contentType: "application/atom+xml; charset=utf-8",
            })
          )
        )
      ),
      HttpRouter.add("GET", "/community.xml", (request) =>
        cafe.data.pipe(
          Effect.map((data) =>
            data.people.map((person) => personProfile(person, data.news))
          ),
          Effect.flatMap((profiles) =>
            Effect.suspend(() => {
              const loaded = import("./all-stars-feed.js");

              return Effect.tryPromise({
                catch: (cause) =>
                  new AssetReadError({
                    cause,
                    path: "/community.xml",
                    reason: "provider",
                  }),
                try: loaded.finally.bind(loaded, undefined),
              });
            }).pipe(
              Effect.map(({ allStarsAtomFeed }) =>
                HttpServerResponse.text(
                  allStarsAtomFeed(originOf(request), profiles),
                  { contentType: "application/atom+xml; charset=utf-8" }
                )
              )
            )
          )
        )
      ),
      HttpRouter.add("GET", "/auth.md", markdown(authMarkdown)),
      sitemapRoutes(store),
      HttpRouter.add(
        "GET",
        "/.well-known/agent-skills/index.json",
        store.catalog.pipe(
          Effect.map((catalog) => json(agentSkillsIndex(catalog)))
        )
      ),
      executorSkillRoutes(store),
      HttpRouter.add("GET", "/.well-known/ai-catalog.json", (request) =>
        Effect.succeed(json(ardManifest(originOf(request))))
      ),
      ...(
        ["/.well-known/agent-card.json", "/.well-known/agent.json"] as const
      ).map((path) =>
        HttpRouter.add("GET", path, (request) =>
          Effect.succeed(
            json(a2aAgentCard(originOf(request)), "application/a2a+json")
          )
        )
      ),
      HttpRouter.add("POST", "/a2a", (request) =>
        request.json.pipe(
          Effect.flatMap(decodeA2aRequest),
          Effect.flatMap(handleA2aRequest),
          Effect.map((response) => json(response, "application/a2a+json")),
          Effect.orElseSucceed(() =>
            json(a2aError(-32_600, "Invalid Request"), "application/a2a+json")
          )
        )
      ),
      HttpRouter.add("GET", "/.well-known/api-catalog", (request) =>
        Effect.succeed(
          json(apiCatalog(originOf(request)), "application/linkset+json")
        )
      ),
      HttpRouter.add("GET", "/.well-known/mcp.json", (request) =>
        Effect.succeed(json(mcpServerCard(originOf(request))))
      ),
      HttpRouter.add(
        "GET",
        "/.well-known/agent-skills/:name/SKILL.md",
        (request) =>
          store.catalog.pipe(
            Effect.flatMap((catalog) => {
              const { pathname } = new URL(request.url, "https://ratstack.sh");

              const skill = catalog.resources.find(
                (resource) =>
                  resource.kind === "skill" &&
                  agentSkillPath(resource.name) === pathname
              );

              return skill === undefined
                ? Effect.succeed(
                    HttpServerResponse.text("Not found.\\n", { status: 404 })
                  )
                : store
                    .read(skill.id)
                    .pipe(Effect.map((resource) => markdown(resource.text)));
            })
          )
      ),
      ...(["/--no-verify", "/no-verify"] as const).map((path) =>
        HttpRouter.add("GET", path, (request) => noVerifyResponse(request))
      ),
      HttpRouter.add("GET", "/*", (request) => {
        const { pathname } = new URL(request.url, "https://ratstack.sh");

        return machinePath(pathname)
          ? Effect.succeed(
              HttpServerResponse.text("Not found.\n", {
                contentType: "text/plain; charset=utf-8",
                status: 404,
              })
            )
          : searchNotFound(request);
      }),
      ...(["POST", "PUT", "PATCH", "DELETE", "OPTIONS", "QUERY"] as const).map(
        (method) =>
          HttpRouter.add(
            method,
            "/*",
            HttpServerResponse.text("Not found.\n", {
              contentType: "text/plain; charset=utf-8",
              status: 404,
            })
          )
      )
    );
  })
);

const exceededMessage = (name: RateLimitName) =>
  `${name} rate limit exceeded; retry after 60 seconds.`;

export const rateLimitResponse = (
  request: HttpServerRequest.HttpServerRequest,
  name: RateLimitName,
  mcpToolCall: boolean
) => {
  const message = exceededMessage(name);

  const surface = request.url.startsWith("/mcp") ? "mcp" : "http";

  const refused = Effect.logWarning("rate limit refused", {
    limit: name,
    surface,
  });

  if (surface === "http") {
    return refused.pipe(
      Effect.as(
        HttpServerResponse.text(message, {
          headers: { "retry-after": "60" },
          status: 429,
        })
      )
    );
  }

  return refused.pipe(
    Effect.andThen(inspectMcpRequest(request)),
    Effect.map((envelope) =>
      HttpServerResponse.jsonUnsafe(
        mcpToolCall
          ? {
              id: envelope?.id ?? null,
              jsonrpc: "2.0",
              result: {
                content: [{ text: message, type: "text" }],
                isError: true,
              },
            }
          : {
              error: { code: -32_000, message },
              id: envelope?.id ?? null,
              jsonrpc: "2.0",
            },
        { headers: { "retry-after": "60" } }
      )
    )
  );
};

interface McpRequestRouting {
  readonly envelope: typeof JsonRpcEnvelope.Type | null;
  readonly isApi: boolean;
  readonly isExecute: boolean;
  readonly isMcp: boolean;
  readonly mcpToolCall: boolean;
  readonly modernMcp: boolean;
}

const routingOf = Effect.fnUntraced(function* routingOf(
  request: HttpServerRequest.HttpServerRequest
) {
  const path = new URL(request.url, "https://ratstack.sh").pathname;
  const isMcp = path === "/mcp";

  const modernMcp =
    request.headers["mcp-protocol-version"] === MODERN_MCP_VERSION;

  const envelope =
    isMcp && !modernMcp && request.method === "POST"
      ? yield* inspectMcpRequest(request)
      : null;

  const mcpMethod = request.headers["mcp-method"] ?? envelope?.method;
  const mcpToolName = request.headers["mcp-name"] ?? envelope?.params?.name;
  const mcpToolCall = isMcp && mcpMethod === "tools/call";

  return {
    envelope,
    isApi: path === "/api" || path.startsWith("/api/"),
    isExecute:
      path === "/api/execute" || (mcpToolCall && mcpToolName === "execute"),
    isMcp,
    mcpToolCall,
    modernMcp,
  } satisfies McpRequestRouting;
});

const firstExceededLimit = Effect.fn("firstExceededLimit")(
  function* firstExceededLimit(
    rateLimits: RateLimits,
    request: HttpServerRequest.HttpServerRequest,
    routing: McpRequestRouting
  ) {
    const clientIp = request.headers["cf-connecting-ip"] ?? "unknown";

    const checks: readonly (readonly [RateLimitName, string])[] = [
      ["API_PER_IP", clientIp],
      ...(routing.isExecute
        ? ([
            ["EXECUTE_PER_IP", clientIp],
            ["EXECUTE_GLOBAL", "global"],
          ] as const)
        : []),
    ];

    for (const [name, key] of checks) {
      if (!(yield* rateLimits.limit(name, key))) {
        return name;
      }
    }

    return null;
  }
);

const needsVersionHelp = (
  request: HttpServerRequest.HttpServerRequest,
  routing: McpRequestRouting
) =>
  routing.isMcp &&
  (request.method === "GET" ||
    (request.method === "POST" &&
      request.headers["mcp-protocol-version"] === undefined &&
      routing.envelope?.method === "initialize"));

const requestProtection = (options: {
  readonly legacyMcp?: LegacyMcpRouter;
  readonly rateLimits?: RateLimits;
}) =>
  HttpRouter.middleware(
    (httpEffect) =>
      Effect.gen(function* protectRequest() {
        const request = yield* HttpServerRequest.HttpServerRequest;
        const routing = yield* routingOf(request);

        if (
          (routing.isMcp || routing.isApi) &&
          options.rateLimits !== undefined
        ) {
          const exceeded = yield* firstExceededLimit(
            options.rateLimits,
            request,
            routing
          );

          if (exceeded !== null) {
            return yield* rateLimitResponse(
              request,
              exceeded,
              routing.mcpToolCall
            );
          }
        }

        const session =
          options.legacyMcp === undefined
            ? null
            : yield* legacySessionOf(request, routing).pipe(
                Effect.provide(webCryptoLayer)
              );

        if (session !== null && options.legacyMcp !== undefined) {
          return yield* routeLegacyMcp(
            options.legacyMcp,
            request,
            session,
            routing
          );
        }

        if (needsVersionHelp(request, routing)) {
          return HttpServerResponse.text(mcpVersionText(originOf(request)), {
            contentType: "text/plain; charset=utf-8",
            status: request.method === "POST" ? 400 : 200,
          });
        }

        return yield* httpEffect;
      }),
    { global: true }
  );

const discoveryPath = (pagePath: string, catalog: ContentCatalog) => {
  const page = staticAssetPagePath(pagePath, catalog);

  if (page !== undefined) {
    return page;
  }

  if (pagePath === "/tokenmaxx.md") {
    return "/tokenmaxx";
  }

  return pagePath === "/tokenmaxx" || pagePath === "/--no-verify"
    ? pagePath
    : undefined;
};

const discoveryLink = (
  store: ContentStore["Service"],
  pagePath: string,
  status: number,
  origin: string
) => {
  if (pagePath === "/.well-known/agent-skills/index.json" && status === 200) {
    return Effect.succeed(
      `${linkHeaderForPage(undefined, origin)}, <${executorSkillsIndexPath}>; rel="alternate"; type="application/json"`
    );
  }

  return status >= 500 || machinePath(pagePath)
    ? Effect.succeed(linkHeaderForPage(undefined, origin))
    : store.catalog.pipe(
        Effect.map((catalog) =>
          linkHeaderForPage(discoveryPath(pagePath, catalog), origin)
        )
      );
};

const linkHeaders = (store: ContentStore["Service"]) =>
  HttpRouter.middleware(
    (httpEffect) =>
      Effect.gen(function* addDiscoveryHeaders() {
        const request = yield* HttpServerRequest.HttpServerRequest;
        const response = yield* httpEffect;
        const pagePath = new URL(request.url, "https://ratstack.sh").pathname;

        return HttpServerResponse.setHeader(
          response,
          "Link",
          yield* discoveryLink(
            store,
            pagePath,
            response.status,
            originOf(request)
          )
        );
      }),
    { global: true }
  );

export const readerResponseHeaders =
  (store: ContentStore["Service"]) =>
  (
    pagePath: string,
    response: HttpServerResponse.HttpServerResponse,
    origin: string
  ) =>
    discoveryLink(store, pagePath, response.status, origin).pipe(
      Effect.catchTag("AssetReadError", () =>
        Effect.succeed(linkHeaderForPage(undefined, origin))
      ),
      Effect.map((link) =>
        secureResponse(
          HttpServerResponse.setHeader(response, "Link", link),
          readerPagePolicy(pagePath)
        )
      )
    );

const errorTitles = new Map([
  [400, "Bad request"],
  [401, "Unauthorized"],
  [403, "Forbidden"],
  [404, "Not found"],
  [410, "Gone"],
  [422, "Invalid request"],
  [429, "Too many requests"],
  [500, "Internal server error"],
  [503, "Service unavailable"],
]);

const acceptsJson = (request: HttpServerRequest.HttpServerRequest) =>
  acceptedMediaTypes(request.headers.accept).some(
    (type) => type === "application/json" || type === "application/problem+json"
  );

export const errorPages = HttpRouter.middleware(
  (httpEffect) =>
    Effect.gen(function* renderRequestError() {
      const request = yield* HttpServerRequest.HttpServerRequest;
      const { pathname } = new URL(request.url, "https://ratstack.sh");
      const machine = machinePath(pathname) || acceptsJson(request);

      const response = yield* httpEffect.pipe(
        Effect.catchCauseIf(
          (cause) => !machine && !Cause.hasInterrupts(cause),
          (cause) =>
            logRequestIncident(cause, "content").pipe(
              Effect.provide(webCryptoLayer),
              Effect.flatMap((incidentId) =>
                errorResponse(request, {
                  code: 500,
                  details: IncidentDetails.make({ id: incidentId }),
                  message: "Something went wrong. Please try again.",
                  path: pathname,
                  title: "Internal server error",
                }).pipe(
                  Effect.map(
                    HttpServerResponse.setHeader("X-Incident-Id", incidentId)
                  )
                )
              )
            )
        )
      );

      const contentType = response.headers["content-type"] ?? "";

      if (
        machine ||
        response.status < 400 ||
        (Predicate.isTagged(response.body, "Uint8Array") &&
          new TextDecoder()
            .decode(response.body.body)
            .includes('class="error-code"')) ||
        (!contentType.startsWith("text/html") &&
          (response.status < 500 || !contentType.startsWith("text/plain")))
      ) {
        return response;
      }

      const page = yield* errorResponse(request, {
        code: response.status,
        message:
          response.status >= 500
            ? "Something went wrong. Please try again."
            : "This request could not be completed.",
        path: pathname,
        title: errorTitles.get(response.status) ?? "Request failed",
      });

      return HttpServerResponse.setHeaders(page, {
        ...response.headers,
        "content-type":
          page.headers["content-type"] ?? "text/markdown; charset=utf-8",
      });
    }),
  { global: true }
);

const securityHeadersMiddleware = HttpRouter.middleware(
  (httpEffect) =>
    httpEffect.pipe(
      Effect.map((response) =>
        secureResponse(response, contentSecurityPolicy("'none'"))
      ),
      HttpEffect.withPreResponseHandler((request, response) =>
        Effect.succeed(
          new URL(request.url, "https://ratstack.sh").pathname.startsWith(
            "/tokenmaxx/"
          )
            ? HttpServerResponse.setHeader(response, "x-robots-tag", "noindex")
            : response
        )
      )
    ),
  { global: true }
);

export interface WebBotAuthOptions {
  readonly enabled: boolean;
  readonly privateJwk?: string | undefined;
}

export interface MischiefRouteOptions {
  readonly flags?: Flags["Service"] | undefined;
  readonly feedback?:
    | {
        readonly requests: typeof disabledFeedbackRequests;
        readonly routes: Layer.Layer<
          never,
          never,
          | HttpRouter.HttpRouter
          | HttpRouter.Request.From<
              "Error",
              Effect.Error<AlchemyHttp.HttpEffect>
            >
        >;
      }
    | undefined;
  readonly contentStore?: ContentStore["Service"] | undefined;
  readonly assets?: StaticAssets["Service"] | undefined;
  readonly interest?: Omit<InterestOptions, "rateLimits"> | undefined;
  readonly joinTokens?: Context.Context<InterestTokens> | undefined;
  readonly legacyMcp?: LegacyMcpRouter;
  readonly rateLimits?: RateLimits;
  readonly staticCache?: StaticResponseCache | undefined;
  readonly suggestions?: Omit<SuggestionOptions, "rateLimits"> | undefined;
  readonly agentFeedback?: Omit<AgentFeedbackOptions, "rateLimits"> | undefined;
  readonly swag?: SwagOptions | undefined;
  readonly webBotAuth?: WebBotAuthOptions;
}

const webBotAuthResponse = (options: WebBotAuthOptions) => {
  if (!options.enabled) {
    return HttpServerResponse.text("Not found.\n", {
      contentType: "text/plain; charset=utf-8",
      status: 404,
    });
  }

  if (options.privateJwk === undefined) {
    return HttpServerResponse.text("Web Bot Auth key is not configured.\n", {
      contentType: "text/plain; charset=utf-8",
      status: 503,
    });
  }

  return decodeEd25519PrivateJwk(options.privateJwk).pipe(
    Effect.map((key) => json(publicKeyDirectory(key))),
    Effect.orElseSucceed(() =>
      HttpServerResponse.text("Web Bot Auth key is invalid.\n", {
        contentType: "text/plain; charset=utf-8",
        status: 503,
      })
    )
  );
};

const webBotAuthRoutes = (options: WebBotAuthOptions) =>
  HttpRouter.add(
    "GET",
    "/.well-known/http-message-signatures-directory",
    webBotAuthResponse(options)
  );

const contentRequests = (
  store: ContentStore["Service"],
  learner: Learner["Service"]
) =>
  HttpRouter.middleware<{
    provides: ContentStore | Learner;
    handles: AssetReadError | ResourceNotFound;
  }>()(
    (httpEffect) =>
      httpEffect.pipe(
        Effect.provideService(ContentStore, store),
        Effect.provideService(Learner, learner),
        Effect.catchTags({
          AssetReadError: () =>
            HttpServerRequest.HttpServerRequest.pipe(
              Effect.flatMap(unavailableResponse)
            ),
          ResourceNotFound: () =>
            Effect.succeed(
              HttpServerResponse.text("Not found.\\n", { status: 404 })
            ),
        })
      ),
    { global: true }
  );

export const mischiefRoutes = (options: MischiefRouteOptions = {}) =>
  Layer.unwrap(
    Effect.gen(function* buildMischiefRoutes() {
      const ambient = yield* Effect.serviceOption(StaticAssets);

      const assets =
        options.assets ??
        Option.getOrElse(ambient, () => StaticAssets.unavailable);

      const store =
        options.contentStore ??
        (yield* ContentStore.pipe(
          Effect.provide(
            ContentStore.layer.pipe(
              Layer.provide(Layer.succeed(StaticAssets, assets))
            )
          )
        ));

      const learner = yield* Learner.pipe(
        Effect.provide(
          learnLayer.pipe(Layer.provide(Layer.succeed(ContentStore, store)))
        )
      );

      return Layer.mergeAll(
        unsubscribeRoutes,
        contentRoutes,
        retiredInterestRoutes,
        joinRequestMiddleware({
          rateLimits: options.rateLimits,
          tokens: options.joinTokens,
        }),
        suggestRoutes(options.suggestions?.queue?.available === true),
        suggestRequestMiddleware({
          ...options.suggestions,
          rateLimits: options.rateLimits,
        }),
        feedbackRequestMiddleware({
          ...options.agentFeedback,
          rateLimits: options.rateLimits,
        }),
        swagRoutes(options.swag),
        swagRequestMiddleware(options.swag, store),
        options.feedback === undefined ? apiRoutes : authenticatedApiRoutes,
        options.feedback?.routes ?? Layer.empty,
        options.interest === undefined
          ? Layer.empty
          : interestRoutes({
              ...options.interest,
              rateLimits: options.rateLimits,
            }),
        lazyMcpRoutes(options.feedback !== undefined),
        securityHeadersMiddleware,
        errorPages,
        options.rateLimits === undefined && options.legacyMcp === undefined
          ? Layer.empty
          : requestProtection(options),
        linkHeaders(store),
        options.staticCache === undefined
          ? Layer.empty
          : staticCaching(options.staticCache),
        webBotAuthRoutes(options.webBotAuth ?? { enabled: false }),
        assetRoutes(assets, store)
      ).pipe(
        Layer.provideMerge(
          options.feedback?.requests ?? disabledFeedbackRequests
        ),
        Layer.provideMerge(contentRequests(store, learner)),
        Layer.provideMerge(promptLibraryLayer),
        Layer.provideMerge(
          options.flags === undefined
            ? flagsLayer.pipe(Layer.orDie)
            : Layer.succeed(Flags, options.flags)
        ),
        Layer.provideMerge(cafeDirectoryLayer),
        Layer.provideMerge(
          Layer.merge(
            Layer.succeed(ContentStore, store),
            Layer.succeed(Learner, learner)
          )
        ),
        Layer.provideMerge(privateHttpTracingLayer)
      );
    })
  );

export const routes = mischiefRoutes();
