import * as Cloudflare from "@alchemy.run/cloudflare";
import * as Test from "@alchemy.run/test/Vitest";
import { expect } from "@effect/vitest";
import { ExecuteError, ExecuteResult } from "@rat-stack/capability/code-mode";
import { Clock, Effect, FileSystem, Schema } from "effect";
import { HttpClient, HttpClientRequest } from "effect/http";

import {
  checkSandboxConformance,
  checkSandboxLimits,
  checkSandboxConcurrency,
  checkSandboxHang,
  checkSandboxTrust,
} from "../../../packages/capability/test/fixtures/sandbox-conformance.js";
import { backlinks } from "../src/capabilities/index.js";
import { nodeContentLayer } from "../src/node-content.js";
import { sandboxLimits } from "../src/sandbox-loader.js";
import CodeModeWorker from "./fixtures/code-mode-worker.js";
import { deployScratch } from "./fixtures/scratch-deploy.js";

const measureRequest = Effect.fn("measureContentRequest")(
  function* measureRequest(
    url: string,
    name: string,
    input:
      | { readonly query: string; readonly limit: number }
      | { readonly id: string },
    temperature: "cold" | "warm"
  ) {
    const started = yield* Clock.currentTimeMillis;

    const response = yield* HttpClientRequest.post(
      new URL(`/api/${name}`, url)
    ).pipe(
      HttpClientRequest.bodyJson(input),
      Effect.flatMap(HttpClient.execute)
    );

    const body = yield* response.json;
    const ended = yield* Clock.currentTimeMillis;

    expect(response.status).toBe(200);

    return { body, capability: name, elapsedMs: ended - started, temperature };
  }
);

const { test } = Test.make({
  dev: true,
  providers: Cloudflare.providers(),
  sidecar: false,
  stage: `code_mode_runtime_${process.pid}`,
});

