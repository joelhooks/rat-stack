import * as Cloudflare from "@alchemy.run/cloudflare";
import { operations } from "@rat-stack/burner-mail";
import { privateObservability } from "@rat-stack/core/observability-off";
import { Effect } from "effect";
import * as Digest from "effect/crypto/Digest";

import { authenticateWith, loadSettings } from "./credentials.ts";
import { openDirectory } from "./directory.ts";
import { receiveEmail } from "./email.ts";
import { serve } from "./routes.ts";

export default class BurnerMailWorker extends Cloudflare.Worker<BurnerMailWorker>()(
  "BurnerMailWorker",
  Effect.gen(function* properties() {
    const { env, hostname } = yield* loadSettings.pipe(Effect.orDie);

    const props = {
      main: import.meta.url,
      compatibility: { date: "2026-09-01" },
      env,
      observability: privateObservability,
      workersDev: { enabled: false, previewsEnabled: false },
    };

    return hostname ? { ...props, domain: hostname } : props;
  }),
  Effect.gen(function* init() {
    const settings = yield* loadSettings.pipe(Effect.orDie);
    const domain = settings.domain || "mail.invalid";
    const directory = yield* openDirectory(domain);
    const receive = receiveEmail(directory, domain);
    yield* Cloudflare.email(settings.domain ? { zone: domain } : {}).subscribe(
      (message) =>
        Effect.suspend(() =>
          receive({
            to: message.to,
            body: message.body,
            bodySize: message.bodySize,
            setReject: (reason) =>
              Effect.promise(() =>
                // oxlint-disable-next-line typescript/no-confusing-void-expression -- Local workerd sends setReject over RPC and returns a promise despite the synchronous production signature.
                Promise.resolve(message.raw.setReject(reason))
              ),
          })
        ).pipe(Effect.catchCause(() => Effect.void))
    );

    return {
      fetch: serve(
        operations(domain, directory),
        yield* authenticateWith(settings)
      ),
    };
  }).pipe(
    Effect.provide([Cloudflare.EmailEventSourceLive, Digest.layerWebCrypto])
  )
) {}
