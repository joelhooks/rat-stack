import { Effect } from "effect";

import { respond } from "./response.js";
import { CreatorNews } from "./service.js";

export { CreatorNews } from "./service.js";

export type { NewsFiles } from "./render.js";

export const handleNewsRequest: (
  request: Request
) => Effect.Effect<Response, never, CreatorNews> = Effect.fn(
  "CreatorNews.request"
)(function* handleNewsRequest(request: Request) {
  if (request.method !== "GET" && request.method !== "HEAD") {
    return respond(request, 405, "Method not allowed", "text/plain", {
      allow: "GET, HEAD",
    });
  }

  const { pathname } = new URL(request.url);

  if (pathname === "/healthz") {
    return respond(request, 200, "ok");
  }

  const files = yield* CreatorNews;

  const key =
    pathname === "/news"
      ? "index.html"
      : pathname.replace(/^\/(?:news\/)?/u, "") || "index.html";

  const file = files.get(key);

  return file === undefined
    ? respond(request, 404, "Page not found")
    : respond(request, 200, file.body, file.type);
});
