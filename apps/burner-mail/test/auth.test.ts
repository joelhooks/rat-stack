import { expect, it } from "@effect/vitest";
import { ConfigProvider, Effect } from "effect";
import * as Digest from "effect/crypto/Digest";

import { authenticateWith, loadSettings } from "../src/credentials.ts";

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
