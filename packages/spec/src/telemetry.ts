import { Effect, Schema } from "effect";

import {
  declaredLaws,
  ledgerEntries,
  ledgerSection,
  InvalidLedger,
  specLedgerLinks,
  verifySpecLedger,
} from "./ledger.ts";
import type { LedgerSources } from "./ledger.ts";

const Law = Schema.Literals(["L1", "L2", "L3", "L4", "L5", "L6", "L7"]);

const Badge = Schema.Literals([
  "proved",
  "bounded-checked",
  "property-tested",
  "lint-fenced",
  "review-only",
  "not-checked",
]);

const positive = Schema.Natural.check(Schema.isGreaterThan(0));

export const EpistemicTelemetryReport = Schema.Struct({
  schemaVersion: Schema.Literal(1),
  ledger: Schema.Struct({
    principles: positive,
    laws: positive,
    links: positive,
    uniqueTargets: positive,
    ruleIdentifiers: positive,
  }),
  evidenceCounts: Schema.Record(Badge, Schema.Natural),
  byLaw: Schema.Record(
    Law,
    Schema.Struct({
      tiers: Schema.Array(Badge),
      declaresNotChecked: Schema.Boolean,
    })
  ),
  leanTheorems: Schema.Struct({
    count: positive,
    names: Schema.NonEmptyArray(Schema.NonEmptyString),
  }),
  portableVectors: Schema.Struct({
    authorityBoundary: positive,
    verdictLattice: positive,
    suites: Schema.NonEmptyArray(
      Schema.Struct({
        source: Schema.NonEmptyString,
        runner: Schema.NonEmptyString,
        cases: positive,
      })
    ),
    total: positive,
  }),
  spockSpecifications: Schema.Struct({
    count: positive,
    files: Schema.NonEmptyArray(Schema.NonEmptyString),
  }),
});

export interface VectorSuite {
  readonly source: string;
  readonly json: string;
  readonly runner: string | null;
}

interface Sources extends LedgerSources {
  readonly markdown: string;
  readonly shelfAudit: string;
  readonly capabilityAudit: string;
  readonly vectorSuites: readonly VectorSuite[];
}

class InvalidEvidence extends Schema.TaggedError<
  InvalidEvidence,
  { readonly brand: unique symbol }
>()("InvalidEvidence", {
  source: Schema.String,
  reason: Schema.String,
}) {
  override get message() {
    return `Invalid evidence in ${this.source}. ${this.reason}. Fix: restore the entries in \`${this.source}\`.`;
  }
}

const isBadge = Schema.is(Badge);

const decodeReport = Schema.decodeUnknownEffect(EpistemicTelemetryReport);

const CaseIds = Schema.NonEmptyArray(
  Schema.Struct({ id: Schema.NonEmptyString })
);

const AnswerCases = Schema.NonEmptyArray(
  Schema.Struct({
    id: Schema.NonEmptyString,
    input: Schema.Record(Schema.String, Schema.Json),
    expected: Schema.Union([Schema.String, Schema.Boolean]),
  })
);

const decodeVectors = Schema.decodeEffect(
  Schema.fromJsonString(
    Schema.Union([
      AnswerCases,
      Schema.Struct({ version: Schema.Natural, cases: CaseIds }),
    ])
  )
);

const authoritySuite = "packages/capability/vectors/authority-boundary.v1.json";

const verdictSuite = "packages/capability/vectors/verdict-lattice.v1.json";

const vectorSuite = Effect.fnUntraced(function* vectorSuite({
  source,
  json,
  runner,
}: VectorSuite) {
  const vectors = yield* decodeVectors(json).pipe(
    Effect.mapError(
      (error) => new InvalidEvidence({ source, reason: error.message })
    )
  );

  const cases = "cases" in vectors ? vectors.cases : vectors;

  if (new Set(cases.map(({ id }) => id)).size !== cases.length) {
    return yield* new InvalidEvidence({
      source,
      reason: "Duplicate vector id",
    });
  }

  if ("version" in vectors && !source.endsWith(`.v${vectors.version}.json`)) {
    return yield* new InvalidEvidence({
      source,
      reason: `File name does not match suite version ${vectors.version}`,
    });
  }

  if (runner === null) {
    return yield* new InvalidEvidence({
      source,
      reason: "No conformance test imports this suite",
    });
  }

  return { source, runner, cases: cases.length };
});

