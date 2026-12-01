import { Effect, Layer, Option, Schema } from "effect";
import effectUiAssetManifest from "virtual:reader-effect-ui-assets";
import { readerErrorTemplate } from "virtual:reader-error";

import {
  ReaderErrorPage,
  readerErrorPath,
} from "../../site/src/reader-error-page.js";
import { newsOrder } from "./features/cafe/news-order.js";
import {
  allStarsRouter,
  directoryRouter,
  searchRouter,
} from "./features/site-route.js";
import type { ReaderSourcePage } from "./reader-cafe.js";
import { isWorkerFirstReaderRoute } from "./reader-routes.js";
import { readerPrerenderOrigin } from "./server/prerender-origin.js";
import { EffectUiAssets, renderDocument } from "./server/reader-document.js";
import { ReaderErrorTemplate } from "./server/reader-error-template.js";
import { findPage } from "./server/reader-pages.js";
import {
  renderAllStarsOrError,
  renderDirectoryOrError,
  renderNewsOrError,
  renderReaderError,
} from "./server/reader-render.js";
import { WebsiteBindingError } from "./server/website-binding-error.js";
import {
  WebsiteBindings,
  websiteTelemetry,
} from "./server/website-bindings.js";

export { pagePaths as prerenderPaths } from "./server/reader-pages.js";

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

      if (commit === undefined) {
        return yield* new WebsiteBindingError({
          cause: "Missing PREVIEW_COMMIT",
          message: "Preview responses require the full deployed commit binding",
        });
      }

      headers.set("X-Robots-Tag", "noindex");
      headers.set("X-Preview-Commit", commit);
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
  headers?: Headers
) => {
  const htmlHeaders = new Headers(headers);
  htmlHeaders.set("Content-Type", "text/html; charset=utf-8");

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

    const errorPage = yield* Effect.tryPromise(request.text.bind(request)).pipe(
      Effect.flatMap(decodeErrorPage),
      Effect.option
    );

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

    return rendered(application, errorPage.value.code, headers);
  }
);

const renderErrorApplication = (error: typeof ReaderErrorPage.Type) =>
  renderReaderError(errorTemplate, error, effectUiAssets["reader-effect-ui"]);

const renderReaderHtml = (page: ReaderSourcePage) => {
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
    return Effect.tryPromise(() => import("./server/docs-effect-ui.js")).pipe(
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
    return Effect.tryPromise(() => import("./server/motion-effect-ui.js")).pipe(
      Effect.flatMap(({ renderMotionReader }) =>
        renderMotionReader(page, effectUiAssets["motion-effect-ui"])
      ),
      Effect.map((application) => ({ application, status }))
    );
  }

  return Effect.tryPromise(
    () => import("./server/reader-effect-ui-page.js")
  ).pipe(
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
  function* renderPublicPage(request: Request, pathname: string) {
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
        new Response(null, { headers: { Vary: "Sec-Fetch-Dest" }, status: 404 })
      );
    }

    const route = pathname === "/" ? pathname : pathname.replace(/\/$/u, "");
    const found = yield* findPage(route);

    if (Option.isNone(found)) {
      return yield* notFound(request);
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
      headers.set(
        "Vary",
        promptRoute ? "Accept, Sec-Fetch-Dest" : "Sec-Fetch-Dest"
      );
    }

    const { application, status } = yield* renderReaderHtml(page);

    return rendered(application, status, prerender ? undefined : headers);
  }
);

const renderReaderPage = Effect.fn("reader.renderPage")(
  function* renderReaderPage(request: Request) {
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

    if (pathname === readerErrorPath) {
      return yield* renderErrorRoute(request);
    }

    return yield* renderPublicPage(request, pathname);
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

const fetch = (request: Request) =>
  Effect.runPromise(
    renderReaderPage(request).pipe(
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

export default { fetch };
