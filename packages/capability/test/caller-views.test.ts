import { NodeServices } from "@effect/platform-node";
import { expect, it } from "@effect/vitest";
import { Effect, Exit, Layer, Predicate, Result, Schema, Tracer } from "effect";

import {
  callerCodeMode,
  callerHttpSurface,
  callerView,
  toCallerMcp,
} from "../src/caller-surfaces.js";
import { verifyAuthorityProfile } from "../src/conformance.js";
import { layerSubprocess } from "../src/index.js";
import {
  alice,
  bob,
  httpRequest,
  openHttp,
  scenario,
  witness,
} from "./fixtures/caller-views.js";
import { makeMcpClient, serverLayer } from "./mcp-harness.js";

const sandbox = layerSubprocess().pipe(Layer.provide(NodeServices.layer));

const HttpPaths = Schema.Struct({
  paths: Schema.Record(Schema.String, Schema.Unknown),
});

const decodePaths = Schema.decodeUnknownEffect(HttpPaths);

const callStock = (
  client: Effect.Success<ReturnType<typeof makeMcpClient>>,
  name: string,
  parameters = witness
) => client["tools/call"]({ name, arguments: parameters });

const mcpNames = Effect.fnUntraced(function* mcpNames(
  client: Parameters<typeof callStock>[0]
) {
  const { tools } = yield* client["tools/list"]({});

  return tools.map(({ name }) => name).toSorted();
});

const httpNames = Effect.fnUntraced(function* httpNames(
  handler: Effect.Success<ReturnType<typeof openHttp>>,
  headers: Readonly<Record<string, string>> = alice
) {
  const response = yield* Effect.promise(() =>
    handler(httpRequest("/openapi.json", headers))
  );

  if (response.status === 404) {
    return [];
  }

  expect(response.status).toBe(200);
  expect(response.headers.get("cache-control")).toBe("private, no-store");

  const { paths } = yield* Effect.promise(() => response.json()).pipe(
    Effect.flatMap(decodePaths)
  );

  return Object.keys(paths).toSorted();
});

const privateGuest = `
const listing = await tools.$codemode.search({query: 'read', limit: 16, budgetTokens: 2000});
const calls = [];
for (const name of ['main','aux']) {
  try { await tools.stock[name](input); calls.push(name); } catch {}
}
return {listed: listing.hits.map(({path}) => path).sort(), calls};`;

it.effect(
  "never lists the unfiltered tuple in MCP, OpenAPI, or the guest",
  () =>
    Effect.gen(function* filtered() {
      const { code, http, mcpLayer } = scenario(["main", "unproven"]);
      const mcp = yield* makeMcpClient(mcpLayer, () => alice);
      const handler = yield* openHttp(http);
      expect(yield* mcpNames(mcp)).toEqual(["stock__main"]);
      expect(yield* httpNames(handler)).toEqual(["/api/stock__main"]);
      expect(yield* httpNames(handler, { authorization: "invalid" })).toEqual(
        []
      );
      const excluded = ["stock.aux", "owner_main", "stock.unproven"];

      const details = yield* code.describe(alice, {
        paths: ["stock.main", ...excluded],
      });

      expect(details?.tools[0]).toHaveProperty(
        "guide.summary",
        "Read a synthetic record"
      );
      expect(details?.tools.slice(1)).toEqual(
        excluded.map((path) => ({ path, error: "unknown_tool" }))
      );
      const page = yield* code.search(alice, { query: "stock.main" });
      expect(page).toHaveProperty("inline", details?.tools[0]);
      expect(JSON.stringify(page)).not.toMatch(/owner_main|unproven|aux/u);

      for (const query of excluded) {
        const result = yield* code.search(alice, { query });
        expect(result).not.toHaveProperty("inline");
        expect(JSON.stringify(result)).not.toContain(query);
      }

      const declarations = yield* code.declarations(alice);
      expect(declarations).toContain("main:");
      expect(declarations).not.toMatch(/owner_main|unproven|aux/u);

      const result = yield* code.execute(alice, {
        code: privateGuest,
        input: witness,
      });

      expect(result.result).toEqual({
        listed: ["stock.main"],
        calls: ["main"],
      });
    }).pipe(Effect.provide(sandbox))
);

