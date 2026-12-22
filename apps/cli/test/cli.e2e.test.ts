// @effect-diagnostics nodeBuiltinImport:off asyncFunction:off newPromise:off globalTimers:off -- Black-box tests of the built binary: they spawn dist/cli.js as a child process and assert on stdout, stderr, and exit codes. Node built-ins and a Promise-based stdio conversation are the right tools at that boundary, so the Effect-native diagnostics are off here.
import { spawn, spawnSync } from "node:child_process";
import path from "node:path";

import { NodeServices } from "@effect/platform-node";
import { describe, expect, it } from "@effect/vitest";
import { CallEntrySchema, OutcomeSchema } from "@rat-stack/devtools";
import { Effect, FileSystem, Schema } from "effect";
import * as McpSchema from "effect/ai/McpSchema";

import { codeModeLimits } from "../src/surfaces.js";

const cliDir = path.resolve(import.meta.dirname, "..");

const repoRoot = path.resolve(cliDir, "../..");

const cliPath = path.join(cliDir, "dist", "cli.js");

const readmePath = path.join(repoRoot, "README.md");

const decodeOpenApi = Schema.decodeUnknownSync(
  Schema.fromJsonString(
    Schema.Struct({
      paths: Schema.Record(
        Schema.String,
        Schema.Record(Schema.String, Schema.Unknown)
      ),
    })
  )
);

const JsonRpcResponse = Schema.Struct({
  error: Schema.optional(Schema.Unknown),
  id: Schema.optional(Schema.Finite),
  result: Schema.optional(Schema.Unknown),
});

const decodeJsonRpcResponse = Schema.decodeUnknownSync(
  Schema.fromJsonString(JsonRpcResponse)
);

const decodeDevtoolsCall = Schema.decodeUnknownSync(
  Schema.Struct({
    structuredContent: Schema.Struct({
      result: Schema.Struct({
        entries: Schema.Array(CallEntrySchema),
        matched: Schema.Int,
      }),
    }),
  })
);

const decodeExecuteCall = Schema.decodeUnknownSync(
  Schema.Struct({
    content: Schema.Array(Schema.Struct({ text: Schema.String })),
    isError: Schema.optional(Schema.Boolean),
    structuredContent: Schema.optional(
      Schema.Struct({
        result: Schema.Unknown,
        truncated: Schema.Boolean,
      })
    ),
  })
);

const decodeToolsList = Schema.decodeUnknownSync(
  Schema.Struct({
    tools: Schema.Array(
      Schema.Struct({
        annotations: Schema.optional(
          Schema.Struct({ readOnlyHint: Schema.optional(Schema.Boolean) })
        ),
        name: Schema.String,
      })
    ),
  })
);

const runCli = (arguments_: readonly string[]) =>
  spawnSync(process.execPath, [cliPath, ...arguments_], {
    cwd: repoRoot,
    encoding: "utf-8",
  });

const decodeWarmStatus = Schema.decodeUnknownSync(
  Schema.Struct({
    structuredContent: Schema.Struct({ compilerVersion: Schema.String }),
  })
);

