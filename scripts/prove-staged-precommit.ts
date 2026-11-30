import assert from "node:assert/strict";
// @effect-diagnostics-next-line nodeBuiltinImport:off -- The proof measures the real hook and sends SIGINT to its OS process.
import { execFileSync, spawn, spawnSync } from "node:child_process";
// @effect-diagnostics-next-line nodeBuiltinImport:off -- The standalone proof hashes the exact Git index bytes.
import { createHash } from "node:crypto";
import { once } from "node:events";
import {
  closeSync,
  mkdtempSync,
  openSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
  // @effect-diagnostics-next-line nodeBuiltinImport:off -- The standalone proof manages its own disposable Git clone.
} from "node:fs";
import { homedir } from "node:os";
// @effect-diagnostics-next-line nodeBuiltinImport:off -- This standalone proof manages its own disposable Git clone.
import path from "node:path";
import { fileURLToPath } from "node:url";

const source = fileURLToPath(new URL("../", import.meta.url));

const hook = path.join(source, "scripts/precommit.ts");

const evidence = mkdtempSync(
  path.join(
    process.env.XDG_CACHE_HOME ?? path.join(homedir(), ".cache"),
    "precommit-proof-"
  )
);

const clone = path.join(evidence, "repo");

const hookHome = path.join(evidence, "rat-stack/precommit");

const env = {
  ...process.env,
  TURBO_CACHE: "local:rw",
  TURBO_CACHE_DIR: path.resolve(
    process.env.TURBO_CACHE_DIR ?? path.join(evidence, "turbo")
  ),
  TURBO_RUN_SUMMARY: "true",
  XDG_CACHE_HOME: evidence,
};

const execute = (program: string, args: readonly string[], cwd = clone) =>
  execFileSync(program, args, { cwd, encoding: "utf-8", env });

const git = (...args: readonly string[]) => execute("git", args);

const pnpm = (...args: readonly string[]) => execute("pnpm", args);

const digest = (value: string | Buffer) =>
  createHash("sha256").update(value).digest("hex");

const snapshot = () => ({
  staged: digest(git("--no-optional-locks", "diff", "--cached", "--binary")),
  status: git("--no-optional-locks", "status", "--porcelain=v2"),
  unstaged: digest(git("--no-optional-locks", "diff", "--binary")),
  index: digest(readFileSync(path.join(clone, ".git/index"))),
});

const unchanged = (before: ReturnType<typeof snapshot>) => {
  assert.deepEqual(snapshot(), before);
  assert.deepEqual(
    readdirSync(hookHome).filter((name) => name.startsWith("tree-")),
    []
  );
};

const run = (
  label: string,
  program: string,
  args: readonly string[],
  expected: number
) => {
  const log = path.join(evidence, `${label}.log`);
  const fd = openSync(log, "w");
  const start = performance.now();

  const result = spawnSync(program, args, {
    cwd: clone,
    env,
    stdio: ["ignore", fd, fd],
  });

  closeSync(fd);
  process.stdout.write(
    `${label}: ${((performance.now() - start) / 1000).toFixed(3)}s (exit ${result.status}) ${log}\n`
  );

  if (result.error !== undefined) {
    throw result.error;
  }

  assert.equal(result.status, expected, log);

  return readFileSync(log, "utf-8");
};

const oldHook = (label: string) =>
  run(label, "sh", ["-c", "pnpm check && pnpm test"], 0);

const stagedHook = (label: string, expected = 0) => {
  const before = snapshot();

  try {
    return run(label, process.execPath, [hook], expected);
  } finally {
    unchanged(before);
  }
};

const stage = (file: string, content: string) => {
  writeFileSync(path.join(clone, file), content);
  git("add", "--", file);
};

const original = (file: string) => git("show", `HEAD:${file}`);

const receipt = (log: string) => {
  assert.match(log, /pre-commit: Turbo summaries at .+/u);

  return log;
};

// @effect-diagnostics-next-line asyncFunction:off -- The proof waits for the real hook process after signaling it during install.
const interruptInstall = async () => {
  const log = openSync(path.join(evidence, "interrupt.log"), "w");

  const child = spawn(process.execPath, [hook], {
    cwd: clone,
    env,
    stdio: ["ignore", "pipe", log],
  });

  let output = "";
  let sent = false;
  child.stdout?.on("data", (chunk: Buffer) => {
    writeFileSync(log, chunk);
    output += chunk.toString();

    if (!sent && output.includes("Scope: all")) {
      sent = child.kill("SIGINT");
    }
  });

  try {
    const outcome: unknown = await once(child, "close");
    assert.ok(sent, "did not interrupt a live install");
    assert.deepEqual(outcome, [130, null]);
  } finally {
    closeSync(log);
  }
};

