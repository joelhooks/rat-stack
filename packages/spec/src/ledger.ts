import { Schema } from "effect";

export const SpecLedgerFailure = Schema.Struct({
  kind: Schema.Literals([
    "missing-file",
    "unlinked-principle",
    "uncovered-law",
    "unknown-rule",
    "unknown-evidence-label",
    "missing-section",
  ]),
  subject: Schema.String,
});

type LedgerFailure = typeof SpecLedgerFailure.Type;

export const SpecLedgerReport = Schema.Struct({
  failures: Schema.Array(SpecLedgerFailure),
  laws: Schema.Natural,
  links: Schema.Natural,
  principles: Schema.Natural,
  rules: Schema.Natural,
});

interface LedgerSources {
  readonly files: ReadonlySet<string>;
  readonly principles: readonly string[];
  readonly rules: ReadonlySet<string>;
}

const captures = (text: string, pattern: RegExp) =>
  Array.from(text.matchAll(pattern), (match) => match.groups?.value ?? "");

export const specLedgerLinks = (text: string) =>
  captures(text, /\[[^\]\n]*\]\((?<value>[^)#\s]+)(?:#[^)]*)?\)/gu)
    .filter((link) => !/^(?:[a-z][a-z\d+.-]*:|\/)/iu.test(link))
    .map((link) => link.replace(/^\.\//u, ""));

const codeSpans = (text: string) => captures(text, /`(?<value>[^`\n]+)`/gu);

const ledgerEntries = (text: string) => {
  const covered = new Set<string>();
  const labels = new Set<string>();

  for (const header of captures(text, /^- \*\*(?<value>.+?)\*\*/gmu)) {
    const [ids] = header.split(",", 1);

    for (const law of (ids ?? "").match(/\bL\d+\b/gu) ?? []) {
      covered.add(law);
    }

    for (const label of codeSpans(header)) {
      labels.add(label);
    }
  }

  for (const label of captures(text, /\*\*`(?<value>[^`\n]+)`\*\*/gu)) {
    labels.add(label);
  }

  return { covered, labels };
};

export const verifySpecLedger = (
  markdown: string,
  sources: LedgerSources
): typeof SpecLedgerReport.Type => {
  const failures: LedgerFailure[] = [];
  const sections = markdown.split(/^## /mu);

  const section = (number: number) => {
    const body = sections.find((part) => part.startsWith(`${number}. `));

    if (body === undefined) {
      failures.push({ kind: "missing-section", subject: String(number) });
    }

    return body ?? "";
  };

  const links = specLedgerLinks(markdown);
  const evidence = new Set(captures(section(1), /^- `(?<value>[^`\n]+)`/gmu));
  const linked = new Set(specLedgerLinks(section(2)));
  const laws = new Set(captures(section(3), /^### (?<value>L\d+)\./gmu));

  const rules = new Set(
    captures(section(4), /`(?<value>[a-zA-Z][\w/-]*)`(?! prefix\b)/gu)
  );

  const { covered, labels } = ledgerEntries(section(5));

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
  check("uncovered-law", laws, covered);
  check("unknown-rule", rules, sources.rules);
  check("unknown-evidence-label", labels, evidence);

  return {
    failures,
    laws: laws.size,
    links: links.length,
    principles: sources.principles.length,
    rules: rules.size,
  };
};
