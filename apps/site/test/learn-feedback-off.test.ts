import { expect, it } from "@effect/vitest";
import { FeedbackAuthor } from "@rat-stack/learn/feedback-author";
import { Effect, Layer } from "effect";
import { HttpRouter, HttpServerResponse } from "effect/http";

import { mischiefRoutes } from "../src/app.js";
import { TestSandbox } from "./test-sandbox.js";

it.effect(
  "the public site refuses learner credentials and exposes no approval or feedback writes",
  () =>
    Effect.gen(function* disabledAccess() {
      const probe = HttpRouter.add(
        "GET",
        "/probe-author",
        Effect.gen(function* inspectAuthor() {
          const author = yield* FeedbackAuthor;

          const credential = yield* author.inspectCredential(
            "synthetic",
            "learnFeedback"
          );

          const denied = yield* Effect.flip(author.request);

          return HttpServerResponse.text(`${credential.state}:${denied._tag}`);
        })
      );

      const { handler, dispose } = HttpRouter.toWebHandler(
        Layer.merge(mischiefRoutes(), probe).pipe(Layer.provide(TestSandbox)),
        { disableLogger: true }
      );

      yield* Effect.addFinalizer(() => Effect.promise(dispose));

      const send = (path: string, method = "GET") =>
        Effect.promise(() =>
          handler(new Request(`https://ratstack.sh${path}`, { method }))
        );

      const response = yield* send("/probe-author");
      expect(yield* Effect.promise(() => response.text())).toBe(
        "unauthenticated:Unauthenticated"
      );

      for (const path of [
        "/learn/approve",
        "/learn/approve.js",
        "/auth/get-session",
      ]) {
        expect((yield* send(path)).status).toBe(404);
      }

      for (const name of [
        "learnFeedbackStart",
        "learnFeedbackPoll",
        "learnFeedback",
      ]) {
        expect((yield* send(`/api/${name}`, "POST")).status).toBe(404);
      }

      const openApi = yield* send("/openapi.json");
      const body = yield* Effect.promise(() => openApi.text());
      expect(body).toContain("send_feedback");
      expect(body).not.toContain("learnFeedback");
    }).pipe(Effect.scoped)
);
