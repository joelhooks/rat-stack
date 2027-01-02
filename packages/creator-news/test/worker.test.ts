import { NodeServices } from "@effect/platform-node";
import { expect, it } from "@effect/vitest";
import { Effect, FileSystem, Path } from "effect";

import { buildNews, CreatorNews, handleNewsRequest } from "../src/index.js";
import { writeNews } from "../src/node.js";
import { disabledNewsRequest } from "../src/off.js";
import { fullPublication, fullSnapshot, sampleEdition } from "./curated.js";
import { publication, snapshot } from "./fixture.js";

const request = (path: string, method = "GET") =>
  new Request(`https://reader.example${path}`, { method });

it.layer(NodeServices.layer)("static edition", (test) => {
  test.effect(
    "every file served under /news/ matches the clean directory export byte for byte",
    () =>
      Effect.gen(function* compareFiles() {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const root = yield* fs.makeTempDirectoryScoped();
        const directory = path.join(root, "edition");

        const files = yield* writeNews(
          fullSnapshot,
          directory,
          fullPublication,
          sampleEdition
        );

        expect(files).toContain("index.html");
        expect(files).toContain("all.html");
        expect(files).toContain("all.xml");
        expect(files).toContain("feed.xml");
        expect(files).toContain("robots.txt");

        for (const name of files) {
          const response = yield* handleNewsRequest(request(`/news/${name}`));
          expect(response.status).toBe(200);
          expect(response.headers.get("x-robots-tag")).toContain("noindex");
          const body = yield* Effect.promise(() => response.text());
          expect(body).toBe(
            yield* fs.readFileString(path.join(directory, name))
          );

          if (name.endsWith(".html")) {
            expect(body).toContain('name="robots" content="noindex');
          }
        }

        yield* writeNews("[]", directory, publication).pipe(Effect.flip);
        const refused = path.join(root, "refused");
        yield* writeNews("[{}]", refused, publication).pipe(Effect.flip);
        yield* writeNews("[]", refused, fullPublication, sampleEdition).pipe(
          Effect.flip
        );
        expect(yield* fs.exists(refused)).toBe(false);
      }).pipe(
        Effect.provideServiceEffect(
          CreatorNews,
          buildNews(fullSnapshot, fullPublication, sampleEdition)
        )
      )
  );
});

it.effect(
  "GET and HEAD expose only generated files and health, with no indexing even on errors and off",
  () =>
    Effect.gen(function* httpContract() {
      for (const [route, status, type] of [
        ["/", 200, "text/html"],
        ["/news", 200, "text/html"],
        ["/news/", 200, "text/html"],
        ["/healthz", 200, "text/plain"],
        ["/robots.txt", 200, "text/plain"],
        ["/feed.xml", 200, "application/atom+xml"],
        ["/news/news.css", 200, "text/css"],
        ["/input.json", 404, "text/plain"],
      ] as const) {
        for (const method of ["GET", "HEAD"]) {
          const response = yield* handleNewsRequest(request(route, method));
          expect(response.status).toBe(status);
          expect(response.headers.get("content-type")).toContain(type);
          expect(response.headers.get("x-robots-tag")).toContain("noindex");
          expect(response.headers.get("content-security-policy")).toContain(
            "default-src 'none'"
          );
          const body = yield* Effect.promise(() => response.text());
          expect(body.length === 0).toBe(method === "HEAD");
        }
      }

      const post = yield* handleNewsRequest(request("/news", "POST"));
      expect(post.status).toBe(405);
      expect(post.headers.get("allow")).toBe("GET, HEAD");
      const disabled = yield* disabledNewsRequest(request("/"));
      expect(disabled.status).toBe(503);
      expect(disabled.headers.get("x-robots-tag")).toContain("noindex");
    }).pipe(
      Effect.provideServiceEffect(CreatorNews, buildNews(snapshot, publication))
    )
);
