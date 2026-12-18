import type { ContentCatalogData } from "./content-data.js";

export const isAgentPath = (pathname: string) =>
  pathname === "/llms.txt" ||
  pathname === "/llms-full.txt" ||
  pathname === "/auth.md" ||
  pathname === "/api" ||
  pathname.startsWith("/api/") ||
  pathname === "/mcp" ||
  pathname.startsWith("/mcp/") ||
  pathname === "/openapi.json" ||
  pathname.startsWith("/openapi.json/") ||
  pathname === "/a2a" ||
  pathname.startsWith("/a2a/") ||
  pathname.startsWith("/.well-known/");

export const agentSkillPath = (name: string) =>
  `/.well-known/agent-skills/${name}/SKILL.md` as const;

export const publicPaths = (catalog: Pick<ContentCatalogData, "resources">) =>
  [
    "/",
    "/auth.md",
    "/llms.txt",
    "/llms-full.txt",
    "/openapi.json",
    "/robots.txt",
    "/sitemap.xml",
    "/sitemap.md",
    "/resources",
    "/resources.md",
    "/tokenmaxx",
    "/tokenmaxx.md",
    "/skills",
    "/lore",
    "/cartridges",
    "/systems",
    "/glossary",
    "/.well-known/agent-card.json",
    "/.well-known/agent.json",
    "/.well-known/agent-skills/index.json",
    "/.well-known/ai-catalog.json",
    "/.well-known/api-catalog",
    "/.well-known/mcp.json",
    ...catalog.resources.flatMap((resource) =>
      resource.kind === "skill"
        ? [resource.routePath, agentSkillPath(resource.name)]
        : [resource.routePath]
    ),
  ] as const;

export const sitemapPaths = (pageRoutes: readonly string[]) =>
  [...new Set([...pageRoutes, "/tokenmaxx"])].filter(
    (path) => path !== "/log.md" && !path.startsWith("/tokenmaxx/")
  );
