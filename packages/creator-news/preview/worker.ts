import { Effect } from "effect";

import { CreatorNews, handleNewsRequest } from "../src/http.js";
import type { NewsFiles } from "../src/http.js";
import { tag, version } from "../test/fixture.js";
import type { PreviewFiles } from "./bundle.js";

declare const PREVIEW_FILES: PreviewFiles;

const edition: NewsFiles = new Map(
  PREVIEW_FILES.map(([name, file]) => [
    name,
    file.type === "image/png"
      ? {
          type: file.type,
          body: Uint8Array.from(
            atob(file.body),
            (char) => char.codePointAt(0) ?? 0
          ),
        }
      : file,
  ])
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

  const image =
    /property="og:image" content="(?<image>https:\/\/reader\.example\/news\/share-[a-f0-9]{64}\.png)"/u.exec(
      html
    )?.groups?.image;

  if (
    page.status !== 200 ||
    image === undefined ||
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

  const card = yield* Effect.promise(() => serve(new Request(image)));
  const data = yield* Effect.promise(() => card.arrayBuffer());

  if (
    card.headers.get("content-type") !== "image/png" ||
    data.byteLength < 33 ||
    new DataView(data).getUint32(16) !== 1200 ||
    new DataView(data).getUint32(20) !== 630
  ) {
    return yield* Effect.die(new Error("The preview needs its edition PNG."));
  }

  return page.status;
});

export default {
  fetch: serve,
  test: () => Effect.runPromise(verify()),
};
