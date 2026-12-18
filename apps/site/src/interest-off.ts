import type { InterestTokens } from "@rat-stack/core/interest";
import type { Context } from "effect";
import { Effect, Layer } from "effect";
import { HttpRouter, HttpServerResponse } from "effect/http";

import {
  SIGNUP_UNAVAILABLE,
  unavailableSignup,
} from "./interest/unavailable.js";
import type { RateLimits } from "./rate-limits.js";
import { siteTickets } from "./site-tickets.js";

export const declareInterest = siteTickets.pipe(
  Effect.map((layer) => ({ interest: undefined, joinTokens: undefined, layer }))
);

export interface InterestOptions {
  readonly rateLimits?: RateLimits | undefined;
}

export const joinRequestMiddleware = (
  _options: InterestOptions & {
    readonly tokens?: Context.Context<InterestTokens> | undefined;
  }
) => Layer.empty;

export const withAvailablePageTicket = (body: string) =>
  Effect.succeed(unavailableSignup(body));

const disabled = HttpServerResponse.text(SIGNUP_UNAVAILABLE, {
  status: 503,
  headers: { "cache-control": "no-store" },
});

export const interestRoutes = (_options: InterestOptions | undefined) =>
  Layer.mergeAll(
    HttpRouter.add("GET", "/confirm", disabled),
    HttpRouter.add("POST", "/confirm", disabled),
    HttpRouter.add("GET", "/tokenmaxx/confirm", disabled),
    HttpRouter.add("POST", "/tokenmaxx/confirm", disabled),
    HttpRouter.add("POST", "/api/confirmInterest", disabled)
  );
