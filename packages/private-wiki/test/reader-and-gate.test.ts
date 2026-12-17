import { describe, expect, it } from "@effect/vitest";
import { Duration, Effect, Layer, Redacted, Schema } from "effect";
import { TestClock } from "effect/testing";

import {
  AccessGate,
  HealthStatusSchema,
  PageViewSchema,
  PrivateWiki,
  SearchIndexSchema,
  checkCorpusLinks,
  handlePrivateWikiRequest,
  loadCorpusFromSources,
} from "../src/index.js";
import {
  disabledPrivateWikiRequest,
  privateWikiDisabledLayer,
} from "../src/off.js";
import { syntheticConfig, syntheticSources } from "./fixture.js";

const decodeHealth = Schema.decodeUnknownSync(
  Schema.fromJsonString(HealthStatusSchema)
);

const decodePageView = Schema.decodeUnknownSync(
  Schema.fromJsonString(PageViewSchema)
);

const decodeSearchIndex = Schema.decodeUnknownSync(
  Schema.fromJsonString(SearchIndexSchema)
);

const openWikiLayer = Layer.mergeAll(
  PrivateWiki.fromSources(syntheticSources(), syntheticConfig),
  AccessGate.open
);

const gatedWikiLayer = (options?: {
  readonly allowBearer?: boolean | undefined;
  readonly publicHealthz?: boolean | undefined;
  readonly ttlSeconds?: number | undefined;
}) =>
  Layer.mergeAll(
    PrivateWiki.fromSources(syntheticSources(), syntheticConfig),
    AccessGate.fromPassphrase({
      allowBearer: options?.allowBearer,
      cookieName: "corpus_session",
      passphrase: Redacted.make("bench-secret-passphrase"),
      publicHealthz: options?.publicHealthz,
      queryParam: "k",
      ttlSeconds: options?.ttlSeconds,
    })
  );

const getText = (response: Response) => Effect.promise(() => response.text());

describe("corpus loading and link checks", () => {
  it("skips malformed JSONL rows and reports problem count", () => {
    const corpus = loadCorpusFromSources(
      syntheticSources({ includeMalformedRow: true })
    );

    expect(corpus.pages.size).toBe(7);
    expect(corpus.problems.length).toBe(2);
  });

  it("checks wiki links and claim or story refs while ignoring fenced code", () => {
    const clean = loadCorpusFromSources(syntheticSources());
    expect(checkCorpusLinks(clean)).toEqual([]);

    const withStoryRef = new Map([
      ...clean.bodies,
      ["pb-skew", "Recalls ((st-ht-001)) alongside [[hand-plane]]."],
    ]);

    expect(checkCorpusLinks({ ...clean, bodies: withStoryRef })).toEqual([]);

    const brokenBodies = new Map([
      ...clean.bodies,
      [
        "pb-skew",
        "References [[missing-concept]] and ((missing-claim)) plus `[[ignored-inline]]`.",
      ],
    ]);

    const broken = checkCorpusLinks({ ...clean, bodies: brokenBodies });

    expect(broken).toEqual([
      { kind: "WikiLink", sourceId: "pb-skew", targetId: "missing-concept" },
      { kind: "BlockRef", sourceId: "pb-skew", targetId: "missing-claim" },
    ]);
  });
});

