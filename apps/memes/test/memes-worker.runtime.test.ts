import * as Cloudflare from "@alchemy.run/cloudflare";
import * as DomainCloudflare from "@alchemy.run/domain/Cloudflare";
import * as Test from "@alchemy.run/test/Vitest";
import { NodeServices } from "@effect/platform-node";
import { expect } from "@effect/vitest";
import {
  catalogId,
  ImageUnavailable,
  MemesOperatorApi,
} from "@rat-stack/memes/memes.model";
import { ConfigProvider, Effect, Layer, Schema } from "effect";
import * as Digest from "effect/crypto/Digest";
import { HttpClient, HttpClientRequest } from "effect/http";
import { ChildProcess, ChildProcessSpawner } from "effect/process";

import { prepareManifest } from "../scripts/manifest.ts";
import MemesWorker from "../src/memes-worker.ts";

const workerd = (suffix: string) =>
  Test.make({
    dev: true,
    providers: Layer.mergeAll(
      Cloudflare.providers(),
      DomainCloudflare.providers()
    ),
    sidecar: false,
    stage: `memes_boot_${process.pid}_${suffix}`,
  });

const { test } = workerd("configured");

const token = "synthetic-memes-token";

const authorization = `Bearer ${token}`;

const manifest = new URL("../fixtures/templates.json", import.meta.url)
  .pathname;

test.provider(
  "serves seeded lore and the exact uploaded bytes over HTTP and MCP, with operator-only writes",
  (stack) =>
    Effect.gen(function* verifyWorker() {
      // @effect-diagnostics-next-line anyUnknownInErrorContext:off -- ScratchStack erases provider errors; the workerd test closes that boundary here.
      const worker = yield* stack.deploy(MemesWorker).pipe(Effect.orDie);
      const url = yield* Effect.fromNullishOr(worker.url).pipe(Effect.orDie);
      const prepared = yield* prepareManifest(manifest);
      const http = yield* HttpClient.HttpClient;
      const api = yield* MemesOperatorApi.clientHttp(`${url}/operator/rpc`);
      const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;

      for (const { template, bytes } of prepared) {
        const uploadUrl = `${url}/operator/images/${template.image.key}`;

        const upload = HttpClientRequest.put(uploadUrl).pipe(
          HttpClientRequest.bodyUint8Array(bytes, template.image.mediaType)
        );

        const denied = yield* http.execute(upload);
        expect(denied.status).toBe(401);
        expect(denied.headers["x-robots-tag"]).toBe("noindex");

        const forbidden = yield* api
          .SaveTemplate(catalogId, { template })
          .pipe(Effect.flip);

        expect(forbidden._tag).toBe("OperatorRequired");

        const wrongDigest = yield* http.execute(
          upload.pipe(
            HttpClientRequest.setUrl(
              `${url}/operator/images/${"a".repeat(64)}`
            ),
            HttpClientRequest.setHeader("authorization", authorization)
          )
        );

        expect(wrongDigest.status).toBe(422);

        const missingImage = yield* api
          .SaveTemplate(catalogId, { template }, { headers: { authorization } })
          .pipe(Effect.flip);

        const refusal =
          yield* Schema.decodeUnknownEffect(ImageUnavailable)(missingImage);

        expect(refusal.message).toContain("Fix: run");
      }

      const uploader = new URL("../scripts/upload.ts", import.meta.url)
        .pathname;

      const exitCode = yield* spawner.exitCode(
        ChildProcess.make(
          process.execPath,
          [uploader, manifest, "--url", url],
          { env: { MEMES_OPERATOR_TOKEN: token } }
        )
      );

      expect(exitCode).toBe(0);

      for (const { template, bytes } of prepared) {
        for (const image of [
          { ...template.image, byteLength: template.image.byteLength + 1 },
          { ...template.image, mediaType: "image/jpeg" as const },
        ]) {
          const refused = yield* api
            .SaveTemplate(
              catalogId,
              { template: { ...template, image } },
              { headers: { authorization } }
            )
            .pipe(Effect.flip);

          expect(refused._tag).toBe("ImageUnavailable");
        }

        const image = yield* http.get(`${url}/img/${template.id}`);
        expect(image.status).toBe(200);
        expect(image.headers["content-type"]).toBe("image/png");
        expect(image.headers["x-robots-tag"]).toBe("noindex");
        expect(new Uint8Array(yield* image.arrayBuffer)).toEqual(
          new Uint8Array(bytes)
        );

        const html = yield* http.get(`${url}/t/${template.id}`);
        expect(html.headers["x-robots-tag"]).toBe("noindex");
        expect(yield* html.text).toContain(`<img src="/img/${template.id}"`);
        const markdown = yield* http.get(`${url}/t/${template.id}.md`);
        expect(markdown.headers["x-robots-tag"]).toBe("noindex");
        expect(markdown.headers["content-type"]).toContain("text/markdown");
        expect(yield* markdown.text).toContain("## Caption grammar");
      }

      for (const path of ["/", "/llms.txt", "/t/not-found", "/img/not-found"]) {
        const response = yield* http.get(`${url}${path}`);
        expect(response.headers["x-robots-tag"]).toBe("noindex");

        if (path.includes("not-found")) {
          expect(response.status).toBe(404);
        } else {
          expect(response.status).toBe(200);
          expect(yield* response.text).toContain("/t/drake-hotline-bling");
        }
      }

      const mcp = Effect.fnUntraced(function* callMcp(
        method: string,
        tool?: {
          readonly name: string;
          readonly arguments: {
            readonly input: { readonly id?: string; readonly terms?: string };
          };
        }
      ) {
        const headers = {
          accept: "application/json, text/event-stream",
          "mcp-protocol-version": "2026-07-28",
          "mcp-method": method,
        };

        const request = HttpClientRequest.post(`${url}/mcp`).pipe(
          HttpClientRequest.setHeaders(
            tool === undefined ? headers : { ...headers, "mcp-name": tool.name }
          ),
          HttpClientRequest.bodyText(
            JSON.stringify({
              jsonrpc: "2.0",
              id: 1,
              method,
              params: {
                ...tool,
                _meta: {
                  "io.modelcontextprotocol/protocolVersion": "2026-07-28",
                  "io.modelcontextprotocol/clientCapabilities": {},
                },
              },
            }),
            "application/json"
          )
        );

        const response = yield* http.execute(request);
        expect(response.headers["x-robots-tag"]).toBe("noindex");
        expect(response.status).toBe(200);

        return yield* response.json;
      });

      const toolNames = [
        "MemesReadApi_GetTemplate_ask",
        "MemesReadApi_ListTemplates_ask",
        "MemesReadApi_SearchTemplates_ask",
      ];

      const listed = yield* mcp("tools/list");

      const decoded = yield* Schema.decodeUnknownEffect(
        Schema.Struct({
          result: Schema.Struct({
            tools: Schema.Array(
              Schema.Struct({
                name: Schema.String,
                annotations: Schema.Struct({ readOnlyHint: Schema.Boolean }),
              })
            ),
          }),
        })
      )(listed);

      expect(decoded.result.tools.map(({ name }) => name).toSorted()).toEqual(
        toolNames
      );
      expect(
        decoded.result.tools.every(
          ({ annotations }) => annotations.readOnlyHint
        )
      ).toBe(true);

      const guide = yield* http
        .get(`${url}/llms.txt`)
        .pipe(Effect.flatMap((response) => response.text));

      const advertised = guide
        .split("\n")
        .filter((line) => line.startsWith("- `") && line.endsWith("`"))
        .map((line) => line.slice(3, -1))
        .toSorted();

      expect(advertised).toEqual(
        decoded.result.tools.map(({ name }) => name).toSorted()
      );

      const found = yield* mcp("tools/call", {
        name: "MemesReadApi_SearchTemplates_ask",
        arguments: { input: { terms: "dRaKePoStInG" } },
      });

      expect(found).toMatchObject({
        result: {
          structuredContent: {
            entries: [{ id: "drake-hotline-bling" }],
            next: null,
          },
        },
      });

      const name = "MemesReadApi_GetTemplate_ask";

      const detail = yield* mcp("tools/call", {
        name,
        arguments: { input: { id: "drake-hotline-bling" } },
      });

      expect(detail).toMatchObject({
        result: {
          structuredContent: {
            imageUrl: "/img/drake-hotline-bling",
            template: {
              name: "Drake Hotline Bling",
              source: { kind: "fixture" },
              image: { width: 1200, height: 1200 },
            },
          },
        },
      });
    }).pipe(
      Effect.scoped,
      Effect.provide(Layer.mergeAll(NodeServices.layer, Digest.layerWebCrypto)),
      Effect.provideService(
        ConfigProvider.ConfigProvider,
        ConfigProvider.fromUnknown({ MEMES_OPERATOR_TOKEN: token })
      )
    )
);

