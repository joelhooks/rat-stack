// @effect-diagnostics nodeBuiltinImport:off asyncFunction:off newPromise:off globalTimers:off -- Black-box tests of the published ratstack package: they spawn dist/npm/ratstack as npm would install it and assert on its files, stdout, and an MCP stdio conversation. Node built-ins and a Promise-based stdio conversation are the right tools at that boundary.
import { execFileSync, spawn, spawnSync } from "node:child_process";
import {
  mkdirSync,
  mkdtempSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import { describe, expect, it } from "@effect/vitest";
import { localLearnCapabilities } from "@rat-stack/learn/local";
import { Schema } from "effect";

import { ConformanceScorecard } from "../src/verify.js";
import { VERSION } from "../src/version.js";

const packageDir = path.resolve(import.meta.dirname, "..", "dist", "npm");

const binPath = path.join(packageDir, "ratstack");

const scorecard = Schema.decodeUnknownSync(
  Schema.fromJsonString(ConformanceScorecard)
);

const declarations = `struct State {
    count: Int,
}

impl State {
    action init() -> State {
        State { count: 0 }
    }

    action step(self) -> State {
        require self.count == 0;
        Self { count: 1 }
    }

    fn bounded(self) -> Bool {
        self.count <= 1
    }

    fn empty(self) -> Bool {
        self.count == 0
    }
}
`;

const models = `model safe {
    init = State::init;
    next = State::step;
    deadlock = false;
    invariants = [State::bounded];
}

model bug {
    ..safe;
    invariants = [State::empty];
    expect = invariant(State::empty);
}
`;

const counter = `${declarations}\n${models}`;

const learnNames = localLearnCapabilities.map(
  (capability) => capability.contract.name
);

const PackEntry = Schema.Struct({
  filename: Schema.String,
  files: Schema.Array(Schema.Struct({ path: Schema.String })),
  name: Schema.String,
  version: Schema.String,
});

const decodePackOutput = Schema.decodeUnknownSync(
  Schema.fromJsonString(
    Schema.Union([
      Schema.Tuple([PackEntry]),
      Schema.Struct({ ratstack: PackEntry }),
    ])
  )
);

const decodePack = (stdout: string) => {
  const output = decodePackOutput(stdout);

  return "ratstack" in output ? output.ratstack : output[0];
};

const verifyPackedFiles = (archive: string, files: readonly string[]) => {
  const chunkPath = /^assets\/[\w-]+\.js$/u;
  const chunks = files.filter((file) => chunkPath.test(file));

  expect(chunks.length).toBeGreaterThan(0);
  expect(
    files.filter((file) => !chunkPath.test(file)).toSorted()
  ).toStrictEqual([
    "README.md",
    "THIRD_PARTY_LICENSES.md",
    "authority-matrix.d.ts",
    "conformance.d.ts",
    "conformance.js",
    "package.json",
    "ratstack",
    "ratstack.js",
    "vectors/authority-boundary.v1.json",
    "vectors/verdict-lattice.v1.json",
    "verdict.d.ts",
    "verdict.js",
  ]);

  const readMember = (file: string) =>
    execFileSync("tar", ["-xOf", archive, `package/${file}`], {
      encoding: "utf-8",
      maxBuffer: Number.POSITIVE_INFINITY,
    });

  expect(readMember("THIRD_PARTY_LICENSES.md")).toContain("## effect@");

  for (const file of [
    "ratstack.js",
    "conformance.js",
    "verdict.js",
    ...chunks,
  ]) {
    const source = readMember(file);

    for (const marker of [
      "acorn",
      "packages/devtools",
      "packages/warm-check",
      "check_types",
      "rat_call",
      "rat_test_person",
      "sandbox-subprocess",
    ]) {
      expect(source.includes(marker), `${file} contains ${marker}`).toBe(false);
    }
  }
};

const verifyConformance = (archive: string, directory: string) => {
  execFileSync("tar", ["-xf", archive, "-C", directory]);
  const cwd = path.join(directory, "package");

  expect(
    statSync(path.join(cwd, "conformance.js")).size +
      statSync(path.join(cwd, "verdict.js")).size
  ).toBeLessThan(15_000);

  execFileSync(
    process.execPath,
    [
      "--input-type=module",
      "--eval",
      `
    import assert from "node:assert/strict";
    import { registerHooks } from "node:module";
    import authority from "ratstack/vectors/authority-boundary.v1.json" with { type: "json" };
    import verdicts from "ratstack/vectors/verdict-lattice.v1.json" with { type: "json" };

    registerHooks({
      resolve(specifier, context, next) {
        assert.ok(["ratstack/conformance", "./verdict.js"].includes(specifier), specifier);
        return next(specifier, context);
      }
    });
    const kit = await import("ratstack/conformance");
    assert.deepEqual(kit.verifyAuthorityVectors(authority), { total: 858, passed: 858, mismatches: [] });
    assert.deepEqual(kit.verifyVerdictVectors(verdicts), { total: 112, passed: 112, mismatches: [] });

    assert.deepEqual(kit.verifyAuthorityProfile(
      [{ id: "cross-tenant", input: { tenant: 1, project: 2 }, expected: "isolate" }],
      () => "publish"
    ).mismatches, [{ id: "cross-tenant", expected: "isolate", actual: "publish" }]);
    assert.equal(kit.gateVerdictAllows(kit.combineGateVerdicts(["retired"])), false);
    assert.deepEqual(kit.assessEvidenceCompleteness(["retired", "unknown", "fail"]), {
      verdict: "fail", completeness: "partial", observedCount: 1, unknownCount: 1, retiredCount: 1
    });

    const decoder = () => kit.createReadingDecoder(Number, n => n === 0 ? "pass" : "fail");
    const original = decoder();
    const reading = original.read(0);
    assert.ok(kit.isVerifiedReading(reading));
    assert.ok(Object.isFrozen(reading));
    assert.equal(kit.evaluateGate(original, reading), "pass");
    assert.equal(kit.evaluateGate(original, { ...reading }), "unknown");
    assert.equal(kit.evaluateGate(decoder(), reading), "unknown");
  `,
    ],
    { cwd }
  );

  execFileSync(
    "tsc",
    [
      "--ignoreConfig",
      "--noEmit",
      "--strict",
      "--skipLibCheck",
      "false",
      "--module",
      "nodenext",
      "conformance.d.ts",
    ],
    { cwd }
  );
};

const decodeJsonRpcResponse = Schema.decodeUnknownSync(
  Schema.fromJsonString(
    Schema.Struct({
      id: Schema.optional(Schema.Finite),
      result: Schema.optional(Schema.Unknown),
    })
  )
);

const toolsList = Schema.Struct({
  tools: Schema.Array(
    Schema.Struct({
      name: Schema.String,
      outputSchema: Schema.optionalKey(
        Schema.Struct({ type: Schema.optionalKey(Schema.String) })
      ),
    })
  ),
});

const decodeToolsList = Schema.decodeUnknownSync(toolsList);

const decodePreferences = Schema.decodeUnknownSync(
  Schema.fromJsonString(
    Schema.Struct({ visual: Schema.String, width: Schema.String })
  )
);

const runRatstack = (arguments_: readonly string[], directory = packageDir) =>
  spawnSync(binPath, arguments_, {
    encoding: "utf-8",
    env: { ...process.env, RAT_LEARN_DIRECTORY: directory },
  });

const listTools = async (
  launcher: string,
  cwd: string
): Promise<typeof toolsList.Type.tools> =>
  // oxlint-disable-next-line promise/avoid-new -- A child process conversation has no library Promise to return.
  await new Promise<typeof toolsList.Type.tools>((resolve, reject) => {
    const child = spawn(launcher, ["mcp"], {
      cwd,
      stdio: ["pipe", "pipe", "pipe"],
    });

    let buffer = "";
    let output = "";
    let stderr = "";
    let listed = false;

    const timer = setTimeout(() => {
      child.kill();
      reject(
        new Error(
          `ratstack mcp timed out with stdout: ${output} stderr: ${stderr}`
        )
      );
    }, 15_000);

    child.stderr.setEncoding("utf-8");
    child.stderr.on("data", (chunk: string) => {
      stderr += chunk;
    });
    child.on("exit", (code) => {
      if (!listed) {
        clearTimeout(timer);
        reject(
          new Error(
            `ratstack mcp exited with code ${code} before listing tools. stdout: ${output} stderr: ${stderr} Fix: build the package first with \`pnpm turbo run build --filter=@rat-stack/cli...\`.`
          )
        );
      }
    });

    child.stdout.setEncoding("utf-8");
    child.stdout.on("data", (chunk: string) => {
      buffer += chunk;
      output += chunk;
      const lines = buffer.split("\n");
      buffer = lines.pop() ?? "";

      for (const line of lines) {
        const message = line.trimStart().startsWith("{")
          ? decodeJsonRpcResponse(line)
          : null;

        if (message?.id === 2) {
          listed = true;
          clearTimeout(timer);
          child.kill();
          resolve(decodeToolsList(message.result).tools);
        }
      }
    });
    child.on("error", reject);

    for (const message of [
      {
        id: 1,
        jsonrpc: "2.0",
        method: "initialize",
        params: {
          capabilities: {},
          clientInfo: { name: "e2e", version: "0.0.0" },
          protocolVersion: "2025-06-18",
        },
      },
      { jsonrpc: "2.0", method: "notifications/initialized" },
      { id: 2, jsonrpc: "2.0", method: "tools/list" },
    ]) {
      child.stdin.write(`${JSON.stringify(message)}\n`);
    }
  });

describe("published ratstack package", () => {
  it("lists the local learn commands, verify and mcp", () => {
    const help = runRatstack(["--help"]).stdout;

    const subcommands = help
      .slice(help.indexOf("SUBCOMMANDS"))
      .split("\n")
      .slice(1)
      .flatMap((line) => {
        const name = /^ {2}(?<name>\S+)/u.exec(line)?.groups?.name;

        return name === undefined ? [] : [name];
      });

    expect(subcommands.toSorted()).toStrictEqual(
      [...learnNames, "mcp", "verify"].toSorted()
    );
  });

  it("checks both portable vector suites without a protocol directory", () => {
    const result = runRatstack(["verify", "--json"]);
    expect(result.status).toBe(0);
    expect(scorecard(result.stdout)).toMatchObject({
      schemaVersion: 1,
      version: VERSION,
      passed: true,
      vectors: { authority: 858, verdict: 112, total: 970, passed: true },
      spock: { status: "skipped", files: 0 },
    });
  });

  it("checks models that import a shared module without its own model", () => {
    const directory = mkdtempSync(path.join(tmpdir(), "ratstack-import-"));

    try {
      const common = path.join(directory, "common.spock");
      writeFileSync(common, declarations);
      writeFileSync(
        path.join(directory, "main.spock"),
        `use common::*;\n\n${models}`
      );

      const verify = () =>
        runRatstack(["verify", "--specs", directory, "--json"]);

      const result = verify();
      expect(result.status).toBe(0);
      expect(scorecard(result.stdout).spock).toMatchObject({
        status: "checked",
        files: 2,
        modelsPassed: 2,
        modelsFailed: 0,
      });

      writeFileSync(common, "struct State {");
      const broken = verify();
      expect(broken.status).toBe(1);
      expect(scorecard(broken.stdout).spock.status).toBe("failed");
    } finally {
      rmSync(directory, { force: true, recursive: true });
    }
  });

  it("grades the safe model and its expected counterexample, then catches a surviving mutant", () => {
    const directory = mkdtempSync(path.join(tmpdir(), "ratstack-spock-"));

    try {
      const nested = path.join(directory, "spec", "nested");
      mkdirSync(nested, { recursive: true });
      const file = path.join(nested, "Counter.spock");
      writeFileSync(file, counter);

      const result = runRatstack([
        "verify",
        "--specs",
        directory,
        "--json",
        "--require-spock",
      ]);

      expect(result.status).toBe(0);
      expect(scorecard(result.stdout).spock).toEqual({
        status: "checked",
        files: 1,
        modelsPassed: 2,
        modelsFailed: 0,
        obligationsProved: 0,
      });

      const proof = spawnSync(binPath, ["verify", "--prove", "--json"], {
        cwd: directory,
        encoding: "utf-8",
      });

      const hasSolver = spawnSync("z3", ["-version"]).status === 0;
      expect(proof.status).toBe(0);
      expect(scorecard(proof.stdout).spock).toMatchObject({
        status: hasSolver ? "proved" : "not-checked",
        obligationsProved: hasSolver ? 3 : 0,
      });

      if (hasSolver) {
        writeFileSync(
          file,
          counter
            .replace("require self.count == 0", "require self.count < 1")
            .replace("Self { count: 1 }", "Self { count: self.count + 1 }")
            .replace("self.count <= 1", "self.count != -1")
        );

        const cti = runRatstack([
          "verify",
          "--specs",
          directory,
          "--prove",
          "--json",
        ]);

        expect(cti.status).toBe(1);
        expect(scorecard(cti.stdout)).toMatchObject({
          passed: false,
          spock: { status: "failed", modelsPassed: 2, obligationsProved: 2 },
          failures: [expect.stringContaining("unproved")],
        });
      }

      writeFileSync(
        file,
        counter.replace("self.count == 0\n", "self.count <= 1\n")
      );
      const failed = runRatstack(["verify", "--specs", directory, "--json"]);
      expect(failed.status).toBe(1);
      expect(scorecard(failed.stdout)).toMatchObject({
        passed: false,
        spock: { status: "failed", modelsPassed: 1, modelsFailed: 1 },
      });
    } finally {
      rmSync(directory, { force: true, recursive: true });
    }
  });

  it("reads and changes local preferences without a checkout or the network", () => {
    const directory = mkdtempSync(path.join(tmpdir(), "ratstack-e2e-"));

    try {
      expect(
        decodePreferences(runRatstack(["learnPreferences"], directory).stdout)
      ).toMatchObject({ visual: "inline-text", width: "narrow" });

      runRatstack(["learnSetPreferences", "--width", "wide"], directory);

      expect(
        decodePreferences(runRatstack(["learnPreferences"], directory).stdout)
      ).toMatchObject({ width: "wide" });
    } finally {
      rmSync(directory, { force: true, recursive: true });
    }
  });

  it("checks conformance without dependencies and serves only learn tools over MCP from the tarball", async () => {
    const directory = mkdtempSync(path.join(tmpdir(), "ratstack-pack-"));

    try {
      const pack = decodePack(
        execFileSync(
          "npm",
          ["pack", "--json", "--pack-destination", directory],
          {
            cwd: packageDir,
            encoding: "utf-8",
          }
        )
      );

      expect(pack.name).toBe("ratstack");
      expect(pack.version).toBe(VERSION);

      const archive = path.join(directory, pack.filename);

      verifyPackedFiles(
        archive,
        pack.files.map((file) => file.path)
      );

      verifyConformance(archive, directory);

      execFileSync(
        "npm",
        [
          "install",
          "--offline",
          "--ignore-scripts",
          "--no-audit",
          "--no-fund",
          "--no-package-lock",
          archive,
        ],
        { cwd: directory }
      );

      const launcher = path.join(directory, "node_modules", ".bin", "ratstack");
      writeFileSync(path.join(directory, "Counter.spock"), counter);

      for (const required of [false, true]) {
        const result = spawnSync(
          process.execPath,
          [
            launcher,
            "verify",
            "--specs",
            directory,
            "--json",
            ...(required ? ["--require-spock"] : []),
          ],
          {
            cwd: directory,
            encoding: "utf-8",
            env: { ...process.env, PATH: directory },
          }
        );

        expect(result.status).toBe(required ? 1 : 0);
        expect(scorecard(result.stdout)).toMatchObject({
          passed: !required,
          spock: { status: "not-checked", files: 1 },
        });
      }

      expect(
        execFileSync(launcher, ["--version"], {
          cwd: directory,
          encoding: "utf-8",
        })
      ).toContain(VERSION);

      const tools = await listTools(launcher, directory);
      expect(tools.map((tool) => tool.name).toSorted()).toStrictEqual(
        learnNames.toSorted()
      );

      for (const name of learnNames) {
        expect(
          tools.find((tool) => tool.name === name)?.outputSchema?.type
        ).toBe("object");
      }
    } finally {
      rmSync(directory, { force: true, recursive: true });
    }
  });
});
