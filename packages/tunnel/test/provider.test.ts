import { CloudflareEnvironment } from "@alchemy.run/cloudflare";
import {
  apiTokenCredentials,
  Credentials,
} from "@distilled.cloud/cloudflare/Credentials";
import { expect, it } from "@effect/vitest";
import { noopSession } from "alchemy/Report";
import { Effect, Layer, Redacted, Ref, Schema } from "effect";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientResponse from "effect/http/HttpClientResponse";

import { CacheBypass, cacheBypassProvider } from "../src/cache-bypass.js";
import {
  RemoteTunnel,
  RemoteTunnelAttributes,
  remoteTunnelProvider,
} from "../src/remote-tunnel.js";

const apiToken = Redacted.make("fixture-placeholder");

const accountId = "account-fixture";

const hostname = "app.example.test";

const identity = {
  fqn: "AppTunnel",
  id: "AppTunnel",
  instanceId: "fixture-instance",
};

const deployInput = { ...identity, bindings: [], session: noopSession };

const cloudflare = (client: HttpClient.HttpClient) =>
  Layer.mergeAll(
    Layer.succeed(HttpClient.HttpClient, client),
    Layer.succeed(
      Credentials,
      Effect.succeed(apiTokenCredentials({ apiToken }))
    ),
    Layer.succeed(
      CloudflareEnvironment,
      Effect.succeed({
        type: "apiToken",
        accountId,
        apiToken,
        source: { type: "env" },
      })
    )
  );

const envelope = (
  request: Parameters<typeof HttpClientResponse.fromWeb>[0],
  result: Schema.Json
) =>
  HttpClientResponse.fromWeb(request, Response.json({ success: true, result }));

it.effect(
  "only the declared non-secret tunnel attributes reach state on create and read",
  () =>
    Effect.gen(function* test() {
      const client = HttpClient.make((request) => {
        expect(new URL(request.url).pathname).toBe(
          `/client/v4/accounts/${accountId}/cfd_tunnel${request.method === "GET" ? "/tunnel-id" : ""}`
        );

        return Effect.succeed(
          envelope(request, {
            id: "tunnel-id",
            name: hostname,
            config_src: "cloudflare",
          })
        );
      });

      const provider = yield* RemoteTunnel.Provider.pipe(
        Effect.provide(
          remoteTunnelProvider.pipe(Layer.provide(cloudflare(client)))
        )
      );

      const news = { configSrc: "cloudflare", name: hostname } as const;

      const created = yield* provider.reconcile({
        ...deployInput,
        news,
        olds: undefined,
        output: undefined,
      });

      const read = yield* (
        provider.read?.bind(provider) ??
        (() => Effect.die("The tunnel provider must read existing resources"))
      )({
        ...identity,
        olds: news,
        output: created,
      });

      for (const attributes of [created, read]) {
        expect(attributes).toMatchObject({
          accountId,
          tunnelId: "tunnel-id",
          tunnelName: hostname,
        });
        const keys = Object.keys(attributes ?? {});
        expect(keys.toSorted()).toEqual(
          Object.keys(RemoteTunnelAttributes.fields).toSorted()
        );
        expect(
          keys.every((key) => !/token|secret|credential/iu.test(key))
        ).toBe(true);
      }
    })
);

const cacheRuleBody = Schema.Struct({
  action: Schema.Literal("set_cache_settings"),
  action_parameters: Schema.Struct({ cache: Schema.Literal(false) }),
  enabled: Schema.Literal(true),
  expression: Schema.Literal(`http.host eq "${hostname}"`),
  ref: Schema.String,
});

it.effect(
  "the cache bypass appends and removes one rule without replacing the zone phase",
  () =>
    Effect.gen(function* test() {
      const news = { hostname, zoneId: "zone-fixture" };
      const phaseRuleset = `/client/v4/zones/${news.zoneId}/rulesets`;
      const rulesPath = `${phaseRuleset}/ruleset-fixture/rules`;

      const ruleset = {
        id: "ruleset-fixture",
        kind: "zone",
        name: "default",
        phase: "http_request_cache_settings",
        version: "1",
      };

      const unrelated = {
        action: "set_cache_settings",
        action_parameters: { cache: true },
        enabled: true,
        expression: 'http.host eq "other.example.test"',
        id: "other-rule",
        ref: "other-rule",
        version: "1",
      };

      const rules = yield* Ref.make<readonly Schema.Json[]>([unrelated]);

      const client = HttpClient.make((request) =>
        Effect.gen(function* handle() {
          const { pathname } = new URL(request.url);

          if (request.method === "GET") {
            expect(pathname).toBe(
              `${phaseRuleset}/phases/http_request_cache_settings/entrypoint`
            );
          } else if (request.method === "POST") {
            expect(pathname).toBe(rulesPath);

            if (
              !("body" in request.body) ||
              !(request.body.body instanceof Uint8Array)
            ) {
              return yield* Effect.die("Expected one Cloudflare JSON rule");
            }

            const rule = yield* Schema.decodeEffect(
              Schema.fromJsonString(cacheRuleBody)
            )(new TextDecoder().decode(request.body.body)).pipe(Effect.orDie);

            yield* Ref.update(rules, (existing) => [
              ...existing,
              { ...rule, id: "owned-rule", version: "1" },
            ]);
          } else if (request.method === "DELETE") {
            expect(pathname).toBe(`${rulesPath}/owned-rule`);
            yield* Ref.set(rules, [unrelated]);
          } else {
            return yield* Effect.die(
              "The cartridge must not put the shared phase"
            );
          }

          const activeRules = yield* Ref.get(rules);

          return envelope(request, { ...ruleset, rules: activeRules });
        })
      );

      const provider = yield* CacheBypass.Provider.pipe(
        Effect.provide(
          cacheBypassProvider.pipe(Layer.provide(cloudflare(client)))
        )
      );

      const input = {
        ...deployInput,
        news,
        olds: undefined,
        output: undefined,
      };

      const created = yield* provider.reconcile(input);
      expect(created).toMatchObject({ configured: true, ruleId: "owned-rule" });
      const replay = yield* provider.reconcile(input);
      expect(replay).toEqual(created);
      expect(yield* Ref.get(rules)).toHaveLength(2);

      yield* provider.delete({ ...deployInput, olds: news, output: created });
      expect(yield* Ref.get(rules)).toEqual([unrelated]);
    })
);
