import { Context, Effect, Schema } from "effect";
import * as HttpServerResponse from "effect/http/HttpServerResponse";

import { cancelBody } from "./body-cancel.js";
import { renderErrorPage } from "./error-page.js";
import type { ErrorPage } from "./error-page.js";
import { ReaderErrorPage, readerErrorPath } from "./reader-error-page.js";
import { readerContentSecurityPolicy } from "./security.js";
import type { AssetBinding } from "./static-assets.js";

const PageFailure = Schema.TaggedUnion({
  BindingUnavailable: {},
  InvalidPage: {},
  RequestFailed: {},
  BodyUnreadable: {},
  UnexpectedResponse: {
    status: Schema.Int,
    contentType: Schema.String,
    expected: Schema.Int,
  },
});

export class WebsiteErrorPageError extends Schema.TaggedError<
  WebsiteErrorPageError,
  { readonly brand: unique symbol }
>()("WebsiteErrorPageError", {
  cause: Schema.Defect(),
  reason: PageFailure,
}) {
  override get message() {
    return PageFailure.match(this.reason, {
      BindingUnavailable: () => "The WEBSITE binding is unavailable",
      InvalidPage: () => "The error page does not match ReaderErrorPage",
      RequestFailed: () =>
        "The WEBSITE binding did not answer the error page request",
      BodyUnreadable: () => "The Website error page body could not be read",
      UnexpectedResponse: ({ status, contentType, expected }) =>
        `Website answered ${status} ${contentType} for a ${expected} error page`,
    });
  }
}

export interface ErrorPageRendererService {
  readonly html: (
    page: ErrorPage,
    origin: string
  ) => Effect.Effect<HttpServerResponse.HttpServerResponse>;
}

const htmlPage = (body: string, status: number, headers?: Headers) =>
  HttpServerResponse.text(body, {
    contentType: "text/html; charset=utf-8",
    headers,
    status,
  });

export const mischiefErrorPage = (page: ErrorPage, origin: string) =>
  htmlPage(renderErrorPage(page, origin, true), page.code);

export const ErrorPageRenderer = Context.Reference<ErrorPageRendererService>(
  "@rat-stack/site/ErrorPageRenderer",
  {
    defaultValue: () => ({
      html: (page, origin) => Effect.succeed(mischiefErrorPage(page, origin)),
    }),
  }
);

const encodePage = Schema.encodeEffect(Schema.fromJsonString(ReaderErrorPage));

const websiteErrorPage = Effect.fn("websiteErrorPage")(
  function* websiteErrorPage<E>(
    website: Effect.Effect<AssetBinding, E>,
    page: ErrorPage,
    origin: string
  ) {
    const binding = yield* website.pipe(
      Effect.mapError(
        (cause) =>
          new WebsiteErrorPageError({
            cause,
            reason: PageFailure.cases.BindingUnavailable.make({}),
          })
      )
    );

    const body = yield* encodePage(page).pipe(
      Effect.mapError(
        (cause) =>
          new WebsiteErrorPageError({
            cause,
            reason: PageFailure.cases.InvalidPage.make({}),
          })
      )
    );

    const response = yield* Effect.tryPromise({
      catch: (cause) =>
        new WebsiteErrorPageError({
          cause,
          reason: PageFailure.cases.RequestFailed.make({}),
        }),
      try: binding.fetch.bind(
        binding,
        new Request(new URL(readerErrorPath, origin), {
          body,
          headers: {
            accept: "text/html",
            "content-type": "application/json",
          },
          method: "POST",
        })
      ),
    });

    const contentType = response.headers.get("content-type") ?? "";

    if (response.status !== page.code || !contentType.startsWith("text/html")) {
      yield* cancelBody(response.body);

      return yield* new WebsiteErrorPageError({
        cause: undefined,
        reason: PageFailure.cases.UnexpectedResponse.make({
          status: response.status,
          contentType,
          expected: page.code,
        }),
      });
    }

    const html = yield* Effect.tryPromise({
      catch: (cause) =>
        new WebsiteErrorPageError({
          cause,
          reason: PageFailure.cases.BodyUnreadable.make({}),
        }),
      try: response.text.bind(response),
    });

    const headers = new Headers(response.headers);
    headers.delete("content-length");
    headers.delete("content-encoding");
    headers.delete("content-type");
    headers.set("content-security-policy", readerContentSecurityPolicy);

    return htmlPage(html, page.code, headers);
  }
);

export const websiteErrorPages = <E>(
  website: Effect.Effect<AssetBinding, E>
): ErrorPageRendererService => ({
  html: (page, origin) =>
    websiteErrorPage(website, page, origin).pipe(
      Effect.catchTag("WebsiteErrorPageError", (failure) =>
        Effect.logWarning(
          "Website error page fell back to Mischief",
          failure
        ).pipe(Effect.as(mischiefErrorPage(page, origin)))
      )
    ),
});
