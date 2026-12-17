import { expect, it } from "@effect/vitest";
import { Effect, Schema } from "effect";

import type { TunnelRoute } from "../src/ingress.js";
import { tunnelIngress } from "../src/ingress.js";

const route = {
  hostname: "app.example.test",
  origin: "http://127.0.0.1:8080",
  path: "^/api/",
  blockedPaths: ["^/api/private", "^/api/admin"],
} satisfies TunnelRoute;

it.effect.prop(
  "publishing health adds only the exact health rule after blocks and before the origin prefix",
  { publishHealth: Schema.Boolean },
  ({ publishHealth }) =>
    Effect.gen(function* test() {
      const rules = yield* tunnelIngress("example.test", {
        ...route,
        publishHealth,
      });

      expect(
        rules.flatMap((rule) => (rule.path === undefined ? [] : [rule.path]))
      ).toEqual(
        publishHealth
          ? ["^/api/private", "^/api/admin", "^/health$", "^/api/"]
          : ["^/api/private", "^/api/admin", "^/api/"]
      );

      if (publishHealth) {
        expect(rules.find((rule) => rule.path === "^/health$")).toMatchObject({
          service: route.origin,
          hostname: route.hostname,
        });
      }
    })
);

it.effect.prop(
  "there is exactly one hostless 404, at the end even without blocked paths",
  {
    blockedPaths: Schema.Array(
      Schema.Literals(["^/api/private", "^/api/admin"])
    ),
    publishHealth: Schema.Boolean,
  },
  (input) =>
    Effect.gen(function* test() {
      const rules = yield* tunnelIngress("example.test", {
        ...route,
        ...input,
      });

      expect(rules.at(-1)).toEqual({ service: "http_status:404" });
      expect(rules.filter((rule) => rule.hostname === undefined)).toHaveLength(
        1
      );
    })
);

it.effect("a blocked prefix wins first match over the loopback route", () =>
  Effect.gen(function* test() {
    const rules = yield* tunnelIngress("example.test", route);

    const serviceFor = (path: string) =>
      rules.find(
        (rule) =>
          rule.path === undefined || new RegExp(rule.path, "u").test(path)
      )?.service;

    expect(serviceFor("/api/private/details")).toBe("http_status:404");
    expect(serviceFor("/api/admin")).toBe("http_status:404");
    expect(serviceFor("/api/public")).toBe(route.origin);
  })
);

it.effect(
  "an origin outside loopback is refused before declaring anything",
  () =>
    Effect.gen(function* test() {
      const error = yield* Effect.flip(
        tunnelIngress("example.test", {
          ...route,
          origin: "http://example.test",
        })
      );

      expect(error.field).toBe("origin");
    })
);
