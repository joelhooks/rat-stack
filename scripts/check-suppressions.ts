import { NodeRuntime, NodeServices } from "@effect/platform-node";
import { Cause, Config, Effect, FileSystem, Option, Schema } from "effect";
import { ChildProcess, ChildProcessSpawner } from "effect/process";

export type SuppressionKind = "added" | "broadened";

export interface Suppression {
  readonly directive: string;
  readonly file: string;
  readonly kind: SuppressionKind;
  readonly line: number;
  readonly reason: string;
}

interface DiffLine {
  readonly file: string;
  readonly hunk: number;
  readonly line: number;
  readonly text: string;
}

interface ParsedDiff {
  readonly added: readonly DiffLine[];
  readonly deleted: ReadonlySet<string>;
  readonly removed: readonly DiffLine[];
}

interface Directive extends DiffLine {
  readonly family: "effect" | "lint" | "ts";
  readonly rules: ReadonlyMap<string, number>;
  readonly scope: number;
  readonly shown: string;
  readonly reason: string;
  readonly signature: string;
}

interface ConfigEntry extends DiffLine {
  readonly key: string;
  readonly looseness: number;
  readonly newlyLoose: boolean;
  readonly shown: string;
}

const hunkHeader = /^@@ -(?<old>\d+)(?:,\d+)? \+(?<new>\d+)(?:,\d+)? @@/u;

