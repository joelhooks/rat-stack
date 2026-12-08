import { IntakeTicket } from "@rat-stack/core/intake";
import { normalizeClientIp } from "@rat-stack/core/interest";
import {
  SuggestionGate,
  SuggestionQueue,
  suggestionTicketSource,
} from "@rat-stack/core/suggest";
import { Effect, Layer, Option } from "effect";
import {
  FetchHttpClient,
  HttpClient,
  HttpRouter,
  HttpServerRequest,
  HttpServerResponse,
} from "effect/http";

import type { RateLimits } from "../rate-limits.js";

export const SOURCE_PROBE_TIMEOUT_MILLIS = 5000;

const missingStatuses: ReadonlySet<number> = new Set([404, 410]);

export const probeSource = (source: string) =>
  HttpClient.get(source, {
    headers: { "user-agent": "ratstack.sh suggestion check" },
  }).pipe(
    Effect.map(
      (response) =>
        response.status < 500 && !missingStatuses.has(response.status)
    ),
    Effect.timeout(SOURCE_PROBE_TIMEOUT_MILLIS),
    Effect.orElseSucceed(() => false),
    Effect.provide(FetchHttpClient.layer)
  );

export interface SuggestionOptions {
  readonly rateLimits?: RateLimits | undefined;
  readonly queue?: (typeof SuggestionQueue)["Service"] | undefined;
  readonly probe?: ((source: string) => Effect.Effect<boolean>) | undefined;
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
            resolves: options.probe ?? probeSource,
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
        `Your single-use suggestion ticket is: \`${value}\`\n\nIt lasts 72 hours and covers one suggestion. Load this page again for another.`,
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

export const suggestRoutes = Layer.unwrap(
  Effect.gen(function* buildSuggestRoutes() {
    const tickets = yield* Effect.serviceOption(IntakeTicket);

    return HttpRouter.add(
      "GET",
      "/suggest",
      Effect.gen(function* suggestTicketPage() {
        const ticket = Option.isNone(tickets)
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