describe("private wiki HTTP reader (open tailnet mode)", () => {
  it.layer(openWikiLayer)("routes and headers", (test) => {
    test.effect(
      "serves HTML, JSON, markdown, llms.txt, search-index, taxonomy, graph, and healthz",
      () =>
        Effect.gen(function* verifyRoutes() {
          const home = yield* handlePrivateWikiRequest(
            new Request("https://wiki.internal/")
          );

          expect(home.status).toBe(200);
          expect(home.headers.get("x-robots-tag")).toBe("noindex, nofollow");
          expect(home.headers.get("cache-control")).toBe("private, no-cache");
          expect(yield* getText(home)).toContain("Cedar Bench Field Notes");

          const lesson = yield* handlePrivateWikiRequest(
            new Request("https://wiki.internal/wiki/ht-001")
          );

          expect(lesson.status).toBe(200);
          const lessonHtml = yield* getText(lesson);
          expect(lessonHtml).toContain("Tuning a Smoothing Plane");
          expect(lessonHtml).toContain("Tightening the chipbreaker reduces");
          expect(lessonHtml).toContain("/wiki/hb-01#cl-hb-042");

          const lessonJson = yield* handlePrivateWikiRequest(
            new Request("https://wiki.internal/wiki/ht-001.json")
          );

          expect(lessonJson.status).toBe(200);
          const parsedLesson = decodePageView(yield* getText(lessonJson));
          expect(parsedLesson._tag).toBe("Lesson");

          const chapterJson = yield* handlePrivateWikiRequest(
            new Request("https://wiki.internal/wiki/hb-01.json")
          );

          expect(chapterJson.status).toBe(200);
          const parsedChapter = decodePageView(yield* getText(chapterJson));
          expect(parsedChapter._tag).toBe("Lesson");
          expect(parsedChapter).toMatchObject({
            duration: "pp. 30–55",
          });

          const lessonMd = yield* handlePrivateWikiRequest(
            new Request("https://wiki.internal/wiki/ht-001.md")
          );

          expect(lessonMd.status).toBe(200);
          expect(lessonMd.headers.get("content-type")).toContain(
            "text/markdown"
          );
          expect(yield* getText(lessonMd)).toContain(
            "# Tuning a Smoothing Plane"
          );

          const searchIndex = yield* handlePrivateWikiRequest(
            new Request("https://wiki.internal/search-index.json")
          );

          expect(searchIndex.status).toBe(200);
          const decodedIndex = decodeSearchIndex(yield* getText(searchIndex));
          expect(decodedIndex.pages.length).toBe(7);
          expect(decodedIndex.claims.length).toBe(2);

          const search = yield* handlePrivateWikiRequest(
            new Request("https://wiki.internal/search?q=low-angle")
          );

          expect(search.status).toBe(200);
          expect(yield* getText(search)).toContain("Bevel-Up Plane");

          const taxonomy = yield* handlePrivateWikiRequest(
            new Request("https://wiki.internal/taxonomy")
          );

          expect(taxonomy.status).toBe(200);
          expect(yield* getText(taxonomy)).toContain("Hand Plane");

          const graph = yield* handlePrivateWikiRequest(
            new Request("https://wiki.internal/graph")
          );

          expect(graph.status).toBe(200);
          expect(yield* getText(graph)).toContain('<svg class="concept-graph"');

          const llms = yield* handlePrivateWikiRequest(
            new Request("https://wiki.internal/llms.txt")
          );

          expect(llms.status).toBe(200);
          expect(yield* getText(llms)).toContain("Cedar Bench Field Notes");

          const health = yield* handlePrivateWikiRequest(
            new Request("https://wiki.internal/healthz")
          );

          expect(health.status).toBe(200);
          const status = decodeHealth(yield* getText(health));
          expect(status.ok).toBe(true);
          expect(status.pages).toBe(7);
          expect(status.claims).toBe(2);
          expect(status.problems).toBe(0);
        })
    );

    test.effect(
      "redirects retired aliases with 301 across HTML, JSON, and markdown",
      () =>
        Effect.gen(function* verifyRedirects() {
          for (const [path, expected] of [
            ["/wiki/old-plane", "/wiki/hand-plane"],
            ["/wiki/old-plane.json", "/wiki/hand-plane.json"],
            ["/wiki/old-plane.md", "/wiki/hand-plane.md"],
          ] as const) {
            const response = yield* handlePrivateWikiRequest(
              new Request(`https://wiki.internal${path}`)
            );

            expect(response.status).toBe(301);
            expect(response.headers.get("location")).toBe(expected);
          }
        })
    );

    test.effect(
      "refuses non-read methods with 405 and unknown paths with 404",
      () =>
        Effect.gen(function* verifyErrors() {
          const methodNotAllowed = yield* handlePrivateWikiRequest(
            new Request("https://wiki.internal/wiki/ht-001", {
              method: "DELETE",
            })
          );

          expect(methodNotAllowed.status).toBe(405);
          expect(methodNotAllowed.headers.get("allow")).toBe("GET, HEAD");

          const missing = yield* handlePrivateWikiRequest(
            new Request("https://wiki.internal/wiki/does-not-exist")
          );

          expect(missing.status).toBe(404);
        })
    );
  });
});

