// @effect-diagnostics nodeBuiltinImport:off -- This test reads the repository's GitHub workflow files from disk.
import { globSync, readFileSync } from "node:fs";
import path from "node:path";

import { Schema } from "effect";
import { describe, expect, it } from "vitest";
import { parse } from "yaml";

import { fenceMessage } from "./fixtures/fence-message.js";

const repoRoot = path.resolve(import.meta.dirname, "../../..");

const writerSecrets = new Set(["TURBO_TOKEN"]);

const pullRequestEvents = new Set(["pull_request", "pull_request_target"]);

const Scalar = Schema.Union([Schema.String, Schema.Finite, Schema.Boolean]);

const Env = Schema.optional(
  Schema.Record(Schema.String, Schema.NullOr(Scalar))
);

const Condition = Schema.optional(
  Schema.Union([Schema.String, Schema.Boolean])
);

const Step = Schema.Struct({
  env: Env,
  if: Condition,
  run: Schema.optional(Schema.String),
  uses: Schema.optional(Schema.String),
  with: Env,
});

const Job = Schema.Struct({
  env: Env,
  if: Condition,
  secrets: Schema.optional(
    Schema.Union([
      Schema.Literal("inherit"),
      Schema.Record(Schema.String, Schema.String),
    ])
  ),
  steps: Schema.optional(Schema.Array(Step)),
  uses: Schema.optional(Schema.String),
});

const EventList = Schema.Array(Schema.String);

const EventMap = Schema.Record(Schema.String, Schema.Unknown);

const Triggers = Schema.Union([Schema.String, EventList, EventMap]);

const Permissions = Schema.optional(
  Schema.Union([Schema.String, Schema.Record(Schema.String, Schema.String)])
);

const Workflow = Schema.Struct({
  env: Env,
  jobs: Schema.Record(Schema.String, Job),
  on: Triggers,
  permissions: Permissions,
});

type WorkflowEnv = (typeof Step.Type)["env"];

type WorkflowCondition = (typeof Step.Type)["if"];

const decodeWorkflow = Schema.decodeUnknownSync(Workflow);

const pinned =
  /^(?:\.\/|docker:\/\/[^@]+@sha256:[0-9a-f]{64}$|[\w.-]+\/[\w./-]+@[0-9a-f]{40}$)/u;

const pushOnlyGuard = /^github\.event_name == 'push'(?: && [^|]+)?$/u;

