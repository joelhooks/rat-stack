// @effect-diagnostics-next-line nodeBuiltinImport:off -- This read-only audit CLI runs git and the pinned oxlint binary as child processes.
import { spawnSync } from "node:child_process";
// @effect-diagnostics-next-line nodeBuiltinImport:off -- This read-only audit CLI reads tracked files and writes only a temporary lint mirror.
import fs from "node:fs";
import os from "node:os";
// @effect-diagnostics-next-line nodeBuiltinImport:off -- This audit CLI resolves repository and mirror paths.
import path from "node:path";
import { parseArgs } from "node:util";

import { Option, Schema } from "effect";

const ruleName = "rat-stack-patterns/tagged-error-no-message-only";

const matchRuleName = "anti-slop-effect/no-manual-tag-comparison";

const ruleCode = "rat-stack-patterns(tagged-error-no-message-only)";

const ratStackRoot = path.resolve(import.meta.dirname, "..");

const runtimeSources = [
  ":(glob)apps/*/src/**/*.ts",
  ":(glob)apps/*/src/**/*.tsx",
  ":(glob)apps/*/src/**/*.mts",
  ":(glob)apps/*/src/**/*.cts",
  ":(glob)packages/*/src/**/*.ts",
  ":(glob)packages/*/src/**/*.tsx",
  ":(glob)packages/*/src/**/*.mts",
  ":(glob)packages/*/src/**/*.cts",
];

const lintConfigNames = new Set([
  "oxlint.config.ts",
  "oxlint.config.mts",
  "oxlint.config.js",
  "oxlint.config.mjs",
  ".oxlintrc.json",
  ".oxlintrc.jsonc",
  "oxlint.json",
]);

const maxFileBytes = 1024 * 1024;

const OxlintReport = Schema.fromJsonString(
  Schema.Struct({
    diagnostics: Schema.Array(
      Schema.Struct({
        code: Schema.optionalKey(Schema.String),
        message: Schema.String,
        filename: Schema.String,
        labels: Schema.Array(
          Schema.Struct({
            span: Schema.Struct({ line: Schema.Int, column: Schema.Int }),
          })
        ),
      })
    ),
  })
);

const decodeReport = Schema.decodeUnknownOption(OxlintReport);

export interface Finding {
  readonly kind:
    | "violation"
    | "exception"
    | "unreasoned"
    | "stale"
    | "candidate";
  readonly file: string;
  readonly line: number;
  readonly column: number;
}

export interface RuleAdoption {
  readonly doc: string | null;
  readonly lint: string | null;
}

export interface RepoAudit {
  readonly repo: string;
  readonly revision: string | null;
  readonly modified: boolean;
  readonly missingRules: readonly string[];
  readonly preferEffectMatch: string | null;
  readonly skill: string | null;
  readonly lintConfig: string | null;
  readonly oneTaggedErrorPerReason: RuleAdoption;
  readonly matchEveryVariant: RuleAdoption;
  readonly runtimeFiles: number;
  readonly taggedErrorFiles: number;
  readonly skipped: readonly string[];
  readonly findings: readonly Finding[];
}

interface Declaration {
  readonly line: number;
  readonly endLine: number;
  readonly column: number;
  readonly fields: string;
}

interface Directive {
  readonly line: number;
  readonly reasoned: boolean;
}

interface Source {
  readonly file: string;
  readonly text: string;
}

const failure = (text: string) => new Error(text);

const git = (repo: string, args: readonly string[]) => {
  const result = spawnSync(
    "git",
    ["-c", "core.fsmonitor=false", "-C", repo, ...args],
    {
      encoding: "utf-8",
      env: { ...process.env, GIT_OPTIONAL_LOCKS: "0" },
      maxBuffer: 256 * 1024 * 1024,
    }
  );

  if (result.error || result.status !== 0) {
    throw failure(
      `${repo} is not a readable Git work tree. The audit reads only tracked files, so it needs Git metadata. Fix: pass a repository root, for example \`node scripts/effect-style-audit.ts ../my-app\`.`
    );
  }

  return result.stdout;
};

const trackedFiles = (root: string, pathspecs: readonly string[]) =>
  git(root, ["ls-files", "-z", "--", ...pathspecs])
    .split("\0")
    .filter((file) => file.length > 0);

const lineAt = (text: string, offset: number) =>
  text.slice(0, offset).split("\n").length;

const columnAt = (text: string, offset: number) =>
  offset - text.lastIndexOf("\n", offset - 1);

const skipString = (text: string, start: number) => {
  const quote = text[start];
  let index = start + 1;

  while (index < text.length && text[index] !== quote) {
    index += text[index] === "\\" ? 2 : 1;
  }

  return index + 1;
};