describe("private wiki access gate (?k= bootstrap, signed cookie, login, bearer)", () => {
  it.effect(
    "fails closed when unauthenticated, bootstraps ?k= into an HttpOnly cookie, and expires sessions",
    () =>
      Effect.gen(function* verifyGateLifecycle() {
        const unauthHtml = yield* handlePrivateWikiRequest(
          new Request("https://private.example/wiki/ht-001")
        );

        expect(unauthHtml.status).toBe(401);
        expect(unauthHtml.headers.get("cache-control")).toBe(
          "private, no-store"
        );
        expect(unauthHtml.headers.get("referrer-policy")).toBe("no-referrer");
        expect(unauthHtml.headers.get("x-robots-tag")).toBe(
          "noindex, nofollow"
        );
        const challengeBody = yield* getText(unauthHtml);
        expect(challengeBody).toContain("Access key");
        expect(challengeBody).not.toContain("Tuning a Smoothing Plane");

        const unauthHealth = yield* handlePrivateWikiRequest(
          new Request("https://private.example/healthz")
        );

        expect(unauthHealth.status).toBe(401);

        const wrongKey = yield* handlePrivateWikiRequest(
          new Request("https://private.example/wiki/ht-001?k=wrong-key")
        );

        expect(wrongKey.status).toBe(401);
        expect(wrongKey.headers.get("set-cookie")).toBeNull();

        const bootstrap = yield* handlePrivateWikiRequest(
          new Request(
            "https://private.example/wiki/ht-001?k=bench-secret-passphrase"
          )
        );

        expect(bootstrap.status).toBe(303);
        expect(bootstrap.headers.get("location")).toBe("/wiki/ht-001");
        const setCookie = bootstrap.headers.get("set-cookie") ?? "";
        expect(setCookie).toContain("corpus_session=");
        expect(setCookie).toContain("HttpOnly");
        expect(setCookie).toContain("Secure");
        expect(setCookie).toContain("SameSite=Lax");

        const cookiePair = setCookie.split(";")[0] ?? "";

        const authed = yield* handlePrivateWikiRequest(
          new Request("https://private.example/wiki/ht-001", {
            headers: { cookie: cookiePair },
          })
        );

        expect(authed.status).toBe(200);
        expect(yield* getText(authed)).toContain("Tuning a Smoothing Plane");

        const tampered = yield* handlePrivateWikiRequest(
          new Request("https://private.example/wiki/ht-001", {
            headers: { cookie: `${cookiePair}tampered` },
          })
        );

        expect(tampered.status).toBe(401);

        yield* TestClock.adjust(Duration.seconds(120));

        const expired = yield* handlePrivateWikiRequest(
          new Request("https://private.example/wiki/ht-001", {
            headers: { cookie: cookiePair },
          })
        );

        expect(expired.status).toBe(401);
      }).pipe(Effect.provide(gatedWikiLayer({ ttlSeconds: 60 })))
  );

  it.effect("supports POST login/logout and optional Bearer token", () =>
    Effect.gen(function* verifyLoginAndBearer() {
      const badLogin = yield* handlePrivateWikiRequest(
        new Request("https://private.example/_auth/login", {
          body: "passphrase=wrong&next=/taxonomy",
          headers: { "content-type": "application/x-www-form-urlencoded" },
          method: "POST",
        })
      );

      expect(badLogin.status).toBe(401);

      const goodLogin = yield* handlePrivateWikiRequest(
        new Request("https://private.example/_auth/login", {
          body: "passphrase=bench-secret-passphrase&next=/taxonomy",
          headers: { "content-type": "application/x-www-form-urlencoded" },
          method: "POST",
        })
      );

      expect(goodLogin.status).toBe(303);
      expect(goodLogin.headers.get("location")).toBe("/taxonomy");
      expect(goodLogin.headers.get("set-cookie")).toContain("corpus_session=");

      const logout = yield* handlePrivateWikiRequest(
        new Request("https://private.example/_auth/logout", { method: "POST" })
      );

      expect(logout.status).toBe(303);
      expect(logout.headers.get("set-cookie")).toContain("Max-Age=0");

      const bearerOk = yield* handlePrivateWikiRequest(
        new Request("https://private.example/llms.txt", {
          headers: { authorization: "Bearer bench-secret-passphrase" },
        })
      );

      expect(bearerOk.status).toBe(200);
      expect(yield* getText(bearerOk)).toContain("Cedar Bench Field Notes");
    }).pipe(Effect.provide(gatedWikiLayer()))
  );
});

describe("disabled ./off seam", () => {
  it.effect("returns 503 with private headers and refuses corpus reads", () =>
    Effect.gen(function* verifyOffSeam() {
      const response = yield* disabledPrivateWikiRequest(
        new Request("https://private.example/")
      );

      expect(response.status).toBe(503);
      expect(response.headers.get("cache-control")).toBe("private, no-store");

      const wiki = yield* PrivateWiki;
      const failure = yield* Effect.flip(wiki.snapshot);
      expect(failure._tag).toBe("CorpusLoadError");
      expect(failure.reason).toBe("missing");
    }).pipe(Effect.provide(privateWikiDisabledLayer()))
  );
});