for (const { label, config, sentAuthorization } of [
  { label: "missing", config: {}, sentAuthorization: authorization },
  {
    label: "empty",
    config: { MEMES_OPERATOR_TOKEN: "" },
    sentAuthorization: "Bearer ",
  },
]) {
  workerd(label).test.provider(
    `denies both writes with ${label} server token configuration`,
    (stack) =>
      Effect.gen(function* verifyDisabledWrites() {
        // @effect-diagnostics-next-line anyUnknownInErrorContext:off -- ScratchStack erases provider errors; the runtime test closes that boundary here.
        const worker = yield* stack.deploy(MemesWorker).pipe(Effect.orDie);
        const url = yield* Effect.fromNullishOr(worker.url).pipe(Effect.orDie);
        const http = yield* HttpClient.HttpClient;
        const api = yield* MemesOperatorApi.clientHttp(`${url}/operator/rpc`);
        const prepared = yield* prepareManifest(manifest);

        const { template, bytes } = yield* Effect.fromNullishOr(
          prepared.at(0)
        ).pipe(Effect.orDie);

        const headers = { authorization: sentAuthorization };

        const response = yield* http.execute(
          HttpClientRequest.put(
            `${url}/operator/images/${template.image.key}`
          ).pipe(
            HttpClientRequest.setHeaders(headers),
            HttpClientRequest.bodyUint8Array(bytes, template.image.mediaType)
          )
        );

        expect(response.status).toBe(401);

        const refused = yield* api
          .SaveTemplate(catalogId, { template }, { headers })
          .pipe(Effect.flip);

        expect(refused._tag).toBe("OperatorRequired");
      }).pipe(
        Effect.scoped,
        Effect.provide(
          Layer.mergeAll(NodeServices.layer, Digest.layerWebCrypto)
        ),
        Effect.provideService(
          ConfigProvider.ConfigProvider,
          ConfigProvider.fromUnknown(config)
        )
      )
  );
}