const closing = (text: string, start: number, open: string, close: string) => {
  let depth = 0;
  let index = start;

  while (index < text.length) {
    const char = text[index];

    if (char === '"' || char === "'" || char === "`") {
      index = skipString(text, index);
    } else {
      if (char === open) {
        depth += 1;
      } else if (
        char === close &&
        !(close === ">" && text[index - 1] === "=")
      ) {
        depth -= 1;

        if (depth === 0) {
          return index;
        }
      }

      index += 1;
    }
  }

  return null;
};

const skipSpace = (text: string, start: number) => {
  let index = start;

  while (index < text.length && /\s/u.test(text[index] ?? "")) {
    index += 1;
  }

  return index;
};

const group = (text: string, start: number, open: string, close: string) => {
  const from = skipSpace(text, start);

  if (text[from] !== open) {
    return null;
  }

  const end = closing(text, from, open, close);

  return end === null ? null : { from, end };
};

const schemaFields = (text: string, start: number) => {
  const generic = group(text, start, "<", ">");
  const empty = group(text, generic ? generic.end + 1 : start, "(", ")");

  if (!empty) {
    return null;
  }

  return group(text, empty.end + 1, "(", ")");
};

const dataFields = (text: string, start: number) => {
  const tag = group(text, start, "(", ")");

  return tag ? group(text, tag.end + 1, "<", ">") : null;
};

export const taggedErrorDeclarations = (text: string): Declaration[] =>
  [...text.matchAll(/\bTaggedError(?:Class)?\b/gu)].flatMap((match) => {
    const start = match.index + match[0].length;
    const fields = schemaFields(text, start) ?? dataFields(text, start);

    return fields
      ? [
          {
            line: lineAt(text, match.index),
            endLine: lineAt(text, fields.end),
            column: columnAt(text, match.index),
            fields: text.slice(fields.from + 1, fields.end),
          },
        ]
      : [];
  });