process.stdout.write(`Pre-commit proof evidence: ${evidence}\n`);

try {
  execute("git", ["clone", "--quiet", "--shared", source, clone], source);
  run("install", "pnpm", ["install", "--frozen-lockfile"], 0);

  const leaf = "packages/check-harness/src/scope.ts";
  const good = original(leaf);
  const bad = `${good}\n// staged-precommit lint plant\n`;
  stage(leaf, bad);
  writeFileSync(path.join(clone, leaf), good);
  oldHook("lint-hole-old-passes");
  assert.match(
    stagedHook("lint-hole-new-fails", 1),
    /no-comments\(no-comments\)[^\n]*packages\/check-harness\/src\/scope\.ts|packages\/check-harness\/src\/scope\.ts[^\n]*no-comments\(no-comments\)/u
  );

  stage(leaf, good);
  const packageEdit = "packages/check-harness/README.md";
  stage(packageEdit, "# Check harness\n\nStaged package probe.\n");
  writeFileSync(path.join(clone, leaf), bad);
  const reverse = receipt(stagedHook("reverse-new-passes"));
  assert.match(reverse, /\/\/:lint:/u);
  assert.doesNotMatch(reverse, /@rat-stack\/database:test:/u);
  git("restore", "--worktree", "--", leaf);
  const beforeInterrupt = snapshot();
  await interruptInstall();
  unchanged(beforeInterrupt);
  process.stdout.write(
    "SIGINT: stopped the install and removed the staged checkout\n"
  );

  const measure = (label: string) => {
    oldHook(`${label}-warm-old`);
    stagedHook(`${label}-warm-new`);
    oldHook(`${label}-old`);

    return receipt(stagedHook(`${label}-new`));
  };

  measure("package");
  git("restore", "--staged", "--", packageEdit);
  rmSync(path.join(clone, packageEdit));

  const contract = "packages/capability/src/contract.ts";

  const declaration =
    "annotations: { ...defaultAnnotations, ...options.annotations },";

  const changed = original(contract).replace(
    declaration,
    `annotations: { ...defaultAnnotations, ...options.annotations, ...(name === "inspectFile" && { readOnly: false }) },`
  );

  assert.notEqual(
    changed,
    original(contract),
    "the dependent plant needs a new mutation"
  );
  stage(contract, changed);
  pnpm("exec", "oxfmt", contract);
  git("add", "--", contract);
  assert.match(
    stagedHook("dependent-core-fails", 1),
    /@rat-stack\/core:test:.*declares itself read-only and idempotent/u
  );
  git("restore", "--staged", "--worktree", "--", contract);

  const diagramPage = ".brain/resources/lore/code-snippets.mdfx";
  const withDiagram = original(diagramPage);

  const withoutDiagram = withDiagram.replace(
    /^```text\n[\s\S]*?^```$/mu,
    "The build records each step of the excerpt pipeline."
  );

  assert.notEqual(
    withoutDiagram,
    withDiagram,
    "expected a published text diagram"
  );
  stage(diagramPage, withoutDiagram);
  pnpm("git-snapshot");
  git("add", "--", ".brain/data/git-snapshot.json");
  assert.match(
    stagedHook("brain-site-test-fails", 1),
    /@rat-stack\/site:test:.*(?:FAIL|×).*uses Shiki for code and leaves text diagrams uncoloured/u
  );
  git(
    "restore",
    "--staged",
    "--worktree",
    "--",
    diagramPage,
    ".brain/data/git-snapshot.json"
  );

  const content = ".brain/data/peers.json";
  const peerData: unknown = JSON.parse(original(content));
  assert.ok(
    Array.isArray(peerData) && peerData.length > 1,
    "expected a peer list to reorder"
  );
  stage(content, JSON.stringify(peerData.toReversed(), null, 2));
  pnpm("exec", "oxfmt", content);
  git("add", "--", content);
  const brain = measure("content");
  assert.match(brain, /@rat-stack\/site:test:/u);
  assert.match(brain, /@rat-stack\/web:test:/u);
  git("restore", "--staged", "--worktree", "--", content);

  const config = original("turbo.json");

  const shared = config.replace(
    '"globalDependencies": ["tsconfig.base.json"]',
    '"globalDependencies": ["tsconfig.base.json", "tsconfig.json"]'
  );

  assert.notEqual(shared, config, "the root input plant needs a new mutation");
  stage("turbo.json", shared);
  pnpm("exec", "oxfmt", "turbo.json");
  git("add", "--", "turbo.json");
  const root = measure("root");
  assert.match(root, /pre-commit: full check and test/u);
  assert.match(root, /@rat-stack\/database:test:/u);
  process.stdout.write("Staged pre-commit behavior and cleanup verified\n");
} finally {
  rmSync(clone, { force: true, recursive: true });
}
