import type {
  ChildProcess,
  ExecFileSyncOptionsWithStringEncoding,
  // @effect-diagnostics-next-line nodeBuiltinImport:off -- The hook bootstraps the staged checkout before its dependencies exist.
} from "node:child_process";
// @effect-diagnostics-next-line nodeBuiltinImport:off -- The hook bootstraps the staged checkout and forwards signals to its process group.
import { execFileSync, spawn } from "node:child_process";
import { once } from "node:events";
import {
  copyFileSync,
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
  // @effect-diagnostics-next-line nodeBuiltinImport:off -- The hook bootstraps the staged checkout before its dependencies exist.
} from "node:fs";
import { homedir } from "node:os";
// @effect-diagnostics-next-line nodeBuiltinImport:off -- Bootstraps the staged checkout before its dependencies exist.
import path from "node:path";

const git = (
  args: readonly string[],
  options?: Omit<ExecFileSyncOptionsWithStringEncoding, "encoding">
) =>
  execFileSync("git", ["--no-optional-locks", ...args], {
    encoding: "utf-8",
    ...options,
  }).trimEnd();

const gitPath = (name: string) =>
  git(["rev-parse", "--path-format=absolute", "--git-path", name]);

const root = git(["rev-parse", "--show-toplevel"]);

const indexPath = gitPath("index");

const sourceIndex = readFileSync(indexPath);

const base = git(["rev-parse", "--verify", "HEAD"]);

const cacheHome = path.resolve(
  process.env.XDG_CACHE_HOME ?? path.join(homedir(), ".cache")
);

const hookHome = path.join(cacheHome, "rat-stack", "precommit");

const gitLocalKeys = new Set(
  git(["rev-parse", "--local-env-vars"]).split("\n")
);

const env = Object.fromEntries(
  Object.entries(process.env).filter(([key]) => !gitLocalKeys.has(key))
);

const rootInput =
  /^(?:scripts\/|tools\/|(?:package\.json|pnpm-(?:lock\.yaml|workspace\.yaml)|turbo\.json|tsconfig[^/]*\.json|oxlint\.config\.ts|lefthook\.yml|\.env\.schema|\.npmrc|\.gitattributes)$)/u;

mkdirSync(hookHome, { recursive: true });

const staged = mkdtempSync(path.join(hookHome, "tree-"));

const isolated = { cwd: staged, env };

let child: ChildProcess | undefined;

let interrupted: NodeJS.Signals | undefined;

const interrupt = (signal: NodeJS.Signals) => {
  interrupted = signal;

  if (child?.pid !== undefined) {
    try {
      process.kill(-child.pid, signal);
    } catch (error) {
      if (
        !(error instanceof Error && "code" in error && error.code === "ESRCH")
      ) {
        throw error;
      }
    }
  }
};

const onInterrupt = () => {
  interrupt("SIGINT");
};

const onTerminate = () => {
  interrupt("SIGTERM");
};

process.on("SIGINT", onInterrupt);

process.on("SIGTERM", onTerminate);

// @effect-diagnostics-next-line asyncFunction:off -- The dependency-free hook waits for its detached pnpm process group to close.
const pnpm = async (args: readonly string[]) => {
  if (interrupted !== undefined) {
    throw new Error(`Interrupted by ${interrupted}`);
  }

  child = spawn("pnpm", args, {
    ...isolated,
    detached: true,
    stdio: "inherit",
  });
  const outcome: unknown = await once(child, "close");
  child = undefined;

  if (!Array.isArray(outcome)) {
    throw new TypeError(`pnpm ${args[0]} did not return an exit status`);
  }

  const exit: readonly unknown[] = outcome;

  if (exit[0] !== 0 || interrupted !== undefined) {
    throw new Error(
      `pnpm ${args[0]} failed (exit code and signal: ${JSON.stringify(exit)})`
    );
  }
};