const namesMessage = (fields: string) =>
  /(?:^|[{,;\s])["']?message["']?\s*\??\s*:/u.test(fields);

const pinsFixedText = (fields: string) =>
  /\bmessage["']?\s*:\s*(?:\w+\.)?Literal\(/u.test(fields);

export const ruleDirectives = (text: string): Directive[] =>
  text.split("\n").flatMap((line, index) => {
    const at = line.indexOf(ruleName);

    return at !== -1 && /(?:oxlint|eslint)-disable/u.test(line.slice(0, at))
      ? [
          {
            line: index + 1,
            reasoned: /--\s*\S/u.test(line.slice(at + ruleName.length)),
          },
        ]
      : [];
  });

const readSource = (root: string, file: string) => {
  const full = path.join(root, file);
  const stat = fs.lstatSync(full, { throwIfNoEntry: false });

  if (stat === undefined || !stat.isFile() || stat.size > maxFileBytes) {
    return null;
  }

  return fs.readFileSync(full, "utf-8");
};

const ruleLevel = (config: string, rule: string) => {
  const escaped = rule.replaceAll(".", String.raw`\.`);

  const match = new RegExp(
    `["']${escaped}["']\\s*:\\s*\\[?\\s*["']?(error|warn|off|deny|allow|[012])\\b`,
    "u"
  ).exec(config);

  return match?.[1] ?? null;
};

const endingWith = (files: readonly string[], suffix: string) =>
  files.find((file) => file === suffix || file.endsWith(`/${suffix}`)) ?? null;

const adoption = (root: string) => {
  const files = trackedFiles(root, []);
  const lintConfig = files.find((file) => lintConfigNames.has(file)) ?? null;

  const configText =
    lintConfig === null ? "" : (readSource(root, lintConfig) ?? "");

  return {
    missingRules: [
      "name-each-step-with-gen",
      "one-tagged-error-per-reason",
      "option-inside-null-at-the-edge",
      "match-every-variant",
      "phases-are-variants-not-flags",
    ].filter(
      (name) => endingWith(files, `effect-style/rules/${name}.md`) === null
    ),
    preferEffectMatch: ruleLevel(
      configText,
      "anti-slop-effect/prefer-effect-match"
    ),
    skill: endingWith(files, "effect-style/SKILL.md"),
    lintConfig,
    oneTaggedErrorPerReason: {
      doc: endingWith(
        files,
        "effect-style/rules/one-tagged-error-per-reason.md"
      ),
      lint: ruleLevel(configText, ruleName),
    },
    matchEveryVariant: {
      doc: endingWith(files, "effect-style/rules/match-every-variant.md"),
      lint: ruleLevel(configText, matchRuleName),
    },
  };
};

interface Collected {
  readonly label: string;
  readonly root: string;
  readonly runtimeFiles: number;
  readonly skipped: readonly string[];
  readonly sources: readonly Source[];
}

const collect = (label: string): Collected => {
  const root = git(path.resolve(label), [
    "rev-parse",
    "--show-toplevel",
  ]).trim();

  const runtime = trackedFiles(root, runtimeSources).filter(
    (file) => !file.endsWith(".d.ts")
  );

  const skipped: string[] = [];
  const sources: Source[] = [];

  for (const file of runtime) {
    const text = readSource(root, file);

    if (text === null) {
      skipped.push(file);
    } else if (text.includes("TaggedError")) {
      sources.push({ file, text });
    }
  }

  return { label, root, runtimeFiles: runtime.length, skipped, sources };
};

interface Hit {
  readonly line: number;
  readonly column: number;
}

const lintMirror = (repos: readonly Collected[]) => {
  const mirror = fs.mkdtempSync(path.join(os.tmpdir(), "effect-style-audit-"));

  try {
    if (
      /(?:^|\/)(?:apps|packages)\//u.test(path.relative(ratStackRoot, mirror))
    ) {
      throw failure(
        `The temporary mirror ${mirror} sits under an apps or packages folder. The rule decides runtime source from that path segment, so its verdicts would be wrong. Fix: run with \`TMPDIR=$HOME/.cache\` or another neutral directory.`
      );
    }

    const config = path.join(mirror, "oxlint.json");
    fs.writeFileSync(
      config,
      JSON.stringify({
        categories: { correctness: "off" },
        jsPlugins: [
          {
            name: "rat-stack-patterns",
            specifier: path.join(
              ratStackRoot,
              "scripts/oxlint-plugin-patterns.ts"
            ),
          },
        ],
        plugins: [],
        rules: { [ruleName]: "error" },
      })
    );

    for (const [index, repo] of repos.entries()) {
      for (const source of repo.sources) {
        const target = path.join(mirror, "repos", String(index), source.file);
        fs.mkdirSync(path.dirname(target), { recursive: true });
        fs.writeFileSync(target, source.text);
      }
    }

    fs.mkdirSync(path.join(mirror, "repos"), { recursive: true });

    const result = spawnSync(
      path.join(ratStackRoot, "node_modules/.bin/oxlint"),
      [
        "-c",
        config,
        "--no-ignore",
        "--disable-nested-config",
        "--report-unused-disable-directives",
        "--threads=4",
        "--format",
        "json",
        path.join(mirror, "repos"),
      ],
      { cwd: ratStackRoot, encoding: "utf-8", maxBuffer: 256 * 1024 * 1024 }
    );

    const report = decodeReport(result.stdout ?? "");

    if (
      result.error ||
      (result.status !== 0 && result.status !== 1) ||
      Option.isNone(report)
    ) {
      throw failure(
        `The rat-stack oxlint dry run did not complete (status ${result.status}). The audit cannot tell violations from clean files without it. Fix: run \`pnpm install\` in rat-stack, then retry. ${result.stderr ?? ""}`.trim()
      );
    }

    const violations = new Map<string, Hit[]>();
    const unused = new Map<string, Set<number>>();

    for (const diagnostic of report.value.diagnostics) {
      const key = path.relative(
        path.join(mirror, "repos"),
        diagnostic.filename
      );

      const span = diagnostic.labels[0]?.span;

      if (!span) {
        continue;
      }

      if (diagnostic.code === ruleCode) {
        violations.set(key, [
          ...(violations.get(key) ?? []),
          { line: span.line, column: span.column },
        ]);
      } else if (diagnostic.message.startsWith("Unused")) {
        unused.set(key, (unused.get(key) ?? new Set()).add(span.line));
      }
    }

    return { violations, unused };
  } finally {
    fs.rmSync(mirror, { force: true, recursive: true });
  }
};

const covers = (declaration: Declaration, line: number) =>
  line >= declaration.line - 1 && line <= declaration.endLine;

const classify = (
  source: Source,
  violations: readonly Hit[],
  unusedLines: ReadonlySet<number>
): Finding[] => {
  const directives = ruleDirectives(source.text);

  const at = (kind: Finding["kind"], line: number, column = 1): Finding => ({
    kind,
    file: source.file,
    line,
    column,
  });

  const flagged = [
    ...violations.map((hit) => at("violation", hit.line, hit.column)),
    ...directives.map((directive) => {
      if (unusedLines.has(directive.line)) {
        return at("stale", directive.line);
      }

      return at(
        directive.reasoned ? "exception" : "unreasoned",
        directive.line
      );
    }),
  ];

  const candidates = taggedErrorDeclarations(source.text)
    .filter(
      (declaration) =>
        namesMessage(declaration.fields) &&
        !pinsFixedText(declaration.fields) &&
        !flagged.some((finding) => covers(declaration, finding.line))
    )
    .map((declaration) =>
      at("candidate", declaration.line, declaration.column)
    );

  return [...flagged, ...candidates];
};

export const audit = (labels: readonly string[]): RepoAudit[] => {
  const repos = labels.map(collect);
  const { violations, unused } = lintMirror(repos);

  return repos.map((repo, index) => ({
    repo: repo.label,
    revision:
      git(repo.root, ["rev-parse", "--revs-only", "HEAD"]).trim() || null,
    modified:
      git(repo.root, [
        "status",
        "--porcelain",
        "--untracked-files=no",
        "--ignore-submodules=all",
      ]).length > 0,
    ...adoption(repo.root),
    runtimeFiles: repo.runtimeFiles,
    taggedErrorFiles: repo.sources.length,
    skipped: repo.skipped,
    findings: repo.sources
      .flatMap((source) => {
        const key = path.join(String(index), source.file);

        return classify(
          source,
          violations.get(key) ?? [],
          unused.get(key) ?? new Set()
        );
      })
      .toSorted(
        (left, right) =>
          left.kind.localeCompare(right.kind) ||
          left.file.localeCompare(right.file) ||
          left.line - right.line
      ),
  }));
};

const fixes: Record<Finding["kind"], string> = {
  violation:
    "split each reason into its own tagged error with typed fields and a `get message()`, or pin one text with `Schema.Literal(TEXT)`",
  exception: "none; keep the reason current",
  unreasoned: `add \`-- <why this error stays opaque>\` after \`${ruleName}\``,
  stale: "delete the directive; it suppresses nothing",
  candidate:
    "review by hand: a stored `message` beside other fields, or in `Data.TaggedError` or `TaggedErrorClass`, escapes the rule; build the text in `get message()` from typed fields",
};

const describeRule = (name: string, rule: RuleAdoption, lint: string) => {
  const ok = rule.doc !== null && rule.lint === "error";
  const doc = rule.doc ?? "doc missing";
  const level = `${lint}=${rule.lint ?? "unset"}`;

  return `  ${ok ? "ok  " : "gap "} rule       ${name}: ${doc}; ${level}`;
};

const render = (result: RepoAudit) => {
  const count = (kind: Finding["kind"]) =>
    result.findings.filter((finding) => finding.kind === kind).length;

  const kinds = [...new Set(result.findings.map((finding) => finding.kind))];

  return [
    `effect-style audit: ${result.repo} (${result.revision ?? "unborn"}${result.modified ? ", tracked edits" : ""})`,
    `       missing rules    ${result.missingRules.join(", ") || "none"}`,
    `       anti-slop-effect/prefer-effect-match=${result.preferEffectMatch ?? "unset"}`,
    `  ${result.skill === null ? "gap " : "ok  "} skill      ${result.skill ?? "effect-style/SKILL.md not tracked. Fix: copy rat-stack `skills/effect-style/`"}`,
    describeRule(
      "one-tagged-error-per-reason",
      result.oneTaggedErrorPerReason,
      ruleName
    ),
    describeRule(
      "match-every-variant",
      result.matchEveryVariant,
      matchRuleName
    ),
    `       lint config ${result.lintConfig ?? "none tracked at the root"}`,
    `       dry run    ${result.runtimeFiles} runtime files, ${result.taggedErrorFiles} with TaggedError${result.skipped.length > 0 ? `, ${result.skipped.length} skipped (symlink, missing or over 1 MiB)` : ""}`,
    ...result.findings.map(
      (finding) =>
        `  ${finding.kind.padEnd(10)} ${finding.file}:${finding.line}:${finding.column}`
    ),
    `       total      ${count("violation")} violations, ${count("exception")} exceptions, ${count("unreasoned")} unreasoned, ${count("stale")} stale, ${count("candidate")} candidates`,
    ...kinds.map((kind) => `       fix ${kind}: ${fixes[kind]}`),
  ].join("\n");
};

const usage =
  "Usage: node scripts/effect-style-audit.ts [--json] <repository>...\n";

const main = () => {
  const { values, positionals } = parseArgs({
    options: { json: { type: "boolean", default: false } },
    allowPositionals: true,
  });

  if (positionals.length === 0) {
    process.stderr.write(
      `No repository given. The audit needs at least one local Git checkout to read. Fix: run \`node scripts/effect-style-audit.ts ../my-app\`.\n${usage}`
    );
    process.exitCode = 2;

    return;
  }

  const results = audit(positionals);

  process.stdout.write(
    values.json
      ? results.map((result) => `${JSON.stringify(result)}\n`).join("")
      : `${results.map(render).join("\n\n")}\n`
  );

  if (
    results.some((result) =>
      result.findings.some((finding) => finding.kind === "violation")
    )
  ) {
    process.exitCode = 1;
  }
};

if (import.meta.main) {
  try {
    main();
  } catch (error) {
    process.stderr.write(
      `${error instanceof Error ? error.message : String(error)}\n`
    );
    process.exitCode = 2;
  }
}
