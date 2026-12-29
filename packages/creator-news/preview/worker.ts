import { Effect } from "effect";

import { CreatorNews, buildNews, handleNewsRequest } from "../src/index.js";
import {
  fullPublication,
  fullSnapshot,
  sampleEdition,
} from "../test/curated.js";
import { tag, version } from "../test/fixture.js";

const edition = Effect.runSync(
  buildNews(fullSnapshot, fullPublication, sampleEdition)
);

const serve = (request: Request): Promise<Response> =>
  Effect.runPromise(
    handleNewsRequest(request).pipe(Effect.provideService(CreatorNews, edition))
  );

const verify = Effect.fn("Preview.verify")(function* verify() {
  const page = yield* Effect.promise(() =>
    serve(new Request("https://reader.example/news/"))
  );

  const html = yield* Effect.promise(() => page.text());

  if (
    page.status !== 200 ||
    page.headers.get("x-robots-tag")?.includes("noindex") !== true ||
    !html.includes(tag.url) ||
    !html.includes(version.url) ||
    !html.includes('href="all.html"') ||
    html.match(/<article class="lead">/gu)?.length !== 1 ||
    html.match(/<article class="pick">/gu)?.length !== 4 ||
    html.match(/<article class="shipping">/gu)?.length !== 1
  ) {
    return yield* Effect.die(
      new Error(
        "The preview must serve one lead, four picks and one release with both links and no indexing."
      )
    );
  }

  return page.status;
});

export default {
  fetch: serve,
  test: () => Effect.runPromise(verify()),
};
