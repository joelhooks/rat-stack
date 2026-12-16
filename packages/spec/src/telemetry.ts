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
    total: positive,
  }),
});

interface Sources extends LedgerSources {
  readonly markdown: string;
  readonly shelfAudit: string;
  readonly capabilityAudit: string;
  readonly authorityVectors: string;
  readonly verdictVectors: string;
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

const decodeVectors = Schema.decodeEffect(
  Schema.fromJsonString(
    Schema.NonEmptyArray(
      Schema.Struct({
        id: Schema.NonEmptyString,
        input: Schema.Record(Schema.String, Schema.Json),
        expected: Schema.Union([Schema.String, Schema.Boolean]),
      })
    )
  )
);

const vectorCount = Effect.fnUntraced(function* vectorCount(
  source: string,
  json: string
) {
  const vectors = yield* decodeVectors(json).pipe(
    Effect.mapError(
      (error) => new InvalidEvidence({ source, reason: error.message })
    )
  );

  const ids = new Set(vectors.map(({ id }) => id));

  if (ids.size !== vectors.length) {
    return yield* new InvalidEvidence({
      source,
      reason: "Duplicate vector id",
    });
  }

  return ids.size;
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

    const authorityBoundary = yield* vectorCount(
      "authority-boundary.v1.json",
      sources.authorityVectors
    );

    const verdictLattice = yield* vectorCount(
      "verdict-lattice.v1.json",
      sources.verdictVectors
    );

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
        authorityBoundary,
        verdictLattice,
        total: authorityBoundary + verdictLattice,
      },
    });
  }
);
