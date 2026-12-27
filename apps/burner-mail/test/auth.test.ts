import { expect, it } from "@effect/vitest";
import { BurnerMail, memoryBurnerMailLayer } from "@rat-stack/burner-mail";
import { ConfigProvider, Effect } from "effect";
import * as Digest from "effect/crypto/Digest";
import * as HttpServerRequest from "effect/http/HttpServerRequest";
import * as TestClock from "effect/testing/TestClock";
import { createLocalJWKSet, exportJWK, generateKeyPair, SignJWT } from "jose";

import { authenticateWith, loadSettings } from "../src/credentials.ts";
import { serve } from "../src/routes.ts";

const token = "s".repeat(32);

const configured = (env: Record<string, string>) =>
  loadSettings.pipe(
    Effect.provideService(
      ConfigProvider.ConfigProvider,
      ConfigProvider.fromUnknown(env)
    )
  );

it.effect(
  "refuses short, duplicate or ambiguous tokens and incomplete Access settings",
  () =>
    Effect.gen(function* reject() {
      const current = `one:${token}`;

      for (const values of [
        { BURNER_MAIL_CALLER_TOKENS: "one:short" },
        { BURNER_MAIL_CALLER_TOKENS: `${current},two:${token}` },
        {
          BURNER_MAIL_CALLER_TOKENS: current,
          BURNER_MAIL_CALLER_TOKENS_NEXT: `two:${token}`,
        },
        { BURNER_MAIL_CALLER_TOKENS: `${current},one:${token}x` },
        { CF_ACCESS_AUD: "audience" },
        { CF_ACCESS_TEAM_DOMAIN: "team.cloudflareaccess.com" },
        {
          CF_ACCESS_AUD: "audience",
          CF_ACCESS_TEAM_DOMAIN: "other.example.test",
        },
      ]) {
        expect((yield* Effect.flip(configured(values)))._tag).toBe(
          "InvalidCredentials"
        );
      }
    })
);

it.effect("requires both a bearer and a valid JWT when Access is enabled", () =>
  Effect.gen(function* access() {
    const credentials = yield* configured({
      BURNER_MAIL_CALLER_TOKENS: `one:${token}`,
      CF_ACCESS_AUD: "audience",
      CF_ACCESS_TEAM_DOMAIN: "team.cloudflareaccess.com",
    });

    const resolve = yield* authenticateWith(credentials);
    const authorization = `Bearer ${token}`;
    expect(yield* resolve({ authorization })).toBeNull();
    expect(
      yield* resolve({ authorization, "cf-access-jwt-assertion": "bad" })
    ).toBeNull();
    const closed = yield* authenticateWith(yield* configured({}));
    expect(yield* closed({ authorization })).toBeNull();
  }).pipe(Effect.provide(Digest.layerWebCrypto))
);

it.effect(
  "accepts a signed Access assertion only for the configured team, audience, key, lifetime and caller bearer",
  () =>
    Effect.gen(function* signedAccess() {
      const now = 1_800_000_000;
      yield* TestClock.setTime(now * 1000);

      const credentials = yield* configured({
        BURNER_MAIL_CALLER_TOKENS: `one:${token}`,
        CF_ACCESS_AUD: "audience",
        CF_ACCESS_TEAM_DOMAIN: "team.cloudflareaccess.com",
      });

      const trusted = yield* Effect.promise(() => generateKeyPair("RS256"));
      const other = yield* Effect.promise(() => generateKeyPair("RS256"));
      const jwk = yield* Effect.promise(() => exportJWK(trusted.publicKey));

      const authenticate = yield* authenticateWith(
        credentials,
        createLocalJWKSet({ keys: [jwk] })
      );

      const app = serve(yield* BurnerMail, authenticate);

      const sign = ({
        audience = "audience",
        issuer = "https://team.cloudflareaccess.com",
        expires = now + 60,
        key = trusted.privateKey,
      } = {}) =>
        Effect.promise(() =>
          new SignJWT({})
            .setProtectedHeader({ alg: "RS256" })
            .setIssuedAt(now - 120)
            .setIssuer(issuer)
            .setAudience(audience)
            .setExpirationTime(expires)
            .sign(key)
        );

      const status = (assertion: string, bearer = token) =>
        app.pipe(
          Effect.provideService(
            HttpServerRequest.HttpServerRequest,
            HttpServerRequest.fromWeb(
              new Request("https://mail.invalid/v1/listAddresses", {
                method: "POST",
                headers: {
                  authorization: `Bearer ${bearer}`,
                  "cf-access-jwt-assertion": assertion,
                  "content-type": "application/json",
                },
                body: "{}",
              })
            )
          ),
          Effect.map((response) => response.status),
          Effect.scoped
        );

      const valid = yield* sign();
      expect(yield* status(valid)).toBe(200);
      expect(yield* status(valid, "x".repeat(32))).toBe(401);
      expect(yield* status(yield* sign({ audience: "other" }))).toBe(401);
      expect(
        yield* status(
          yield* sign({ issuer: "https://other.cloudflareaccess.com" })
        )
      ).toBe(401);
      expect(yield* status(yield* sign({ key: other.privateKey }))).toBe(401);
      expect(yield* status(yield* sign({ expires: now - 1 }))).toBe(401);
    }).pipe(Effect.provide([memoryBurnerMailLayer(), Digest.layerWebCrypto]))
);
