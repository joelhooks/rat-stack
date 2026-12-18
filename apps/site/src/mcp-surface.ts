import { toToolkit } from "@rat-stack/capability/toolkit";
import { Layer } from "effect";
import * as McpServer from "effect/ai/McpServer";

import {
  authenticatedCapabilities,
  capabilities,
} from "./capabilities/index.js";
import { mcpContent } from "./mcp-content.js";

export const toolkitProjection = toToolkit(capabilities);

const authenticatedToolkitProjection = toToolkit(authenticatedCapabilities);

export const serverInfo = {
  allowedOrigins: ["https://ratstack.sh", "http://localhost:1337"],
  description:
    "Search and read rat-stack's law, skills, lore, prompts, videos, glossary and All Stars; traverse the lore graph; learn one concept at a time",
  instructions:
    "Use search (filter with kind) and read for source text. Use backlinks, neighbors, mentions, and path to traverse lore relationships. Start learning with learnNext({}). MCP prompts/list serves skills; listPrompts and getPrompt serve copyable prompts. Use execute when one short program can replace several tool calls.",
  name: "sh.ratstack/rat-stack",
  version: "0.2.0",
  websiteUrl: "https://ratstack.sh/",
};

export const mcpServices = (feedback: boolean) =>
  Layer.mergeAll(
    feedback
      ? McpServer.toolkit(authenticatedToolkitProjection.toolkit).pipe(
          Layer.provide(authenticatedToolkitProjection.layer)
        )
      : McpServer.toolkit(toolkitProjection.toolkit).pipe(
          Layer.provide(toolkitProjection.layer)
        ),
    mcpContent
  );
