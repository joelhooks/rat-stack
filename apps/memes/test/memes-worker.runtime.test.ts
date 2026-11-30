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
import { ImageState } from "@rat-stack/memes/template";
import { ConfigProvider, Effect, Layer, Schema } from "effect";
import * as Digest from "effect/crypto/Digest";
import { HttpClient, HttpClientRequest } from "effect/http";
import { ChildProcess, ChildProcessSpawner } from "effect/process";

import { prepareImages } from "../scripts/manifest.ts";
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

for (const { label, reader } of [
  { label: "missing", reader: {} },
  { label: "empty", reader: { MEMES_READ_TOKEN: "" } },
  { label: "reused", reader: { MEMES_READ_TOKEN: "synthetic-memes-token" } },
]) {
  workerd(`read_${label}`).test.provider(
    `keeps bytes hidden with a ${label} read token`,
    (stack) =>
      Effect.gen(function* verifyReadDisabled() {
        // @effect-diagnostics-next-line anyUnknownInErrorContext:off -- ScratchStack erases provider errors; the runtime test closes that boundary here.
        const worker = yield* stack.deploy(MemesWorker).pipe(Effect.orDie);
        const url = yield* Effect.fromNullishOr(worker.url).pipe(Effect.orDie);
        const http = yield* HttpClient.HttpClient;
        const api = yield* MemesOperatorApi.clientHttp(`${url}/operator/rpc`);
        const fixtures = yield* prepareImages(manifest);

        const { template, asset, bytes } = yield* Effect.fromNullishOr(
          fixtures.find((entry) => entry.template.exposure === "token")
        ).pipe(Effect.orDie);

        const uploaded = yield* http.execute(
          HttpClientRequest.put(`${url}/operator/images/${asset.key}`).pipe(
            HttpClientRequest.setHeader("authorization", authorization),
            HttpClientRequest.bodyUint8Array(bytes, asset.mediaType)
          )
        );

        expect(uploaded.status).toBe(204);
        yield* api.SaveTemplate(catalogId, { template }, authorized);
        const imageUrl = `${url}/img/${template.id}`;

        for (const value of ["Bearer ", readAuthorization, authorization]) {
          const refused = yield* http.get(imageUrl, {
            headers: { authorization: value },
          });

          expect(refused.status).toBe(401);
        }

        const lore = yield* http.get(`${url}/t/${template.id}`);
        expect(lore.status).toBe(200);
      }).pipe(
        Effect.scoped,
        Effect.provide(
          Layer.mergeAll(NodeServices.layer, Digest.layerWebCrypto)
        ),
        Effect.provideService(
          ConfigProvider.ConfigProvider,
          ConfigProvider.fromUnknown({ MEMES_OPERATOR_TOKEN: token, ...reader })
        )
      )
  );
}

const token = "synthetic-memes-token";

const authorization = `Bearer ${token}`;

const readToken = "synthetic-read-token";

const readAuthorization = `Bearer ${readToken}`;

const authorized = { headers: { authorization } };

const loreManifest = new URL("../templates.json", import.meta.url).pathname;

const manifest = new URL("../fixtures/templates.json", import.meta.url)
  .pathname;

