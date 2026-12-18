import site from "../package.json" with { type: "json" };
import { markdownDiscoveryLinks as links } from "../src/content-links.ts";
import { isAgentPath } from "../src/content-routes.ts";

export const publishAgentGuide =
  "@rat-stack/agent-front-door" in site.dependencies;

export const publishedRoute = (path: string) =>
  publishAgentGuide || !isAgentPath(path);

export const markdownDiscoveryLinks = (path: string) =>
  links(path).filter((link) => publishAgentGuide || link.rel === "alternate");
