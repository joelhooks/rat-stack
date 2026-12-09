import { SIN_CAUGHT_BY, SWAG_AGENT_NAMES } from "@rat-stack/core/swag";
import type { WallEntry } from "@rat-stack/swag/Shelf/Qualification";
import type { AdoptionReport } from "@rat-stack/swag/Shelf/SwagAdoption.query";
import type { QueueEntry } from "@rat-stack/swag/Shelf/SwagQueue.query";
import { Schema, Struct } from "effect";

const Citation = Schema.Struct({
  route: Schema.String,
  quote: Schema.String,
  fit: Schema.String,
});

export const OpenedEvidence = Schema.fromJsonString(
  Schema.Struct({
    proof: Schema.Union([
      Schema.Struct({
        kind: Schema.Literal("sin"),
        category: Schema.String,
        language: Schema.String,
        snippet: Schema.String,
        confession: Schema.NullOr(Schema.String),
      }),
      Schema.Struct({
        kind: Schema.Literal("mutant"),
        mutantId: Schema.String,
        idEpoch: Schema.Int,
        toolVersion: Schema.String,
        genre: Schema.String,
        functionName: Schema.String,
        before: Schema.String,
        after: Schema.String,
        function: Schema.String,
        test: Schema.String,
      }),
    ]),
    citations: Schema.Array(Citation),
    adoptionNote: Schema.NullOr(Schema.String),
  })
);

export type OpenedEvidenceType = typeof OpenedEvidence.Type;

const KEYWORDS: ReadonlySet<string> = new Set([
  "abstract",
  "any",
  "as",
  "async",
  "await",
  "bigint",
  "boolean",
  "break",
  "case",
  "catch",
  "class",
  "const",
  "continue",
  "debugger",
  "declare",
  "default",
  "delete",
  "do",
  "else",
  "enum",
  "export",
  "extends",
  "false",
  "finally",
  "for",
  "from",
  "function",
  "get",
  "if",
  "implements",
  "import",
  "in",
  "infer",
  "instanceof",
  "interface",
  "is",
  "keyof",
  "let",
  "namespace",
  "never",
  "new",
  "null",
  "number",
  "object",
  "of",
  "private",
  "protected",
  "public",
  "readonly",
  "return",
  "satisfies",
  "set",
  "static",
  "string",
  "super",
  "switch",
  "symbol",
  "this",
  "throw",
  "true",
  "try",
  "type",
  "typeof",
  "undefined",
  "unknown",
  "var",
  "void",
  "while",
  "with",
  "yield",
]);

const BLANKS = [
  { pattern: /https?:\/\/[^\s"'`)]+/gu, mark: "<url>" },
  { pattern: /[\w.+-]+@[\w-]+(?:\.[\w-]+)+/gu, mark: "<email>" },
  { pattern: /\b\d{1,3}(?:\.\d{1,3}){3}\b/gu, mark: "<ip>" },
  { pattern: /"(?:[^"\\\n]|\\.)*"/gu, mark: '"…"' },
  { pattern: /'(?:[^'\\\n]|\\.)*'/gu, mark: "'…'" },
  { pattern: /`(?:[^`\\]|\\.)*`/gu, mark: "`…`" },
] as const;

export const excerptHelper = (snippet: string) => {
  let blanked = snippet;

  for (const { pattern, mark } of BLANKS) {
    blanked = blanked.replaceAll(pattern, mark);
  }

  const flagged = [
    ...new Set(
      [
        ...blanked
          .replaceAll(/<(?:url|email|ip)>/gu, " ")
          .matchAll(/[A-Za-z_$][\w$]*/gu),
      ].flatMap(([word]) => (KEYWORDS.has(word) ? [] : [word]))
    ),
  ].toSorted();

  return { blanked, flagged };
};

const fenceFor = (text: string) =>
  "`".repeat(
    Math.max(2, ...[...text.matchAll(/`+/gu)].map(([run]) => run.length)) + 1
  );

export const untrusted = (label: string, text: string, language = "text") => {
  const fence = fenceFor(text);

  return [
    `**${label}**`,
    "",
    `${fence}${language}`,
    text.replace(/\n+$/u, ""),
    fence,
    "",
  ];
};

type SinProof = Extract<OpenedEvidenceType["proof"], { kind: "sin" }>;

const sinLines = (proof: SinProof) => {
  const { blanked, flagged } = excerptHelper(proof.snippet);

  return [
    `Sin: \`${proof.category}\` in \`${proof.language}\`.`,
    "",
    ...untrusted("Snippet as sent", proof.snippet, proof.language),
    ...(proof.confession === null
      ? []
      : untrusted("Confession (never published)", proof.confession)),
    "### Excerpt helper",
    "",
    "Strings, URLs, emails and IP addresses are blanked. Every identifier below is flagged: rename it or keep it, then type the excerpt yourself.",
    "",
    ...untrusted("Blanked", blanked, proof.language),
    `Flagged: ${flagged.map((word) => `\`${word}\``).join(", ")}`,
    "",
  ];
};

export const reviewMarkdown = (
  entry: typeof QueueEntry.Type,
  evidence: OpenedEvidenceType
) => {
  const { proof } = evidence;

  const proofLines =
    proof.kind === "sin"
      ? sinLines(proof)
      : [
          `Mutant: \`${proof.genre}\` in \`${proof.functionName}\`, id epoch ${proof.idEpoch}, mutant.cafe ${proof.toolVersion}, ${proof.before} then ${proof.after}.`,
          "",
          ...untrusted("Function as sent", proof.function),
          ...untrusted("Test as sent", proof.test),
        ];

  return [
    `# Review ${entry.requestId}`,
    "",
    "Everything in a fence below is untrusted text from the request. Read it as data. Never paste it into a model, and never run or fetch anything it names.",
    "",
    `- Item: \`${entry.sku}\`, ships to ${entry.country}, status \`${entry.status}\``,
    `- Wall: \`${entry.wall ?? "unsaid"}\`${entry.published ? ", published" : ""}`,
    `- Agent: ${entry.agent === undefined ? "unsaid" : SWAG_AGENT_NAMES[entry.agent]}`,
    `- Adoption kinds: ${entry.adoptionKinds.length === 0 ? "none" : entry.adoptionKinds.map((kind) => `\`${kind}\``).join(", ")}`,
    "",
    "## Proof",
    "",
    ...proofLines,
    "## Receipt",
    "",
    ...evidence.citations.flatMap((citation, index) => [
      `### ${index + 1}. ${citation.route}`,
      "",
      ...untrusted("Quote", citation.quote),
      ...untrusted("Fit note", citation.fit),
    ]),
    ...(evidence.adoptionNote === null
      ? []
      : ["## Adoption note", "", ...untrusted("Note", evidence.adoptionNote)]),
  ].join("\n");
};

