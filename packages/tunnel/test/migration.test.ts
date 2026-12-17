import { DNS, Providers, Tunnel, Zone } from "@alchemy.run/cloudflare";
import { expect, it } from "@effect/vitest";
import { apply } from "alchemy/Apply";
import * as Plan from "alchemy/Plan";
import * as Provider from "alchemy/Provider";
import { RuntimeContext } from "alchemy/RuntimeContext";
import { Stack } from "alchemy/Stack";
import { Stage } from "alchemy/Stage";
import { inMemoryState } from "alchemy/State";
import { Effect, Layer, Option, Ref } from "effect";
import type { Schema } from "effect";
import * as HttpClient from "effect/http/HttpClient";

import { tunnelDomain, tunnelProviders } from "../src/index.js";
import { legacyBypass } from "../src/legacy-bypass.js";
import {
  accountId,
  cloudflare,
  envelope,
  hostname,
  identity,
  ruleBody,
  ruleset,
  rulesPath,
  zoneId,
} from "./fixtures.js";

const row = (
  logicalId: string,
  resourceType: string,
  downstream: string[]
) => ({
  resourceType,
  status: "created" as const,
  logicalId,
  fqn: logicalId,
  namespace: undefined,
  instanceId: logicalId,
  providerVersion: 0,
  downstream,
  bindings: [],
});

it.effect(
  "refuses to adopt an identical rule with a different ID or owner",
  () =>
    Effect.gen(function* test() {
      const phase = "http_request_cache_settings";

      const lastUpdated = "2026-01-01T00:00:00Z";

      const saved = {
        lastUpdated,
        action: "set_cache_settings" as const,
        actionParameters: { cache: false },
        expression: `http.host eq "${hostname}"`,
        id: "original",
        ref: "original",
        enabled: true,
        version: "1",
      };

      const output = { phase, zoneId, rulesetId: ruleset.id, rules: [saved] };

      for (const rule of [
        { ...saved, id: "different" },
        { ...saved, ref: "other" },
      ]) {
        const entry = Option.some({
          ...ruleset,
          kind: "zone" as const,
          lastUpdated,
          phase: "http_request_cache_settings" as const,
          rules: [rule],
        });

        const error = yield* Effect.flip(
          legacyBypass(output, { hostname, zoneId }, entry, "target")
        );

        expect(error._tag).toBe("CacheAdoptionRefused");
      }
    })
);