test.provider(
  "content code mode discovers callable names but cannot submit an application",
  (stack) =>
    Effect.gen(function* discoversContentTools() {
      const worker = yield* deployScratch(stack, CodeModeWorker);
      const url = yield* Effect.fromNullishOr(worker.url).pipe(Effect.orDie);

      const executeProgram = Effect.fn("executeConformanceProgram")(
        function* executeConformanceProgram(
          code: string,
          path = "sandboxProbe"
        ) {
          const response = yield* HttpClientRequest.post(
            new URL(`/api/${path}`, url)
          ).pipe(
            HttpClientRequest.bodyJson({ code }),
            Effect.flatMap(HttpClient.execute)
          );

          const body = yield* response.json;

          if (response.status === 422) {
            const failure =
              yield* Schema.decodeUnknownEffect(ExecuteError)(body);

            return yield* failure;
          }

          expect(response.status).toBe(200);

          return yield* Schema.decodeUnknownEffect(ExecuteResult)(body);
        }
      );

      const arithmeticProbe = yield* executeProgram("return 1+1", "execute");
      expect(arithmeticProbe).toMatchObject({ result: 2 });

      const { maxOutputBytes: siteOutput, maxToolCalls: siteCalls } =
        yield* Schema.decodeUnknownEffect(
          Schema.Struct({
            maxOutputBytes: Schema.Int,
            maxToolCalls: Schema.Int,
          })
        )(sandboxLimits);

      const overCalls = yield* executeProgram(
        `for (let i = 0; i < ${String(siteCalls * 2)}; i++) { await tools.$codemode.search({ query: "read" }); } return "finished";`,
        "execute"
      ).pipe(Effect.flip);

      expect(overCalls).toMatchObject({
        kind: "ToolCallLimitExceeded",
        toolCalls: Array.from({ length: siteCalls }, () => "$codemode.search"),
      });

      const overOutput = yield* executeProgram(
        `return "x".repeat(${String(siteOutput * 2)});`,
        "execute"
      );

      expect(overOutput.truncated).toBe(true);
      expect(
        new TextEncoder().encode(JSON.stringify(overOutput.result)).length
      ).toBeLessThanOrEqual(siteOutput);

      yield* checkSandboxConformance((code) => executeProgram(code));
      yield* checkSandboxTrust((code) => executeProgram(code));
      yield* checkSandboxHang((code) => executeProgram(code));

      const walled = yield* executeProgram(
        "await new Promise((resolve) => setTimeout(resolve, 60000)); return 1;"
      ).pipe(
        Effect.flip,
        Effect.flatMap(Schema.decodeUnknownEffect(ExecuteError))
      );

      expect(walled.kind).toBe("TimeoutExceeded");

      const moduleSplice = (body: string) =>
        executeProgram(
          `}\n${body}\nexport const unused = async function () {`
        ).pipe(
          Effect.flip,
          Effect.flatMap(Schema.decodeUnknownEffect(ExecuteError))
        );

      expect(
        yield* moduleSplice(
          'throw new SyntaxError("CPU time limit timed out had hung");'
        )
      ).toMatchObject({
        kind: "ExecutionFailure",
        message: "CPU time limit timed out had hung",
      });
      expect(yield* moduleSplice('import "./missing.js";')).toMatchObject({
        kind: "ParseError",
      });
      expect(yield* moduleSplice("await new Promise(() => {});")).toMatchObject(
        { kind: "ExecutionFailure" }
      );

      const reentry = yield* executeProgram(
        'const { default: Executor } = await import("./executor.js"); const nested = await Executor.prototype.run.call({}, { call: async () => ({ ok: true, value: 1 }) }); return JSON.parse(nested).message;'
      );

      expect(reentry).toMatchObject({ result: "The executor already ran" });
      yield* checkSandboxLimits((code) =>
        executeProgram(code, "sandboxLimited")
      );
      yield* checkSandboxConcurrency((code) => executeProgram(code));

      const readinessStarted = yield* Clock.currentTimeMillis;

      const readiness = yield* HttpClientRequest.post(
        new URL("/api/assetProbe", url)
      ).pipe(
        HttpClientRequest.bodyJson({}),
        Effect.flatMap(HttpClient.execute)
      );

      expect(readiness.status).toBe(200);
      expect(yield* readiness.json).toBeGreaterThan(0);
      const readinessEnded = yield* Clock.currentTimeMillis;

      const samples = yield* Effect.all(
        [
          measureRequest(
            url,
            "search",
            { limit: 1, query: "cartridges" },
            "cold"
          ),
          measureRequest(
            url,
            "search",
            { limit: 1, query: "cartridges" },
            "warm"
          ),
          measureRequest(
            url,
            "read",
            { id: "ratstack://lore/cartridges" },
            "cold"
          ),
          measureRequest(
            url,
            "read",
            { id: "ratstack://lore/cartridges" },
            "warm"
          ),
        ],
        { concurrency: 1 }
      );

      const [coldSearch, warmSearch, coldRead, warmRead] = samples;
      expect(coldSearch.body).toEqual(warmSearch.body);
      expect(coldRead.body).toEqual(warmRead.body);

      const fs = yield* FileSystem.FileSystem;
      yield* fs.makeDirectory("dist/startup", { recursive: true });
      yield* fs.writeFileString(
        "dist/startup/execute-split-proof.json",
        JSON.stringify({
          adapter: "worker-loader",
          arithmetic: { code: "return 1+1", response: arithmeticProbe },
          path: "/api/execute",
        })
      );
      yield* fs.writeFileString(
        "dist/startup/content-request-latency.json",
        JSON.stringify({
          readinessMs: readinessEnded - readinessStarted,
          samples: samples.map(({ capability, elapsedMs, temperature }) => ({
            capability,
            elapsedMs,
            temperature,
          })),
        })
      );

      const expectedLinks = yield* backlinks
        .handler({ slug: "cartridges" })
        .pipe(Effect.provide(nodeContentLayer));

      const response = yield* HttpClientRequest.post(
        new URL("/api/execute", url)
      ).pipe(
        HttpClientRequest.bodyJson({
          code: [
            "const names = Object.keys(tools);",
            "const name = names.find((value) => value === 'search');",
            "const found = await tools[name]({ query: 'cartridges', limit: 1 });",
            "const page = await tools.read({ id: found.matches[0].id });",
            "const links = await tools.backlinks({ slug: 'cartridges' });",
            "const graph = await tools.siteNeighbors({ nodeId: '/lore/init-runs-twice', limit: 1 });",
            "let refused;",
            "try { await tools.joinInterest({}); } catch (error) { refused = error._tag; }",
            "return { names, refused, title: page.title, links, nodeId: graph.node.id };",
          ].join("\n"),
        }),
        Effect.flatMap(HttpClient.execute)
      );

      const body = yield* response.json;

      expect({ body, status: response.status }).toMatchObject({ status: 200 });
      expect(body).not.toHaveProperty("diagnostic");
      expect(body).toMatchObject({
        logs: [],
        result: {
          links: expectedLinks,
          nodeId: "page:/lore/init-runs-twice",
          names: [
            "listFlags",
            "getFlag",
            "listPrompts",
            "getPrompt",
            "search",
            "read",
            "backlinks",
            "neighbors",
            "mentions",
            "path",
            "listCafeNews",
            "listCafeProjects",
            "listPeople",
            "listChannels",
            "readPerson",
            "searchPeople",
            "peopleFor",
            "communityNeighbors",
            "siteNeighbors",
            "swagStock",
            "swagWall",
            "learnDeck",
            "learnCard",
            "learnNext",
            "learnRecord",
          ],
          refused: "UnknownCapability",
          title: "A cartridge owns one job and its resources",
        },
        toolCalls: [
          "search",
          "read",
          "backlinks",
          "siteNeighbors",
          "joinInterest",
        ],
      });
    }),
  { timeout: 120_000 }
);
