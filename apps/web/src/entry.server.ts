import { Cause, Effect, Layer, Option, Schema } from "effect";
import effectUiAssetManifest from "virtual:reader-effect-ui-assets";
import { readerErrorTemplate } from "virtual:reader-error";

import {
  ReaderErrorPage,
  readerErrorPath,
} from "../../site/src/reader-error-page.js";
import {
  htmlRevalidateEveryVisit,
  readerContentSecurityPolicy,
  readerPagePolicy,
  securityHeaders,
} from "../../site/src/security.js";
import { newsOrder } from "./features/cafe/news-order.js";
import {
  allStarsRouter,
  directoryRouter,
  searchRouter,
} from "./features/site-route.js";
import { moduleLoadFailed } from "./module-load.js";
import type { ReaderSourcePage } from "./reader-cafe.js";
import { isWorkerFirstReaderRoute } from "./reader-routes.js";
import { readerPrerenderOrigin } from "./server/prerender-origin.js";
import { EffectUiAssets, renderDocument } from "./server/reader-document.js";
import type * as ReaderRenderer from "./server/reader-effect-ui-page.js";
import { ReaderErrorTemplate } from "./server/reader-error-template.js";
import { findPage } from "./server/reader-pages.js";
import {
  renderAllStarsOrError,
  renderDirectoryOrError,
  renderNewsOrError,
  renderReaderError,
} from "./server/reader-render.js";
import {
  BindingFailure,
  WebsiteBindingError,
} from "./server/website-binding-error.js";
import {
  WebsiteBindings,
  websiteTelemetry,
} from "./server/website-bindings.js";

export { pagePaths as prerenderPaths } from "./server/reader-pages.js";

class ErrorPageRequestUnreadable extends Schema.TaggedError<
  ErrorPageRequestUnreadable,
  { readonly brand: unique symbol }
>()("ErrorPageRequestUnreadable", {
  cause: Schema.Defect(),
}) {}

const effectUiAssets = Schema.decodeUnknownSync(
  Schema.Struct({
    "all-stars-effect-ui": EffectUiAssets,
    "directory-effect-ui": EffectUiAssets,
    "docs-effect-ui": EffectUiAssets,
    "motion-effect-ui": EffectUiAssets,
    "news-effect-ui": EffectUiAssets,
    "reader-effect-ui": EffectUiAssets,
    "tube-effect-ui": EffectUiAssets,
  })
)(effectUiAssetManifest);

const errorTemplate =
  Schema.decodeUnknownSync(ReaderErrorTemplate)(readerErrorTemplate);

const decodeErrorPage = Schema.decodeUnknownEffect(
  Schema.fromJsonString(ReaderErrorPage)
);

const previewHeaders = Effect.fn("reader.previewHeaders")(
  function* previewHeaders(request: Request) {
    const headers = new Headers();

    if (/^pr-[1-9][0-9]*\.ratstack\.sh$/u.test(new URL(request.url).hostname)) {
      const bindings = yield* WebsiteBindings;
      const commit = yield* bindings.previewCommit;

      if (Option.isNone(commit)) {
        return yield* new WebsiteBindingError({
          cause: "Missing PREVIEW_COMMIT",
          reason: BindingFailure.cases.MissingPreviewCommit.make({}),
        });
      }

      headers.set("X-Robots-Tag", "noindex");
      headers.set("X-Preview-Commit", commit.value);
    }

    return headers;
  }
);

const responded = Effect.fn("reader.responded")(function* responded(
  request: Request,
  response: Response
) {
  const headers = new Headers(response.headers);
  const preview = yield* previewHeaders(request);

  for (const [name, value] of preview) {
    headers.set(name, value);
  }

  return new Response(response.body, {
    headers,
    status: response.status,
    statusText: response.statusText,
  });
});

const rendered = (
  application: Parameters<typeof renderDocument>[0],
  status: number,
  policy: string,
  headers?: Headers
) => {
  const htmlHeaders = new Headers(headers);

  for (const [name, value] of Object.entries(securityHeaders)) {
    htmlHeaders.set(name, value);
  }

  htmlHeaders.set("Content-Type", "text/html; charset=utf-8");
  htmlHeaders.set("Content-Security-Policy", policy);

  if (!htmlHeaders.has("Cache-Control")) {
    htmlHeaders.set(
      "Cache-Control",
      status >= 500 ? "no-store" : htmlRevalidateEveryVisit
    );
  }

  return new Response(renderDocument(application), {
    headers: htmlHeaders,
    status,
  });
};

