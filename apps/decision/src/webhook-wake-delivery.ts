import { WakeDelivery } from "@rat-stack/decision-domain/wake-delivery.external";
import { Wake } from "@rat-stack/decision-domain/wake-schedule";
import { Clock, Effect, Layer, Option, Redacted, Schema } from "effect";
import * as Mac from "effect/crypto/Mac";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as Hex from "effect/encoding/Hex";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientRequest from "effect/http/HttpClientRequest";

import type { WakeEndpoint } from "./credentials.ts";

export class WakeRefused extends Schema.TaggedError<
  WakeRefused,
  { readonly brand: unique symbol }
>()("WakeRefused", { wakeId: Schema.String, status: Schema.Int }) {
  override get message() {
    return `The wake receiver answered ${String(this.status)}. The answer is final but its owner has not been told. Fix: restore the receiver at \`DECISION_WAKE_WEBHOOK_URL\`; the model sends this wake again.`;
  }
}

const encodeWake = Schema.encodeEffect(Schema.fromJsonString(Wake));

const encoder = new TextEncoder();

export const signWake = Effect.fn("WakeDelivery.sign")(
  function* signWake(
    secret: Redacted.Redacted,
    timestamp: number,
    body: string
  ) {
    const mac = yield* Mac.Mac;

    const key = yield* Mac.key(
      Mac.hmacSha256,
      encoder.encode(Redacted.value(secret))
    );

    const tag = yield* mac.sign(
      key,
      encoder.encode(`${String(timestamp)}.${body}`)
    );

    return `v1=${Hex.encode(tag)}`;
  },
  Effect.provide(
    Mac.layerWebCrypto.pipe(Layer.provide(SecureRandom.layerWebCrypto))
  )
);

export const recordingWakeDelivery = (
  record: (wake: typeof Wake.Type) => Effect.Effect<void>
) => WakeDelivery.toLayer(Effect.succeed({ wake: record }));

const quietWakeDelivery = recordingWakeDelivery(({ wakeId }) =>
  Effect.logWarning("No wake receiver is set, so nobody was woken", { wakeId })
);

export const webhookWakeDelivery = ({ secret, url }: WakeEndpoint) =>
  WakeDelivery.toLayer(
    Effect.gen(function* openWebhook() {
      const http = yield* HttpClient.HttpClient;

      return {
        wake: Effect.fn("WebhookWakeDelivery.wake")(
          function* post(wake) {
            const body = yield* encodeWake(wake);
            const timestamp = yield* Clock.currentTimeMillis;

            const { status } = yield* http.execute(
              HttpClientRequest.post(url).pipe(
                HttpClientRequest.setHeaders({
                  "decision-wake-id": wake.wakeId,
                  "decision-timestamp": String(timestamp),
                  "decision-signature": yield* signWake(
                    secret,
                    timestamp,
                    body
                  ),
                }),
                HttpClientRequest.bodyText(body, "application/json")
              )
            );

            if (status < 200 || status >= 300) {
              return yield* new WakeRefused({ wakeId: wake.wakeId, status });
            }

            return yield* Effect.void;
          },
          Effect.scoped,
          Effect.timeout("10 seconds"),
          Effect.orDie
        ),
      };
    })
  ).pipe(
    Layer.provide(FetchHttpClient.layer),
    Layer.provide(
      Layer.succeed(FetchHttpClient.RequestInit, { redirect: "manual" })
    )
  );

export const wakeDeliveryFor = (endpoint: Option.Option<WakeEndpoint>) =>
  Option.match(endpoint, {
    onNone: () => quietWakeDelivery,
    onSome: webhookWakeDelivery,
  });
