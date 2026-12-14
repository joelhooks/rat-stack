// @effect-diagnostics-next-line nodeBuiltinImport:off -- This read-only audit CLI runs git and the pinned oxlint binary as child processes.
import { spawnSync } from "node:child_process";
// @effect-diagnostics-next-line nodeBuiltinImport:off -- This read-only audit CLI reads tracked files and writes only a temporary lint mirror.
import fs from "node:fs";
import os from "node:os";
// @effect-diagnostics-next-line nodeBuiltinImport:off -- This audit CLI resolves repository and mirror paths.
import path from "node:path";
import { parseArgs } from "node:util";

import { Option, Schema } from "effect";

import { ruleName } from "./effect-style-candidates.ts";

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
        severity: Schema.String,
        filename: Schema.String,
        labels: Schema.Array(
          Schema.Struct({
            span: Schema.Struct({
              line: Schema.Int,
              column: Schema.Int,
              offset: Schema.Int,
              length: Schema.Int,
            }),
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
  readonly sendFeedback: string | null;
  readonly runtimeFiles: number;
  readonly taggedErrorFiles: number;
  readonly skipped: readonly string[];
  readonly findings: readonly Finding[];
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

const feedbackToolName = /["'`]send_feedback["'`]/u;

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
  readonly sendFeedback: string | null;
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
  let sendFeedback: string | null = null;

  for (const file of runtime) {
    const text = readSource(root, file);

    if (text === null) {
      skipped.push(file);
      continue;
    }

    if (sendFeedback === null && feedbackToolName.test(text)) {
      sendFeedback = file;
    }

    if (text.includes("TaggedError")) {
      sources.push({ file, text });
    }
  }

  return {
    label,
    root,
    runtimeFiles: runtime.length,
    sendFeedback,
    skipped,
    sources,
  };
};

type Diagnostic = (typeof OxlintReport.Type)["diagnostics"][number];

const findingKind = (
  diagnostic: Diagnostic,
  offset: number,
  unused: readonly Diagnostic[]
): Finding["kind"] | undefined => {
  if (diagnostic.code === ruleCode) {
    return "violation";
  }

  if (diagnostic.code === "effect-style-audit(stored-message)") {
    return "candidate";
  }

  if (diagnostic.code !== "effect-style-audit(directive)") {
    return undefined;
  }

  const stale = unused.some(
    (other) =>
      other.filename === diagnostic.filename &&
      other.labels.some(
        ({ span }) =>
          span.offset <= offset && offset < span.offset + span.length
      )
  );

  if (stale) {
    return "stale";
  }

  return diagnostic.message === "exception" ? "exception" : "unreasoned";
};

const collectFindings = (
  report: typeof OxlintReport.Type,
  mirror: string,
  repos: readonly Collected[]
) => {
  const hits = new Map<string, Finding[]>();

  const unused = report.diagnostics.filter((item) =>
    item.message.startsWith("Unused")
  );

  for (const diagnostic of report.diagnostics) {
    const key = path.relative(path.join(mirror, "repos"), diagnostic.filename);
    const span = diagnostic.labels[0]?.span;
    const [index, ...parts] = key.split(path.sep);
    const file = parts.join("/");
    const kind = span && findingKind(diagnostic, span.offset, unused);

    if (span && kind) {
      hits.set(key, [
        ...(hits.get(key) ?? []),
        { kind, file, line: span.line, column: span.column },
      ]);
    } else if (diagnostic.severity === "error") {
      throw failure(
        `Oxlint could not check ${repos[Number(index)]?.label ?? ""}/${file}:${span?.line ?? 1}. The audit is incomplete. Fix: repair the reported source and rerun \`node scripts/effect-style-audit.ts\`. ${diagnostic.message}`
      );
    }
  }

  return hits;
};

const lintMirror = (repos: readonly Collected[]) => {
  if (repos.every((repo) => repo.sources.length === 0)) {
    return new Map<string, Finding[]>();
  }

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
          {
            name: "effect-style-audit",
            specifier: path.join(
              ratStackRoot,
              "scripts/effect-style-candidates.ts"
            ),
          },
        ],
        plugins: [],
        rules: {
          [ruleName]: "error",
          "effect-style-audit/stored-message": "warn",
          "effect-style-audit/directive": "warn",
        },
      })
    );

    for (const [index, repo] of repos.entries()) {
      for (const source of repo.sources) {
        const target = path.join(mirror, "repos", String(index), source.file);
        fs.mkdirSync(path.dirname(target), { recursive: true });
        fs.writeFileSync(target, source.text);
      }
    }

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

    return collectFindings(report.value, mirror, repos);
  } finally {
    fs.rmSync(mirror, { force: true, recursive: true });
  }
};

export const audit = (labels: readonly string[]): RepoAudit[] => {
  const repos = labels.map(collect);
  const hits = lintMirror(repos);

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
    sendFeedback: repo.sendFeedback,
    runtimeFiles: repo.runtimeFiles,
    taggedErrorFiles: repo.sources.length,
    skipped: repo.skipped,
    findings: repo.sources
      .flatMap(
        (source) => hits.get(path.join(String(index), source.file)) ?? []
      )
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
    `  ${result.sendFeedback === null ? "gap " : "seen"} feedback   ${result.sendFeedback === null ? "no `send_feedback` name in tracked runtime sources. Fix: follow rat-stack `skills/rat-stack-mode/principles/every-app-takes-agent-feedback.md`" : `\`send_feedback\` named in ${result.sendFeedback}; registration on MCP and HTTP is not checked`}`,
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
