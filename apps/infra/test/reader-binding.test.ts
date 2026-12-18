import { NodeServices } from "@effect/platform-node";
import { expect, it } from "@effect/vitest";
import { AuthProviders, Stage } from "alchemy";
import { AlchemyContextLive } from "alchemy/AlchemyContext";
import * as Output from "alchemy/Output";
import { ConfigProvider, Effect, Layer, Schema } from "effect";
import * as Digest from "effect/crypto/Digest";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as HttpClient from "effect/http/HttpClient";

import stack from "../alchemy.run.js";

const services = Layer.mergeAll(
  AlchemyContextLive.pipe(
    Layer.provideMerge(
      Layer.mergeAll(
        NodeServices.layer,
        SecureRandom.layerWebCrypto,
        Digest.layerWebCrypto
      )
    )
  ),
  Layer.succeed(Stage, "prod"),
  Layer.succeed(AuthProviders, {}),
  Layer.succeed(
    HttpClient.HttpClient,
    HttpClient.make(() =>
      Effect.die("binding-declaration-must-not-call-provider")
    )
  ),
  ConfigProvider.layer(
    ConfigProvider.fromUnknown({
      EMAIL_FORWARD_TO: "forward@example.test",
    })
  )
);

it.effect(
  "binds Website delivery behind Mischief without moving the domain",
  () =>
    Effect.gen(function* checkReaderBinding() {
      const compiled = yield* stack;

      const declared = yield* Schema.decodeUnknownEffect(
        Schema.Struct({
          bindings: Schema.Array(
            Schema.Struct({
              name: Schema.String,
              service: Schema.Unknown,
              type: Schema.String,
            })
          ),
        })
      )(
        compiled.bindings.Mischief?.find((binding) => binding.sid === "Website")
          ?.data
      );

      expect(declared.bindings).toHaveLength(1);

      const binding = declared.bindings.at(0);

      expect(binding).toMatchObject({ name: "WEBSITE", type: "service" });

      const upstream = yield* Schema.decodeUnknownEffect(
        Schema.Record(Schema.String, Schema.Unknown)
      )(Output.resolveUpstream(binding?.service));

      expect(Object.keys(upstream)).toEqual(["Website"]);
      expect(compiled.resources.Mischief?.Props).toMatchObject({
        domain: { name: "ratstack.sh", redirects: ["www.ratstack.sh"] },
      });
      expect(compiled.resources.Website?.Props).not.toHaveProperty("domain");
      expect(compiled.resources.Website?.Props).toMatchObject({
        workersDev: false,
      });
    }).pipe(Effect.provide(services))
);

it.effect(
  "keeps DNS-AID, session and native limiter identities on the production gateway",
  () =>
    Effect.gen(function* checkFrontDoor() {
      const compiled = yield* stack;

      const records = Object.keys(compiled.resources)
        .filter((name) => name.startsWith("DnsAid"))
        .toSorted();

      expect(records).toEqual([
        "DnsAidA2aSvcb",
        "DnsAidIndexSvcb",
        "DnsAidIndexTxt",
        "DnsAidMcpSvcb",
      ]);

      for (const [id, service] of [
        ["DnsAidA2aSvcb", "a2a"],
        ["DnsAidIndexSvcb", "index"],
        ["DnsAidIndexTxt", "index"],
        ["DnsAidMcpSvcb", "mcp"],
      ] as const) {
        const resource = compiled.resources[id];
        const txt = id === "DnsAidIndexTxt";
        expect(resource?.RemovalPolicy).toBe("retain");
        expect(resource?.Props).toMatchObject({
          name: `_${service}._agents.ratstack.sh`,
          ttl: 3600,
          type: txt ? "TXT" : "SVCB",
          content: txt
            ? '"agents=rat-stack:mcp,rat-stack:a2a"'
            : {
                priority: 1,
                target: "ratstack.sh.",
                value: 'mandatory="alpn,port" alpn="h2" port="443"',
              },
        });

        const props = yield* Schema.decodeUnknownEffect(
          Schema.Struct({ zoneId: Schema.Unknown })
        )(resource?.Props);

        const upstream = yield* Schema.decodeUnknownEffect(
          Schema.Record(Schema.String, Schema.Unknown)
        )(Output.resolveUpstream(props.zoneId));

        expect(Object.keys(upstream)).toEqual(["RatstackZone"]);
      }

      const bindings = compiled.bindings.Mischief ?? [];

      for (const [name, namespaceId, limit] of [
        ["API_PER_IP", "1001", 120],
        ["EXECUTE_GLOBAL", "1002", 300],
        ["EXECUTE_PER_IP", "1003", 6],
        ["INTEREST_PER_IP", "1004", 5],
        ["SWAG_SUBMIT_GLOBAL", "1005", 20],
      ] as const) {
        const selected = bindings.filter((binding) => binding.sid === name);
        expect(selected).toHaveLength(1);
        expect(selected[0]?.data).toEqual({
          bindings: [
            {
              type: "ratelimit",
              name,
              namespaceId,
              simple: { limit, period: 60 },
            },
          ],
        });
      }

      for (const [worker, name] of [
        ["Mischief", "LegacyMcp"],
        ["Workshop", "WorkshopLegacyMcp"],
      ] as const) {
        expect(compiled.bindings[worker]).toContainEqual(
          expect.objectContaining({
            sid: name,
            data: {
              bindings: [
                { type: "durable_object_namespace", name, className: name },
              ],
            },
          })
        );
      }
    }).pipe(Effect.provide(services))
);
