import { scrubSecrets } from "./secret-scrub.js";

export const EVIDENCE_MAX_LINES = 40;

export const EVIDENCE_MAX_BYTES = 2048;

export const EVIDENCE_OUTER_MAX = 8192;

export const CITATIONS_MIN = 2;

export const CITATIONS_MAX = 5;

export const QUOTE_MIN = 20;

export const QUOTE_MAX = 240;

export const FIT_MIN = 40;

export const FIT_MAX = 400;

export const NOTE_MAX = 400;

export const ADOPTION_KINDS_MAX = 7;

export const WALL_MAX_ENTRIES = 200;

export const SIN_CATEGORIES = [
  "floating-effect",
  "swallowed-error",
  "module-mutable-state",
  "hook-bypass",
  "unsafe-cast",
  "run-in-library",
  "boolean-soup",
  "hand-rolled-surface",
  "ts-ignore",
  "sleep-in-test",
  "explanatory-comment",
  "other",
] as const;

export type SinCategoryValue = (typeof SIN_CATEGORIES)[number];

export const SIN_CAUGHT_BY = {
  "floating-effect": "/systems/fence",
  "swallowed-error": "/lore/errors-are-part-of-the-interface",
  "module-mutable-state": "/lore/scopes-own-resources",
  "hook-bypass": "/lore/the-fence",
  "unsafe-cast": "/lore/schemas-define-the-boundary",
  "run-in-library": "/lore/run-effect-at-the-boundary",
  "boolean-soup": "/lore/lifecycles-are-machines",
  "hand-rolled-surface": "/lore/one-capability-every-surface",
  "ts-ignore": "/systems/fence",
  "sleep-in-test": "/lore/tests-that-earn-their-place",
  "explanatory-comment": "/lore/no-comments",
  other: "/lore/the-fence",
} as const satisfies Record<SinCategoryValue, string>;

export const SIN_LANGUAGES = [
  "ts",
  "tsx",
  "js",
  "jsx",
  "json",
  "yaml",
  "sh",
  "other",
] as const;

export const MUTANT_GENRES = [
  "EffectSucceed",
  "EffectFail",
  "SwallowTag",
  "TagToDefect",
  "EffectDie",
  "EffectNever",
  "OptionNone",
  "OptionSome",
  "StreamEmpty",
  "StreamOne",
  "StreamFail",
  "LayerFail",
  "LayerDie",
  "SchemaAcceptAnything",
  "BooleanFlip",
  "LiteralCycle",
  "FnValue",
] as const;

export const ADOPTION_KINDS = [
  "fence",
  "rat-stack-rule",
  "mutant-cafe-ci",
  "effect-service",
  "xstate-effect",
  "alchemy",
  "template",
] as const;

export const SWAG_AGENTS = [
  "claude-code",
  "codex",
  "cursor",
  "pi",
  "opencode",
  "gemini-cli",
  "copilot",
  "windsurf",
  "cline",
  "aider",
  "amp",
  "other",
] as const;

export const SWAG_AGENT_NAMES = {
  "claude-code": "Claude Code",
  codex: "Codex",
  cursor: "Cursor",
  pi: "Pi",
  opencode: "OpenCode",
  "gemini-cli": "Gemini CLI",
  copilot: "Copilot",
  windsurf: "Windsurf",
  cline: "Cline",
  aider: "Aider",
  amp: "Amp",
  other: "An agent",
} as const satisfies Record<(typeof SWAG_AGENTS)[number], string>;

export const STACK_TAGS = [
  "node",
  "bun",
  "deno",
  "react",
  "vue",
  "svelte",
  "solid",
  "next",
  "remix",
  "astro",
  "effect",
  "xstate",
  "alchemy",
  "cloudflare",
  "vercel",
  "aws",
  "postgres",
  "sqlite",
  "python",
  "go",
  "rust",
  "other",
] as const;

export const SIZE_BANDS = [
  "under-1k",
  "1k-10k",
  "10k-100k",
  "100k-1m",
  "over-1m",
] as const;

export const WALL_CHOICES = ["show", "hide"] as const;

export const SEVERITIES = ["parking-ticket", "misdemeanor", "felony"] as const;

