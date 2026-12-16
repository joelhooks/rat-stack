import { expect, it } from "@effect/vitest";
import { Effect, Result, Schema } from "effect";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientError from "effect/http/HttpClientError";
import * as HttpClientResponse from "effect/http/HttpClientResponse";

import { watchDeployment, watchDisposition } from "../src/watch.js";
import { runOnActorClock } from "./actor-clock.js";

const BehaviourSchema = Schema.Literals([
  "ok",
  "blip",
  "down",
  "rate-limited",
  "missing",
  "broken",
  "empty",
  "torn",
]);

type Behaviour = typeof BehaviourSchema.Type;

const sitemapRoute = "/r/0";

const tornBody = () =>
  new ReadableStream({
    start: (controller) => {
      controller.error(new Error("connection reset mid-body"));
    },
  });

const scriptedSite = (script: Readonly<Record<string, Behaviour>>) => {
  const attempts = new Map<string, number>();

  return HttpClient.make((request) =>
    Effect.suspend(() => {
      const path = new URL(request.url).pathname;
      const accept = request.headers.accept ?? "";
      const discovery = path === "/sitemap.xml" && accept === "application/xml";
      const key = `${path}:${accept}`;
      const attempt = (attempts.get(key) ?? 0) + 1;
      attempts.set(key, attempt);

      const behaviour = script[path] ?? "ok";

      const respond = (
        body: string | ReadableStream<Uint8Array>,
        status = 200
      ) =>
        Effect.succeed(
          HttpClientResponse.fromWeb(request, new Response(body, { status }))
        );

      if (behaviour === "down" || (behaviour === "blip" && attempt === 1)) {
        return Effect.fail(
          new HttpClientError.HttpClientError({
            reason: new HttpClientError.TransportError({ request }),
          })
        );
      }

      if (behaviour === "rate-limited") {
        return respond("slow down", 429);
      }

      if (behaviour === "missing") {
        return respond("gone", 404);
      }

      if (behaviour === "broken") {
        return respond("boom", 503);
      }

      if (discovery && behaviour === "torn") {
        return respond(tornBody());
      }

      if (discovery) {
        return respond(
          behaviour === "empty"
            ? "<urlset></urlset>"
            : `<urlset><url><loc>https://example.test${sitemapRoute}</loc></url></urlset>`
        );
      }

      return respond("ok");
    })
  );
};

const expectedOutcome = (
  home: Behaviour,
  sitemap: Behaviour,
  route: Behaviour
) => {
  const discovered = sitemap === "ok" || sitemap === "blip";
  const watched = discovered ? [home, sitemap, route] : [home, sitemap];

  if (watched.some((value) => value === "missing" || value === "broken")) {
    return "fail";
  }

  if (watched.some((value) => value === "down" || value === "rate-limited")) {
    return "hold";
  }

  if (sitemap === "empty") {
    return "fail";
  }

  return sitemap === "torn" ? "hold" : "pass";
};

it.effect.prop(
  "only a measured failing status rolls back: transport loss, a 429, an unread sitemap and an unreached route hold",
  {
    home: BehaviourSchema,
    route: BehaviourSchema,
    sitemap: BehaviourSchema,
  },
  ({ home, route, sitemap }) =>
    Effect.gen(function* scriptedWatch() {
      const script = {
        "/": home,
        "/sitemap.xml": sitemap,
        [sitemapRoute]: route,
      };

      const result = yield* runOnActorClock(
        watchDeployment("https://example.test", 3000, 10).pipe(
          Effect.provideService(HttpClient.HttpClient, scriptedSite(script)),
          Effect.result
        ),
        13_000
      );

      const observed = Result.isSuccess(result)
        ? "pass"
        : watchDisposition(result.failure.reason);

      expect(
        observed,
        Result.isFailure(result) ? result.failure.reason : "passed"
      ).toBe(expectedOutcome(home, sitemap, route));
    }),
  { arbitrary: { runs: 150 } }
);

it.effect(
  "a watch whose window closes before its first cycle holds with its own reason",
  () =>
    Effect.gen(function* noCycles() {
      const result = yield* runOnActorClock(
        watchDeployment("https://example.test", 0, 10).pipe(
          Effect.provideService(HttpClient.HttpClient, scriptedSite({})),
          Effect.result
        ),
        10_000
      );

      expect(Result.isFailure(result)).toBe(true);

      const reason = Result.isFailure(result)
        ? result.failure.reason
        : undefined;

      expect(reason).toBe("watch-no-cycles");
      expect(reason === undefined ? undefined : watchDisposition(reason)).toBe(
        "hold"
      );
    })
);
