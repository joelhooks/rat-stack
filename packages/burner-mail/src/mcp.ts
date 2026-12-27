import { toToolkit } from "@rat-stack/capability/toolkit";
import { Layer, Logger, References } from "effect";
import { McpProtocol, McpServer } from "effect/ai";

import { capabilities } from "./contracts.js";
import { configuredClient } from "./http.js";

const tools = toToolkit(capabilities);

const registration = McpServer.toolkit(tools.toolkit).pipe(
  Layer.provide(tools.layer)
);

const server = { name: "burner-mail", version: "0.1.0" };

const privateTransport = Layer.merge(
  Logger.layer([]),
  Layer.succeed(References.TracerEnabled, false)
);

export const fleetMcpRoutes = registration.pipe(
  Layer.provide(
    McpServer.layerHttpRequestScoped({
      ...server,
      path: "/mcp",
      protocols: [McpProtocol.v2026_07_28],
    })
  ),
  Layer.provide(privateTransport)
);

export const fleetMcpStdio = registration.pipe(
  Layer.provide(
    McpServer.layerStdio({
      ...server,
      protocols: [
        McpProtocol.v2025_11_25,
        McpProtocol.v2025_06_18,
        McpProtocol.v2025_03_26,
      ],
    })
  ),
  Layer.provide(configuredClient),
  Layer.provide(privateTransport)
);
