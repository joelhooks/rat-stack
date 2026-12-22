import { Effect, Layer } from "effect";
import { uuidV4Unsafe } from "effect/crypto/SecureRandom";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import { BrowserHost } from "effect/ui/html";

import { WebDesk } from "./component.ts";
import { DeskServer } from "./desk-server.ts";
import { HashGuard } from "./hash-guard.ts";
import { LiveLink } from "./live-link.ts";
import { SendAction } from "./send-action.ts";
import { SnoozeCard } from "./snooze-card.ts";

const sameOrigin = Layer.succeed(FetchHttpClient.RequestInit, {
  credentials: "same-origin",
  redirect: "manual",
});

const services = Layer.mergeAll(
  SendAction.layer,
  SnoozeCard.layer,
  HashGuard.layer
).pipe(
  Layer.provideMerge(DeskServer.layer),
  Layer.provideMerge(LiveLink.layer),
  Layer.provide(FetchHttpClient.layer),
  Layer.provide(sameOrigin)
);

const page = Layer.suspend(() =>
  Layer.unwrap(
    Effect.fromNullishOr(document.querySelector("#desk")).pipe(
      Effect.orDie,
      Effect.map((container) =>
        BrowserHost.mount(
          WebDesk,
          {
            session: uuidV4Unsafe(),
            timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone,
          },
          container
        )
      )
    )
  )
);

page.pipe(Layer.provide(services), Layer.launch, Effect.runFork);
