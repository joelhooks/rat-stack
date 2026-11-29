import type { WikiDiagnostic } from "./wiki-links.ts";

interface NumberedDiagnostic {
  readonly issue: WikiDiagnostic;
  readonly order: number;
}

export const collectWikiDiagnostics = (limit: number) => {
  const errors: NumberedDiagnostic[] = [];
  const warnings: NumberedDiagnostic[] = [];
  let total = 0;
  let errorCount = 0;

  return {
    add: (issue: WikiDiagnostic) => {
      const entries = issue.severity === "error" ? errors : warnings;

      if (entries.length < limit) {
        entries.push({ issue, order: total });
      }

      total += 1;
      errorCount += issue.severity === "error" ? 1 : 0;
    },
    get hasErrors() {
      return errorCount > 0;
    },
    result(): readonly WikiDiagnostic[] {
      const slots = total > limit && limit > 1 ? limit - 1 : limit;
      const keptErrors = errors.slice(0, slots);
      const keptWarnings = warnings.slice(0, slots - keptErrors.length);

      const kept = [...keptErrors, ...keptWarnings]
        .toSorted((a, b) => a.order - b.order)
        .map(({ issue }) => issue);

      if (total <= slots || limit === 1) {
        return kept;
      }

      const firstOmitted =
        errors[keptErrors.length] ?? warnings[keptWarnings.length];

      if (firstOmitted === undefined) {
        return kept;
      }

      return [
        ...kept,
        {
          file: firstOmitted.issue.file,
          line: firstOmitted.issue.line,
          severity: errorCount > keptErrors.length ? "error" : "warning",
          what: `${total - slots} more wiki diagnostics were omitted.`,
          why: "The compiler bounds the size of validation reports.",
          fix: "address the reported issues and run validation again.",
        },
      ];
    },
  };
};
