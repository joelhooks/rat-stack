import { IntakeTicket } from "@rat-stack/core/intake";
import { normalizeClientIp } from "@rat-stack/core/interest";
import {
  SUGGESTION_TICKET_TTL_MINUTES,
  SuggestionGate,
  SuggestionQueue,
  suggestionTicketSource,
  walkRedirects,
} from "@rat-stack/core/suggest";
import type { HopResponse } from "@rat-stack/core/suggest";
import { Effect, Layer, Option, Schema } from "effect";
import {
  FetchHttpClient,
  HttpRouter,
  HttpServerRequest,
  HttpServerResponse,
} from "effect/http";

import { cancelBody } from "../body-cancel.js";
import type { RateLimits } from "../rate-limits.js";

export const SOURCE_PROBE_TIMEOUT_MILLIS = 5000;

export type SourceFetch = (
  request: Request,
  signal: AbortSignal
) => Promise<Response>;

const fallbackStatuses: ReadonlySet<number> = new Set([405, 501]);

export class SourceHopFailed extends Schema.TaggedError<
  SourceHopFailed,
  { readonly brand: unique symbol }
>()("SourceHopFailed", {
  cause: Schema.Defect(),
  method: Schema.Literals(["GET", "HEAD"]),
}) {}

const hopRequest = (url: string, method: "GET" | "HEAD") =>
  new Request(url, {
    headers:
      method === "GET"
        ? {
            range: "bytes=0-0",
            "user-agent": "ratstack.sh suggestion check",
          }
        : { "user-agent": "ratstack.sh suggestion check" },
    method,
    redirect: "manual",
  });

const requestHop = (send: SourceFetch, url: string, method: "GET" | "HEAD") =>
  Effect.acquireUseRelease(
    Effect.interruptible(
      Effect.tryPromise({
        catch: (cause) => new SourceHopFailed({ cause, method }),
        try: (signal) => send(hopRequest(url, method), signal),
      })
    ),
    (response) =>
      Effect.succeed({
        location: response.headers.get("location") ?? undefined,
        status: response.status,
      } satisfies HopResponse),
    (response) => cancelBody(response.body)
  );

export const probeSourceWith =
  (send: SourceFetch) =>
  (source: string): Effect.Effect<Option.Option<string>> =>
    walkRedirects(source, (url) =>
      requestHop(send, url, "HEAD").pipe(
        Effect.filterOrElse(
          (response) => !fallbackStatuses.has(response.status),
          () => requestHop(send, url, "GET")
        )
      )
    ).pipe(
      Effect.timeout(SOURCE_PROBE_TIMEOUT_MILLIS),
      Effect.orElseSucceed(() => Option.none<string>())
    );

export const probeSource = (source: string) =>
  FetchHttpClient.Fetch.pipe(
    Effect.flatMap((send) =>
      probeSourceWith((request, signal) => send(request, { signal }))(source)
    )
  );

export interface SuggestionOptions {
  readonly rateLimits?: RateLimits | undefined;
  readonly queue?: (typeof SuggestionQueue)["Service"] | undefined;
  readonly probe?:
    | ((source: string) => Effect.Effect<Option.Option<string>>)
    | undefined;
}

export const suggestRequestMiddleware = (options: SuggestionOptions) =>
  HttpRouter.middleware(
    (effect) =>
      Effect.gen(function* provideSuggestionGate() {
        const request = yield* HttpServerRequest.HttpServerRequest;
        const ip = normalizeClientIp(request.headers["cf-connecting-ip"]);
        const { rateLimits } = options;

        const gated = effect.pipe(
          Effect.provideService(SuggestionGate, {
            allow: () =>
              rateLimits === undefined || Option.isNone(ip)
                ? Effect.succeed("unavailable" as const)
                : rateLimits
                    .limit("INTEREST_PER_IP", `suggest:${ip.value}`)
                    .pipe(
                      Effect.map((allowed) =>
                        allowed ? ("allowed" as const) : ("limited" as const)
                      )
                    ),
            resolve: options.probe ?? probeSource,
          })
        );

        return yield* options.queue === undefined
          ? gated
          : gated.pipe(Effect.provideService(SuggestionQueue, options.queue));
      }),
    { global: true }
  );

export const suggestPage = (ticket: Option.Option<string>) =>
  [
    "# Suggest content for ratstack.sh",
    "",
    Option.match(ticket, {
      onNone: () =>
        "Suggestions are offline right now. Use the issue forms at https://github.com/joelhooks/rat-stack/issues/new/choose instead.",
      onSome: (value) =>
        `Your single-use suggestion ticket is: \`${value}\`\n\nIt lasts ${SUGGESTION_TICKET_TTL_MINUTES} minutes and covers one suggestion: the exact sources and reason you first send with it. Load this page again for another.`,
    }),
    "",
    "Call one tool per suggestion, over MCP at https://ratstack.sh/mcp or HTTP at `POST https://ratstack.sh/api/<tool>` with a JSON body:",
    "",
    "- `suggestNews`: a news item, release or post.",
    "- `suggestProject`: a project for the directory.",
    "- `suggestPerson`: a person or channel for All Stars.",
    "- `suggestLore`: a new lore page, or a correction with `route` set to the page's path.",
    "- `suggestVideo`: a video for Ratstack Tube.",
    "",
    "Each takes `sources` (one to five public https URLs, the suggested thing first), `reason` (at most 500 characters) and `ticket`.",
    "",
    "```sh",
    "curl -X POST https://ratstack.sh/api/suggestNews \\",
    "  -H 'content-type: application/json' \\",
    `  -d '{"sources":["https://example.com/post"],"reason":"Why it belongs here","ticket":"<ticket>"}'`,
    "```",
    "",
    "Nothing is published by the call. A person reviews the queue and turns kept suggestions into content through a reviewed pull request. See https://ratstack.sh/systems/suggestions.",
    "",
  ].join("\n");

export const suggestRoutes = (available: boolean, hosted: boolean) =>
  Layer.unwrap(
    Effect.gen(function* buildSuggestRoutes() {
      const tickets = yield* Effect.serviceOption(IntakeTicket);

      return HttpRouter.add(
        "GET",
        "/suggest",
        Effect.gen(function* suggestTicketPage() {
          if (!hosted) {
            return HttpServerResponse.text(
              "# Suggest content for ratstack.sh\n\nUse the issue forms at https://github.com/joelhooks/rat-stack/issues/new/choose.\n",
              {
                contentType: "text/markdown; charset=utf-8",
                headers: { "cache-control": "no-store" },
              }
            );
          }

          const ticket =
            !available || Option.isNone(tickets)
              ? Option.none<string>()
              : yield* tickets.value.mint(suggestionTicketSource).pipe(
                  Effect.map((value) =>
                    value.length === 0 ? Option.none() : Option.some(value)
                  ),
                  Effect.orElseSucceed(() => Option.none<string>())
                );

          return HttpServerResponse.text(suggestPage(ticket), {
            contentType: "text/markdown; charset=utf-8",
            headers: { "cache-control": "no-store" },
          });
        })
      );
    })
  );
