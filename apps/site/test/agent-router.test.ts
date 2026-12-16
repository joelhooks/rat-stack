import { expect, it } from "@effect/vitest";

import { agentPointerMarkdown } from "../src/bundled-content.generated.js";
import { capabilities } from "../src/capabilities/index.js";
import { sitemapPaths } from "../src/content-routes.js";
import {
  guideTools,
  llmsFullText,
  llmsText,
  publicPaths,
  sitemapMarkdown,
} from "./content-fixture.js";
import { catalog } from "./generated-content.js";

const origin = "https://ratstack.sh";

const guide = llmsText(origin);

const full = llmsFullText(origin);

const utf8Bytes = (text: string) => new TextEncoder().encode(text).byteLength;

const protocolEndpoints = new Set(["/mcp", "/tokenmaxx/mcp", "/a2a"]);

const servedRoute = (route: string) => {
  const canonical = route.endsWith(".md") ? route.slice(0, -3) : route;

  return (
    protocolEndpoints.has(route) ||
    catalog.imagePaths.includes(route) ||
    catalog.pageRoutes.includes(route) ||
    catalog.pageRoutes.includes(canonical) ||
    publicPaths.some((path) => path === route || path === canonical)
  );
};

it("lists every registered capability in the tool table", () => {
  for (const capability of capabilities) {
    expect(guide, capability.contract.name).toContain(
      `| \`POST /api/${capability.contract.name}\` |`
    );
  }

  expect(guideTools).toHaveLength(capabilities.length);
});

it("puts every contract with a job phrase in the jobs table, and its example decodes", () => {
  const withJob = capabilities.filter(
    (capability) => capability.contract.guide.job !== undefined
  );

  expect(withJob.length).toBeGreaterThan(0);

  for (const capability of withJob) {
    expect(guide).toContain(`| ${capability.contract.guide.job} |`);
  }

  for (const capability of withJob) {
    const entry = guideTools.find(
      (tool) => tool.name === capability.contract.name
    );

    expect(entry?.example, capability.contract.name).toBeDefined();
  }
});

it("keeps the router small and the cheap path first", () => {
  const head = guide.slice(0, guide.indexOf("## Connect"));

  expect(utf8Bytes(guide)).toBeLessThan(16_500);
  expect(utf8Bytes(head)).toBeLessThan(7000);
  expect(guide.indexOf("## How to read this site")).toBeLessThan(
    guide.indexOf("## Choose the next action")
  );
  expect(guide.indexOf("## Tools")).toBeLessThan(guide.indexOf("## Connect"));
  expect(guide.indexOf("## Indexes")).toBeLessThan(
    guide.indexOf("## Smallest useful floor")
  );
});

it("links only routes the site serves, always as absolute URLs", () => {
  const hrefs = [...guide.matchAll(/\]\((?<href>[^)\s]+)\)/gu)].map(
    (match) => match.groups?.href ?? ""
  );

  expect(hrefs.filter((href) => href.startsWith("/"))).toEqual([]);

  const links = hrefs.flatMap((href) =>
    href.startsWith(`${origin}/`)
      ? [href.slice(origin.length).split("#")[0] ?? ""]
      : []
  );

  expect(links.length).toBeGreaterThan(10);

  for (const link of links) {
    expect(servedRoute(link), link).toBe(true);
  }
});

it("leaves the people, video and lore inventories on their own indexes", () => {
  const children = catalog.pageRoutes.filter((route) =>
    /^\/(?:community|tube|lore)\/[^/]+$/u.test(route)
  );

  const linked = children.filter(
    (route) =>
      guide.includes(`(${route})`) || guide.includes(`(${origin}${route})`)
  );

  expect(linked.length).toBeLessThanOrEqual(3);
});

it("sends llms-full each page once, without page chrome, and states its size", () => {
  const sections = [...full.matchAll(/^# (?<route>\/\S*)$/gmu)].map(
    (match) => match.groups?.route ?? ""
  );

  expect(new Set(sections).size).toBe(sections.length);
  expect(sections).toContain("/glossary");
  expect(sections).toContain("/prompts/hill-climb");
  expect(sections.filter((route) => route.startsWith("/log"))).toHaveLength(1);

  for (const chrome of [
    "\nNew on /news:",
    "\n## Linked from",
    "\n## Unlinked mentions",
    "\n## Lore on this page",
  ]) {
    expect(full).not.toContain(chrome);
  }

  expect(full.split(agentPointerMarkdown.trim())).toHaveLength(2);

  const stated = /in one response: (?<size>[\d.]+) MB/u.exec(full)?.groups
    ?.size;

  expect(Number(stated)).toBeCloseTo(utf8Bytes(full) / 1_000_000, 1);
});

it("lists every sitemap page exactly once in sitemap.md", () => {
  const markdown = sitemapMarkdown();

  for (const route of sitemapPaths(catalog.pageRoutes)) {
    expect(markdown.split(`](${route})`), route).toHaveLength(2);
  }
});
