import * as Cloudflare from "@alchemy.run/cloudflare";
import * as DomainAi from "@alchemy.run/domain/Ai";
import * as DomainCloudflare from "@alchemy.run/domain/Cloudflare";
import { privateObservability } from "@rat-stack/core/observability-off";
import {
  ImageVerifier,
  MemesModelLive,
  MemesOperatorApi,
  MemesReadApi,
} from "@rat-stack/memes/memes.model";
import { ImageState, TemplateId } from "@rat-stack/memes/template";
import { retain } from "alchemy/RemovalPolicy";
import type { RuntimeContext } from "alchemy/RuntimeContext";
import { Stage } from "alchemy/Stage";
import { Cause, Context, Effect, Layer, Option, Schema, Scope } from "effect";
import * as McpProtocol from "effect/ai/McpProtocol";
import * as McpServer from "effect/ai/McpServer";
import * as Digest from "effect/crypto/Digest";
import { identity } from "effect/Function";
import * as HttpRouter from "effect/http/HttpRouter";
import * as HttpServerRequest from "effect/http/HttpServerRequest";
import * as HttpServerResponse from "effect/http/HttpServerResponse";

import { getImage, putImage, verifyImage } from "./images.ts";
import {
  acceptsBearer,
  memeOperatorToken,
  memeReadToken,
  MemeOperatorTokenLive,
} from "./operator-token.ts";
import {
  agentGuide,
  indexHtml,
  takedownHtml,
  templateHtml,
  templateMarkdown,
} from "./pages.ts";

const retainInProd =
  globalThis.__ALCHEMY_RUNTIME__ === true
    ? identity
    : retain(Stage.pipe(Effect.map((stage) => stage === "prod")));

export const MemeImages = Cloudflare.R2.Bucket("MemeImages", {}).pipe(
  retainInProd
);

const MemesLive = MemeOperatorTokenLive.pipe(
  Layer.provideMerge(MemesModelLive),
  Layer.provide(DomainCloudflare.layerDurableObjects())
);

const readToolOptions = {
  expose: ["ListTemplates", "SearchTemplates", "GetTemplate"],
} satisfies DomainAi.ToolkitOptions<typeof MemesReadApi>;

const toolNames = Object.keys(
  DomainAi.toToolkit(MemesReadApi, readToolOptions).toolkit.tools
);

const McpRoutes = DomainAi.toMcp(MemesReadApi, readToolOptions).pipe(
  Layer.provide(
    McpServer.layerHttpRequestScoped({
      name: "rat-stack-memes",
      version: "0.1.0",
      path: "/mcp",
      protocols: [McpProtocol.v2026_07_28],
      instructions:
        "Resolve imageUrl against the origin of the MCP endpoint. When imageRequiresToken is true, send the read bearer token only to that origin. A Pending image has no URL; see sourceUrl.",
    })
  )
);

const notFound = HttpServerResponse.text("Not found.", { status: 404 });

const isTemplateId = Schema.is(TemplateId);

const uploadPrefix = "/operator/images/";

