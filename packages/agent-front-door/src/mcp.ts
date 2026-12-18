import { Context, Effect, Layer } from "effect";
import * as McpProtocol from "effect/ai/McpProtocol";
import * as McpServer from "effect/ai/McpServer";
import * as HttpEffect from "effect/http/HttpEffect";
import * as HttpRouter from "effect/http/HttpRouter";

export const modernMcpProtocols = [McpProtocol.v2026_07_28] as const;

export const legacyMcpProtocols = [
  McpProtocol.v2025_11_25,
  McpProtocol.v2025_06_18,
  McpProtocol.v2025_03_26,
  McpProtocol.v2024_11_05,
] as const;

export const mcpTransport = (
  mode: "modern" | "legacy",
  info: {
    readonly allowedOrigins: readonly string[];
    readonly name: string;
    readonly version: string;
    readonly websiteUrl: string;
    readonly description: string;
    readonly instructions: string;
  }
) =>
  McpServer.layerHttp({
    ...info,
    path: "/mcp",
    protocols: mode === "modern" ? modernMcpProtocols : legacyMcpProtocols,
  });

type WebHandler = (request: Request) => Promise<Response>;

export const sessionRuntime = Effect.fn("sessionRuntime")(
  function* sessionRuntime<E, R>(routes: Layer.Layer<never, E, R>) {
    const scope = yield* Effect.scope;
    const memoMap = yield* Layer.makeMemoMap;

    const context = yield* Layer.buildWithMemoMap(
      Layer.provideMerge(routes, HttpRouter.layer),
      memoMap,
      scope
    ).pipe(Effect.orDie);

    const router = Context.get(context, HttpRouter.HttpRouter);

    const handler: WebHandler = HttpEffect.toWebHandler(
      // @effect-diagnostics-next-line anyUnknownInErrorContext:off -- HttpRouter declares asHttpEffect's error as unknown upstream; toWebHandler renders every failure as an HTTP response.
      router.asHttpEffect()
    );

    return (request: Request) =>
      Effect.promise(handler.bind(undefined, request));
  }
);
