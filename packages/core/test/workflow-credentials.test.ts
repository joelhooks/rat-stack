// @effect-diagnostics nodeBuiltinImport:off -- This test reads the repository's GitHub workflow files from disk.
import { globSync, readFileSync } from "node:fs";
import path from "node:path";

import { Schema } from "effect";
import { describe, expect, it } from "vitest";
import { parse } from "yaml";

import { fenceMessage } from "./fixtures/fence-message.js";

const repoRoot = path.resolve(import.meta.dirname, "../../..");

const pullRequestSecrets = new Set([
  "TURBO_READER_TOKEN",
  "TURBO_REMOTE_CACHE_SIGNATURE_KEY",
]);

const ci = ".github/workflows/ci.yml";

const nightly = ".github/workflows/main-uncached-nightly.yml";

const publish = ".github/workflows/ratstack-publish.yml";

const writerEnvironmentName = "turbo-cache-writer";

const mainPushTerms = [
  "github.event_name == 'push'",
  "github.ref == 'refs/heads/main'",
];

const mainOnlyPush = JSON.stringify({ branches: ["main"] });

const JsonRecord = Schema.Record(Schema.String, Schema.Json);

const JsonList = Schema.Array(Schema.Json);

const Condition = Schema.optional(
  Schema.Union([Schema.String, Schema.Boolean])
);

const Step = Schema.Struct({
  env: Schema.optional(JsonRecord),
  uses: Schema.optional(Schema.String),
});

const Job = Schema.Struct({
  env: Schema.optional(JsonRecord),
  environment: Schema.optional(Schema.Json),
  if: Condition,
  permissions: Schema.optional(Schema.Json),
  secrets: Schema.optional(Schema.Json),
  steps: Schema.optional(Schema.Array(Step)),
  uses: Schema.optional(Schema.String),
  with: Schema.optional(JsonRecord),
});

const Workflow = Schema.Struct({
  env: Schema.optional(JsonRecord),
  jobs: Schema.Record(Schema.String, JsonRecord),
  on: Schema.Json,
  permissions: Schema.optional(Schema.Json),
});

type Json = Schema.Json;

type JobCondition = (typeof Job.Type)["if"];

const decodeWorkflow = Schema.decodeUnknownSync(Workflow);

const decodeJob = Schema.decodeUnknownSync(Job);

const isString = Schema.is(Schema.String);

const isList = Schema.is(JsonList);

const isRecord = Schema.is(JsonRecord);

const pinned =
  /^(?:\.\/|docker:\/\/[^@]+@sha256:[0-9a-f]{64}$|[\w.-]+\/[\w./-]+@[0-9a-f]{40}$)/u;

const openExpression = `\${{`;

const closeExpression = "}}";

const secretsContext = /(?<![\w.])secrets\b/giu;