const renderErrorRoute = Effect.fn("reader.renderErrorRoute")(
  function* renderErrorRoute(request: Request) {
    if (request.method !== "POST") {
      return yield* responded(
        request,
        new Response("Error pages accept POST", {
          headers: { Allow: "POST" },
          status: 405,
        })
      );
    }

    const errorPage = yield* Effect.tryPromise({
      catch: (cause) => new ErrorPageRequestUnreadable({ cause }),
      try: () => request.text(),
    }).pipe(Effect.flatMap(decodeErrorPage), Effect.option);

    if (Option.isNone(errorPage)) {
      return yield* responded(
        request,
        new Response("Error pages need a ReaderErrorPage JSON body", {
          status: 400,
        })
      );
    }

    const application = yield* renderErrorApplication(errorPage.value);

    const headers = yield* previewHeaders(request);

    return rendered(
      application,
      errorPage.value.code,
      readerContentSecurityPolicy,
      headers
    );
  }
);

const renderErrorApplication = (error: typeof ReaderErrorPage.Type) =>
  renderReaderError(errorTemplate, error, effectUiAssets["reader-effect-ui"]);

type LoadReader = () => Promise<typeof ReaderRenderer>;

const loadReader: LoadReader = () =>
  import("./server/reader-effect-ui-page.js");

const renderReaderHtml = (page: ReaderSourcePage, load: LoadReader) => {
  const { path, status } = page.page;

  if (path === newsOrder.rank.href || path === newsOrder.newest.href) {
    return renderNewsOrError(
      page,
      effectUiAssets["news-effect-ui"],
      () => import("./server/news-effect-ui.js"),
      renderErrorApplication
    );
  }

  if (path === directoryRouter()) {
    return renderDirectoryOrError(
      page,
      effectUiAssets["directory-effect-ui"],
      () => import("./server/directory-effect-ui.js"),
      renderErrorApplication
    );
  }

  if (path === searchRouter()) {
    return Effect.tryPromise({
      catch: moduleLoadFailed("docs-effect-ui"),
      try: () => import("./server/docs-effect-ui.js"),
    }).pipe(
      Effect.flatMap(({ renderDocsPage }) =>
        renderDocsPage(page, effectUiAssets["docs-effect-ui"])
      ),
      Effect.map((application) => ({ application, status }))
    );
  }

  if (path === allStarsRouter()) {
    return renderAllStarsOrError(
      page,
      effectUiAssets["all-stars-effect-ui"],
      () => import("./server/all-stars-effect-ui.js"),
      renderErrorApplication
    );
  }

  if (path === "/systems/motion" && Option.isSome(page.motion)) {
    return Effect.tryPromise({
      catch: moduleLoadFailed("motion-effect-ui"),
      try: () => import("./server/motion-effect-ui.js"),
    }).pipe(
      Effect.flatMap(({ renderMotionReader }) =>
        renderMotionReader(page, effectUiAssets["motion-effect-ui"])
      ),
      Effect.map((application) => ({ application, status }))
    );
  }

  return Effect.tryPromise({
    catch: moduleLoadFailed("reader-effect-ui-page"),
    try: load,
  }).pipe(
    Effect.flatMap(({ renderEffectUiReader }) =>
      renderEffectUiReader(
        page,
        effectUiAssets[
          Option.isSome(page.tube) ? "tube-effect-ui" : "reader-effect-ui"
        ]
      )
    ),
    Effect.map((application) => ({ application, status }))
  );
};

const notFound = (request: Request) =>
  responded(
    request,
    new Response("This route is outside the reader preview slice", {
      status: 404,
    })
  );