const secretReference =
  /secrets(?:\.|\[\s*['"])(?<name>[A-Za-z_][A-Za-z0-9_]*)/gu;

const expressionBody = /^\$\{\{\s*(?<body>.*?)\s*\}\}$/u;

const isPushOnly = (condition: WorkflowCondition) => {
  const text = String(condition ?? "").trim();

  return pushOnlyGuard.test(expressionBody.exec(text)?.groups?.body ?? text);
};

const envText = (env: WorkflowEnv) =>
  Object.values(env ?? {})
    .map(String)
    .join("\n");

const secretsIn = (text: string): readonly string[] =>
  text.includes("toJSON(secrets)")
    ? [...writerSecrets]
    : [...text.matchAll(secretReference)].map(
        (match) => match.groups?.name ?? ""
      );

const eventsOf = (on: typeof Triggers.Type): readonly string[] => {
  if (Schema.is(Schema.String)(on)) {
    return [on];
  }

  return Schema.is(EventList)(on) ? on : Object.keys(on);
};

const isContentsRead = (permissions: typeof Workflow.Type.permissions) =>
  JSON.stringify(permissions) === JSON.stringify({ contents: "read" });

const envSecretFailures = (file: string, scope: string, env: WorkflowEnv) =>
  Object.entries(env ?? {}).flatMap(([name, value]) =>
    secretsIn(String(value)).length > 0
      ? [
          `${file} gives \`${name}\` from secrets in ${scope} env, and the workflow runs on pull requests. Every step of a pull request job, including the pull request's own code, can read it. Fix: move \`${name}\` into the \`env\` of the one step that needs it.`,
        ]
      : []
  );

const auditWorkflow = (file: string, source: string) => {
  const workflow = decodeWorkflow(parse(source));

  const pullRequests = eventsOf(workflow.on).some((event) =>
    pullRequestEvents.has(event)
  );

  const failures: string[] = [];

  if (!isContentsRead(workflow.permissions)) {
    failures.push(
      `${file} sets top-level permissions to ${JSON.stringify(workflow.permissions ?? null)}. A wider default token lets every job write to the repository. Fix: set \`permissions: { contents: read }\` at the top of \`${file}\` and grant more inside the one job that needs it.`
    );
  }

  if (pullRequests) {
    failures.push(...envSecretFailures(file, "workflow-level", workflow.env));
  }

  for (const [jobName, job] of Object.entries(workflow.jobs)) {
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

    if (!pullRequests) {
      continue;
    }

    failures.push(...envSecretFailures(file, `job ${jobName}`, job.env));

    if (job.secrets === "inherit") {
      failures.push(
        `${file} job ${jobName} passes every secret to a called workflow, and the workflow runs on pull requests. The called workflow then sees the remote cache writer token. Fix: replace \`secrets: inherit\` with only the secrets it needs.`
      );
    }

    const jobGuarded = isPushOnly(job.if);

    for (const [index, step] of (job.steps ?? []).entries()) {
      if (jobGuarded || isPushOnly(step.if)) {
        continue;
      }

      const leaked = secretsIn(
        [envText(step.env), envText(step.with), step.run ?? ""].join("\n")
      ).filter((secret) => writerSecrets.has(secret));

      for (const secret of new Set(leaked)) {
        failures.push(
          `${file} job ${jobName} step ${index + 1} reads the writer secret \`${secret}\` and can run on a pull request. Pull request code could upload signed cache artifacts that main and deploys then trust. Fix: guard the step with \`if: github.event_name == 'push'\`, or give pull requests \`secrets.TURBO_READER_TOKEN\` with \`TURBO_CACHE: local:rw,remote:r\`.`
        );
      }
    }
  }

  return failures;
};

const workflowFiles = globSync(".github/workflows/*.{yml,yaml}", {
  cwd: repoRoot,
}).toSorted();

const ci = ".github/workflows/ci.yml";

const ciSource = readFileSync(path.join(repoRoot, ci), "utf-8");

const plant = (from: string, to: string) => {
  expect(ciSource).toContain(from);

  return auditWorkflow(ci, ciSource.replace(from, to));
};

const expectFenceMessages = (failures: readonly string[]) => {
  for (const failure of failures) {
    expect(fenceMessage(failure), failure).toBeDefined();
  }
};

const expression = (body: string) => `\${{ ${body} }}`;

const readerLine = `TURBO_TOKEN: ${expression("secrets.TURBO_READER_TOKEN")}`;

const writerLine = `TURBO_TOKEN: ${expression("secrets.TURBO_TOKEN")}`;

const writerGuard =
  "if: github.event_name == 'push' && github.ref == 'refs/heads/main'";

describe("GitHub workflow credentials", () => {
  it("finds the repository's workflows", () => {
    expect(workflowFiles).toContain(ci);
  });

  it.each(workflowFiles)(
    "%s keeps writer secrets away from pull request code",
    (file) => {
      const failures = auditWorkflow(
        file,
        readFileSync(path.join(repoRoot, file), "utf-8")
      );

      expectFenceMessages(failures);
      expect(failures).toStrictEqual([]);
    }
  );

  it.each([
    {
      name: "a write-all default token",
      from: "permissions:\n  contents: read\n",
      to: "permissions: write-all\n",
      fails: "sets top-level permissions",
    },
    {
      name: "an action pinned to a tag",
      from: "actions/checkout@11d5960a326750d5838078e36cf38b85af677262",
      to: "actions/checkout@v4",
      fails: "`actions/checkout@v4`, which is not pinned",
    },
    {
      name: "the writer token in job env",
      from: "      TURBO_RUN_SUMMARY:",
      to: `      ${writerLine}\n      TURBO_RUN_SUMMARY:`,
      fails: "gives `TURBO_TOKEN` from secrets in job checks env",
    },
    {
      name: "the signing key in workflow env",
      from: "jobs:\n",
      to: `env:\n  TURBO_REMOTE_CACHE_SIGNATURE_KEY: ${expression("secrets.TURBO_REMOTE_CACHE_SIGNATURE_KEY")}\njobs:\n`,
      fails:
        "gives `TURBO_REMOTE_CACHE_SIGNATURE_KEY` from secrets in workflow-level env",
    },
    {
      name: "the writer token on the pull request step",
      from: readerLine,
      to: writerLine,
      fails: "reads the writer secret `TURBO_TOKEN`",
    },
    {
      name: "a reader-or-writer expression that falls back to the writer",
      from: readerLine,
      to: `TURBO_TOKEN: ${expression("github.event_name == 'pull_request' && secrets.TURBO_READER_TOKEN || secrets.TURBO_TOKEN")}`,
      fails: "reads the writer secret `TURBO_TOKEN`",
    },
    {
      name: "an unguarded writer step",
      from: writerGuard,
      to: "if: always()",
      fails: "reads the writer secret `TURBO_TOKEN`",
    },
    {
      name: "a writer guard that also admits pull requests",
      from: writerGuard,
      to: "if: github.event_name == 'push' || github.event_name == 'pull_request'",
      fails: "reads the writer secret `TURBO_TOKEN`",
    },
  ])("fails on $name", ({ from, to, fails }) => {
    const failures = plant(from, to);

    expectFenceMessages(failures);
    expect(failures.some((failure) => failure.includes(fails))).toBe(true);
  });
});