it.effect(
  "does not reuse a caller's view or grant under another principal on the same MCP session",
  () =>
    Effect.gen(function* isolated() {
      const { code, http, mcpLayer, starts } = scenario(["main"], ["aux"]);
      let headers = alice;
      const mcp = yield* makeMcpClient(mcpLayer, () => headers);
      const handler = yield* openHttp(http);
      expect(yield* mcpNames(mcp)).toEqual(["stock__main"]);
      expect(yield* httpNames(handler)).toEqual(["/api/stock__main"]);
      expect(yield* code.declarations(alice)).toContain("main:");
      headers = bob;
      expect(yield* mcpNames(mcp)).toEqual(["stock__aux"]);
      expect(yield* httpNames(handler, bob)).toEqual(["/api/stock__aux"]);
      expect(yield* code.declarations(bob)).not.toContain("main:");
      expect(
        Result.isFailure(yield* Effect.result(callStock(mcp, "stock__main")))
      ).toBe(true);
      expect(starts).toEqual([]);
    })
);

it.effect(
  "revocation removes discovery and blocks requests on a previously initialized session",
  () =>
    Effect.gen(function* revoked() {
      const { code, http, mcpLayer, revoke, starts } = scenario(["main"]);
      const mcp = yield* makeMcpClient(mcpLayer, () => alice);
      const handler = yield* openHttp(http);
      expect(yield* mcpNames(mcp)).toEqual(["stock__main"]);
      expect(yield* httpNames(handler)).toEqual(["/api/stock__main"]);
      expect(yield* code.declarations(alice)).toContain("main:");
      revoke("main");
      expect(yield* mcpNames(mcp)).toEqual([]);
      expect(yield* httpNames(handler)).toEqual([]);
      expect(yield* code.declarations(alice)).toBeUndefined();
      expect(
        Result.isFailure(yield* Effect.result(callStock(mcp, "stock__main")))
      ).toBe(true);
      expect(
        (yield* Effect.promise(() =>
          handler(httpRequest("/api/stock__main", alice, witness))
        )).status
      ).toBe(404);
      expect(
        Result.isFailure(
          yield* Effect.result(
            code.execute(alice, {
              code: "return await tools.stock.main(input);",
              input: witness,
            })
          )
        )
      ).toBe(true);
      expect(starts).toEqual([]);
    }).pipe(Effect.provide(sandbox))
);

it.effect(
  "rechecks discovery and dispatch inside a guest that is already running",
  () =>
    Effect.gen(function* runningGuest() {
      const { code, starts } = scenario(
        ["main", "aux"],
        [],
        (action, revoke) => {
          if (action === "aux") {
            revoke("main");
          }
        }
      );

      const result = yield* code.execute(alice, {
        input: witness,
        code: `
      const before = await tools.$codemode.search({query: 'read'});
      const visible = await tools.$codemode.search({query: 'stock.main'});
      await tools.stock.aux(input);
      const after = await tools.$codemode.search({query: 'read'});
      const revoked = await tools.$codemode.search({query: 'stock.main'});
      let denied = false;
      try { await tools.stock.main(input); } catch { denied = true; }
      return {
        before: before.hits.map(({path}) => path).sort(),
        after: after.hits.map(({path}) => path).sort(),
        summary: visible.inline.guide.summary,
        stillDescribed: 'inline' in revoked,
        denied
      };`,
      });

      expect(result.result).toEqual({
        before: ["stock.aux", "stock.main"],
        after: ["stock.aux"],
        summary: "Read a synthetic record",
        stillDescribed: false,
        denied: true,
      });
      expect(starts).toEqual(["aux"]);
    }).pipe(Effect.provide(sandbox))
);

it.effect(
  "does not mount an OpenAPI route without an authenticated private view",
  () =>
    Effect.gen(function* noPrivateView() {
      const { authenticate, mounted } = scenario(["main"]);
      const disabled = callerHttpSurface("Private stock", mounted.http.entries);

      const unadvertised = callerHttpSurface(
        "Private stock",
        mounted.http.entries,
        { authenticate }
      );

      for (const app of [disabled, unadvertised]) {
        const handler = yield* openHttp(app);

        const response = yield* Effect.promise(() =>
          handler(httpRequest("/openapi.json"))
        );

        expect(response.status).toBe(404);
        expect(yield* Effect.promise(() => response.text())).not.toContain(
          "stock__main"
        );
      }
    })
);

