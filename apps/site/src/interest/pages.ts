import { CONFIRM_ANSWER } from "@rat-stack/core/interest";
import { Effect } from "effect";
import { HttpServerResponse } from "effect/http";

import { renderErrorPage } from "../error-page.js";
import { renderStaticDocument } from "../html.js";
import { contentSecurityPolicy } from "../security.js";
import { loadInterestPages } from "./page-templates.js";

const escapeHtml = (value: string) =>
  value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");

const pageHeaders = {
  "cache-control": "no-store",
  "content-security-policy": contentSecurityPolicy("'self'"),
  "x-robots-tag": "noindex",
} as const;

const page = (body: string, status: number) =>
  HttpServerResponse.text(body, {
    contentType: "text/html; charset=utf-8",
    headers: pageHeaders,
    status,
  });

const resultPage = Effect.fnUntraced(function* resultPage(
  origin: string,
  result: {
    readonly heading: string;
    readonly link?: { readonly href: string; readonly label: string };
    readonly message: string;
    readonly path?: string;
    readonly status: number;
  }
) {
  const { link } = result;

  if (result.status >= 400) {
    return page(
      renderErrorPage(
        {
          code: result.status,
          matches:
            link === undefined
              ? []
              : [{ description: "", routePath: link.href, title: link.label }],
          message: result.message,
          path: result.path ?? "/tokenmaxx/confirm",
          title: result.heading,
        },
        origin,
        true
      ),
      result.status
    );
  }

  const { interestResultDocumentHtml } = yield* loadInterestPages;

  const linkHtml =
    link === undefined
      ? ""
      : `<p><a href="${escapeHtml(link.href)}">${escapeHtml(link.label)}</a></p>`;

  return page(
    renderStaticDocument(origin, interestResultDocumentHtml)
      .replaceAll("__INTEREST_HEADING__", escapeHtml(result.heading))
      .replaceAll("__INTEREST_MESSAGE__", escapeHtml(result.message))
      .replaceAll("__INTEREST_LINK__", linkHtml),
    result.status
  );
});

export const confirmPage = Effect.fnUntraced(function* confirmPage(
  origin: string,
  token: string
) {
  const { interestConfirmDocumentHtml } = yield* loadInterestPages;

  return page(
    renderStaticDocument(origin, interestConfirmDocumentHtml).replaceAll(
      "__INTEREST_TOKEN__",
      escapeHtml(token)
    ),
    200
  );
});

export const refusalMessage = (reason: "expired" | "invalid") =>
  reason === "expired"
    ? "Confirmation links expire in 72 hours. Return to the workshop page to apply through your agent and request a new link."
    : "Return to the workshop page to apply through your agent and request a confirmation link.";

export const pageForOutcome = (
  origin: string,
  outcome: "confirmed" | "expired" | "invalid"
) =>
  outcome === "confirmed"
    ? resultPage(origin, {
        heading: "You're confirmed",
        link: { href: "/", label: "Return to ratstack.sh" },
        message: CONFIRM_ANSWER,
        status: 200,
      })
    : resultPage(origin, {
        heading:
          outcome === "expired"
            ? "This link has expired"
            : "This link isn't valid",
        link: { href: "/tokenmaxx#interested", label: "Return to signup" },
        message: refusalMessage(outcome),
        status: 410,
      });