const rootInputFilters = (paths: string) => {
  const inventory = execFileSync(
    "pnpm",
    ["exec", "turbo", "ls", "--output=json"],
    {
      ...isolated,
      encoding: "utf-8",
      stdio: ["ignore", "pipe", "inherit"],
    }
  );

  return execFileSync(process.execPath, ["scripts/precommit-scope.ts"], {
    ...isolated,
    encoding: "utf-8",
    input: `${inventory}\0${paths}`,
  }).trimEnd();
};

try {
  git(
    [
      "init",
      "--quiet",
      "--template=",
      `--object-format=${git(["rev-parse", "--show-object-format"])}`,
    ],
    isolated
  );
  const gitDir = path.join(staged, ".git");
  writeFileSync(
    path.join(gitDir, "objects/info/alternates"),
    `${gitPath("objects")}\n`
  );
  writeFileSync(path.join(gitDir, "HEAD"), `${base}\n`);
  const shallow = gitPath("shallow");

  if (existsSync(shallow)) {
    copyFileSync(shallow, path.join(gitDir, "shallow"));
  }

  const sharedIndex = git([
    "rev-parse",
    "--path-format=absolute",
    "--shared-index-path",
  ]);

  if (sharedIndex !== "") {
    copyFileSync(
      path.resolve(root, sharedIndex),
      path.join(gitDir, path.basename(sharedIndex))
    );
  }

  writeFileSync(path.join(gitDir, "index"), sourceIndex);
  const tree = git(["write-tree"], isolated);
  git(["read-tree", tree], isolated);
  git(["checkout-index", "--all", "--force"], isolated);
  execFileSync(process.execPath, ["scripts/path-fence.ts", "--staged"], {
    ...isolated,
    stdio: "inherit",
  });

  const paths = git(
    ["diff", "--cached", "--name-only", "--no-renames", "-z", base, "--"],
    isolated
  );

  const rootChanged = paths.split("\0").some((file) => rootInput.test(file));
  await pnpm([
    "install",
    "--frozen-lockfile",
    "--offline",
    "--config.package-import-method=clone-or-copy",
  ]);
  const extra = rootChanged ? "" : rootInputFilters(paths);
  const full = rootChanged || extra === "full";

  const filters = [
    `--filter=...[${base}]`,
    "--filter=//",
    ...extra.split("\n").filter(Boolean),
  ];

  process.stdout.write(
    `pre-commit: ${full ? "full" : "affected"} check and test of staged tree ${tree}\n`
  );
  await pnpm(["env:check"]);
  await pnpm(["test:security-audit"]);
  await pnpm([
    "turbo",
    "run",
    "check",
    "test",
    "lint",
    "--summarize",
    `--cache-dir=${env.TURBO_CACHE_DIR === undefined ? path.join(hookHome, "cache") : path.resolve(root, env.TURBO_CACHE_DIR)}`,
    ...(full ? [] : filters),
  ]);

  if (
    !readFileSync(indexPath).equals(sourceIndex) ||
    git(["rev-parse", "HEAD"]) !== base
  ) {
    throw new Error(
      "HEAD or the index changed during validation; retry the commit"
    );
  }
} catch (error) {
  process.stderr.write(
    `Pre-commit did not validate the staged tree. ${error instanceof Error ? error.message : String(error)}. Fix: see the output above and rerun \`git commit\`.\n`
  );
  const exitCodes = { SIGINT: 130, SIGTERM: 143 };
  process.exitCode =
    interrupted === "SIGINT" || interrupted === "SIGTERM"
      ? exitCodes[interrupted]
      : 1;
} finally {
  try {
    const summaries = path.join(staged, ".turbo/runs");

    if (existsSync(summaries)) {
      const receipt = mkdtempSync(path.join(hookHome, "run-"));
      cpSync(summaries, receipt, { recursive: true });
      process.stdout.write(`pre-commit: Turbo summaries at ${receipt}\n`);
    }
  } finally {
    rmSync(staged, { force: true, recursive: true });
    process.off("SIGINT", onInterrupt);
    process.off("SIGTERM", onTerminate);
  }
}
