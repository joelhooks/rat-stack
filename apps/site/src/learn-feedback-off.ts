import { FeedbackAuthor } from "@rat-stack/learn/feedback-author";
import { Effect, Layer } from "effect";
import * as HttpRouter from "effect/http/HttpRouter";

export const disabledFeedbackRequests = HttpRouter.middleware(
  (httpEffect) =>
    httpEffect.pipe(
      Effect.provideService(FeedbackAuthor, FeedbackAuthor.defaultValue())
    ),
  { global: true }
);

export const feedbackInfrastructure = Effect.succeedNone;

export const feedbackGatewayBuild = {};

export const feedbackAuthEntry = undefined;

export const feedbackStack = Layer.empty;
