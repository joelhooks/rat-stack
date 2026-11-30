// @effect-diagnostics nodeBuiltinImport:off -- This test drives the dependency-free Git hook against real temporary repositories.
import { execFileSync, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { expect, it } from "vitest";

import { fenceMessage } from "./fixtures/fence-message.js";

const script = fileURLToPath(
  new URL("../../../scripts/path-fence.ts", import.meta.url)
);

const file = ".pi/settings.json";

const fixtureHome = "home/joel";

const localPath = `/${fixtureHome}/work`;

const matched = `  "location": "${localPath}", "sample": "fixture-value"`;

const hash = (line: string) => createHash("sha256").update(line).digest("hex");

const allowlist = ".path-fence-allowlist.tsv";

const setup = (cwd: string) => {
  const git = (...args: string[]) =>
    execFileSync(
      "git",
      [
        "-c",
        "user.name=Path Fence Test",
        "-c",
        "user.email=test@example.test",
        ...args,
      ],
      { cwd, encoding: "utf-8" }
    ).trim();

  const write = (name: string, text: string) => {
    const target = path.join(cwd, name);
    mkdirSync(path.dirname(target), { recursive: true });
    writeFileSync(target, text);
  };

  const check = (...args: string[]) =>
    spawnSync(process.execPath, [script, ...args], { cwd, encoding: "utf-8" });

  return { check, git, write };
};

const context = (
  startDate: string,
  use: (repo: ReturnType<typeof setup>) => void
) => {
  const cwd = mkdtempSync(path.join(tmpdir(), "rat-path-fence-"));

  try {
    const repo = setup(cwd);
    repo.git("init", "--quiet", "--template=");
    repo.write(".path-fence", `${startDate}\nbuild-host.test\n`);
    repo.git("add", ".path-fence");
    use(repo);
  } finally {
    rmSync(cwd, { recursive: true, force: true });
  }
};

// @effect-diagnostics-next-line globalDate:off -- The subprocess uses the real UTC day, so its seven-day fixtures use the same clock.
const today = new Date().toISOString().slice(0, 10);

const startOfToday = Date.parse(`${today}T00:00:00Z`);

const daysAgo = (days: number) =>
  // @effect-diagnostics-next-line globalDate:off -- Express the subprocess fixture relative to today's UTC date.
  new Date(startOfToday - days * 86_400_000).toISOString().slice(0, 10);

it("warns on day six using staged content, and never prints the matched line", () => {
  context(daysAgo(6), ({ check, git, write }) => {
    write(file, `{\n${matched}\n}\n`);
    git("add", file);
    write(file, "{}\n");
    const result = check("--staged");
    expect(result.status).toBe(0);
    expect(result.stdout).toBe(`${file}:2 path-fence/machine-path\n`);
    expect(result.stderr).toBe("");
  });
});

it("fails on day seven and prints a fence message with a copyable exception", () => {
  context(daysAgo(7), ({ check, git, write }) => {
    write(file, `{\n${matched}\n}\n`);
    git("add", file);
    const result = check("--staged");
    expect(result.status).toBe(1);
    const [finding, message = ""] = result.stderr.split("\n");
    expect(finding).toBe(`${file}:2 path-fence/machine-path`);
    expect(fenceMessage(message)).toBeDefined();
    expect(message).toContain(
      `${file}\t${hash(matched)}\tREPLACE_WITH_OWNER\tREPLACE_WITH_REASON`
    );
    expect(result.stderr).not.toContain("fixture-value");
    expect(result.stderr).not.toContain(localPath);
  });
});

it("rejects tracked catalogs on day one even if unchanged or allowlisted", () => {
  context(today, ({ check, git, write }) => {
    const catalog = "nested/.brain/data/muster/project.json";
    write(catalog, matched);
    write(allowlist, `${catalog}\t${hash(matched)}\tops\tfixture\n`);
    git("add", catalog, allowlist);
    git("commit", "--quiet", "-m", "seed tracked catalog");
    const result = check("--staged");
    expect(result.status).toBe(1);
    const [finding, message = ""] = result.stderr.split("\n");
    expect(finding).toBe(`${catalog}:1 path-fence/local-muster-state`);
    expect(fenceMessage(message)).toBeDefined();
    expect(result.stderr).not.toContain("fixture-value");
    expect(check("--base", "HEAD").status).toBe(1);
  });
});

it("accepts only the allowlisted file and exact line bytes", () => {
  context(daysAgo(7), ({ check, git, write }) => {
    write(file, `${matched}\n`);
    write(allowlist, `${file}\t${hash(matched)}\tops\tfixture\n`);
    git("add", file, allowlist);
    expect(check("--staged").status).toBe(0);
    write(file, `${matched} \n`);
    write("other.json", `${matched}\n`);
    git("add", file, "other.json");
    const result = check("--staged");
    expect(result.status).toBe(1);
    expect(result.stderr).toContain(`${file}:1 path-fence/machine-path`);
    expect(result.stderr).toContain("other.json:1 path-fence/machine-path");
  });
});

it("checks committed additions in CI, keeps platform references advisory and ignores prose", () => {
  context(daysAgo(7), ({ check, git, write }) => {
    write("service.sh", `${matched}\n`);
    git("add", "service.sh");
    git("commit", "--quiet", "-m", "baseline");
    const base = git("rev-parse", "HEAD");
    write("service.sh", `${matched}\nstat -f something\nssh build-host.test\n`);
    write("README.md", matched);
    git("add", "service.sh", "README.md");
    git("commit", "--quiet", "-m", "add advisory lines");
    write("service.sh", `${matched}\n${matched}\n`);
    git("add", "service.sh");
    const result = check("--base", base);
    expect(result.status).toBe(0);
    expect(result.stdout).toBe(
      "service.sh:2 path-fence/platform-reference\nservice.sh:3 path-fence/platform-reference\n"
    );
    expect(result.stderr).toBe("");
  });
});
