import { Config, Effect, Layer, Option, Redacted, Schema } from "effect";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientRequest from "effect/http/HttpClientRequest";

import {
  BurnerMail,
  BurnerCaller,
  contracts,
  MailFailure,
  MailUnavailable,
  Unauthorized,
} from "./contracts.js";
import type { Operations } from "./contracts.js";

export interface ClientOptions {
  readonly baseUrl: string;
  readonly token: string;
  readonly cfAccessClientId?: string | undefined;
  readonly cfAccessClientSecret?: string | undefined;
}

const decodeFailure = Schema.decodeUnknownOption(MailFailure);

const unavailable = () => new MailUnavailable();

const client = ({
  baseUrl,
  token,
  cfAccessClientId,
  cfAccessClientSecret,
}: ClientOptions): Operations => {
  const request = <I, O>(contract: {
    readonly input: Schema.Decoder<I>;
    readonly http: { readonly path: string };
    readonly output: Schema.Decoder<O>;
  }) => {
    const decode = Schema.decodeUnknownEffect(contract.output);

    return Effect.fnUntraced(function* send(input: I) {
      yield* BurnerCaller;

      if (!URL.canParse(baseUrl)) {
        return yield* unavailable();
      }

      const url = new URL(contract.http.path, baseUrl);

      if (
        url.protocol !== "https:" &&
        !(
          url.protocol === "http:" &&
          ["127.0.0.1", "localhost", "[::1]"].includes(url.hostname)
        )
      ) {
        return yield* unavailable();
      }

      const headers = new Headers({
        authorization: `Bearer ${token}`,
        "content-type": "application/json",
      });

      if (
        cfAccessClientId !== undefined &&
        cfAccessClientId !== "" &&
        cfAccessClientSecret !== undefined &&
        cfAccessClientSecret !== ""
      ) {
        headers.set("cf-access-client-id", cfAccessClientId);
        headers.set("cf-access-client-secret", cfAccessClientSecret);
      }

      const outgoing = HttpClientRequest.post(url).pipe(
        HttpClientRequest.setHeaders(headers),
        HttpClientRequest.bodyText(JSON.stringify(input), "application/json")
      );

      const response = yield* HttpClient.execute(outgoing).pipe(
        Effect.provide(FetchHttpClient.layer),
        Effect.provideService(FetchHttpClient.RequestInit, {
          redirect: "error",
        }),
        Effect.withTracerEnabled(false),
        Effect.mapError(unavailable)
      );

      if (response.status === 401) {
        return yield* new Unauthorized();
      }

      const data: unknown = yield* response.json.pipe(
        Effect.mapError(unavailable)
      );

      if (response.status !== 200) {
        const failure = decodeFailure(data);

        return yield* Option.isSome(failure) ? failure.value : unavailable();
      }

      return yield* decode(data).pipe(Effect.mapError(unavailable));
    });
  };

  return {
    createAddress: request(contracts.createAddress),
    listAddresses: request(contracts.listAddresses),
    listMessages: request(contracts.listMessages),
    readMessage: request(contracts.readMessage),
    waitForMessage: request(contracts.waitForMessage),
    deleteAddress: request(contracts.deleteAddress),
  };
};

export const httpBurnerMailLayer = (config: ClientOptions) =>
  Layer.merge(
    Layer.succeed(BurnerMail, client(config)),
    Layer.succeed(BurnerCaller, { callerId: "remote" })
  );

export const configuredClient = Layer.unwrap(
  Effect.gen(function* configuredClient() {
    const baseUrl = yield* Config.String("BURNER_MAIL_URL");
    const token = yield* Config.Redacted("BURNER_MAIL_TOKEN");

    const id = yield* Config.String("CF_ACCESS_CLIENT_ID").pipe(
      Config.withDefault("")
    );

    const secret = yield* Config.Redacted("CF_ACCESS_CLIENT_SECRET").pipe(
      Config.withDefault(Redacted.make(""))
    );

    return httpBurnerMailLayer({
      baseUrl,
      token: Redacted.value(token),
      cfAccessClientId: id,
      cfAccessClientSecret: Redacted.value(secret),
    });
  })
);
