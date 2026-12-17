import { Effect, Layer } from "effect";

import { normalizeCorpusConfig } from "./corpus.js";
import { PRIVATE_NO_STORE_HEADERS } from "./gate.js";
import { CorpusLoadError } from "./schema.js";
import type { CorpusConfig } from "./schema.js";
import { PrivateWiki } from "./service.js";

export {
  declareCodeSandbox,
  siteSandbox,
} from "@rat-stack/capability/sandbox-off";

export const privateWikiDisabledLayer = (
  config?: Partial<CorpusConfig>
): Layer.Layer<PrivateWiki> =>
  Layer.succeed(
    PrivateWiki,
    PrivateWiki.of({
      config: normalizeCorpusConfig(config),
      snapshot: Effect.fail(
        new CorpusLoadError({ path: "disabled", reason: "missing" })
      ).pipe(Effect.withSpan("PrivateWiki.snapshot")),
    })
  );

export const disabledPrivateWikiRequest: (
  request: Request
) => Effect.Effect<Response> = Effect.fn("PrivateWiki.disabledRequest")(
  function* disabledPrivateWikiRequest(_request: Request) {
    return yield* Effect.succeed(
      new Response("Private wiki is disabled.", {
        headers: {
          ...PRIVATE_NO_STORE_HEADERS,
          "content-type": "text/plain; charset=utf-8",
        },
        status: 503,
      })
    );
  }
);
