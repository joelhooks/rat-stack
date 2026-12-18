import { isTubeVideoPath } from "../../site/src/tube-routes.js";

export const readerRoutePaths: readonly string[] = [
  "/",
  "/lore/services-capture-dependencies",
  "/learn",
  "/news",
  "/news/latest",
  "/directory",
  "/community",
  "/search",
  "/tube",
];

export const readerBodyRoutePaths: readonly string[] = [
  "/AGENTS.md",
  "/cartridges",
  "/README.md",
  "/VISION.md",
  "/debt.md",
  "/glossary",
  "/log",
  "/log.md",
  "/pins.md",
  "/resources/bombadil-ui-property-tests",
  "/resources/effect-4-reference-projects",
  "/resources/lint-rule-limits",
  "/resources/peers",
  "/resources/same-version-repos",
  "/resources/schema-projections-and-code-mode",
  "/tokenmaxx",
  "/vendor/README.md",
];

export const isAllStarsProfilePath = (path: string) =>
  /^\/community\/[a-z0-9](?:[a-z0-9-]{0,38})$/u.test(path);

export const isReaderBodyRoutePath = (path: string) =>
  readerBodyRoutePaths.includes(path) || isAllStarsProfilePath(path);

export const isWorkerFirstReaderRoute = (path: string) =>
  path === "/prompts" || path.startsWith("/prompts/");

export const readerNoStoreRoutePaths: readonly string[] = ["/tokenmaxx"];

export const isReaderRoutePath = (path: string) =>
  readerRoutePaths.includes(path) ||
  isTubeVideoPath(path) ||
  isReaderBodyRoutePath(path) ||
  path === "/lore" ||
  path.startsWith("/lore/") ||
  path === "/systems" ||
  path.startsWith("/systems/") ||
  path === "/skills" ||
  path.startsWith("/skills/") ||
  path === "/prompts" ||
  /^\/prompts\/[a-z0-9]+(?:-[a-z0-9]+)*$/u.test(path);
