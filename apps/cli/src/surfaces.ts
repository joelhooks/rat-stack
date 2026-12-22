// @effect-diagnostics-next-line nodeBuiltinImport:off -- The Node HTTP server is the one place where nothing in Effect wraps the built-in: `NodeHttpServer.layer` takes a `node:http` server factory.
import { createServer } from "node:http";

import { NodeHttpServer } from "@effect/platform-node";
import type { AnyCapability, SandboxLimits } from "@rat-stack/capability";
import {
  layerSubprocess,
  toCodeMode,
  toHttpApi,
  toToolkit,
} from "@rat-stack/capability";
import { capabilities as coreCapabilities } from "@rat-stack/core";
import { flagWriteCapabilities } from "@rat-stack/core/flag-write-capabilities";
import { devtools, devtoolsLayer } from "@rat-stack/devtools";
import { learnCapabilities } from "@rat-stack/learn";
import { localLearnCapabilities } from "@rat-stack/learn/local";
import { Effect, Layer, Logger } from "effect";
import { McpServer } from "effect/ai";
import { HttpRouter } from "effect/http";
import { HttpApiBuilder, HttpApiScalar } from "effect/http-api";

import { mcpProtocols } from "./mcp-protocols.js";
import { mcpSkills } from "./mcp-skills.js";
import { VERSION } from "./version.js";
import { warmCheckCapabilities, warmCheckLayer } from "./warm-check.js";

export const capabilities = [
  ...coreCapabilities,
  ...learnCapabilities,
] as const;

export const cliCapabilities = [
  ...coreCapabilities,
  ...localLearnCapabilities,
] as const;

const devtoolsHttpCapabilities = [
  ...capabilities,
  ...warmCheckCapabilities,
] as const;

const devtoolsCliCapabilities = [
  ...cliCapabilities,
  ...warmCheckCapabilities,
] as const;

export const commandCapabilities = [
  ...cliCapabilities,
  ...flagWriteCapabilities,
] as const;

export const http = toHttpApi("RatStack", capabilities);

export const tools = toToolkit(cliCapabilities);

export const codeMode = toCodeMode(cliCapabilities);

export const codeModeLimits = {
  maxOutputBytes: 1_048_576,
  maxToolCalls: 64,
} as const satisfies SandboxLimits;

export const routes = Layer.merge(
  HttpApiBuilder.layer(http.api, { openapiPath: "/openapi.json" }).pipe(
    Layer.provide(http.layer)
  ),
  HttpApiScalar.layer(http.api, { path: "/docs" })
);

export const SERVE_HOST = "127.0.0.1";

export const serverLayer = (port: number) =>
  NodeHttpServer.layer(() => createServer(), { host: SERVE_HOST, port });

export const webServer = (port: number) =>
  HttpRouter.serve(routes).pipe(Layer.provide(serverLayer(port)));

const stdio = McpServer.layerStdio({
  name: "rat-stack",
  protocols: mcpProtocols,
  registrations: mcpSkills,
  version: VERSION,
});

const withStdio = <A, E, R>(server: Layer.Layer<A, E, R>) =>
  server.pipe(
    Layer.provide(stdio),
    Layer.provide(Layer.succeed(Logger.LogToStderr, true))
  );

export const DEVTOOLS_MCP_PATH = "/__rat/mcp";

const withDevtools = <const Caps extends readonly AnyCapability[], A, E, R>(
  caps: Caps,
  build: (
    projected: Effect.Success<ReturnType<typeof devtools<Caps>>>
  ) => Layer.Layer<A, E, R>
) =>
  Layer.unwrap(Effect.map(devtools(caps), build)).pipe(
    Layer.provide(warmCheckLayer)
  );

const toolkitServer = <const Caps extends readonly AnyCapability[]>(
  all: Caps
) => {
  const projected = toToolkit(all);

  return McpServer.toolkit(projected.toolkit).pipe(
    Layer.provideMerge(projected.layer)
  );
};

export const devtoolsRoutes = withDevtools(
  devtoolsHttpCapabilities,
  ({ capabilities: all, recorded }) => {
    const api = toHttpApi("RatStack", recorded);

    return Layer.mergeAll(
      HttpApiBuilder.layer(api.api, { openapiPath: "/openapi.json" }).pipe(
        Layer.provide(api.layer)
      ),
      HttpApiScalar.layer(api.api, { path: "/docs" }),
      toolkitServer(all).pipe(
        Layer.provide(
          McpServer.layerHttp({
            name: "rat-stack-devtools",
            path: DEVTOOLS_MCP_PATH,
            protocols: mcpProtocols,
            version: VERSION,
          })
        )
      )
    );
  }
);

export const devtoolsWebServer = (port: number) =>
  HttpRouter.serve(devtoolsRoutes).pipe(
    Layer.provide(devtoolsLayer()),
    Layer.provide(serverLayer(port))
  );

export const mcpServer = {
  codeMode: withStdio(
    McpServer.toolkit(codeMode.toolkit).pipe(
      Layer.provideMerge(codeMode.layer),
      Layer.provide(layerSubprocess(codeModeLimits))
    )
  ),
  devtools: withStdio(
    withDevtools(devtoolsCliCapabilities, ({ capabilities: all }) =>
      toolkitServer(all)
    )
  ).pipe(Layer.provide(devtoolsLayer())),
  devtoolsCodeMode: withStdio(
    withDevtools(devtoolsCliCapabilities, ({ capabilities: all }) => {
      const projected = toCodeMode(all);

      return McpServer.toolkit(projected.toolkit).pipe(
        Layer.provideMerge(projected.layer),
        Layer.provide(layerSubprocess(codeModeLimits))
      );
    })
  ).pipe(Layer.provide(devtoolsLayer())),
  tools: withStdio(
    McpServer.toolkit(tools.toolkit).pipe(Layer.provideMerge(tools.layer))
  ),
} as const;
