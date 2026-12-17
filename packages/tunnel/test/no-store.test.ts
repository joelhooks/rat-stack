import { expect, it } from "@effect/vitest";
import { Effect, Layer, Ref, Schema } from "effect";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientResponse from "effect/http/HttpClientResponse";

import { NoStore, noStoreProvider } from "../src/no-store.js";
import {
  cloudflare,
  deployInput,
  envelope,
  hostname,
  identity,
  ruleBody,
  ruleset,
  rulesPath,
  rulesetsPath,
  zoneId,
} from "./fixtures.js";

it.effect(
  "sets a header on all paths on just this host and repairs a changed value",
  () =>
    Effect.gen(function* test() {
      const phase = "http_response_headers_transform";

      const desired = {
        action: "rewrite",
        action_parameters: {
          headers: {
            "cache-control": { operation: "set", value: "private, no-store" },
          },
        },
        enabled: true,
        expression: `http.host eq "${hostname}"`,
        ref: `rat_stack_tunnel_${identity.instanceId}`,
      };

      const other = {
        ...desired,
        expression: 'http.host eq "other.example.test"',
        ref: "sibling",
        id: "sibling",
        version: "1",
      };

      const rules = yield* Ref.make<readonly Schema.Json[]>([other]);
      const writes: string[] = [];

      const client = HttpClient.make((request, url) =>
        Effect.gen(function* handle() {
          if (request.method === "GET") {
            expect(url.pathname).toBe(
              `${rulesetsPath}/phases/${phase}/entrypoint`
            );
          } else {
            writes.push(`${request.method} ${url.pathname}`);

            if (request.method === "DELETE") {
              yield* Ref.set(rules, [other]);
            } else {
              const body = yield* ruleBody(request);
              expect(body).toMatchObject(desired);
              yield* Ref.set(rules, [
                other,
                { ...body, id: "owned", version: "1" },
              ]);
            }
          }

          return envelope(request, {
            ...ruleset,
            phase,
            rules: yield* Ref.get(rules),
          });
        })
      );

      const provider = yield* NoStore.Provider.pipe(
        Effect.provide(noStoreProvider.pipe(Layer.provide(cloudflare(client))))
      );

      const news = { hostname, zoneId };

      const input = {
        ...deployInput,
        news,
        olds: undefined,
        output: undefined,
      };

      const output = yield* provider.reconcile(input);
      expect(output).toMatchObject({ configured: true, ruleId: "owned" });
      expect(yield* provider.reconcile(input)).toEqual(output);
      yield* Ref.set(rules, [
        other,
        {
          ...desired,
          id: "owned",
          version: "2",
          action_parameters: {
            headers: { "cache-control": { operation: "set", value: "public" } },
          },
        },
      ]);
      expect(
        yield* provider.reconcile({ ...input, olds: news, output })
      ).toEqual(output);
      yield* provider.delete({ ...deployInput, olds: news, output });
      expect(writes).toEqual([
        `POST ${rulesPath}`,
        `PATCH ${rulesPath}/owned`,
        `DELETE ${rulesPath}/owned`,
      ]);
      expect(yield* Ref.get(rules)).toEqual([other]);
    })
);

it.effect(
  "creates a missing response phase and checks Cloudflare's readback",
  () =>
    Effect.gen(function* test() {
      const phase = "http_response_headers_transform";
      const active = yield* Ref.make<readonly Schema.Json[]>([]);

      const client = HttpClient.make((request, url) =>
        Effect.gen(function* handle() {
          if (request.method === "POST") {
            expect(url.pathname).toBe(rulesetsPath);
            const body = yield* ruleBody(request);
            expect(body).toMatchObject({ phase, kind: "zone" });

            const [rule] = yield* Schema.decodeUnknownEffect(
              Schema.Tuple([Schema.JsonObject])
            )(body.rules).pipe(Effect.orDie);

            expect(rule).toMatchObject({
              action: "rewrite",
              expression: `http.host eq "${hostname}"`,
              action_parameters: {
                headers: {
                  "cache-control": {
                    operation: "set",
                    value: "private, no-store",
                  },
                },
              },
            });
            yield* Ref.set(active, [{ ...rule, id: "new", version: "1" }]);
          } else {
            expect(request.method).toBe("GET");
            expect(url.pathname).toBe(
              `${rulesetsPath}/phases/${phase}/entrypoint`
            );
          }

          const rules = yield* Ref.get(active);

          if (rules.length === 0) {
            return HttpClientResponse.fromWeb(
              request,
              Response.json(
                {
                  success: false,
                  errors: [{ code: 10_003, message: "No phase" }],
                },
                { status: 404 }
              )
            );
          }

          return envelope(request, { ...ruleset, phase, rules });
        })
      );

      const provider = yield* NoStore.Provider.pipe(
        Effect.provide(noStoreProvider.pipe(Layer.provide(cloudflare(client))))
      );

      const output = yield* provider.reconcile({
        ...deployInput,
        news: { hostname, zoneId },
        olds: undefined,
        output: undefined,
      });

      expect(output).toMatchObject({ configured: true, ruleId: "new" });
    })
);

it.effect(
  "does not treat a Transform Rules permission failure as an absent phase",
  () =>
    Effect.gen(function* test() {
      const requests: string[] = [];
      const denied = { code: 10_000, message: "Fixture access denied" };

      const client = HttpClient.make((request) => {
        requests.push(request.method);

        return Effect.succeed(
          HttpClientResponse.fromWeb(
            request,
            Response.json({ success: false, errors: [denied] }, { status: 403 })
          )
        );
      });

      const provider = yield* NoStore.Provider.pipe(
        Effect.provide(noStoreProvider.pipe(Layer.provide(cloudflare(client))))
      );

      const error = yield* Effect.flip(
        provider.reconcile({
          ...deployInput,
          news: { hostname, zoneId },
          olds: undefined,
          output: undefined,
        })
      );

      expect(error._tag).toBe("Forbidden");
      expect(error).toMatchObject(denied);
      expect(requests).toEqual(["GET"]);
    })
);