const namedSecret =
  /^\s*(?:\.\s*(?<dotted>[a-z_][a-z0-9_-]*)|\[\s*['"](?<quoted>[a-z_][a-z0-9_-]*)['"]\s*\])/iu;

const remoteWrite = /remote:\s*r?w/iu;

interface Expression {
  readonly closed: boolean;
  readonly text: string;
}

const closingIndex = (text: string, start: number) => {
  let quoted = false;

  for (let index = start; index < text.length; index += 1) {
    const char = text[index];

    if (char === "'" && quoted && text[index + 1] === "'") {
      index += 1;
    } else if (char === "'") {
      quoted = !quoted;
    } else if (!quoted && text.startsWith(closeExpression, index)) {
      return index;
    }
  }

  return -1;
};

const scanExpressions = (text: string): readonly Expression[] => {
  const found: Expression[] = [];
  let open = text.indexOf(openExpression);

  while (open !== -1) {
    const start = open + openExpression.length;
    const end = closingIndex(text, start);

    if (end === -1) {
      return [...found, { closed: false, text: text.slice(start) }];
    }

    found.push({ closed: true, text: text.slice(start, end) });
    open = text.indexOf(openExpression, end + closeExpression.length);
  }

  return found;
};

const expressionsIn = (value: Json, key = ""): readonly Expression[] => {
  if (isString(value)) {
    const bodies = scanExpressions(value);

    return key === "if" ? [{ closed: true, text: value }, ...bodies] : bodies;
  }

  if (isList(value)) {
    return value.flatMap((item) => expressionsIn(item));
  }

  if (isRecord(value)) {
    return Object.entries(value).flatMap(([name, item]) =>
      expressionsIn(item, name)
    );
  }

  return key === "if" ? [{ closed: true, text: String(value) }] : [];
};

interface SecretUse {
  readonly dynamic: boolean;
  readonly names: readonly string[];
  readonly unterminated: boolean;
}

const secretUse = (value: Json): SecretUse => {
  const names: string[] = [];
  let dynamic = false;
  let unterminated = false;

  for (const { closed, text } of expressionsIn(value)) {
    unterminated ||= !closed;

    for (const match of text.matchAll(secretsContext)) {
      const rest = text.slice(match.index + match[0].length);
      const named = namedSecret.exec(rest)?.groups;
      const name = named?.dotted ?? named?.quoted;

      if (name === undefined) {
        dynamic = true;
      } else {
        names.push(name.toUpperCase());
      }
    }
  }

  return { dynamic, names, unterminated };
};

const touchesSecrets = (value: Json) => {
  const use = secretUse(value);

  return use.dynamic || use.unterminated || use.names.length > 0;
};

const outsidePullRequestAllowlist = (use: SecretUse) =>
  use.names.filter((name) => !pullRequestSecrets.has(name));

const eventsOf = (on: Json): readonly string[] => {
  if (isString(on)) {
    return [on];
  }

  if (isList(on)) {
    return on.filter(isString);
  }

  return isRecord(on) ? Object.keys(on) : [];
};

const pushFilter = (on: Json) =>
  isRecord(on) ? JSON.stringify(on.push ?? null) : "null";

const isMainPushGuard = (condition: JobCondition) => {
  const raw = String(condition ?? "").trim();

  const unwrapped =
    raw.startsWith(openExpression) && raw.endsWith(closeExpression)
      ? raw.slice(openExpression.length, -closeExpression.length)
      : raw;

  if (
    unwrapped.includes(openExpression) ||
    unwrapped.includes(closeExpression)
  ) {
    return false;
  }

  const text = unwrapped
    .replaceAll(/\s+/gu, " ")
    .replaceAll('"', "'")
    .toLowerCase();

  if (text.includes("||") || text.includes("!")) {
    return false;
  }

  const terms = text.split("&&").map((term) => term.trim());

  return (
    terms.length === mainPushTerms.length &&
    mainPushTerms.every((term) => terms.includes(term))
  );
};

const readOnlyPermissions = (permissions: Json | undefined) =>
  permissions === undefined ||
  (isRecord(permissions) &&
    Object.entries(permissions).every(
      ([scope, level]) =>
        (scope === "contents" && level === "read") || level === "none"
    ));

const isNpmPublish = (
  file: string,
  jobName: string,
  job: typeof Job.Type,
  on: Json
) =>
  file === publish &&
  jobName === "publish" &&
  job.environment === "npm" &&
  JSON.stringify(on) === JSON.stringify({ push: { tags: ["ratstack-v*"] } }) &&
  isRecord(job.permissions) &&
  Object.keys(job.permissions).length === 2 &&
  job.permissions.contents === "read" &&
  job.permissions["id-token"] === "write";

const isWriterJob = (
  file: string,
  jobName: string,
  job: typeof Job.Type,
  on: Json
) => {
  if (file === ci && jobName === "main") {
    return pushFilter(on) === mainOnlyPush && isMainPushGuard(job.if);
  }

  const events = eventsOf(on);

  return (
    file === nightly &&
    jobName === "checks" &&
    events.length > 0 &&
    events.every(
      (event) => event === "schedule" || event === "workflow_dispatch"
    ) &&
    job.if === "github.ref == 'refs/heads/main'"
  );
};

const envSecretFailures = (
  file: string,
  scope: string,
  env: typeof JsonRecord.Type | undefined
) =>
  Object.entries(env ?? {}).flatMap(([name, value]) =>
    touchesSecrets(value)
      ? [
          `${file} gives \`${name}\` from secrets in ${scope} env. Every step of the job, including installed dependencies and pull request code, can read it. Fix: move \`${name}\` into the \`env\` of the one step that needs it.`,
        ]
      : []
  );

const usesWriterEnvironment = (environment: Json | undefined) => {
  const name = isRecord(environment) ? environment.name : environment;

  return isString(name) && name.toLowerCase() === writerEnvironmentName;
};

const referencesWriter = (value: Json) =>
  secretUse(value).names.includes("TURBO_TOKEN");

const turboRun = /^pnpm[ \t]+turbo[ \t]+run(?:[ \t]+[\w./:=@-]+)+$/u;

const isTurboWriterStep = ({ env, ...step }: typeof JsonRecord.Type) =>
  isString(step.run) &&
  turboRun.test(step.run.trim()) &&
  step.uses === undefined &&
  !referencesWriter(step) &&
  isRecord(env) &&
  Object.entries(env).every(
    ([key, value]) => key === "TURBO_TOKEN" || !referencesWriter(value)
  );

const writerTokenFailures = (
  where: string,
  { steps, ...job }: typeof JsonRecord.Type
) => {
  const failures: string[] = [];

  const misplaced = (location: string) =>
    `${where} ${location} references \`secrets.TURBO_TOKEN\`. Only one Turbo invocation may receive the cache writer. Fix: put \`TURBO_TOKEN\` only in the step env for a single \`pnpm turbo run\` command.`;

  if (referencesWriter(job)) {
    failures.push(misplaced("outside its steps"));
  }

  let found = false;

  for (const [index, step] of (isList(steps) ? steps : []).entries()) {
    if (!isRecord(step) || !referencesWriter(step)) {
      continue;
    }

    if (!found && isTurboWriterStep(step)) {
      found = true;
      continue;
    }

    const label = isString(step.name) ? step.name : String(index + 1);

    failures.push(misplaced(`step \`${label}\``));
  }

  return failures;
};

const jobCredentialFailures = (
  file: string,
  jobName: string,
  raw: typeof JsonRecord.Type,
  job: typeof Job.Type,
  workflow: typeof Workflow.Type
) => {
  const failures: string[] = [];
  const use = secretUse(raw);
  const where = `${file} job ${jobName}`;
  const writer = isWriterJob(file, jobName, job, workflow.on);
  const privilegedNames = new Set(outsidePullRequestAllowlist(use));

  if (
    writer &&
    use.names.includes("TURBO_TOKEN") &&
    !usesWriterEnvironment(job.environment)
  ) {
    failures.push(
      `${where} requires \`environment: turbo-cache-writer\`. The Environment restricts the writer secret to the main branch. Fix: use \`environment: turbo-cache-writer\` on both main writers.`
    );
  }

  for (const name of privilegedNames) {
    if (writer && name === "TURBO_TOKEN") {
      failures.push(...writerTokenFailures(where, raw));
      continue;
    }

    failures.push(
      `${where} references \`secrets.${name}\`. The only secret allowed beyond the two reader secrets is \`TURBO_TOKEN\` on the main CI and nightly writers. Fix: remove \`secrets.${name}\` or use \`TURBO_READER_TOKEN\` and \`TURBO_REMOTE_CACHE_SIGNATURE_KEY\` for cache reads.`
    );
  }

  if (use.dynamic) {
    failures.push(
      `${where} reads the secrets context dynamically. An index such as \`toJSON(secrets)\` or \`secrets[expr]\` can reach the writer token, and its target can't be checked. Fix: name each secret literally, as in \`secrets.TURBO_READER_TOKEN\`.`
    );
  }

  if (use.unterminated) {
    failures.push(
      `${where} has an expression that opens with \`\${{\` and never closes. Its secret references can't be read, so the check fails closed. Fix: close the expression with \`}}\`.`
    );
  }

  if (job.secrets !== undefined) {
    failures.push(
      `${where} passes secrets to a called workflow. The called workflow could receive the cache writer. Fix: remove \`secrets:\` from \`${jobName}\`.`
    );
  }

  if (job.uses !== undefined && job.with !== undefined) {
    failures.push(
      `${where} passes inputs to a called workflow. The called workflow can forward them outside the checked job. Fix: remove \`with:\` from \`${jobName}\`.`
    );
  }

  if (
    !readOnlyPermissions(job.permissions) &&
    !isNpmPublish(file, jobName, job, workflow.on)
  ) {
    failures.push(
      `${where} widens its token permissions to ${JSON.stringify(job.permissions)}. Only npm publishing needs an identity token. Fix: inherit \`permissions: { contents: read }\` in \`${jobName}\`.`
    );
  }

  if (writer) {
    return failures;
  }

  if (usesWriterEnvironment(job.environment)) {
    failures.push(
      `${where} requests the cache writer environment outside a main writer job. Only main CI and the nightly can use it. Fix: remove \`environment: turbo-cache-writer\` from \`${jobName}\`.`
    );
  }

  const turboCache = [
    workflow.env,
    job.env,
    ...(job.steps ?? []).map((step) => step.env),
  ]
    .flatMap((env) => Object.entries(env ?? {}))
    .flatMap(([name, value]) =>
      name.toUpperCase() === "TURBO_CACHE" ? [JSON.stringify(value)] : []
    );

  for (const value of turboCache.filter((cache) => remoteWrite.test(cache))) {
    failures.push(
      `${where} sets \`TURBO_CACHE\` to ${value}. Only the two main jobs may upload artifacts. Fix: set \`TURBO_CACHE: local:rw,remote:r\` in \`${jobName}\`.`
    );
  }

  return failures;
};

const auditWorkflow = (file: string, source: string) => {
  const workflow = decodeWorkflow(parse(source));

  const failures: string[] = [];

  if (
    JSON.stringify(workflow.permissions) !==
    JSON.stringify({ contents: "read" })
  ) {
    failures.push(
      `${file} sets top-level permissions to ${JSON.stringify(workflow.permissions ?? null)}. A wider default token lets every job write to the repository. Fix: set \`permissions: { contents: read }\` at the top of \`${file}\` and grant more inside the one job that needs it.`
    );
  }

  failures.push(...envSecretFailures(file, "workflow-level", workflow.env));

  for (const [jobName, raw] of Object.entries(workflow.jobs)) {
    const job = decodeJob(raw);

    const uses = [
      ...(job.uses === undefined ? [] : [job.uses]),
      ...(job.steps ?? []).flatMap((step) =>
        step.uses === undefined ? [] : [step.uses]
      ),
    ];

    for (const ref of uses.filter((value) => !pinned.test(value))) {
      failures.push(
        `${file} job ${jobName} uses \`${ref}\`, which is not pinned to a commit. Whoever controls that tag or branch can move it to new code that runs with this job's token. Fix: replace the ref with its full 40-character commit SHA and keep the tag in a trailing \`# vX\` comment.`
      );
    }

    failures.push(
      ...envSecretFailures(file, `job ${jobName}`, job.env),
      ...jobCredentialFailures(file, jobName, raw, job, workflow)
    );
  }

  return failures;
};

const workflowFiles = globSync(".github/workflows/*.{yml,yaml}", {
  cwd: repoRoot,
}).toSorted();

const sourceOf = (file: string) =>
  readFileSync(path.join(repoRoot, file), "utf-8");

const plant = (file: string, from: string, to: string) => {
  const source = sourceOf(file);

  expect(source).toContain(from);

  return auditWorkflow(file, source.replace(from, to));
};

const expression = (body: string) => `\${{ ${body} }}`;

const reusable = (job: string) =>
  `on:\n  pull_request:\npermissions:\n  contents: read\njobs:\n  call:\n${job}`;

const calledWorkflow =
  "joelhooks/rat-stack/.github/workflows/x.yml@11d5960a326750d5838078e36cf38b85af677262";

const readerLine = `TURBO_TOKEN: ${expression("secrets.TURBO_READER_TOKEN")}`;

const writerLine = `TURBO_TOKEN: ${expression("secrets.TURBO_TOKEN")}`;

const mainGuard =
  "if: github.event_name == 'push' && github.ref == 'refs/heads/main'";

const writerFailure = "references `secrets.TURBO_TOKEN`";

const writerEnvironment = "    environment: turbo-cache-writer\n";

const nightlyGuard = "    if: github.ref == 'refs/heads/main'\n";

const expectFenceMessages = (failures: readonly string[]) => {
  for (const failure of failures) {
    expect(fenceMessage(failure), failure).toBeDefined();
  }
};

describe("GitHub workflow credentials", () => {
  it("finds the repository's workflows", () => {
    expect(workflowFiles).toContain(ci);
    expect(workflowFiles).toContain(nightly);
  });

  it.each(workflowFiles)(
    "%s limits cache writers to protected main jobs",
    (file) => {
      const failures = auditWorkflow(file, sourceOf(file));

      expectFenceMessages(failures);
      expect(failures).toStrictEqual([]);
    }
  );

  it.each([
    {
      name: "the writer token moved to dependency installation",
      file: nightly,
      replace: sourceOf(nightly)
        .replace(writerLine, readerLine)
        .replace(
          "      - name: Install dependencies\n",
          `      - name: Install dependencies\n        env:\n          ${writerLine}\n`
        ),
      fails: "step `Install dependencies` references `secrets.TURBO_TOKEN`",
    },
    {
      name: "a step that runs another command alongside Turbo",
      file: nightly,
      from: "run: pnpm turbo run",
      to: "run: pnpm install && pnpm turbo run",
      fails:
        "step `Check and test without cache reads` references `secrets.TURBO_TOKEN`",
    },
    {
      name: "an action input that also receives the writer",
      file: nightly,
      from: "          ref: main\n",
      to: `          ref: main\n          token: ${expression("secrets['TURBO_TOKEN']")}\n`,
      fails: "step `Check out main` references `secrets.TURBO_TOKEN`",
    },
    {
      name: "a second Turbo invocation with the writer token",
      file: nightly,
      from: "      - name: Report Turbo cache story\n",
      to: `      - name: Another build\n        run: pnpm turbo run build\n        env:\n          ${writerLine}\n      - name: Report Turbo cache story\n`,
      fails: "step `Another build` references `secrets.TURBO_TOKEN`",
    },
    {
      name: "the writer token passed to another variable on the Turbo step",
      file: nightly,
      from: writerLine,
      to: `${writerLine}\n          EXTRA: ${expression("secrets.TURBO_TOKEN")}`,
      fails:
        "step `Check and test without cache reads` references `secrets.TURBO_TOKEN`",
    },
    {
      name: "the writer environment requested by name on a cold clone",
      file: nightly,
      from: "  cold-clone:\n",
      to: "  cold-clone:\n    environment: { name: turbo-cache-writer }\n",
      fails: "requests the cache writer environment",
    },
    {
      name: "an unrelated secret on a guarded main push",
      file: ci,
      replace: `on:\n  push:\n    branches: [main]\npermissions:\n  contents: read\njobs:\n  build:\n    ${mainGuard}\n    runs-on: ubuntu-latest\n    steps:\n      - run: echo\n        env:\n          KEY: ${expression("secrets.EXAMPLE_TOKEN")}\n`,
      fails: "Fix: remove `secrets.EXAMPLE_TOKEN`",
    },
    {
      name: "a main writer without the protected environment",
      file: ci,
      from: writerEnvironment,
      to: "",
      fails: "requires `environment: turbo-cache-writer`",
    },
    {
      name: "a nightly writer with another environment",
      file: nightly,
      from: writerEnvironment,
      to: "    environment: preview\n",
      fails: "requires `environment: turbo-cache-writer`",
    },
    {
      name: "a nightly dispatch from any ref despite checking out main",
      file: nightly,
      from: nightlyGuard,
      to: "",
      fails: writerFailure,
    },
    {
      name: "a nightly guard that allows every manual start",
      file: nightly,
      from: nightlyGuard,
      to: "    if: github.ref == 'refs/heads/main' || github.event_name == 'workflow_dispatch'\n",
      fails: writerFailure,
    },
    {
      name: "another event on the nightly writer",
      file: nightly,
      from: "  workflow_dispatch:\n",
      to: "  workflow_dispatch:\n  pull_request_target:\n",
      fails: writerFailure,
    },
    {
      name: "a manual job with a computed secret",
      file: nightly,
      from: "        run: bash scripts/acceptance-cold-clone.sh",
      to: `          KEY: ${expression("secrets[inputs.key]")}\n        run: bash scripts/acceptance-cold-clone.sh`,
      fails: "reads the secrets context dynamically",
    },
    {
      name: "a writer in an unrelated manual workflow",
      file: ".github/workflows/manual.yml",
      replace: `on: workflow_dispatch\npermissions:\n  contents: read\njobs:\n  checks:\n${nightlyGuard}${writerEnvironment}    runs-on: ubuntu-latest\n    steps:\n      - run: pnpm turbo run build --summarize\n        env:\n          ${writerLine}\n`,
      fails: writerFailure,
    },
    {
      name: "a dispatch job that widens its token",
      file: nightly,
      from: "  cold-clone:\n",
      to: "  cold-clone:\n    permissions: write-all\n",
      fails: "widens its token permissions",
    },
    {
      name: "an npm identity token outside the release tag trigger",
      file: publish,
      from: '    tags: ["ratstack-v*"]',
      to: "    branches: [release]",
      fails: "widens its token permissions",
    },
    {
      name: "a write-all default token",
      file: ci,
      from: "permissions:\n  contents: read\n",
      to: "permissions: write-all\n",
      fails: "sets top-level permissions",
    },
    {
      name: "a pull request job that widens its token",
      file: ci,
      from: "  checks:\n    if: github.event_name == 'pull_request'\n",
      to: "  checks:\n    if: github.event_name == 'pull_request'\n    permissions:\n      contents: write\n",
      fails: "widens its token permissions",
    },
    {
      name: "an action pinned to a tag",
      file: ci,
      from: "actions/checkout@11d5960a326750d5838078e36cf38b85af677262",
      to: "actions/checkout@v4",
      fails: "`actions/checkout@v4`, which is not pinned",
    },
    {
      name: "a secret in job env",
      file: ci,
      from: "      TURBO_RUN_SUMMARY:",
      to: `      ${readerLine}\n      TURBO_RUN_SUMMARY:`,
      fails: "gives `TURBO_TOKEN` from secrets in job checks env",
    },
    {
      name: "a secret in workflow env",
      file: ci,
      from: "jobs:\n",
      to: `env:\n  KEY: ${expression("secrets.TURBO_REMOTE_CACHE_SIGNATURE_KEY")}\njobs:\n`,
      fails: "gives `KEY` from secrets in workflow-level env",
    },
    {
      name: "a secret in job env of a workflow that never runs on pull requests",
      file: nightly,
      from: '      TURBO_RUN_SUMMARY: "true"\n',
      to: `      TURBO_RUN_SUMMARY: "true"\n      ${writerLine}\n`,
      fails: "gives `TURBO_TOKEN` from secrets in job checks env",
    },
    {
      name: "the writer token on the pull request step",
      file: ci,
      from: readerLine,
      to: writerLine,
      fails: writerFailure,
    },
    {
      name: "a lower-case writer reference",
      file: ci,
      from: readerLine,
      to: `TURBO_TOKEN: ${expression("secrets.turbo_token")}`,
      fails: writerFailure,
    },
    {
      name: "an upper-case secrets context",
      file: ci,
      from: readerLine,
      to: `TURBO_TOKEN: ${expression("SECRETS.TURBO_TOKEN")}`,
      fails: writerFailure,
    },
    {
      name: "a quoted index of the writer",
      file: ci,
      from: readerLine,
      to: `TURBO_TOKEN: ${expression("secrets['TURBO_TOKEN']")}`,
      fails: writerFailure,
    },
    {
      name: "a computed index",
      file: ci,
      from: readerLine,
      to: `TURBO_TOKEN: ${expression("secrets[format('TURBO_{0}', 'TOKEN')]")}`,
      fails: "reads the secrets context dynamically",
    },
    {
      name: "every secret serialized in a run script",
      file: ci,
      from: "run: pnpm sources:fetch\n      # 6882060",
      to: `run: echo '${expression("toJson( secrets )")}'\n      # 6882060`,
      fails: "reads the secrets context dynamically",
    },
    {
      name: "an unlisted secret passed through a step input",
      file: ci,
      from: "          fetch-depth: 0\n      - name: Use Node.js 24.22.3\n",
      to: `          fetch-depth: 0\n          token: ${expression("secrets.DEPLOY_KEY")}\n      - name: Use Node.js 24.22.3\n`,
      fails: "references `secrets.DEPLOY_KEY`",
    },
    {
      name: "a reader-or-writer expression that falls back to the writer",
      file: ci,
      from: readerLine,
      to: `TURBO_TOKEN: ${expression("github.event_name == 'pull_request' && secrets.TURBO_READER_TOKEN || secrets.TURBO_TOKEN")}`,
      fails: writerFailure,
    },
    {
      name: "a pull request job that writes to the remote cache",
      file: ci,
      from: "TURBO_CACHE: local:rw,remote:r\n",
      to: "TURBO_CACHE: local:rw,remote:rw\n",
      fails: 'sets `TURBO_CACHE` to "local:rw,remote:rw"',
    },
    {
      name: "a writer job without a guard",
      file: ci,
      from: `  main:\n    ${mainGuard}\n`,
      to: "  main:\n",
      fails: writerFailure,
    },
    {
      name: "a writer job guarded only by the push event",
      file: ci,
      from: `  main:\n    ${mainGuard}\n`,
      to: "  main:\n    if: github.event_name == 'push'\n",
      fails: writerFailure,
    },
    {
      name: "a writer guard that also admits pull requests",
      file: ci,
      from: `  main:\n    ${mainGuard}\n`,
      to: `  main:\n    ${mainGuard} || github.event_name == 'pull_request'\n`,
      fails: writerFailure,
    },
    {
      name: "a guard with a partial interpolation, which is always truthy",
      file: ci,
      from: `  main:\n    ${mainGuard}\n`,
      to: `  main:\n    if: ${expression("success()")} && github.event_name == 'push' && github.ref == 'refs/heads/main'\n`,
      fails: writerFailure,
    },
    {
      name: "a guard between two interpolations that look like one wrapper",
      file: ci,
      from: `  main:\n    ${mainGuard}\n`,
      to: `  main:\n    if: ${expression("true")} && github.event_name == 'push' && github.ref == 'refs/heads/main' && ${expression("true")}\n`,
      fails: writerFailure,
    },
    {
      name: "a guard with an extra clause",
      file: ci,
      from: `  main:\n    ${mainGuard}\n`,
      to: `  main:\n    ${mainGuard} && always()\n`,
      fails: writerFailure,
    },
    {
      name: "a closing brace pair inside a string literal",
      file: ci,
      from: readerLine,
      to: `TURBO_TOKEN: ${expression("'}}' && secrets.TURBO_TOKEN")}`,
      fails: writerFailure,
    },
    {
      name: "a closing brace pair after an escaped quote",
      file: ci,
      from: readerLine,
      to: `TURBO_TOKEN: ${expression("'it''s }}' && secrets.TURBO_TOKEN")}`,
      fails: writerFailure,
    },
    {
      name: "an expression that never closes",
      file: ci,
      from: readerLine,
      to: `TURBO_TOKEN: ${openExpression} secrets.TURBO_READER_TOKEN`,
      fails: "never closes",
    },
    {
      name: "a remote-write cache in workflow env",
      file: ci,
      from: "jobs:\n",
      to: "env:\n  TURBO_CACHE: local:rw,remote:rw\njobs:\n",
      fails: 'sets `TURBO_CACHE` to "local:rw,remote:rw"',
    },
    {
      name: "a push trigger widened past main",
      file: ci,
      from: "    branches: [main]\n",
      to: "    branches: [main, 'worker/**']\n",
      fails: writerFailure,
    },
    {
      name: "a push-only workflow that hands every secret to a called workflow",
      file: ci,
      replace: `on:\n  push:\npermissions:\n  contents: read\njobs:\n  call:\n    uses: ${calledWorkflow}\n    secrets: inherit\n`,
      fails: "passes secrets to a called workflow",
    },
    {
      name: "an unguarded writer job in a workflow that only runs on main pushes",
      file: ci,
      replace: `on:\n  push:\n    branches: [main]\npermissions:\n  contents: read\njobs:\n  build:\n    runs-on: ubuntu-latest\n    steps:\n      - run: echo\n        env:\n          ${writerLine}\n`,
      fails: writerFailure,
    },
    {
      name: "a called workflow that inherits every secret",
      file: ci,
      replace: reusable(`    uses: ${calledWorkflow}\n    secrets: inherit\n`),
      fails: "passes secrets to a called workflow",
    },
    {
      name: "a called workflow given an explicit secret map",
      file: ci,
      replace: reusable(
        `    uses: ${calledWorkflow}\n    secrets:\n      token: ${expression("secrets.TURBO_TOKEN")}\n`
      ),
      fails: "passes secrets to a called workflow",
    },
    {
      name: "a called workflow given inputs",
      file: ci,
      replace: reusable(
        `    uses: ${calledWorkflow}\n    with:\n      mode: write\n`
      ),
      fails: "passes inputs to a called workflow",
    },
    {
      name: "a called workflow pinned to a branch",
      file: ci,
      replace: reusable(
        "    uses: joelhooks/rat-stack/.github/workflows/x.yml@main\n"
      ),
      fails: "which is not pinned",
    },
    {
      name: "a container action pinned to a tag",
      file: ci,
      replace: reusable(
        "    runs-on: ubuntu-latest\n    steps:\n      - uses: docker://alpine:3\n"
      ),
      fails: "`docker://alpine:3`, which is not pinned",
    },
  ])("fails on $name", ({ file, from, to, replace, fails }) => {
    const failures =
      replace === undefined
        ? plant(file, from ?? "", to ?? "")
        : auditWorkflow(file, replace);

    expectFenceMessages(failures);
    expect(failures.some((failure) => failure.includes(fails))).toBe(true);
  });

  it("accepts an object naming the protected environment on a main writer", () => {
    expect(
      plant(
        ci,
        writerEnvironment,
        "    environment: { name: turbo-cache-writer }\n"
      )
    ).toStrictEqual([]);
  });

  it("accepts a container action pinned to a digest", () => {
    expect(
      auditWorkflow(
        ci,
        reusable(
          `    runs-on: ubuntu-latest\n    steps:\n      - uses: docker://alpine@sha256:${"a".repeat(64)}\n`
        )
      )
    ).toStrictEqual([]);
  });
});
