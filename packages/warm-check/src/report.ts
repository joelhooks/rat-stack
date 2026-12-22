import type { CheckDiagnostic, CheckReport } from "./contracts.js";

const ruleSuffix = /\s*effect\((?<rule>\w+)\)$/u;

export const diagnosticOf = (
  root: string,
  fields: Omit<CheckDiagnostic, "rule"> & { readonly rule?: string }
): CheckDiagnostic => {
  const { message, rule: named, ...rest } = fields;
  const [summary = "", ...details] = message.split("\n");
  const rule = named ?? ruleSuffix.exec(summary)?.groups?.rule;

  const diagnostic = {
    ...rest,
    message: [summary.replace(ruleSuffix, ""), ...details]
      .join("\n")
      .replaceAll(`${root}/`, ""),
  };

  return rule === undefined ? diagnostic : { ...diagnostic, rule };
};

const compareText = (left: string, right: string) => {
  if (left === right) {
    return 0;
  }

  return left < right ? -1 : 1;
};

const sortDiagnostics = (diagnostics: readonly CheckDiagnostic[]) =>
  [
    ...new Map(
      diagnostics.map(
        (item) =>
          [
            [item.file, item.line, item.col, item.code, item.message].join(
              "\0"
            ),
            item,
          ] as const
      )
    ).values(),
  ].toSorted(
    (left, right) =>
      compareText(left.file, right.file) ||
      left.line - right.line ||
      left.col - right.col ||
      left.code - right.code
  );

interface Checked {
  readonly checkedFiles: number;
  readonly diagnostics: readonly CheckDiagnostic[];
  readonly unchecked: readonly string[];
}

export const reportOf = (
  scope: CheckReport["scope"],
  source: CheckReport["source"],
  { checkedFiles, diagnostics, unchecked }: Checked
): CheckReport => {
  const report = {
    checkedFiles,
    diagnostics: sortDiagnostics(diagnostics),
    scope,
    source,
  };

  return unchecked.length === 0 ? report : { ...report, unchecked };
};