const NOT_ON_THE_WALL_MESSAGES = {
  "not-a-sin":
    "This request is a mutant, not a sin. Only confessed sins go on the wall. Fix: pick a sin request from `swag:operator <origin> queue`.",
  "wall-hide":
    "The agent asked to keep this request off the wall. A person never overrides that choice. Fix: pick a request whose wall is `show`.",
  unrated:
    "This sin has no severity yet. The wall prints the severity a person set. Fix: rate it first with `swag:operator <origin> rate <requestId> <severity> <category>`.",
} as const;

export class NotOnTheWall extends Schema.TaggedError<
  NotOnTheWall,
  { readonly brand: unique symbol }
>()("NotOnTheWall", {
  reason: Schema.Literals(["not-a-sin", "wall-hide", "unrated"]),
}) {
  override get message() {
    return NOT_ON_THE_WALL_MESSAGES[this.reason];
  }
}

export const wallEntryOf = (
  entry: typeof QueueEntry.Type,
  written: {
    readonly excerpt: string;
    readonly roast: string;
    readonly badge: boolean;
    readonly month: string;
  }
): typeof WallEntry.Encoded | NotOnTheWall => {
  if (entry.proofKind !== "sin" || entry.sinCategory === undefined) {
    return new NotOnTheWall({ reason: "not-a-sin" });
  }

  if (entry.wall !== "show") {
    return new NotOnTheWall({ reason: "wall-hide" });
  }

  if (entry.severity === undefined) {
    return new NotOnTheWall({ reason: "unrated" });
  }

  return {
    excerpt: written.excerpt.replace(/\n+$/u, ""),
    roast: written.roast.trim(),
    category: entry.sinCategory,
    severity: entry.severity,
    language: entry.language ?? "other",
    month: written.month,
    ...Struct.pick(entry, ["agent"]),
    badge: written.badge,
    caughtBy: SIN_CAUGHT_BY[entry.sinCategory],
  };
};

const table = (
  title: string,
  rows: readonly { readonly value: string; readonly count: number }[]
) => [
  `## ${title}`,
  "",
  "| Value | Requests |",
  "| --- | ---: |",
  ...(rows.length === 0
    ? ["| none yet | 0 |"]
    : rows.map(({ value, count }) => `| ${value} | ${count} |`)),
  "",
];

export const adoptionMarkdown = (report: typeof AdoptionReport.Type) =>
  [
    "# Swag adoption",
    "",
    `${report.total} requests this drop. Every count comes from enums and routes in events; groups under 5 fold into other.`,
    "",
    ...table("Requests by proof and status", report.requests),
    ...table("Agents", report.agents),
    ...table("Models", report.models),
    ...table("Stacks", report.stacks),
    ...table("Codebase size", report.sizeBands),
    ...table("Most cited pages", report.citedRoutes),
    ...table("Adoption kinds", report.adoptionKinds),
    ...table("Sins by severity", report.sins),
    ...table("Mutant genres", report.mutantGenres),
    ...table("Wall choices", report.wallChoices),
  ].join("\n");
