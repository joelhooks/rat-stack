import { Effect } from "effect";

import { CreatorNews, buildNews, handleNewsRequest } from "../src/index.js";
import { publication, snapshot, tag, version } from "../test/fixture.js";

const edition = Effect.runSync(buildNews(snapshot, publication));

const serve = (request: Request): Promise<Response> =>
  Effect.runPromise(
    handleNewsRequest(request).pipe(Effect.provideService(CreatorNews, edition))
  );

const verify = Effect.fn("Preview.verify")(function* verify() {
  const page = yield* Effect.promise(() =>
    serve(new Request("https://reader.example/news/releases.html"))
  );

  const html = yield* Effect.promise(() => page.text());

  if (
    page.status !== 200 ||
    page.headers.get("x-robots-tag")?.includes("noindex") !== true ||
    !html.includes(tag.url) ||
    !html.includes(version.url) ||
    html.match(/<article>/gu)?.length !== 1
  ) {
    return yield* Effect.die(
      new Error(
        "The preview must serve one release with both source links and no indexing."
      )
    );
  }

  return page.status;
});

export default {
  fetch: serve,
  test: () => Effect.runPromise(verify()),
};
