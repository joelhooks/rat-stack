import { tarpit } from "@rat-stack/tarpit/cloudflare";
import { Effect } from "effect";

import { readerWebsiteRoutes } from "./reader-website.js";

const isPrefix = (route: string) => route.endsWith("/*");

const readerPages = readerWebsiteRoutes.filter((route) => !isPrefix(route));

export const tarpitRoutes = {
  exact: [
    ...readerPages.flatMap((page) => [page, `${page}.md`, `${page}.svx`]),
    "/--no-verify",
    "/AGENTS.md",
    "/README.md",
    "/VISION.md",
    "/a2a",
    "/all-stars",
    "/all-stars.md",
    "/all-stars.svx",
    "/all-stars.xml",
    "/allstars",
    "/api",
    "/apple-touch-icon.png",
    "/auth.md",
    "/community.xml",
    "/confirm",
    "/debt.md",
    "/favicon.ico",
    "/favicon.svg",
    "/graph.md",
    "/humans",
    "/index.md",
    "/llms-full.txt",
    "/llms.txt",
    "/mcp",
    "/news.xml",
    "/no-verify",
    "/openapi.json",
    "/operator/interest",
    "/pins.md",
    "/rat-tube",
    "/rattube",
    "/resources",
    "/resources.md",
    "/robots.txt",
    "/sitemap.md",
    "/sitemap.xml",
    "/suggest",
    "/swag",
  ],
  prefixes: [
    ...readerWebsiteRoutes.filter(isPrefix),
    "/.well-known/",
    "/a2a/",
    "/all-stars/",
    "/api/",
    "/auth/",
    "/diagrams/",
    "/home/",
    "/learn/",
    "/mcp/",
    "/news/",
    "/og/",
    "/openapi.json/",
    "/operator/interest/",
    "/resources/",
    "/spec/",
    "/swag/",
    "/tokenmaxx/",
    "/tube/",
    "/vectors/",
    "/vendor/",
  ],
};

export const siteTarpit = tarpit({
  routes: tarpitRoutes,
  stage: "observe",
}).pipe(Effect.orDie);
