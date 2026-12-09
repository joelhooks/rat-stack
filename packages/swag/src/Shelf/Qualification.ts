import * as Schema from "effect/Schema";

export const SWAG_PER_PERSON_PER_DROP = { hat: 1, shirt: 1 } as const;

export const ProofKind = Schema.Literals(["sin", "mutant"]);

export const SinCategory = Schema.Literals([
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
]);

export const SinLanguage = Schema.Literals([
  "ts",
  "tsx",
  "js",
  "jsx",
  "json",
  "yaml",
  "sh",
  "other",
]);

export const MutantGenre = Schema.Literals([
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
]);

export const AdoptionKind = Schema.Literals([
  "fence",
  "rat-stack-rule",
  "mutant-cafe-ci",
  "effect-service",
  "xstate-effect",
  "alchemy",
  "template",
]);

export const SwagAgent = Schema.Literals([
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
]);

export const StackTag = Schema.Literals([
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
]);

export const SizeBand = Schema.Literals([
  "under-1k",
  "1k-10k",
  "10k-100k",
  "100k-1m",
  "over-1m",
]);

export const WallChoice = Schema.Literals(["show", "hide"]);

export const Severity = Schema.Literals([
  "parking-ticket",
  "misdemeanor",
  "felony",
]);

export const CitedRoute = Schema.String.check(
  Schema.isPattern(/^\/[A-Za-z0-9][A-Za-z0-9/._-]{0,199}$/u)
).annotate({ description: "A ratstack.sh route the agent quoted." });

export const ModelSlug = Schema.String.check(
  Schema.isPattern(/^[a-z0-9.-]{1,40}$/u)
).annotate({ description: "A lowercased model slug. Joel-only." });

const hex64 = Schema.String.check(Schema.isPattern(/^[0-9a-f]{64}$/u));

export const EvidenceDigest = hex64.pipe(Schema.brand("Swag/EvidenceDigest"));

export const EntryDigest = hex64.pipe(Schema.brand("Swag/EntryDigest"));

export const Month = Schema.String.check(Schema.isPattern(/^\d{4}-\d{2}$/u));

const lineCount = (maxLines: number) =>
  Schema.makeFilter((value: string) =>
    value.split("\n").length <= maxLines
      ? undefined
      : `Keep it to ${maxLines} lines.`
  );

export const WallEntry = Schema.Struct({
  excerpt: Schema.String.check(
    Schema.isMinLength(1),
    Schema.isMaxLength(1200),
    lineCount(20)
  ),
  roast: Schema.String.check(Schema.isMaxLength(280), lineCount(1)),
  category: SinCategory,
  severity: Severity,
  language: SinLanguage,
  month: Month,
  agent: Schema.optionalKey(SwagAgent),
  badge: Schema.Boolean,
  caughtBy: CitedRoute,
}).annotate({
  description:
    "One wall entry, written by a person: an anonymized excerpt and a roast. Never the submitted snippet as sent.",
});

const WALL_ENTRY_ORDER = [
  "excerpt",
  "roast",
  "category",
  "severity",
  "language",
  "month",
  "agent",
  "badge",
  "caughtBy",
] as const satisfies readonly (keyof typeof WallEntry.Type)[];

export const canonicalWallEntry = (entry: typeof WallEntry.Type) =>
  JSON.stringify(entry, [...WALL_ENTRY_ORDER]);

export const itemOf = (sku: string) =>
  sku.startsWith("hat") ? "hat" : "shirt";
