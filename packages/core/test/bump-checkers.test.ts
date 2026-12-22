// @effect-diagnostics nodeBuiltinImport:off -- This CLI seam test builds isolated repositories and invokes fake package-manager processes.
import { spawnSync } from "node:child_process";
import {
  copyFileSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import path from "node:path";

import { describe, expect, it } from "@effect/vitest";

import { fenceMessage } from "./fixtures/fence-message.ts";

const repoRoot = path.resolve(import.meta.dirname, "../../..");

interface Scenario {
  readonly bundledTsrs?: string;
  readonly effectVersion?: string;
  readonly npmExit?: number;
  readonly parityExit?: number;
  readonly tsrsVersion?: string;
  readonly youngPin?: string;
}

const fixture = (scenario: Scenario = {}) => {
  mkdirSync(path.join(repoRoot, ".rat"), { recursive: true });

  const directory = mkdtempSync(path.join(repoRoot, ".rat/checker-bump-test-"));
  const scripts = path.join(directory, "scripts");
  const bin = path.join(directory, "bin");
  mkdirSync(scripts);
  mkdirSync(bin);
  mkdirSync(path.join(directory, "packages/example"), { recursive: true });
  symlinkSync(
    path.join(repoRoot, "node_modules"),
    path.join(directory, "node_modules"),
    "dir"
  );
  copyFileSync(
    path.join(repoRoot, "scripts/bump-checkers.ts"),
    path.join(scripts, "bump-checkers.ts")
  );
  copyFileSync(
    path.join(repoRoot, "scripts/release-age.ts"),
    path.join(scripts, "release-age.ts")
  );
  writeFileSync(
    path.join(directory, "package.json"),
    `${JSON.stringify({ devDependencies: { "@effect/tsgo": "0.2.2", tsrs: "0.20.0-ts7.1.0-beta" }, type: "module" }, null, 2)}\n`
  );
  writeFileSync(
    path.join(directory, "packages/example/package.json"),
    '{ "devDependencies": { "tsrs": "0.20.0-ts7.1.0-beta" } }\n'
  );
  writeFileSync(
    path.join(directory, "pnpm-workspace.yaml"),
    'minimumReleaseAgeExclude:\n  - "@effect/tsgo@0.2.2"\n  - "@effect/tsgo-linux-x64@0.2.2"\n'
  );
  writeFileSync(
    path.join(bin, "pnpm"),
    `#!${process.execPath}
import { appendFileSync } from "node:fs";
const args = process.argv.slice(2);
appendFileSync("calls.jsonl", JSON.stringify(args) + "\\n");
if (args[0] === "view") {
  if (${scenario.npmExit ?? 0} !== 0) process.exit(${scenario.npmExit ?? 0});
  if (args[2] === "optionalDependencies") {
    const delimiter = args[1].lastIndexOf("@");
    const name = args[1].slice(0, delimiter);
    const version = args[1].slice(delimiter + 1);
    const fresh = args[1] === ${JSON.stringify(scenario.youngPin ?? "")};
    const platform = name === "tsrs" ? "@tsrs/win32-arm64" : name === "@effect/tsgo" ? "@effect/tsgo-linux-x64" : undefined;
    console.log(JSON.stringify({
      optionalDependencies: platform === undefined ? undefined : { [platform]: version },
      time: { [version]: fresh ? new Date().toISOString() : "2026-01-01T00:00:00.000Z" },
    }));
  } else {
    console.log(JSON.stringify(args[1] === "tsrs" ? ${JSON.stringify(scenario.tsrsVersion ?? "0.20.0-ts7.1.0-beta")} : ${JSON.stringify(scenario.effectVersion ?? "0.2.2")}));
  }
} else if (args[0] === "config") {
  console.log("{}");
} else if (args[0] === "exec") {
  console.log(${JSON.stringify(`Version 7.1.0-beta+effect-tsgo.0.2.2 (tsrs ${scenario.bundledTsrs ?? scenario.tsrsVersion ?? "0.20.0-ts7.1.0-beta"}, microsoft/TypeScript@3e9236361fa9)`)});
} else if (args[0] === "typecheck:parity") {
  process.exit(${scenario.parityExit ?? 0});
}
`,
    { mode: 0o755 }
  );

  return {
    directory,
    run: () =>
      spawnSync(process.execPath, [path.join(scripts, "bump-checkers.ts")], {
        cwd: directory,
        encoding: "utf-8",
        env: { ...process.env, PATH: `${bin}:${process.env.PATH ?? ""}` },
      }),
  };
};

const withFixture = (
  scenario: Scenario,
  check: (setup: ReturnType<typeof fixture>) => void
) => {
  const setup = fixture(scenario);

  try {
    check(setup);
  } finally {
    rmSync(setup.directory, { force: true, recursive: true });
  }
};

const manifestFiles = [
  "package.json",
  "packages/example/package.json",
  "pnpm-workspace.yaml",
];

describe("checker bump CLI", () => {
  it("leaves current manifests byte-identical and skips install", () => {
    withFixture({}, ({ directory, run }) => {
      const before = manifestFiles.map((file) =>
        readFileSync(path.join(directory, file), "utf-8")
      );

      const result = run();

      const after = manifestFiles.map((file) =>
        readFileSync(path.join(directory, file), "utf-8")
      );

      expect(result.status, result.stderr).toBe(0);
      expect(after).toEqual(before);
      expect(
        readFileSync(path.join(directory, "calls.jsonl"), "utf-8")
      ).not.toContain('"install"');
      expect(result.stdout).toContain("alignment: aligned");
      expect(result.stdout).toContain("parity: pass");
    });
  });

  it("updates aged pins across workspaces without writing exclusions, then installs and checks parity", () => {
    withFixture(
      { effectVersion: "0.3.0", tsrsVersion: "0.21.0" },
      ({ directory, run }) => {
        const workspacePath = path.join(directory, "pnpm-workspace.yaml");
        const workspace = readFileSync(workspacePath, "utf-8");

        const result = run();
        expect(result.status, result.stderr).toBe(0);
        expect(
          readFileSync(path.join(directory, "package.json"), "utf-8")
        ).toContain('"tsrs": "0.21.0"');
        expect(
          readFileSync(
            path.join(directory, "packages/example/package.json"),
            "utf-8"
          )
        ).toContain('"tsrs": "0.21.0"');

        expect(readFileSync(workspacePath, "utf-8")).toBe(workspace);

        const calls = readFileSync(
          path.join(directory, "calls.jsonl"),
          "utf-8"
        );

        expect(calls).toContain(
          '["install","--ignore-scripts","--lockfile-only","--config.minimum-release-age-strict=true"]'
        );
        expect(calls).toContain(
          '["install","--frozen-lockfile","--ignore-scripts"]'
        );

        const patched = calls.indexOf('["exec","effect-tsgo","patch"]');

        expect(patched).toBeGreaterThan(
          calls.indexOf('["install","--frozen-lockfile","--ignore-scripts"]')
        );
        expect(patched).toBeLessThan(calls.indexOf('"typecheck:parity"'));
        expect(result.stdout).toContain("0.2.2 -> 0.3.0");
      }
    );
  });

  it.each([
    "@effect/tsgo@0.3.0",
    "@effect/tsgo-linux-x64@0.3.0",
    "@tsrs/win32-arm64@0.21.0",
  ])(
    "refuses young %s before changing either pin or installing",
    (youngPin) => {
      withFixture(
        {
          effectVersion: "0.3.0",
          tsrsVersion: "0.21.0",
          youngPin,
        },
        ({ directory, run }) => {
          const before = manifestFiles.map((file) =>
            readFileSync(path.join(directory, file), "utf-8")
          );

          const result = run();

          const after = manifestFiles.map((file) =>
            readFileSync(path.join(directory, file), "utf-8")
          );

          expect(result.status).toBe(1);
          expect(fenceMessage(result.stderr.trim())).toMatchObject({
            what: `${youngPin} is 0m old.`,
            why: "The release-age window is 24h.",
          });
          expect(result.stderr).toMatch(
            /Fix: rerun `pnpm bump:checkers` after \d{4}-\d{2}-\d{2}T.*Z\./u
          );
          expect(after).toEqual(before);
          expect(
            readFileSync(path.join(directory, "calls.jsonl"), "utf-8")
          ).not.toMatch(/"(?:install|typecheck:parity)"/u);
          expect(result.stdout).toContain("parity: not run");
        }
      );
    }
  );

  it("bumps a moving pin without aging the unchanged checker", () => {
    withFixture(
      { tsrsVersion: "0.21.0", youngPin: "@effect/tsgo@0.2.2" },
      ({ directory, run }) => {
        const result = run();

        expect(result.status, result.stderr).toBe(0);
        expect(
          readFileSync(path.join(directory, "package.json"), "utf-8")
        ).toContain('"tsrs": "0.21.0"');
        expect(
          readFileSync(path.join(directory, "calls.jsonl"), "utf-8")
        ).not.toContain('"@effect/tsgo@0.2.2"');
        expect(result.stdout).toContain("parity: pass");
      }
    );
  });

  it.each([
    { alignment: "not aligned", bundledTsrs: "0.19.0" },
    { alignment: "unknown", bundledTsrs: "" },
  ])(
    "reports $alignment tsrs versions and still checks parity",
    ({ alignment, bundledTsrs }) => {
      withFixture({ bundledTsrs }, ({ run }) => {
        const result = run();
        expect(result.status, result.stderr).toBe(0);
        expect(result.stdout).toContain(`alignment: ${alignment}`);
        expect(result.stdout).toContain("parity: pass");
      });
    }
  );

  it("names a failed npm invocation and its next command", () => {
    withFixture({ npmExit: 3 }, ({ run }) => {
      const result = run();
      expect(result.status).toBe(1);
      expect(result.stderr).toContain("CheckerBumpError");
      expect(result.stderr).toContain("read npm latest for tsrs failed");
      expect(result.stderr).toContain(
        "Next command: pnpm view tsrs dist-tags.latest --json"
      );
    });
  });

  it("fails the bump when checker parity fails", () => {
    withFixture({ parityExit: 1 }, ({ run }) => {
      const result = run();
      expect(result.status).toBe(1);
      expect(result.stderr).toContain("CheckerBumpError");
      expect(result.stderr).toContain("Next command: pnpm typecheck:parity");
      expect(result.stdout).toContain("parity: fail");
    });
  });
});