test.provider(
  "serves seeded lore and the exact uploaded bytes over HTTP and MCP, with operator-only writes",
  (stack) =>
    Effect.gen(function* verifyWorker() {
      // @effect-diagnostics-next-line anyUnknownInErrorContext:off -- ScratchStack erases provider errors; the workerd test closes that boundary here.
      const worker = yield* stack.deploy(MemesWorker).pipe(Effect.orDie);
      const url = yield* Effect.fromNullishOr(worker.url).pipe(Effect.orDie);
      const prepared = yield* prepareImages(manifest);
      const http = yield* HttpClient.HttpClient;
      const api = yield* MemesOperatorApi.clientHttp(`${url}/operator/rpc`);
      const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;

      for (const { template, asset, bytes } of prepared) {
        const uploadUrl = `${url}/operator/images/${asset.key}`;

        const upload = HttpClientRequest.put(uploadUrl).pipe(
          HttpClientRequest.bodyUint8Array(bytes, asset.mediaType)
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

      const loreExit = yield* spawner.exitCode(
        ChildProcess.make(
          process.execPath,
          [uploader, loreManifest, "--lore-only", "--url", url],
          {
            env: { MEMES_OPERATOR_TOKEN: token },
          }
        )
      );

      expect(loreExit).toBe(0);

      const exitCode = yield* spawner.exitCode(
        ChildProcess.make(
          process.execPath,
          [uploader, manifest, "--url", url],
          { env: { MEMES_OPERATOR_TOKEN: token } }
        )
      );

      expect(exitCode).toBe(0);

      for (const { template, asset, bytes } of prepared) {
        for (const candidate of [
          { ...asset, byteLength: asset.byteLength + 1 },
          { ...asset, mediaType: "image/jpeg" as const },
        ]) {
          const refused = yield* api
            .SaveTemplate(
              catalogId,
              {
                template: {
                  ...template,
                  image: ImageState.cases.Available.make({ asset: candidate }),
                },
              },
              { headers: { authorization } }
            )
            .pipe(Effect.flip);

          expect(refused._tag).toBe("ImageUnavailable");
        }

        const imageUrl = `${url}/img/${template.id}`;
        const anonymous = yield* http.get(imageUrl);
        expect(anonymous.status).toBe(
          template.exposure === "public" ? 200 : 401
        );

        if (template.exposure === "token") {
          for (const rejected of [
            authorization,
            "Bearer incorrect",
            "Bearer ",
          ]) {
            const denied = yield* http.get(imageUrl, {
              headers: { authorization: rejected },
            });

            expect(denied.status).toBe(401);
          }
        }

        const image =
          template.exposure === "public"
            ? anonymous
            : yield* http.get(imageUrl, {
                headers: { authorization: readAuthorization },
              });

        expect(image.status).toBe(200);
        expect(image.headers["content-type"]).toBe("image/png");
        expect(image.headers["x-robots-tag"]).toBe("noindex");
        expect(new Uint8Array(yield* image.arrayBuffer)).toEqual(
          new Uint8Array(bytes)
        );

        const html = yield* http.get(`${url}/t/${template.id}`);
        expect(html.headers["x-robots-tag"]).toBe("noindex");
        const body = yield* html.text;
        expect(body).toContain('href="/takedown"');

        if (template.exposure === "public") {
          expect(body).toContain(`<img src="/img/${template.id}"`);
        } else {
          expect(body).not.toContain("<img");
          expect(body).toContain("read bearer token");
        }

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
            imageRequiresToken: false,
            template: {
              name: "Drake Hotline Bling",
              image: { asset: { width: 1200, height: 1200 } },
            },
          },
        },
      });

      const gated = yield* mcp("tools/call", {
        name,
        arguments: { input: { id: "distracted-boyfriend" } },
      });

      expect(gated).toMatchObject({
        result: {
          structuredContent: {
            imageUrl: "/img/distracted-boyfriend",
            imageRequiresToken: true,
          },
        },
      });

      const publicFixture = yield* Effect.fromNullishOr(
        prepared.find(({ template }) => template.exposure === "public")
      ).pipe(Effect.orDie);

      const { id } = publicFixture.template;

      const unauthorizedRemoval = yield* api
        .RemoveTemplateImage(catalogId, { id })
        .pipe(Effect.flip);

      expect(unauthorizedRemoval._tag).toBe("OperatorRequired");
      yield* api.RemoveTemplateImage(catalogId, { id }, authorized);
      const removedImage = yield* http.get(`${url}/img/${id}`);
      expect(removedImage.status).toBe(404);
      const removedLore = yield* http.get(`${url}/t/${id}.md`);
      expect(yield* removedLore.text).toContain("Image removed");

      const restore = yield* api
        .SaveTemplate(
          catalogId,
          { template: publicFixture.template },
          authorized
        )
        .pipe(Effect.flip);

      expect(restore._tag).toBe("ImageRightsRefused");

      const loreRerun = yield* spawner.exitCode(
        ChildProcess.make(
          process.execPath,
          [uploader, loreManifest, "--lore-only", "--url", url],
          {
            env: { MEMES_OPERATOR_TOKEN: token },
          }
        )
      );

      expect(loreRerun).toBe(0);

      const afterRerun = yield* mcp("tools/call", {
        name,
        arguments: { input: { id: "distracted-boyfriend" } },
      });

      expect(afterRerun).toMatchObject({
        result: {
          structuredContent: {
            imageUrl: "/img/distracted-boyfriend",
            imageRequiresToken: true,
            template: {
              grammar:
                "Temptation / chooser / existing commitment. Use noun phrases so the gaze supplies the action.",
              rightsHolder: "Rat-stack contributors (fixture only)",
            },
          },
        },
      });

      const keptBytes = yield* http.get(`${url}/img/distracted-boyfriend`, {
        headers: { authorization: readAuthorization },
      });

      expect(keptBytes.status).toBe(200);

      const rotatedReadToken = "synthetic-read-token-after-restart";

      // @effect-diagnostics-next-line anyUnknownInErrorContext:off -- ScratchStack erases provider errors; the workerd test closes that boundary here.
      const restarted = yield* stack.deploy(MemesWorker).pipe(
        Effect.provideService(
          ConfigProvider.ConfigProvider,
          ConfigProvider.fromUnknown({
            MEMES_OPERATOR_TOKEN: token,
            MEMES_READ_TOKEN: rotatedReadToken,
          })
        ),
        Effect.orDie
      );

      expect(restarted.url).toBe(url);

      const gatedAfterRestart = yield* http.get(
        `${url}/img/distracted-boyfriend`,
        {
          headers: { authorization: `Bearer ${rotatedReadToken}` },
        }
      );

      expect(gatedAfterRestart.status).toBe(200);

      const staleAfterRestart = yield* http.get(
        `${url}/img/distracted-boyfriend`,
        {
          headers: { authorization: readAuthorization },
        }
      );

      expect(staleAfterRestart.status).toBe(401);

      const removedAfterRerun = yield* mcp("tools/call", {
        name,
        arguments: { input: { id } },
      });

      expect(removedAfterRerun).toMatchObject({
        result: {
          structuredContent: {
            imageUrl: null,
            template: {
              takedownStatus: "removed",
              grammar:
                "Put two options for the same task in parallel on the right. The upper reaction vetoes the first; the lower one endorses the second.",
            },
          },
        },
      });
      expect((yield* http.get(`${url}/img/${id}`)).status).toBe(404);
      const removedLoreAfterRestart = yield* http.get(`${url}/t/${id}.md`);
      expect(removedLoreAfterRestart.status).toBe(200);
      expect(yield* removedLoreAfterRestart.text).toContain("Image removed");

      const restoreAfterRestart = yield* api
        .SaveTemplate(
          catalogId,
          { template: publicFixture.template },
          authorized
        )
        .pipe(Effect.flip);

      expect(restoreAfterRestart._tag).toBe("ImageRightsRefused");

      const pending = yield* mcp("tools/call", {
        name,
        arguments: { input: { id: "bernie-sanders-mittens" } },
      });

      expect(pending).toMatchObject({
        result: {
          structuredContent: {
            imageUrl: null,
            imageRequiresToken: false,
            template: {
              image: ImageState.cases.Pending.make({}),
              sourceUrl:
                "https://www.gettyimages.com.au/detail/news-photo/former-presidential-candidate-senator-bernie-sanders-sits-news-photo/1230690429",
              rightsStatus: "pending",
            },
          },
        },
      });

      for (const suffix of ["", ".md"]) {
        const pendingPage = yield* http.get(
          `${url}/t/bernie-sanders-mittens${suffix}`
        );

        const body = yield* pendingPage.text;
        expect(body).toContain("Image pending");
        expect(body).toContain("gettyimages.com");
        expect(body).toContain("/takedown");
      }

      const pendingImage = yield* http.get(
        `${url}/img/bernie-sanders-mittens`,
        { headers: { authorization: readAuthorization } }
      );

      expect(pendingImage.status).toBe(404);
      const takedown = yield* http.get(`${url}/takedown`);
      expect(takedown.headers["x-robots-tag"]).toBe("noindex");
      expect(yield* takedown.text).toContain("memes-takedown@ratstack.sh");
      const robots = yield* http.get(`${url}/robots.txt`);
      expect(robots.headers["x-robots-tag"]).toBe("noindex");
      expect(yield* robots.text).toBe("User-agent: *\nDisallow: /\n");
    }).pipe(
      Effect.scoped,
      Effect.provide(Layer.mergeAll(NodeServices.layer, Digest.layerWebCrypto)),
      Effect.provideService(
        ConfigProvider.ConfigProvider,
        ConfigProvider.fromUnknown({
          MEMES_OPERATOR_TOKEN: token,
          MEMES_READ_TOKEN: readToken,
        })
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
        const prepared = yield* prepareImages(manifest);

        const { template, asset, bytes } = yield* Effect.fromNullishOr(
          prepared.at(0)
        ).pipe(Effect.orDie);

        const headers = { authorization: sentAuthorization };

        const response = yield* http.execute(
          HttpClientRequest.put(`${url}/operator/images/${asset.key}`).pipe(
            HttpClientRequest.setHeaders(headers),
            HttpClientRequest.bodyUint8Array(bytes, asset.mediaType)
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