it.effect(
  "never enters a forbidden target through a guess, retired name, wrong input or permitted join",
  () =>
    Effect.gen(function* guarded() {
      const { code, http, mcpLayer, starts, requests } = scenario([
        "main",
        "join",
        "retired",
        "unproven",
      ]);

      const mcp = yield* makeMcpClient(mcpLayer, () => alice);
      const handler = yield* openHttp(http);

      for (const name of [
        "stock__guessed",
        "stock__retired",
        "owner_main",
        "stock__aux",
        "stock__unproven",
      ]) {
        expect(
          Result.isFailure(yield* Effect.result(callStock(mcp, name)))
        ).toBe(true);
        expect(
          (yield* Effect.promise(() =>
            handler(httpRequest(`/api/${name}`, alice, witness))
          )).status
        ).toBe(404);
      }

      for (const input of [
        { ...witness, tenant: "wrong" },
        { ...witness, product: "wrong" },
      ]) {
        expect(yield* callStock(mcp, "stock__main", input)).toMatchObject({
          isError: true,
        });
        expect(
          (yield* Effect.promise(() =>
            handler(httpRequest("/api/stock__main", alice, input))
          )).status
        ).toBe(403);
        expect(
          Result.isFailure(
            yield* Effect.result(
              code.execute(alice, {
                code: "return await tools.stock.main(input);",
                input,
              })
            )
          )
        ).toBe(true);
      }

      const tries = yield* code.execute(alice, {
        input: witness,
        code: `
      const outcomes = [];
      for (const key of ['guessed','retired','aux','unproven']) {
        try { await tools.stock[key](input); outcomes.push('entered'); } catch { outcomes.push('refused'); }
      }
      try { await tools.owner_main(input); outcomes.push('entered'); } catch { outcomes.push('refused'); }
      return outcomes;`,
      });

      expect(tries.result).toEqual(Array.from({ length: 5 }, () => "refused"));
      expect(starts).toEqual([]);
      expect(yield* callStock(mcp, "stock__join")).toMatchObject({
        isError: true,
      });
      expect(
        (yield* Effect.promise(() =>
          handler(httpRequest("/api/stock__join", alice, witness))
        )).status
      ).toBe(422);
      expect(
        Result.isFailure(
          yield* Effect.result(
            code.execute(alice, {
              code: "return await tools.stock.join(input);",
              input: witness,
            })
          )
        )
      ).toBe(true);
      expect(starts).toEqual(["join", "join", "join"]);
      expect(
        requests
          .filter(({ action }) => action === "source")
          .map(({ surface }) => surface)
      ).toEqual(["mcp", "http", "code-mode"]);
    }).pipe(Effect.provide(sandbox))
);