const auditNames = Effect.fnUntraced(function* auditNames(
  source: string,
  audit: string
) {
  const names = audit.split(/\r?\n/u).flatMap((line) => {
    if (!/^\s*#print\b/u.test(line)) {
      return [];
    }

    return [
      /^\s*#print\s+axioms\s+(?<name>[\w.]+)\s*$/u.exec(line)?.groups?.name ??
        "",
    ];
  });

  if (
    names.length === 0 ||
    names.includes("") ||
    new Set(names).size !== names.length
  ) {
    return yield* new InvalidEvidence({
      source,
      reason: "Expected distinct theorem names",
    });
  }

  return names;
});

export const buildEpistemicTelemetry = Effect.fnUntraced(
  function* buildEpistemicTelemetry(sources: Sources) {
    const { markdown } = sources;
    const ledger = verifySpecLedger(markdown, sources);

    if (ledger.failures.length > 0) {
      return yield* new InvalidLedger({ failures: ledger.failures });
    }

    const laws = declaredLaws(ledgerSection(markdown, 3) ?? "");

    const entries = ledgerEntries(
      ledgerSection(markdown, 5) ?? "",
      new Set(Badge.literals)
    );

    const labels = entries.flatMap((entry) => entry.labels);

    if (
      laws.length !== Law.literals.length ||
      Law.literals.some((law) => !laws.includes(law)) ||
      entries.some((entry) => entry.laws.some((law) => !laws.includes(law)))
    ) {
      return yield* new InvalidEvidence({
        source: "SPEC.md",
        reason: "Expected laws L1 through L7",
      });
    }

    if (labels.some((label) => !isBadge(label))) {
      return yield* new InvalidEvidence({
        source: "SPEC.md",
        reason: "Unknown evidence tier for schema version 1",
      });
    }

    const evidenceCounts = Object.fromEntries(
      Badge.literals.map((badge) => [
        badge,
        labels.filter((label) => label === badge).length,
      ])
    );

    const byLaw = Object.fromEntries(
      Law.literals.map((law) => {
        const present = new Set(
          entries.flatMap((entry) =>
            entry.laws.includes(law) ? entry.labels : []
          )
        );

        return [
          law,
          {
            tiers: Badge.literals.filter((badge) => present.has(badge)),
            declaresNotChecked: present.has("not-checked"),
          },
        ];
      })
    );

    const shelf = yield* auditNames(
      "packages/swag/formal/Audit.lean",
      sources.shelfAudit
    );

    const capability = yield* auditNames(
      "packages/capability/formal/Audit.lean",
      sources.capabilityAudit
    );

    const names = [...shelf, ...capability];

    const suites = yield* Effect.forEach(vectorSuite)(sources.vectorSuites);

    const casesIn = Effect.fnUntraced(function* casesIn(source: string) {
      const suite = suites.find((candidate) => candidate.source === source);

      if (suite === undefined) {
        return yield* new InvalidEvidence({ source, reason: "Missing suite" });
      }

      return suite.cases;
    });

    let total = 0;

    for (const { cases } of suites) {
      total += cases;
    }

    return yield* decodeReport({
      schemaVersion: 1,
      ledger: {
        principles: ledger.principles,
        laws: ledger.laws,
        links: ledger.links,
        uniqueTargets: new Set(specLedgerLinks(markdown)).size,
        ruleIdentifiers: ledger.rules,
      },
      evidenceCounts,
      byLaw,
      leanTheorems: { count: names.length, names },
      portableVectors: {
        authorityBoundary: yield* casesIn(authoritySuite),
        verdictLattice: yield* casesIn(verdictSuite),
        suites,
        total,
      },
      spockSpecifications: {
        count: ledger.specifications,
        files: sources.specifications,
      },
    });
  }
);