export const SPOT_CHECK_POOL = [
  "/lore/the-fence",
  "/lore/cartridges",
  "/lore/one-capability-every-surface",
  "/lore/schemas-define-the-boundary",
  "/lore/errors-are-part-of-the-interface",
  "/lore/lifecycles-are-machines",
  "/lore/property-based-testing",
  "/lore/model-based-testing",
  "/lore/no-comments",
  "/lore/services-capture-dependencies",
  "/lore/layers-make-dependencies-explicit",
  "/lore/run-effect-at-the-boundary",
  "/lore/scopes-own-resources",
  "/lore/retry-needs-idempotency",
  "/lore/timeouts-bound-waiting",
  "/lore/alchemy-domain",
  "/lore/infrastructure-as-effects",
  "/lore/tests-that-earn-their-place",
  "/lore/accumulate-independent-errors",
  "/lore/failures-keep-their-meaning",
  "/lore/implicit-state-machines",
  "/lore/dependency-injection-is-the-reason-to-choose-effect",
  "/lore/effect-basics",
  "/lore/error-model",
  "/lore/context-and-requirements",
  "/lore/structure-effect-by-domain",
  "/lore/testing-ladder",
  "/lore/configuration-is-a-dependency",
  "/lore/queries-need-result-bounds",
  "/lore/old-events-must-still-decode",
  "/lore/schema-changes-need-a-transition",
  "/lore/pure-cores-reduce-timelines",
  "/lore/trace-meaningful-operations",
  "/lore/mcp-is-another-surface",
  "/lore/one-schema-three-surfaces",
  "/lore/layer-constructor-pattern",
  "/lore/request-lifetime-is-not-durability",
  "/lore/durable-work-needs-storage",
  "/systems/fence",
  "/systems/capabilities",
] as const;

export const spotCheckOf = (ticketDigestHex: string) =>
  SPOT_CHECK_POOL[
    Number.parseInt(ticketDigestHex.slice(0, 8), 16) % SPOT_CHECK_POOL.length
  ] ?? SPOT_CHECK_POOL[0];

const siteOrigin = /^https?:\/\/(?:www\.)?ratstack\.sh(?=\/|$)/iu;

export const citedRouteOf = (route: string) => {
  const path = route.trim().replace(siteOrigin, "");

  const withoutSlash = path.length > 1 ? path.replace(/\/+$/u, "") : path;

  return withoutSlash.length === 0 ? "/" : withoutSlash;
};

export const markdownTwinOf = (route: string) =>
  route.endsWith(".md") && route.length > 4 ? route.slice(0, -3) : undefined;

const plainPunctuation = new Map([
  ["\u2018", "'"],
  ["\u2019", "'"],
  ["\u201A", "'"],
  ["\u201B", "'"],
  ["\u2032", "'"],
  ["\u201C", '"'],
  ["\u201D", '"'],
  ["\u201E", '"'],
  ["\u201F", '"'],
  ["\u2033", '"'],
  ["\u2010", "-"],
  ["\u2011", "-"],
  ["\u2012", "-"],
  ["\u2013", "-"],
  ["\u2014", "-"],
  ["\u2015", "-"],
  ["\u2212", "-"],
  ["\u2026", "..."],
  ["\u00A0", " "],
  ["\u202F", " "],
]);

const fancyPunctuation =
  /[\u2018\u2019\u201A\u201B\u2032\u201C\u201D\u201E\u201F\u2033\u2010-\u2015\u2212\u2026\u00A0\u202F]/gu;

const markdownLink = /!?\[(?<label>[^\][]*)\]\([^)\n]*\)/gu;

export const normalizeQuoteText = (text: string) =>
  text
    .replaceAll(markdownLink, "$<label>")
    .replaceAll(markdownLink, "$<label>")
    .replaceAll(/^[ \t]*(?:>[ \t]*)+/gmu, "")
    .replaceAll(/^[ \t]*#{1,6}[ \t]+/gmu, "")
    .replaceAll(/^[ \t]*(?:[-+]|\d{1,9}[.)])[ \t]+/gmu, "")
    .replaceAll(/[`*_~]/gu, "")
    .replaceAll(
      fancyPunctuation,
      (character) => plainPunctuation.get(character) ?? character
    )
    .replaceAll(/\s+/gu, " ")
    .trim()
    .toLowerCase();

export const quoteIsOnPage = (quote: string, pageText: string) => {
  const needle = normalizeQuoteText(quote);

  return (
    needle.length >= QUOTE_MIN && normalizeQuoteText(pageText).includes(needle)
  );
};

const encoder = new TextEncoder();

export const evidenceFits = (text: string) =>
  encoder.encode(text).length <= EVIDENCE_MAX_BYTES &&
  text.split(/\r\n|\r|\n/u).length <= EVIDENCE_MAX_LINES;

const keepEmails = { emails: "keep" } as const;

export const looksLikeSecret = (text: string) =>
  scrubSecrets(text, keepEmails).redacted;