const serveMemes = Effect.gen(function* serveMemes() {
  const operator = yield* MemesOperatorApi;
  const mcp = yield* HttpRouter.toHttpEffect(McpRoutes).pipe(Effect.orDie);
  const model = yield* Effect.context<Layer.Success<typeof MemesModelLive>>();

  const readClient = MemesReadApi.clientInProcess.pipe(
    Effect.provideContext(Context.omit(Scope.Scope)(model))
  );

  const digest = yield* Digest.Digest;
  const bucket = yield* MemeImages;
  const images = yield* Cloudflare.R2.ReadWriteBucket(bucket);
  const operatorToken = yield* memeOperatorToken;
  const readToken = yield* memeReadToken;

  const detailPage = Effect.fnUntraced(function* detailPage(
    pathname: string,
    authorization: string | undefined
  ) {
    const isImage = pathname.startsWith("/img/");

    if (!isImage && !pathname.startsWith("/t/")) {
      return notFound;
    }

    const tail = pathname.slice(isImage ? "/img/".length : "/t/".length);
    const markdown = !isImage && tail.endsWith(".md");
    const id = markdown ? tail.slice(0, -3) : tail;

    if (!isTemplateId(id)) {
      return notFound;
    }

    const api = yield* readClient;

    const detail = yield* api
      .GetTemplate({ id })
      .pipe(Effect.catchTag("TemplateNotFound", () => Effect.succeed(null)));

    if (detail === null) {
      return notFound;
    }

    if (isImage) {
      const { image } = detail.template;

      if (detail.imageUrl === null || !ImageState.guards.Available(image)) {
        return notFound;
      }

      if (
        detail.imageRequiresToken &&
        (!acceptsBearer(readToken, authorization) ||
          acceptsBearer(operatorToken, authorization))
      ) {
        return HttpServerResponse.text("Image read token required.", {
          status: 401,
          headers: { "www-authenticate": 'Bearer realm="memes"' },
        });
      }

      return yield* getImage(images, image.asset);
    }

    return markdown
      ? HttpServerResponse.text(templateMarkdown(detail), {
          contentType: "text/markdown; charset=utf-8",
        })
      : HttpServerResponse.html(templateHtml(detail));
  });

  const route = Effect.gen(function* route() {
    const request = yield* HttpServerRequest.HttpServerRequest;
    const url = new URL(request.url, "https://memes.invalid");
    const { pathname } = url;

    if (pathname === "/mcp") {
      return yield* mcp;
    }

    if (
      (pathname === "/operator/rpc" || pathname === "/operator/rpc/") &&
      request.method === "POST"
    ) {
      const runtime = yield* Effect.context<RuntimeContext>();

      return yield* operator.fetch.pipe(
        Effect.provideService(ImageVerifier, (image) =>
          verifyImage(images, image).pipe(
            Effect.provideService(Digest.Digest, digest),
            Effect.provideContext(runtime)
          )
        )
      );
    }

    if (request.method === "PUT" && pathname.startsWith(uploadPrefix)) {
      if (!acceptsBearer(operatorToken, request.headers.authorization)) {
        return HttpServerResponse.text("Operator token required.", {
          status: 401,
        });
      }

      return yield* putImage(
        images,
        request,
        pathname.slice(uploadPrefix.length)
      ).pipe(Effect.provideService(Digest.Digest, digest));
    }

    if (request.method !== "GET") {
      return notFound;
    }

    if (pathname === "/" || pathname === "/llms.txt") {
      const after = url.searchParams.get("after");

      if (after !== null && !isTemplateId(after)) {
        return HttpServerResponse.text("Invalid page cursor.", { status: 400 });
      }

      const api = yield* readClient;
      const page = yield* api.ListTemplates(after === null ? {} : { after });

      return pathname === "/llms.txt"
        ? HttpServerResponse.text(agentGuide(page, toolNames))
        : HttpServerResponse.html(indexHtml(page));
    }

    if (pathname === "/robots.txt") {
      return HttpServerResponse.text("User-agent: *\nDisallow: /\n");
    }

    if (pathname === "/takedown") {
      return HttpServerResponse.html(takedownHtml);
    }

    return yield* detailPage(pathname, request.headers.authorization);
  });

  return {
    fetch: route.pipe(
      Effect.catchCause((cause) =>
        Cause.hasInterruptsOnly(cause)
          ? Effect.interrupt
          : Effect.succeed(
              HttpServerResponse.text("Meme catalog unavailable.", {
                status: 500,
              })
            )
      ),
      Effect.map(
        HttpServerResponse.setHeaders({
          "cache-control": "no-store",
          "x-content-type-options": "nosniff",
          "x-robots-tag": "noindex",
        })
      )
    ),
  };
});

export default class MemesWorker extends Cloudflare.Worker<MemesWorker>()(
  "MemesWorker",
  Effect.gen(function* memesWorkerProps() {
    const operator = Option.getOrUndefined(yield* memeOperatorToken);
    const reader = Option.getOrUndefined(yield* memeReadToken);
    const stage = yield* Stage;

    const writeEnv =
      operator === undefined ? {} : { MEMES_OPERATOR_TOKEN: operator };

    const props = {
      env:
        reader === undefined
          ? writeEnv
          : { ...writeEnv, MEMES_READ_TOKEN: reader },
      main: import.meta.url,
      dev: { port: 0 },
      observability: privateObservability,
      workersDev: { enabled: false, previewsEnabled: false },
    };

    return stage === "prod"
      ? {
          ...props,
          domain: { name: "memes.ratstack.sh", zoneName: "ratstack.sh" },
        }
      : props;
  }),
  serveMemes.pipe(
    Effect.provide(
      Layer.mergeAll(
        MemesLive,
        Cloudflare.R2.ReadWriteBucketBinding,
        Digest.layerWebCrypto
      )
    )
  )
) {}