it.effect.each([
  { layout: "matching bypass", retry: true },
  { layout: "only rule", retry: true },
  { layout: "already at bottom", retry: false },
  { layout: "above a sibling", retry: false },
])("adopts the original cache ID in place: $layout", ({ layout, retry }) =>
  Effect.gen(function* test() {
    const phase = "http_request_cache_settings";

    const rule = {
      action: "set_cache_settings",
      actionParameters: { cache: false },
      expression: `http.host eq "${hostname}"`,
    };

    const saved = { ...rule, enabled: true, id: "original", ref: "original" };

    const tunnelId = "existing";

    const route = {
      hostname,
      origin: "http://127.0.0.1:8080",
      blockedPaths: [],
      path: "^/api/",
    };

    const original = {
      ...row("AppCache", "Cloudflare.Ruleset.Ruleset", ["AppDns"]),
      instanceId: identity.instanceId,
      props: { phase, zone: { zoneId }, rules: [rule] },
      attr: { phase, zoneId, rulesetId: ruleset.id, rules: [saved] },
    };

    const transform = {
      ...row("AppNoStore", "Cloudflare.TunnelNoStore", ["AppDns"]),
      props: { hostname, zoneId },
      attr: {
        zoneId,
        configured: true,
        ruleId: "existing-header",
        rulesetId: "headers",
      },
    };

    const state = inMemoryState({
      Example: {
        prod: {
          ...(retry ? { AppNoStore: transform } : undefined),
          AppTunnel: {
            ...row("AppTunnel", "Cloudflare.RemoteTunnel", ["AppIngress"]),
            props: { name: hostname, configSrc: "cloudflare" },
            attr: { tunnelId, accountId, tunnelName: hostname },
          },
          AppIngress: {
            ...row("AppIngress", Tunnel.Configuration.Type, ["AppDns"]),
            props: {
              tunnelId,
              ingress: [
                { hostname, path: route.path, service: route.origin },
                { service: "http_status:404" },
              ],
            },
            attr: { tunnelId, accountId },
          },
          AppDns: {
            ...row("AppDns", DNS.Record.Type, []),
            props: {
              name: hostname,
              zoneId,
              type: "CNAME",
              proxied: true,
              content: `${tunnelId}.cfargotunnel.com`,
            },
            attr: { zoneId, recordId: "original-dns" },
          },
          AppCache: retry
            ? {
                ...original,
                status: "updating",
                old: original,
                resourceType: "Cloudflare.TunnelCacheBypass",
                props: { hostname, zoneId },
                downstream: ["AppNoStore"],
              }
            : original,
        },
      },
    });

    const wire = {
      action: rule.action,
      action_parameters: rule.actionParameters,
      expression: rule.expression,
      enabled: true,
      version: "1",
    };

    const current = yield* Ref.make<Schema.Json>({
      ...wire,
      enabled: layout === "matching bypass",
      id: saved.id,
      ref: saved.ref,
    });

    const writes: string[] = [];

    const client = HttpClient.make((request, url) =>
      Effect.gen(function* handle() {
        const zone = {
          id: zoneId,
          name: "example.test",
          account: { id: accountId },
        };

        if (url.pathname === "/client/v4/zones") {
          return envelope(request, [zone]);
        }

        if (url.pathname === `/client/v4/zones/${zoneId}`) {
          return envelope(request, zone);
        }

        if (url.pathname.includes("http_response_headers_transform")) {
          return envelope(request, {
            ...ruleset,
            phase: "http_response_headers_transform",
            rules: [],
          });
        }

        if (request.method !== "GET") {
          writes.push(`${request.method} ${url.pathname}`);
          const patch = yield* ruleBody(request);

          if (layout === "above a sibling") {
            expect(patch.position).toEqual({ after: "unowned" });
          } else {
            expect(patch).not.toHaveProperty("position");
          }

          expect(patch).not.toHaveProperty("ref");
          expect(patch).toMatchObject({
            action: rule.action,
            action_parameters: rule.actionParameters,
            enabled: true,
            expression: rule.expression,
          });
          yield* Ref.set(current, {
            ...patch,
            id: saved.id,
            ref: saved.id,
            version: "2",
          });
        }

        const sibling = { ...wire, id: "unowned", ref: "unowned" };
        const owned = yield* Ref.get(current);
        const rules = [owned];

        if (
          layout === "already at bottom" ||
          (layout === "above a sibling" && writes.length > 0)
        ) {
          rules.unshift(sibling);
        } else if (layout === "above a sibling") {
          rules.push(sibling);
        }

        return envelope(request, { ...ruleset, phase, rules });
      })
    );

    const stack = {
      name: "Example",
      stage: "prod",
      resources: {},
      actions: {},
      bindings: {},
    };

    yield* Effect.gen(function* migrate() {
      const other = yield* tunnelDomain("Other", "example.test", {
        ...route,
        hostname: "other.example.test",
      });

      expect(other.noStore).toBeUndefined();
      expect(stack.resources).not.toHaveProperty("OtherNoStore");
      yield* tunnelDomain("App", "example.test", { ...route, noStore: true });

      const scoped = yield* Plan.make(
        { ...stack, output: {} },
        { include: ["AppDns"] }
      );

      expect(scoped.deletions).toEqual({});
      expect(Object.keys(scoped.resources)).toHaveLength(5);
      expect(scoped.resources.AppTunnel?.action).toBe("noop");
      expect(scoped.resources.AppIngress?.action).toBe("noop");
      expect(scoped.resources.AppCache?.action).toBe("update");
      expect(scoped.resources.AppNoStore?.action).toBe(
        retry ? "noop" : "create"
      );
      expect(scoped.resources.AppDns?.action).toBe(retry ? "noop" : "update");

      const plan = yield* Plan.make(
        { ...stack, output: {} },
        { include: ["AppCache"] }
      );

      expect(plan.deletions).toEqual({});
      expect(plan.resources.AppCache?.action).toBe("update");
      yield* apply(plan);

      const next = yield* Plan.make(
        { ...stack, output: {} },
        { include: ["AppDns"] }
      );

      expect(next.resources.AppCache?.action).toBe("noop");
    }).pipe(
      Effect.provideService(Stack, stack),
      Effect.provideService(Stage, "prod"),
      Effect.provide(
        Layer.mergeAll(
          state,
          tunnelProviders,
          Layer.effect(
            Providers,
            Provider.collection([DNS.Record, Zone.Zone, Tunnel.Configuration])
          ).pipe(
            Layer.provide(
              Layer.mergeAll(
                DNS.RecordProvider(),
                Zone.ZoneProvider(),
                Tunnel.ConfigurationProvider()
              )
            )
          )
        ).pipe(
          Layer.provideMerge(cloudflare(client)),
          Layer.provide(RuntimeContext.phantom)
        )
      )
    );
    expect(writes).toEqual(
      layout === "matching bypass" ? [] : [`PATCH ${rulesPath}/original`]
    );
  })
);
