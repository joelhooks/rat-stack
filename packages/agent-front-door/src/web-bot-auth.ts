import { Config, Effect, Option, Redacted, Schema } from "effect";
import * as HttpRouter from "effect/http/HttpRouter";
import * as HttpServerResponse from "effect/http/HttpServerResponse";

import { json } from "./response.js";

const Ed25519PrivateJwkSchema = Schema.Struct({
  alg: Schema.optional(Schema.String),
  crv: Schema.Literal("Ed25519"),
  d: Schema.String,
  kid: Schema.optional(Schema.String),
  kty: Schema.Literal("OKP"),
  x: Schema.String,
});

type Ed25519PrivateJwk = typeof Ed25519PrivateJwkSchema.Type;

export const decodeEd25519PrivateJwk = Schema.decodeUnknownEffect(
  Schema.fromJsonString(Ed25519PrivateJwkSchema)
);

export const publicKeyDirectory = (
  privateJwk: Ed25519PrivateJwk,
  defaultKid: string
) => ({
  keys: [
    {
      alg: "EdDSA",
      crv: privateJwk.crv,
      kid: privateJwk.kid ?? defaultKid,
      kty: privateJwk.kty,
      use: "sig",
      x: privateJwk.x,
    },
  ],
});

export interface WebBotAuthOptions {
  readonly enabled: boolean;
  readonly privateJwk?: string | undefined;
}

export const webBotSettings = Effect.gen(function* webBotSettings() {
  const webBotAuthEnabled = yield* Config.Boolean("WEB_BOT_AUTH_ENABLED").pipe(
    Config.withDefault(false)
  );

  const webBotAuthPrivateJwk = yield* Config.option(
    Config.Redacted("WEB_BOT_AUTH_PRIVATE_JWK")
  );

  return {
    enabled: webBotAuthEnabled,
    privateJwk: webBotAuthPrivateJwk.pipe(
      Option.map(Redacted.value),
      Option.getOrUndefined
    ),
  };
});

const webBotAuthResponse = (options: WebBotAuthOptions, defaultKid: string) => {
  if (!options.enabled) {
    return HttpServerResponse.text("Not found.\n", {
      contentType: "text/plain; charset=utf-8",
      status: 404,
    });
  }

  if (options.privateJwk === undefined) {
    return HttpServerResponse.text("Web Bot Auth key is not configured.\n", {
      contentType: "text/plain; charset=utf-8",
      status: 503,
    });
  }

  return decodeEd25519PrivateJwk(options.privateJwk).pipe(
    Effect.map((key) => json(publicKeyDirectory(key, defaultKid))),
    Effect.orElseSucceed(() =>
      HttpServerResponse.text("Web Bot Auth key is invalid.\n", {
        contentType: "text/plain; charset=utf-8",
        status: 503,
      })
    )
  );
};

export const webBotAuthRoutes = (
  options: WebBotAuthOptions,
  defaultKid: string
) =>
  HttpRouter.add(
    "GET",
    "/.well-known/http-message-signatures-directory",
    webBotAuthResponse(options, defaultKid)
  );