const renderPublicPage = Effect.fn("reader.renderPublicPage")(
  function* renderPublicPage(
    request: Request,
    pathname: string,
    load: LoadReader
  ) {
    if (request.method !== "GET" && request.method !== "HEAD") {
      return yield* responded(
        request,
        new Response("Reader pages accept GET or HEAD", {
          headers: { Allow: "GET, HEAD" },
          status: 405,
        })
      );
    }

    const destination = request.headers.get("Sec-Fetch-Dest");

    if (
      destination !== null &&
      !["document", "empty", "frame", "iframe"].includes(destination)
    ) {
      return yield* responded(
        request,
        new Response(null, {
          headers: { "Cache-Control": "no-store", Vary: "Sec-Fetch-Dest" },
          status: 404,
        })
      );
    }

    const route = pathname === "/" ? pathname : pathname.replace(/\/$/u, "");
    const found = yield* findPage(route);

    if (Option.isNone(found)) {
      if (route.startsWith("/assets/")) {
        return yield* notFound(request);
      }

      const application = yield* renderErrorApplication({
        code: 404,
        message: "That bin got pulled out.",
        path: route,
        title: "Page not found",
      });

      const headers = yield* previewHeaders(request);
      headers.set("Vary", "Sec-Fetch-Dest");

      return rendered(application, 404, readerContentSecurityPolicy, headers);
    }

    const page = found.value;
    const promptRoute = isWorkerFirstReaderRoute(route);
    const prerender = new URL(request.url).origin === readerPrerenderOrigin;

    if (
      promptRoute &&
      !prerender &&
      !(request.headers.get("Accept") ?? "").includes("text/html")
    ) {
      return yield* responded(
        request,
        new Response(
          request.method === "HEAD"
            ? null
            : Option.getOrNull(page.agentMarkdown),
          {
            headers: {
              "Cache-Control": "no-store",
              "Content-Type": "text/markdown; charset=utf-8",
              Vary: "Accept, Sec-Fetch-Dest",
            },
            status: page.page.status,
          }
        )
      );
    }

    const headers = yield* previewHeaders(request);

    if (!prerender) {
      if (promptRoute) {
        headers.set("Cache-Control", "no-store");
      }

      headers.set(
        "Vary",
        promptRoute ? "Accept, Sec-Fetch-Dest" : "Sec-Fetch-Dest"
      );
    }

    const { application, status } = yield* renderReaderHtml(page, load);

    return rendered(
      application,
      status,
      readerPagePolicy(route),
      prerender ? undefined : headers
    );
  }
);

const renderReaderPage = Effect.fn("reader.renderPage")(
  function* renderReaderPage(request: Request, load: LoadReader) {
    const { pathname } = new URL(request.url);

    if (pathname === "/__rat" || pathname.startsWith("/__rat/")) {
      return yield* responded(
        request,
        new Response("Not found", { status: 404 })
      );
    }

    if (pathname === "/rpc" || pathname.startsWith("/rpc/")) {
      const bindings = yield* WebsiteBindings;

      return yield* responded(request, yield* bindings.forward(request));
    }

    return yield* (
      pathname === readerErrorPath
        ? renderErrorRoute(request)
        : renderPublicPage(request, pathname, load)
    ).pipe(
      Effect.catchCause((cause) =>
        Cause.hasInterruptsOnly(cause)
          ? Effect.interrupt
          : Effect.logError("Website request failed", pathname, cause).pipe(
              Effect.map(failedPage)
            )
      )
    );
  }
);

const withoutHeadBody = Effect.fnUntraced(function* withoutHeadBody(
  request: Request,
  response: Response
) {
  const { body } = response;

  if (request.method !== "HEAD" || body === null) {
    return response;
  }

  yield* Effect.promise(() => body.cancel());

  return new Response(null, response);
});

const failedPage = () =>
  new Response(
    '<!doctype html><html lang="en"><meta charset="utf-8"><title>Reader unavailable</title><main><h1>Reader unavailable</h1><p>Try again in a moment.</p></main></html>',
    {
      headers: {
        ...securityHeaders,
        "Cache-Control": "no-store",
        "Content-Security-Policy": readerContentSecurityPolicy,
        "Content-Type": "text/html; charset=utf-8",
      },
      status: 500,
    }
  );

export const createWebsiteFetch =
  (load: LoadReader = loadReader) =>
  (request: Request) =>
    Effect.runPromise(
      renderReaderPage(request, load).pipe(
        Effect.flatMap((response) => withoutHeadBody(request, response)),
        Effect.provide(
          Layer.mergeAll(
            WebsiteBindings.layer,
            new URL(request.url).origin === readerPrerenderOrigin
              ? Layer.empty
              : websiteTelemetry
          )
        )
      )
    );

export default { fetch: createWebsiteFetch() };
