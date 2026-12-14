import { FeedbackGate, FeedbackInbox } from "@rat-stack/core/feedback";
import { normalizeClientIp } from "@rat-stack/core/interest";
import { Effect, Option } from "effect";
import { HttpRouter, HttpServerRequest } from "effect/http";

import type { RateLimits } from "../rate-limits.js";

export interface AgentFeedbackOptions {
  readonly rateLimits?: RateLimits | undefined;
  readonly inbox?: (typeof FeedbackInbox)["Service"] | undefined;
}

export const feedbackRequestMiddleware = (options: AgentFeedbackOptions) =>
  HttpRouter.middleware(
    (effect) =>
      Effect.gen(function* provideFeedbackGate() {
        const request = yield* HttpServerRequest.HttpServerRequest;
        const ip = normalizeClientIp(request.headers["cf-connecting-ip"]);
        const { rateLimits } = options;

        const gated = effect.pipe(
          Effect.provideService(FeedbackGate, {
            allow: () =>
              rateLimits === undefined || Option.isNone(ip)
                ? Effect.succeed("unavailable" as const)
                : rateLimits
                    .limit("INTEREST_PER_IP", `feedback:${ip.value}`)
                    .pipe(
                      Effect.map((allowed) =>
                        allowed ? ("allowed" as const) : ("limited" as const)
                      ),
                      Effect.catchCause(() =>
                        Effect.logWarning(
                          "feedback rate gate unavailable"
                        ).pipe(Effect.as("unavailable" as const))
                      )
                    ),
          })
        );

        return yield* options.inbox === undefined
          ? gated
          : gated.pipe(Effect.provideService(FeedbackInbox, options.inbox));
      }),
    { global: true }
  );