const mcpConversation = async (
  messages: readonly object[],
  flags: readonly string[] = []
): Promise<(typeof JsonRpcResponse.Type)[]> =>
  // oxlint-disable-next-line promise/avoid-new -- A child process conversation has no library Promise to return.
  await new Promise<(typeof JsonRpcResponse.Type)[]>((resolve, reject) => {
    const child = spawn(process.execPath, [cliPath, "mcp", ...flags], {
      cwd: repoRoot,
      stdio: ["pipe", "pipe", "pipe"],
    });

    const responses: (typeof JsonRpcResponse.Type)[] = [];
    const wanted = messages.filter((message) => "id" in message).length;
    let buffer = "";
    let output = "";
    let stderr = "";

    const timer = setTimeout(() => {
      child.kill();
      reject(
        new Error(`mcp timed out with stdout: ${output} stderr: ${stderr}`)
      );
    }, 15_000);

    child.stderr.setEncoding("utf-8");
    child.stderr.on("data", (chunk: string) => {
      stderr += chunk;
    });
    child.on("exit", (code) => {
      if (responses.length < wanted) {
        clearTimeout(timer);
        reject(
          new Error(
            `mcp exited with code ${code} after ${responses.length} of ${wanted} responses. stdout: ${output} stderr: ${stderr} Fix: build the CLI and its workspace dependencies first with \`pnpm turbo run build --filter=@rat-stack/cli...\`.`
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
        if (!line.trimStart().startsWith("{")) {
          continue;
        }

        const message = decodeJsonRpcResponse(line);

        if (message.id !== undefined) {
          responses.push(message);
        }
      }

      if (responses.length >= wanted) {
        clearTimeout(timer);
        child.kill();
        resolve(responses);
      }
    });
    child.on("error", reject);

    for (const message of messages) {
      child.stdin.write(`${JSON.stringify(message)}\n`);
    }
  });

describe("built CLI", () => {
  it("prints help and exits cleanly", () => {
    const result = runCli(["--help"]);

    expect(result.status).toBe(0);
    expect(result.stdout).toContain("USAGE");
    expect(result.stdout).not.toContain("registerInterest");

    for (const name of ["stats", "catalog", "openapi", "serve", "mcp"]) {
      expect(result.stdout).toContain(name);
    }
  });

  it("prints human-readable stats without --json", () => {
    const result = runCli(["stats", readmePath]);

    expect(result.status).toBe(0);
    expect(result.stdout).toContain(readmePath);
    expect(result.stdout).toMatch(/words:\s+\d+/u);
  });

  it("prints JSON stats and exits cleanly", () => {
    const result = runCli(["stats", readmePath, "--json"]);

    expect(result.status).toBe(0);
    expect(result.stdout).toContain(`"path": "${readmePath}"`);
    expect(result.stdout).toMatch(/"words": \d+/u);
  });

  it("reports the typed failure and exits one for a missing file", () => {
    const result = runCli(["stats", "this-file-does-not-exist.txt"]);

    expect(result.status).toBe(1);
    expect(`${result.stdout}${result.stderr}`).toContain(
      "Could not read this-file-does-not-exist.txt: no such file"
    );
    expect(`${result.stdout}${result.stderr}`).not.toContain("ENOENT");
  });

  it("prints the catalog as TypeScript declarations", () => {
    const result = runCli(["catalog", "--types"]);

    expect(result.status).toBe(0);
    expect(result.stdout).toContain("declare const tools: {");
    expect(result.stdout).toContain("readonly inspectFile: (input:");
  });

  it("prints an OpenAPI document with one path per capability", () => {
    const result = runCli(["openapi"]);

    expect(result.status).toBe(0);
    const document = decodeOpenApi(result.stdout);
    expect(document.paths["/inspectFile"]?.post).toBeDefined();
  });
});

const initialize = [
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
] as const;

describe("built MCP server", () => {
  it.effect(
    "lists and reads portable skills from the workspace MCP server",
    () =>
      Effect.gen(function* testSkillsOverStdio() {
        const uri = "skill://rat-stack/security-audit/SKILL.md";

        const responses = yield* Effect.promise(() =>
          mcpConversation([
            ...initialize,
            { id: 2, jsonrpc: "2.0", method: "skills/list", params: {} },
            { id: 3, jsonrpc: "2.0", method: "skills/get", params: { uri } },
            {
              id: 4,
              jsonrpc: "2.0",
              method: "resources/read",
              params: { uri },
            },
          ])
        );

        const { skills } = yield* Schema.decodeUnknownEffect(
          Schema.Struct({ skills: Schema.Array(McpSchema.Skill) })
        )(responses.find(({ id }) => id === 2)?.result);

        expect(skills).toHaveLength(25);

        const { skill } = yield* Schema.decodeUnknownEffect(
          Schema.Struct({ skill: McpSchema.Skill })
        )(responses.find(({ id }) => id === 3)?.result);

        expect(skill).toEqual(skills.find((entry) => entry.uri === uri));

        const fs = yield* FileSystem.FileSystem;

        const original = yield* fs.readFileString(
          path.join(repoRoot, "skills/security-audit/SKILL.md")
        );

        expect(responses.find(({ id }) => id === 4)?.result).toEqual({
          contents: [{ mimeType: "text/markdown", text: original, uri }],
        });
      }).pipe(Effect.provide(NodeServices.layer))
  );

  it("runs a program against the capabilities in code mode", async () => {
    const responses = await mcpConversation(
      [
        ...initialize,
        {
          id: 2,
          jsonrpc: "2.0",
          method: "tools/call",
          params: {
            arguments: {
              code: `const stats = await tools.inspectFile({ path: ${JSON.stringify(readmePath)} }); return stats.lines > 10;`,
            },
            name: "execute",
          },
        },
      ],
      ["--code-mode"]
    );

    const call = responses.find((response) => response.id === 2);
    expect(call?.error).toBeUndefined();
    expect(call?.result).toMatchObject({
      structuredContent: { logs: [], result: true },
    });
  });

  it.each([
    { flags: ["--code-mode"], surface: "code mode" },
    { flags: ["--devtools", "--code-mode"], surface: "devtools code mode" },
  ])("caps tool calls and output in $surface", async ({ flags }) => {
    const { maxOutputBytes, maxToolCalls } = codeModeLimits;

    const responses = await mcpConversation(
      [
        ...initialize,
        {
          id: 2,
          jsonrpc: "2.0",
          method: "tools/call",
          params: {
            arguments: {
              code: `for (let i = 0; i < ${maxToolCalls * 2}; i++) { await tools.$codemode.search({ query: "inspect" }); } return "finished";`,
            },
            name: "execute",
          },
        },
        {
          id: 3,
          jsonrpc: "2.0",
          method: "tools/call",
          params: {
            arguments: {
              code: `return "x".repeat(${maxOutputBytes * 2});`,
            },
            name: "execute",
          },
        },
      ],
      flags
    );

    const calls = decodeExecuteCall(
      responses.find((response) => response.id === 2)?.result
    );

    expect(calls.isError).toBe(true);
    expect(calls.content.map(({ text }) => text).join("\n")).toContain(
      `limit of ${maxToolCalls} tool calls`
    );

    const output = decodeExecuteCall(
      responses.find((response) => response.id === 3)?.result
    );

    expect(output.isError).not.toBe(true);
    expect(output.structuredContent?.truncated).toBe(true);
    expect(
      new TextEncoder().encode(JSON.stringify(output.structuredContent?.result))
        .length
    ).toBeLessThanOrEqual(maxOutputBytes);
  });

  it("lists the capabilities as tools over stdio", async () => {
    const responses = await mcpConversation([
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
      { id: 2, jsonrpc: "2.0", method: "tools/list", params: {} },
    ]);

    const listing = responses.find((response) => response.id === 2);
    expect(listing?.error).toBeUndefined();
    const result = decodeToolsList(listing?.result);

    const tool = result.tools.find(
      (candidate) => candidate.name === "inspectFile"
    );

    expect(tool).toBeDefined();
    expect(tool?.annotations?.readOnlyHint).toBe(true);
  });

  it.each([
    { flags: [], listed: false },
    { flags: ["--devtools"], listed: true },
  ])(
    "offers warm check only with --devtools: $flags",
    async ({ flags, listed }) => {
      const responses = await mcpConversation(
        [
          ...initialize,
          { id: 2, jsonrpc: "2.0", method: "tools/list", params: {} },
          ...(listed
            ? [
                {
                  id: 3,
                  jsonrpc: "2.0",
                  method: "tools/call",
                  params: { arguments: {}, name: "warm_status" },
                },
              ]
            : []),
        ],
        flags
      );

      const { tools } = decodeToolsList(
        responses.find((response) => response.id === 2)?.result
      );

      const names = new Set(tools.map(({ name }) => name));

      for (const name of [
        "check_types",
        "find_symbol",
        "read_symbol",
        "warm_status",
      ]) {
        expect(names.has(name), name).toBe(listed);
      }

      if (listed) {
        const { structuredContent } = decodeWarmStatus(
          responses.find((response) => response.id === 3)?.result
        );

        expect(structuredContent.compilerVersion).toContain("+effect-tsgo");
      }
    }
  );

  it("records calls and answers rat_list_calls with --devtools", async () => {
    const responses = await mcpConversation(
      [
        ...initialize,
        {
          id: 2,
          jsonrpc: "2.0",
          method: "tools/call",
          params: {
            arguments: {
              code: `await tools.inspectFile({ path: ${JSON.stringify(readmePath)} }); return await tools.rat_list_calls({});`,
            },
            name: "execute",
          },
        },
      ],
      ["--devtools", "--code-mode"]
    );

    const call = responses.find((response) => response.id === 2);
    expect(call?.error).toBeUndefined();

    const { structuredContent } = decodeDevtoolsCall(call?.result);
    const { entries, matched } = structuredContent.result;
    const [entry] = entries;

    expect(matched).toBe(1);
    expect(entry).toMatchObject({
      capability: "inspectFile",
      input: { path: readmePath },
    });
    expect(
      entry !== undefined && OutcomeSchema.guards.Succeeded(entry.outcome)
    ).toBe(true);
  });
});
