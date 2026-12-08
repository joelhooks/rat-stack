import { toGuide } from "@rat-stack/capability/guide";
import { Schema } from "effect";

import * as router from "../src/agent-router.js";
import {
  capabilities,
  contentCapabilities,
} from "../src/capabilities/index.js";
import { contentWithOrigin } from "../src/content-origin.js";
import * as content from "../src/content.js";
import { searchContent as searchResources } from "../src/search-content.js";
import { catalog, contentResources, dataFor } from "./generated-content.js";

export {
  a2aAgentCard,
  agentSkillPath,
  apiCatalog,
  ardManifest,
  authMarkdown,
  linkHeader,
  linkHeaderForPage,
  mcpServerCard,
  mcpToolsListExample,
  mcpVersionText,
  robotsText,
  staticAssetGeneration,
  staticContentVersion,
  tokenmaxxMarkdown,
} from "../src/content.js";

export { ogImagePath } from "@rat-stack/og/coverage";

export { contentResources } from "./generated-content.js";

export const lawResources = contentResources.filter(
  (resource) => resource.kind === "law"
);

export const loreResources = contentResources.filter(
  (resource) => resource.kind === "lore"
);

export const skills = contentResources.filter(
  (resource) => resource.kind === "skill"
);

export const publicPaths = content.publicPaths(catalog);

export const markdownDocument = (origin: string) =>
  content.markdownDocument(origin, catalog);

const llmsFullTemplate = dataFor("/_content/llms-full.json", Schema.String);

export const llmsFullText = (origin: string) =>
  contentWithOrigin(llmsFullTemplate, origin);

export const guideTools = toGuide(capabilities, { prefix: "/api" });

export const llmsText = (
  origin: string,
  toolBytes: ReadonlyMap<string, number> = new Map()
) =>
  router.llmsText(origin, catalog, {
    codeModeTools: new Set(
      contentCapabilities.map((capability) => capability.contract.name)
    ),
    toolBytes,
    tools: guideTools,
  });

export const sitemapMarkdown = () => router.sitemapMarkdown(catalog);

export const resourcesIndexMarkdown = () =>
  router.resourcesIndexMarkdown(catalog);

export const agentSkillsIndex = () => content.agentSkillsIndex(catalog);

export const sitemapXml = (origin: string) =>
  content.sitemapXml(origin, catalog);

export const glossaryIndex = () => content.glossaryIndex(catalog);

export const skillIndex = () => content.skillIndex(catalog);

export const loreIndex = () => content.loreIndex(catalog);

export const systemsIndex = () => content.systemsIndex(catalog);

export const searchContent = (query: string, limit?: number) =>
  searchResources(contentResources, query, limit);

export const readContent = (id: string) =>
  contentResources.find(
    (resource) => resource.id === id || resource.routePath === id
  );
