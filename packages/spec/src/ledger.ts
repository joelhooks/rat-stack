import { Schema } from "effect";

export const SpecLedgerFailure = Schema.Struct({
  kind: Schema.Literals([
    "missing-file",
    "unlinked-principle",
    "unregistered-specification",
    "uncovered-law",
    "unknown-rule",
    "unknown-evidence-label",
    "missing-section",
  ]),
  subject: Schema.String,
});

export class InvalidLedger extends Schema.TaggedError<
  InvalidLedger,
  { readonly brand: unique symbol }
>()("InvalidLedger", {
  failures: Schema.Array(SpecLedgerFailure),
}) {
  override get message() {
    return `Invalid SPEC.md evidence. ${this.failures.map(({ kind, subject }) => `${kind}: ${subject}`).join(", ")}. Fix: reconcile \`SPEC.md\` with the cited sources.`;
  }
}

type LedgerFailure = typeof SpecLedgerFailure.Type;

export const SpecLedgerReport = Schema.Struct({
  failures: Schema.Array(SpecLedgerFailure),
  laws: Schema.Natural,
  links: Schema.Natural,
  principles: Schema.Natural,
  rules: Schema.Natural,
  specifications: Schema.Natural,
});

export interface LedgerSources {
  readonly files: ReadonlySet<string>;
  readonly principles: readonly string[];
  readonly rules: ReadonlySet<string>;
  readonly specifications: readonly string[];
}

const captures = (text: string, pattern: RegExp) =>
  Array.from(text.matchAll(pattern), (match) => match.groups?.value ?? "");

export const specLedgerLinks = (text: string) =>
  captures(text, /\[[^\]\n]*\]\((?<value>[^)#\s]+)(?:#[^)]*)?\)/gu)
    .filter((link) => !/^(?:[a-z][a-z\d+.-]*:|\/)/iu.test(link))
    .map((link) => link.replace(/^\.\//u, ""));

const codeSpans = (text: string) => captures(text, /`(?<value>[^`\n]+)`/gu);

export const ledgerEntries = (section: string, evidence: ReadonlySet<string>) =>
  Array.from(
    section.matchAll(/^- \*\*(?<header>.+?)\*\*(?<body>.*(?:\n[ \t]+.*)*)/gmu),
    ({ groups }) => {
      const header = groups?.header ?? "";
      const [ids] = header.split(",", 1);
      const body = groups?.body ?? "";

      return {
        laws: captures(ids ?? "", /\b(?<value>L\d+)\b/gu),
        labels: [
          ...codeSpans(header),
          ...codeSpans(body).filter((label) => evidence.has(label)),
        ],
      };
    }
  );

export const ledgerSection = (markdown: string, number: number) =>
  markdown.split(/^## /mu).find((part) => part.startsWith(`${number}. `));

export const declaredLaws = (section: string) =>
  captures(section, /^### (?<value>L\d+)\./gmu);

export const verifySpecLedger = (
  markdown: string,
  sources: LedgerSources
): typeof SpecLedgerReport.Type => {
  const failures: LedgerFailure[] = [];

  const section = (number: number) => {
    const body = ledgerSection(markdown, number);

    if (body === undefined) {
      failures.push({ kind: "missing-section", subject: String(number) });
    }

    return body ?? "";
  };

  const links = specLedgerLinks(markdown);
  const evidence = new Set(captures(section(1), /^- `(?<value>[^`\n]+)`/gmu));
  const linked = new Set(specLedgerLinks(section(2)));
  const laws = new Set(declaredLaws(section(3)));

  const rules = new Set(
    captures(section(4), /`(?<value>[a-zA-Z][\w/-]*)`(?! prefix\b)/gu)
  );

  const body = section(5);
  const registered = new Set(specLedgerLinks(body));
  const entries = ledgerEntries(body, evidence);
  const covered = new Set(entries.flatMap((entry) => entry.laws));

  const labels = new Set([
    ...entries.flatMap((entry) => entry.labels),
    ...captures(body, /\*\*`(?<value>[^`\n]+)`\*\*/gu),
  ]);

  const check = (
    kind: LedgerFailure["kind"],
    cited: Iterable<string>,
    available: ReadonlySet<string>
  ) => {
    for (const subject of cited) {
      if (!available.has(subject)) {
        failures.push({ kind, subject });
      }
    }
  };

  check("missing-file", new Set(links), sources.files);
  check("unlinked-principle", sources.principles, linked);
  check("unregistered-specification", sources.specifications, registered);
  check("uncovered-law", laws, covered);
  check("unknown-rule", rules, sources.rules);
  check("unknown-evidence-label", labels, evidence);

  return {
    failures,
    laws: laws.size,
    links: links.length,
    principles: sources.principles.length,
    rules: rules.size,
    specifications: sources.specifications.length,
  };
};