it.effect.prop(
  "lists exactly the actions invoked for random grants on each real surface",
  { alpha: Schema.Boolean, beta: Schema.Boolean },
  ({ alpha, beta }) =>
    Effect.gen(function* equivalent() {
      const granted = [
        ...(alpha ? (["main"] as const) : []),
        ...(beta ? (["aux"] as const) : []),
      ];

      const { code, http, mcpLayer, starts } = scenario(granted);
      const mcp = yield* makeMcpClient(mcpLayer, () => alice);
      const handler = yield* openHttp(http);
      const mcpListed = yield* mcpNames(mcp);
      const httpListed = yield* httpNames(handler);

      const executions = yield* Effect.forEach(
        ["main", "aux"],
        Effect.fnUntraced(function* execute(name) {
          const mcpResult = yield* Effect.result(
            callStock(mcp, `stock__${name}`)
          );

          const httpResult = yield* Effect.promise(() =>
            handler(httpRequest(`/api/stock__${name}`, alice, witness))
          );

          return {
            name,
            mcp:
              Result.isSuccess(mcpResult) && mcpResult.success.isError !== true,
            http: httpResult.ok,
          };
        })
      );

      const guest = yield* Effect.result(
        code.execute(alice, { code: privateGuest, input: witness })
      );

      const guestResult = Result.isSuccess(guest)
        ? guest.success.result
        : { listed: [], calls: [] };

      for (const surface of ["mcp", "http"] as const) {
        const report = verifyAuthorityProfile(
          executions.map((execution) => ({
            id: execution.name,
            expected: (surface === "mcp" ? mcpListed : httpListed).includes(
              `${surface === "http" ? "/api/" : ""}stock__${execution.name}`
            ),
            input: execution,
          })),
          (observed) => observed[surface]
        );

        expect(report.mismatches).toEqual([]);
      }

      expect(mcpListed).toEqual(
        granted.map((name) => `stock__${name}`).toSorted()
      );
      expect(httpListed).toEqual(
        granted.map((name) => `/api/stock__${name}`).toSorted()
      );
      expect(guestResult).toEqual({
        listed: granted.map((name) => `stock.${name}`).toSorted(),
        calls: granted,
      });
      expect(starts.toSorted()).toEqual(
        [...granted, ...granted, ...granted].toSorted()
      );
    }).pipe(Effect.scoped, Effect.provide(sandbox)),
  { arbitrary: { runs: 16 } }
);

it.effect("uses the same gate for plain, unmounted capability lists", () =>
  Effect.gen(function* plainLists() {
    const { authenticate, plain, starts } = scenario(["main", "unproven"]);

    const mcp = yield* makeMcpClient(
      toCallerMcp(plain, authenticate).pipe(Layer.provide(serverLayer)),
      () => alice
    );

    const handler = yield* openHttp(
      callerHttpSurface("Private stock", plain, {
        authenticate,
        openapiPath: "/openapi.json",
      })
    );

    const code = callerCodeMode(plain, authenticate);
    expect(yield* mcpNames(mcp)).toEqual(["owner_main"]);
    expect(yield* httpNames(handler)).toEqual(["/owner_main"]);
    expect(yield* code.declarations(alice)).toContain("owner_main");
    expect(yield* code.declarations(alice)).not.toContain("owner_unproven");
    const called = yield* callStock(mcp, "owner_main");
    expect(called.isError).not.toBe(true);
    expect(
      (yield* Effect.promise(() =>
        handler(httpRequest("/owner_main", alice, witness))
      )).status
    ).toBe(200);
    expect(
      (yield* code.execute(alice, {
        code: "return await tools.owner_main(input);",
        input: witness,
      })).result
    ).toBe("main");
    expect(starts).toEqual(["main", "main", "main"]);
  }).pipe(Effect.provide(sandbox))
);

it.effect(
  "keeps template names, exact reasons and failed refusals without caller facts in discovery spans",
  () =>
    Effect.gen(function* traced() {
      const { authenticate, plain } = scenario(["main", "unproven"]);

      const caller = yield* authenticate(alice).pipe(
        Effect.flatMap(Effect.fromNullishOr)
      );

      const spans: Tracer.NativeSpan[] = [];

      const tracer = Tracer.make({
        span(options) {
          const span = new Tracer.NativeSpan(options);
          spans.push(span);

          return span;
        },
      });

      const visible = yield* callerView(caller, "http", plain).pipe(
        Effect.withTracer(tracer)
      );

      expect(visible.map(({ contract }) => contract.name)).toEqual([
        "owner_main",
      ]);
      expect(spans.map(({ name }) => name)).toEqual([
        "CallerView.select",
        ...Array.from({ length: 6 }, () => "CallerView.check"),
      ]);
      const decisions = spans.filter(({ name }) => name === "CallerView.check");
      expect(decisions.map(({ attributes }) => [...attributes])).toEqual(
        [
          "eligible",
          "forbidden",
          "forbidden",
          "forbidden",
          "no-witness",
          "forbidden",
        ].map((reason) => [["reason", reason]])
      );
      expect(
        decisions.map(
          ({ status }) =>
            Predicate.isTagged(status, "Ended") && Exit.isFailure(status.exit)
        )
      ).toEqual([false, true, true, true, true, true]);
    })
);