export const parseDiff = (diff: string): ParsedDiff => {
  const added: DiffLine[] = [];
  const removed: DiffLine[] = [];
  const deleted = new Set<string>();
  let file = "";
  let oldPath = "";
  let inHunk = false;
  let hunk = 0;
  let oldLine = 0;
  let newLine = 0;

  for (const text of diff.split("\n")) {
    if (text.startsWith("diff --git ")) {
      inHunk = false;
      file = "";
      oldPath = "";
      continue;
    }

    if (!inHunk) {
      if (text.startsWith("--- ")) {
        oldPath = text.slice(4).replace(/^a\//u, "");
      } else if (text.startsWith("+++ ")) {
        const target = text.slice(4);
        file = target === "/dev/null" ? oldPath : target.replace(/^b\//u, "");

        if (target === "/dev/null") {
          deleted.add(file);
        }
      }
    }

    const header = hunkHeader.exec(text)?.groups;

    if (header !== undefined) {
      inHunk = true;
      hunk += 1;
      oldLine = Number(header.old);
      newLine = Number(header.new);
      continue;
    }

    if (!inHunk) {
      continue;
    }

    if (text.startsWith("+")) {
      added.push({ file, hunk, line: newLine, text: text.slice(1) });
      newLine += 1;
    } else if (text.startsWith("-")) {
      removed.push({ file, hunk, line: oldLine, text: text.slice(1) });
      oldLine += 1;
    } else if (text.startsWith(" ")) {
      oldLine += 1;
      newLine += 1;
    }
  }

  return { added, deleted, removed };
};

const sourceFile = /\.(?:[cm]?[jt]sx?|svelte|vue|astro)$/u;

const commentMarker = /\/\/+|\/\*+/gu;

const directiveBody =
  /^(?:(?:oxlint|eslint)-disable(?:-next-line|-line)?\b|@effect-diagnostics(?:-next-line)?\b|@ts-(?:expect-error|ignore|nocheck)\b)/u;

const insideString = (prefix: string) => {
  const unescaped = prefix.replaceAll(/\\./gu, "");

  return ['"', "'", "`"].some(
    (quote) => unescaped.split(quote).length % 2 === 0
  );
};

const commentBody = (text: string): string | undefined => {
  for (const match of text.matchAll(commentMarker)) {
    const body = text
      .slice(match.index + match[0].length)
      .trimStart()
      .replace(/\s*\*+\/.*$/u, "")
      .trimEnd();

    if (directiveBody.test(body) && !insideString(text.slice(0, match.index))) {
      return body;
    }
  }

  return undefined;
};

const effectLooseness = new Map([
  ["error", 0],
  ["warning", 1],
  ["message", 2],
  ["suggestion", 3],
  ["off", 4],
]);

const failingEffectSeverity = 1;

const tsScope = new Map([
  ["expect-error", 0],
  ["ignore", 1],
  ["nocheck", 2],
]);

const allRules = "*";

const suppressed = 4;

const directiveRules = (head: string) => {
  const lint =
    /^(?:oxlint|eslint)-disable(?<suffix>-next-line|-line)?\s*(?<rules>.*)$/u.exec(
      head
    )?.groups;

  if (lint !== undefined) {
    const names = (lint.rules ?? "")
      .split(",")
      .map((name) => name.trim())
      .filter((name) => name !== "");

    return {
      family: "lint" as const,
      rules: new Map(
        (names.length === 0 ? [allRules] : names).map((name) => [
          name,
          suppressed,
        ])
      ),
      scope: lint.suffix === undefined ? 1 : 0,
    };
  }

  const effect =
    /^@effect-diagnostics(?<suffix>-next-line)?\s*(?<rules>.*)$/u.exec(
      head
    )?.groups;

  if (effect !== undefined) {
    const rules = new Map<string, number>();

    for (const entry of (effect.rules ?? "").split(/[\s,]+/u)) {
      const [name, severity] = entry.split(":");
      const looseness = effectLooseness.get(severity ?? "");

      if (
        name !== undefined &&
        name !== "" &&
        looseness !== undefined &&
        looseness > failingEffectSeverity
      ) {
        rules.set(name, looseness);
      }
    }

    return {
      family: "effect" as const,
      rules,
      scope: effect.suffix === undefined ? 1 : 0,
    };
  }

  const ts = /^@ts-(?<kind>expect-error|ignore|nocheck)\b/u.exec(head)?.groups;

  return {
    family: "ts" as const,
    rules: new Map([[allRules, suppressed]]),
    scope: tsScope.get(ts?.kind ?? "") ?? 0,
  };
};

const toDirective = (line: DiffLine): Directive | undefined => {
  if (!sourceFile.test(line.file)) {
    return undefined;
  }

  const body = commentBody(line.text);

  if (body === undefined) {
    return undefined;
  }

  const split = /\s--(?:\s+|$)/u.exec(body);

  const head = (split === null ? body : body.slice(0, split.index)).trim();

  const reason =
    split === null ? "" : body.slice(split.index + split[0].length).trim();

  const { family, rules, scope } = directiveRules(head);

  if (rules.size === 0) {
    return undefined;
  }

  const signature = [
    family,
    scope,
    ...[...rules].map(([name, looseness]) => `${name}=${looseness}`).toSorted(),
  ].join("|");

  return { ...line, family, reason, rules, scope, shown: head, signature };
};

const loosenessOf = (directive: Directive, rule: string) =>
  directive.rules.get(rule) ?? directive.rules.get(allRules) ?? -1;

const broadens = (after: Directive, before: Directive) =>
  after.scope > before.scope ||
  [...after.rules].some(
    ([rule, looseness]) => looseness > loosenessOf(before, rule)
  );

const takeFirst = <A>(
  pool: A[],
  ...predicates: ((item: A) => boolean)[]
): A | undefined => {
  for (const predicate of predicates) {
    const index = pool.findIndex(predicate);

    if (index !== -1) {
      return pool.splice(index, 1)[0];
    }
  }

  return undefined;
};

const directiveFindings = (diff: ParsedDiff): Suppression[] => {
  const removed = diff.removed.flatMap((line) => toDirective(line) ?? []);
  const findings: Suppression[] = [];

  for (const directive of diff.added.flatMap(
    (line) => toDirective(line) ?? []
  )) {
    const moved = takeFirst(
      removed,
      (old) =>
        old.signature === directive.signature && old.file === directive.file,
      (old) => old.signature === directive.signature
    );

    if (moved !== undefined) {
      continue;
    }

    const replaced = takeFirst(
      removed,
      (old) => old.hunk === directive.hunk && old.family === directive.family
    );

    if (replaced !== undefined && !broadens(directive, replaced)) {
      continue;
    }

    findings.push({
      directive: directive.shown,
      file: directive.file,
      kind: replaced === undefined ? "added" : "broadened",
      line: directive.line,
      reason: directive.reason,
    });
  }

  return findings;
};

const oxlintConfig =
  /(?:^|\/)(?:oxlint\.config\.[cm]?[jt]s|\.oxlintrc\.json)$/u;

const tsConfig = /(?:^|\/)tsconfig[^/]*\.json$/u;

const keyedValue =
  /^\s*["']?(?<key>[\w@./-]+)["']?\s*:\s*\[?\s*(?<value>"[^"]*"|'[^']*'|\w+)/u;

const oxlintLooseness = new Map([
  ["0", 2],
  ["1", 1],
  ["2", 0],
  ["allow", 2],
  ["deny", 0],
  ["error", 0],
  ["off", 2],
  ["warn", 1],
]);

const looseWhenFalse = new Set([
  "alwaysStrict",
  "exactOptionalPropertyTypes",
  "noFallthroughCasesInSwitch",
  "noImplicitAny",
  "noImplicitOverride",
  "noImplicitReturns",
  "noImplicitThis",
  "noPropertyAccessFromIndexSignature",
  "noUncheckedIndexedAccess",
  "noUncheckedSideEffectImports",
  "noUnusedLocals",
  "noUnusedParameters",
  "strict",
  "strictBindCallApply",
  "strictBuiltinIteratorReturn",
  "strictFunctionTypes",
  "strictNullChecks",
  "strictPropertyInitialization",
  "useUnknownInCatchVariables",
]);

const looseWhenTrue = new Set([
  "allowUnreachableCode",
  "allowUnusedLabels",
  "ignoreEffectWarningsInTscExitCode",
  "skipLibCheck",
]);

const booleanLooseness = (
  key: string,
  value: string
): { readonly looseness: number; readonly newlyLoose: boolean } | undefined => {
  if (value !== "true" && value !== "false") {
    return undefined;
  }

  if (looseWhenTrue.has(key)) {
    const loose = value === "true";

    return { looseness: loose ? 1 : 0, newlyLoose: loose };
  }

  if (looseWhenFalse.has(key)) {
    const loose = value === "false";

    return { looseness: loose ? 1 : 0, newlyLoose: loose };
  }

  return undefined;
};

const toConfigEntry = (line: DiffLine): ConfigEntry | undefined => {
  const match = keyedValue.exec(line.text)?.groups;

  if (match?.key === undefined || match.value === undefined) {
    return undefined;
  }

  const { key } = match;
  const value = match.value.replaceAll(/^["']|["']$/gu, "");
  const shown = `${key}: ${value}`;

  if (oxlintConfig.test(line.file)) {
    const looseness = oxlintLooseness.get(value);

    return looseness === undefined
      ? undefined
      : { ...line, key, looseness, newlyLoose: looseness === 2, shown };
  }

  if (!tsConfig.test(line.file)) {
    return undefined;
  }

  const severity = effectLooseness.get(value);

  if (severity !== undefined) {
    return {
      ...line,
      key,
      looseness: severity,
      newlyLoose: severity > failingEffectSeverity,
      shown,
    };
  }

  const flag = booleanLooseness(key, value);

  return flag === undefined ? undefined : { ...line, ...flag, key, shown };
};

const configFindings = (diff: ParsedDiff): Suppression[] => {
  const removed = diff.removed.flatMap((line) => toConfigEntry(line) ?? []);
  const findings: Suppression[] = [];

  for (const entry of diff.added.flatMap((line) => toConfigEntry(line) ?? [])) {
    const before = takeFirst(
      removed,
      (old) =>
        old.file === entry.file &&
        old.key === entry.key &&
        old.hunk === entry.hunk,
      (old) => old.file === entry.file && old.key === entry.key
    );

    if (
      before === undefined
        ? entry.newlyLoose
        : entry.looseness > before.looseness
    ) {
      findings.push({
        directive:
          before === undefined
            ? entry.shown
            : `${before.shown} → ${entry.shown.slice(entry.key.length + 2)}`,
        file: entry.file,
        kind: before === undefined ? "added" : "broadened",
        line: entry.line,
        reason: "",
      });
    }
  }

  for (const entry of removed) {
    if (entry.looseness === 0 && !diff.deleted.has(entry.file)) {
      findings.push({
        directive: `${entry.shown} → removed`,
        file: entry.file,
        kind: "broadened",
        line: entry.line,
        reason: "",
      });
    }
  }

  return findings;
};

const listKeys = new Map([
  ["ignorePatterns", oxlintConfig],
  ["allowedUnstableApis", tsConfig],
  ["allowedExperimentalApis", tsConfig],
]);

const withoutStrings = (text: string) =>
  text.replaceAll(
    /"(?:[^"\\]|\\.)*"|'(?:[^'\\]|\\.)*'|`(?:[^`\\]|\\.)*`/gu,
    (literal) => `"${" ".repeat(literal.length - 2)}"`
  );

const enclosingKey = (
  lines: readonly string[],
  index: number
): string | undefined => {
  let depth = 0;

  for (let at = index - 1; at >= 0; at -= 1) {
    const original = lines[at] ?? "";

    const text = withoutStrings(original);

    for (let column = text.length - 1; column >= 0; column -= 1) {
      const char = text[column];

      if (char === "]" || char === "}") {
        depth += 1;
      } else if (char === "[" || char === "{") {
        if (depth === 0) {
          return /["']?(?<key>\w+)["']?\s*:\s*$/u.exec(
            original.slice(0, column)
          )?.groups?.key;
        }

        depth -= 1;
      }
    }
  }

  return undefined;
};

const listFindings = (
  diff: ParsedDiff,
  heads: ReadonlyMap<string, string>
): Suppression[] => {
  const removedText = diff.removed.map(
    (line) => `${line.file}\0${line.text.trim()}`
  );

  const findings: Suppression[] = [];

  for (const line of diff.added) {
    const source = heads.get(line.file);

    const item =
      /^\s*(?<item>"[^"]*"|'[^']*'|`[^`]*`|\.\.\..+?)\s*,?\s*$/u.exec(line.text)
        ?.groups?.item;

    if (source === undefined || item === undefined) {
      continue;
    }

    const key = enclosingKey(source.split("\n"), line.line - 1);
    const files = key === undefined ? undefined : listKeys.get(key);
    const moved = removedText.indexOf(`${line.file}\0${line.text.trim()}`);

    if (files?.test(line.file) !== true) {
      continue;
    }

    if (moved !== -1) {
      removedText.splice(moved, 1);
      continue;
    }

    findings.push({
      directive: `${key} += ${item}`,
      file: line.file,
      kind: "added",
      line: line.line,
      reason: "",
    });
  }

  return findings;
};

export const configFiles = (diff: ParsedDiff) =>
  [...new Set(diff.added.map((line) => line.file))].filter(
    (file) => oxlintConfig.test(file) || tsConfig.test(file)
  );

export const findSuppressions = (
  diff: string,
  heads: ReadonlyMap<string, string> = new Map()
): Suppression[] => {
  const parsed = parseDiff(diff);

  return [
    ...directiveFindings(parsed),
    ...configFindings(parsed),
    ...listFindings(parsed, heads),
  ].toSorted((a, b) => a.file.localeCompare(b.file) || a.line - b.line);
};

const cell = (text: string) =>
  text.replaceAll("|", "\\|").replaceAll("\n", " ");

const code = (text: string) => `\`${cell(text.replaceAll("`", "'"))}\``;

export const renderSummary = (findings: readonly Suppression[], base: string) =>
  findings.length === 0
    ? `### Suppressions\n\nNo added or broadened diagnostic suppressions against ${code(base)}.\n`
    : [
        "### Suppressions",
        "",
        `This change adds or broadens ${findings.length} diagnostic suppression${findings.length === 1 ? "" : "s"} against ${code(base)}. AGENTS.md asks for owner sign-off when a change loosens the fence. This check only reports; it never fails the build.`,
        "",
        "| File | Line | Directive | Kind | Reason |",
        "| --- | ---: | --- | --- | --- |",
        ...findings.map(
          (finding) =>
            `| ${code(finding.file)} | ${finding.line} | ${code(finding.directive)} | ${finding.kind} | ${finding.reason === "" ? "none" : cell(finding.reason)} |`
        ),
        "",
      ].join("\n");

class SuppressionCheckError extends Schema.TaggedError<
  SuppressionCheckError,
  { readonly brand: unique symbol }
>()("SuppressionCheckError", { base: Schema.String, reason: Schema.String }) {}

const argument = (name: string) => {
  const index = process.argv.indexOf(name);

  return index === -1 ? undefined : process.argv[index + 1];
};

const git = (args: readonly string[]) =>
  ChildProcess.make("git", ["--no-optional-locks", ...args]);

const unavailable = (detail: string) =>
  `### Suppressions\n\nThe suppression check did not run: ${detail}. It reports only and never fails the build. Fix: fetch full history and pass \`--base <sha>\` to \`node scripts/check-suppressions.ts\`.\n`;

const checkSuppressions = Effect.fn("CheckSuppressions.run")(
  function* checkSuppressions(base: string, head: string) {
    const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;

    for (const ref of [base, head]) {
      const status = yield* spawner.exitCode(
        git(["rev-parse", "--verify", "--quiet", `${ref}^{commit}`])
      );

      if (status !== 0) {
        return yield* new SuppressionCheckError({
          base,
          reason: `\`${ref}\` is not a commit in this checkout`,
        });
      }
    }

    const diff = yield* spawner.string(
      git([
        "diff",
        "--unified=0",
        "--no-color",
        "--no-ext-diff",
        "--find-renames",
        `${base}...${head}`,
        "--",
      ])
    );

    const heads = new Map(
      yield* Effect.forEach(configFiles(parseDiff(diff)), (file) =>
        spawner
          .string(git(["show", `${head}:${file}`]))
          .pipe(Effect.map((text) => [file, text] as const))
      )
    );

    return renderSummary(findSuppressions(diff, heads), base);
  }
);

const main = Effect.gen(function* main() {
  const fs = yield* FileSystem.FileSystem;

  const base = argument("--base") ?? "origin/main";

  const head = argument("--head") ?? "HEAD";

  const summaryPath = yield* Config.option(
    Config.String("GITHUB_STEP_SUMMARY")
  );

  const report = yield* checkSuppressions(base, head).pipe(
    Effect.catchTag("SuppressionCheckError", (error) =>
      Effect.succeed(unavailable(error.reason))
    ),
    Effect.catchCause((cause) => {
      const error = Cause.squash(cause);

      return Effect.succeed(
        unavailable(error instanceof Error ? error.message : String(error))
      );
    })
  );

  process.stdout.write(report);

  if (Option.isSome(summaryPath)) {
    yield* fs
      .writeFileString(summaryPath.value, `\n${report}`, { flag: "a" })
      .pipe(Effect.ignore);
  }
}).pipe(Effect.provide(NodeServices.layer));

if (import.meta.main) {
  NodeRuntime.runMain(main);
}
