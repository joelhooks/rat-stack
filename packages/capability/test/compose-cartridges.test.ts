import { NodeServices } from "@effect/platform-node";
import { describe, expect, expectTypeOf, it } from "@effect/vitest";
import {
  Context,
  Effect,
  FileSystem,
  Layer,
  Option,
  Path,
  Schema,
} from "effect";
import { McpServer } from "effect/ai";
import { Etag, HttpPlatform, HttpRouter } from "effect/http";
import { HttpApiBuilder } from "effect/http-api";
import { RpcTest } from "effect/rpc";

import { Authorize } from "../src/authorize.js";
import type {
  AuthorizationRequest,
  AuthorizationSpec,
} from "../src/authorize.js";
import { cartridge, composeCartridges } from "../src/compose-cartridges.js";
import { defineContract } from "../src/contract.js";
import type { RequirementsOf } from "../src/contract.js";
import { implement } from "../src/implement.js";
import { layerSubprocess } from "../src/sandbox-subprocess.js";
import { toExecuteCapability } from "../src/to-code-mode.js";
import { toHttpApi } from "../src/to-http-api.js";
import { toRpcGroup } from "../src/to-rpc-group.js";
import { toRpc } from "../src/to-rpc.js";
import { toToolkit } from "../src/to-toolkit.js";
import { Greeter } from "./fixtures.js";
import { makeMcpClient, serverLayer } from "./mcp-harness.js";

const surfaces = ["mcp", "http", "rpc", "code-mode"] as const;

const Surface = Schema.Literals(surfaces);

const Field = Schema.Struct({ value: Schema.String });

class Inventory extends Context.Service<Inventory, string>()(
  "@rat-stack/capability/test/compose-cartridges.test/Inventory"
) {}

const recordContract = defineContract("read_record", {
  annotations: { readOnly: true },
  authorization: { action: "inventory:read", policyClass: "invoke" },
  description: "Read a record from inventory",
  failure: Schema.Never,
  input: Field,
  output: Schema.String,
});

const record = implement(
  recordContract,
  Effect.fn("Inventory.read")(function* read({ value }) {
    const prefix = yield* Inventory;

    return `${prefix}:${value}`;
  })
);

const unselected = implement(
  defineContract("unselected", {
    description: "An action the host did not pick",
    failure: Schema.Never,
    input: Field,
    output: Schema.String,
  }),
  () => Effect.as(Greeter, "unselected")
);

const simple = <const N extends string>(name: N, value: string) =>
  implement(
    defineContract(name, {
      description: "Read a fixture value",
      failure: Schema.Never,
      input: Schema.Struct({}),
      output: Schema.String,
    }),
    () => Effect.succeed(value)
  );

const routed = (name: string) =>
  implement(
    defineContract(name, {
      authorization: { action: "inventory:lookup", policyClass: "invoke" },
      description: "Read one inventory item",
      failure: Schema.Never,
      http: { method: "GET", path: "/items/:item" },
      input: Schema.Struct({
        item: Schema.FiniteFromString,
        detail: Schema.String,
      }),
      output: Schema.String,
    }),
    ({ item, detail }) => Effect.succeed(`${item * 2}:${detail}`)
  );

const Index = Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 5 }));

const plan = composeCartridges({
  inventory: cartridge([record, unselected]).pick(
    { entry: "read_record" },
    surfaces
  ),
  archive: cartridge([]).pick(
    {
      entry: simple("read_record", "old"),
      item: { action: routed("lookup"), httpPath: "/archive/items/:item" },
    },
    surfaces
  ),
  stock: cartridge([]).pick({ item: routed("lookup") }, ["http"]),
});

const TestHttp = Layer.mergeAll(
  Path.layer,
  Etag.layerWeak,
  HttpPlatform.layer
).pipe(Layer.provideMerge(FileSystem.layerNoop({})));

const decodeString = Schema.decodeUnknownEffect(
  Schema.fromJsonString(Schema.String)
);

const requestAt = (path: string, value?: string) =>
  new Request(
    `http://localhost${path}`,
    value === undefined
      ? undefined
      : {
          body: JSON.stringify({ value }),
          headers: { "content-type": "application/json" },
          method: "POST",
        }
  );

const sandbox = Layer.provide(
  layerSubprocess({ timeout: "5 seconds" }),
  NodeServices.layer
);

const recordPolicy = (seen: AuthorizationRequest[]) =>
  Layer.succeed(
    Authorize,
    Authorize.of({
      authorize: Effect.fn("Test.authorize")((request) =>
        Effect.sync(() => {
          seen.push(request);
        })
      ),
    })
  );

const requirements = () => {
  const mcp = toToolkit(plan.mcp.entries);
  const http = toHttpApi("Composed", plan.http.entries);
  const rpc = toRpc(plan.rpc.entries);
  const guest = toExecuteCapability(plan.codeMode.entries);
  expectTypeOf<RequirementsOf<typeof plan.mcp.entries>>().toEqualTypeOf<
    Inventory | Authorize
  >();
  expectTypeOf<Layer.Services<typeof mcp.layer>>().toEqualTypeOf<
    Inventory | Authorize
  >();
  expectTypeOf<Layer.Services<typeof http.layer>>().toEqualTypeOf<
    Inventory | Authorize
  >();
  expectTypeOf<Layer.Services<typeof rpc.layer>>().toEqualTypeOf<
    Inventory | Authorize
  >();
  expectTypeOf<RequirementsOf<typeof guest.capability>>().toEqualTypeOf<
    Inventory | Authorize | import("../src/sandbox-port.js").Sandbox
  >();
};

it(
  "carries only the selected handlers' Effect requirements through every view",
  requirements
);

it.prop(
  "uniquely resolves generated owners, picks and renames, or rejects overlapping routes",
  {
    owners: Schema.Array(
      Schema.Tuple([Index, Index, Schema.Boolean, Index])
    ).check(Schema.isNonEmpty()),
  },
  ({ owners }) => {
    const slots = owners.map(([leaf, other, alias, route], index) => {
      const primary = `entry_${leaf}`;
      const secondary = `entry_${other}_copy`;
      const namespace = `owner_${index}`;
      const mount = simple("read", namespace);

      const picked = cartridge([mount, unselected]).pick(
        {
          [primary]: alias
            ? { action: "read", httpPath: `/items/${route}` }
            : "read",
          [secondary]: "read",
        },
        surfaces
      );

      return { alias, namespace, picked, primary, route, secondary };
    });

    const composed = () =>
      composeCartridges(
        Object.fromEntries(
          slots.map(({ namespace, picked }) => [namespace, picked])
        )
      );

    const aliases = slots
      .filter(({ alias }) => alias)
      .map(({ route }) => route);

    if (new Set(aliases).size !== aliases.length) {
      const firstConflict = aliases.find(
        (route, index) => aliases.indexOf(route) !== index
      );

      expect(composed).toThrow(`POST /items/${firstConflict}`);

      return;
    }

    const actual = composed();

    const exposed = slots.flatMap(({ namespace, primary, secondary }) => [
      `${namespace}__${primary}`,
      `${namespace}__${secondary}`,
    ]);

    const paths = slots.flatMap(
      ({ namespace, primary, secondary, alias, route }) => [
        alias ? `/items/${route}` : `/api/${namespace}__${primary}`,
        `/api/${namespace}__${secondary}`,
      ]
    );

    expect([...actual.mcp.names.keys()]).toEqual(exposed);
    expect([...actual.rpc.names.keys()]).toEqual(exposed);
    expect([...actual.http.names.keys()]).toEqual(exposed);
    expect(actual.http.entries.map(({ route }) => route.path)).toEqual(paths);
    expect([...actual.codeMode.names.keys()]).toEqual(
      exposed.map((name) => name.replace("__", "."))
    );
    expect([...actual.mcp.names.values()]).toEqual(exposed.map(() => "read"));
  }
);

it.prop(
  "intersects any host and owner surface choices",
  {
    host: Schema.Array(Surface),
    owner: Schema.Array(Surface),
  },
  ({ host, owner }) => {
    const authorization: AuthorizationSpec = {
      action: "read",
      policyClass: "invoke",
      surfaces: owner,
    };

    const restricted = implement(
      defineContract("restricted", {
        authorization,
        description: "Read with a restricted surface list",
        failure: Schema.Never,
        input: Field,
        output: Schema.String,
      }),
      ({ value }) => Effect.succeed(value)
    );

    const selected = composeCartridges({
      inventory: cartridge([restricted]).pick({ entry: "restricted" }, host),
    });

    const lengths = [
      selected.mcp.entries.length,
      selected.http.entries.length,
      selected.rpc.entries.length,
      selected.codeMode.entries.length,
    ];

    expect(lengths).toEqual(
      surfaces.map((surface) =>
        Number(host.includes(surface) && owner.includes(surface))
      )
    );
  }
);

it.each([
  "execute",
  "search",
  "then",
  "constructor",
  "prototype",
  "$codemode",
  "two__words",
  "Mixed",
  "odd-name",
  "_bad",
  "bad_",
  "",
  "2bad",
])("refuses the reserved or invalid segment %j before making a view", (bad) => {
  expect(() =>
    composeCartridges({
      [bad]: cartridge([record]).pick({ ok: "read_record" }, surfaces),
    })
  ).toThrow(/mount segment/u);
  expect(() =>
    composeCartridges({
      inventory: cartridge([record]).pick({ [bad]: "read_record" }, surfaces),
    })
  ).toThrow(/mount segment/u);
});

const atWireLimit = (leaf: string) =>
  composeCartridges({
    ["n".repeat(31)]: cartridge([record]).pick(
      { [leaf]: "read_record" },
      surfaces
    ),
  });

it("checks the maximum resolved wire name, not just each segment", () => {
  expect(atWireLimit("a".repeat(31)).mcp.entries[0]?.name).toHaveLength(64);
  expect(() => atWireLimit("a".repeat(32))).toThrow("exceeds 64 characters");
});

it("refuses an ambiguous owner name before projecting it", () => {
  const selection = cartridge([record, simple("read_record", "other")]).pick(
    { record: "read_record" },
    surfaces
  );

  expect(() => composeCartridges({ inventory: selection })).toThrow(
    "inventory__record cannot resolve owner action read_record (ambiguous)"
  );
});

it("refuses lost path parameters and overlapping same-method HTTP templates", () => {
  const lookup = routed("lookup");

  const mount = (httpPath: `/${string}`) =>
    cartridge([lookup]).pick(
      { item: { action: "lookup", httpPath } },
      surfaces
    );

  expect(() =>
    composeCartridges({ inventory: mount("/items/:other") })
  ).toThrow("changes the path parameters");
  expect(() =>
    composeCartridges({ inventory: mount("/items/:item?") })
  ).toThrow("Invalid mounted HTTP template");

  const colliding = cartridge([]).pick(
    {
      item: {
        action: implement(
          defineContract("fixed", {
            description: "Read a fixed item",
            failure: Schema.Never,
            http: { method: "GET", path: "/items/12" },
            input: Schema.Struct({}),
            output: Schema.String,
          }),
          () => Effect.succeed("fixed")
        ),
        httpPath: "/items/12",
      },
    },
    surfaces
  );

  expect(() =>
    composeCartridges({ inventory: mount("/items/:item"), fixed: colliding })
  ).toThrow(/GET \/items\/12 and \/items\/:item overlap/u);

  const post = cartridge([]).pick(
    { item: { action: simple("post", "body"), httpPath: "/items/12" } },
    surfaces
  );

  const both = composeCartridges({
    inventory: mount("/items/:item"),
    fixed: post,
  });

  expect(both.http.entries.map(({ route }) => route.method)).toEqual([
    "GET",
    "POST",
  ]);
});

it("rejects a duplicate merged registration instead of picking a winner", () => {
  const conflicting = composeCartridges({
    inventory: cartridge([]).pick(
      { entry: simple("second", "other") },
      surfaces
    ),
  });

  const mcp = () =>
    toToolkit([...plan.mcp.entries, ...conflicting.mcp.entries]);

  const http = () =>
    toHttpApi("Duplicate", [...plan.http.entries, ...conflicting.http.entries]);

  const rpc = () => toRpc([...plan.rpc.entries, ...conflicting.rpc.entries]);

  const rpcClient = () =>
    toRpcGroup([...plan.rpc.entries, ...conflicting.rpc.entries]);

  for (const project of [mcp, http, rpc, rpcClient]) {
    expect(project).toThrow("Duplicate mounted address inventory__entry");
  }

  expect(() =>
    toExecuteCapability([
      ...plan.codeMode.entries,
      ...conflicting.codeMode.entries,
    ])
  ).toThrow("Duplicate mounted address inventory.entry");
  expect(() =>
    toExecuteCapability([...plan.codeMode.entries, simple("inventory", "flat")])
  ).toThrow("Guest path inventory.entry overlaps inventory");
});

it("refuses a mounted view registered to the wrong surface", () => {
  expect(() => {
    // @ts-expect-error -- Exercise the runtime refusal for a JavaScript caller with the wrong view.
    toToolkit(plan.http.entries);
  }).toThrow("from http on mcp");
});

const execute = toExecuteCapability(plan.codeMode.entries);

const direct = toToolkit([...plan.mcp.entries, execute.capability]);

const routes = toHttpApi("Composed", plan.http.entries);

const rpcs = toRpc(plan.rpc.entries);

const rpcClients = toRpcGroup(plan.rpc.entries);

const services = (seen: AuthorizationRequest[]) =>
  Layer.merge(Layer.succeed(Inventory, "current"), recordPolicy(seen));

const mcpApp = (context: ReturnType<typeof services>) =>
  McpServer.toolkit(direct.toolkit).pipe(
    Layer.provideMerge(direct.layer),
    Layer.provide(context),
    Layer.provide(sandbox),
    Layer.provide(serverLayer)
  );

const decodeMcpResult = Schema.decodeUnknownSync(
  Schema.Struct({ result: Schema.Json, toolCalls: Schema.Array(Schema.String) })
);

const textContent = (
  content: { readonly type: string; readonly text?: string } | undefined
) => (content?.type === "text" ? content.text : undefined);

describe("mounted invocation", () => {
  it.effect(
    "uses the original policy on MCP and in the guest; flat names are closed",
    () =>
      Effect.gen(function* mcpAndGuest() {
        const seen: AuthorizationRequest[] = [];
        const client = yield* makeMcpClient(mcpApp(services(seen)));
        const listed = yield* client["tools/list"]({});
        expect(listed.tools.map(({ name }) => name).toSorted()).toEqual([
          "archive__entry",
          "archive__item",
          "execute",
          "inventory__entry",
        ]);

        const old = yield* client["tools/call"]({
          name: "read_record",
          arguments: { value: "old" },
        }).pipe(Effect.option);

        expect(
          Option.match(old, {
            onNone: () => true,
            onSome: ({ isError }) => isError,
          })
        ).toBe(true);

        const response = yield* client["tools/call"]({
          name: "inventory__entry",
          arguments: { value: "mcp" },
        });

        expect(response.isError).toBeFalsy();
        expect(textContent(response.content[0])).toContain("current:mcp");

        const guest = yield* client["tools/call"]({
          name: "execute",
          arguments: {
            code: "const current = await tools.inventory.entry({ value: 'guest' }); const old = await tools.archive.entry({}); return { current, old };",
          },
        });

        expect(guest.isError).toBeFalsy();
        expect(decodeMcpResult(guest.structuredContent)).toEqual({
          result: { current: "current:guest", old: "old" },
          toolCalls: ["inventory.entry", "archive.entry"],
        });
        expect(
          execute.catalog.capabilities.map(({ name }) => name).toSorted()
        ).toEqual(["archive.entry", "archive.item", "inventory.entry"]);
        expect(execute.declarations).toContain("readonly inventory:");
        expect(execute.declarations).not.toContain("readonly read_record:");

        const unavailable = yield* execute.capability
          .handler({ code: "return await tools.read_record({value: 'old'});" })
          .pipe(Effect.provide([services(seen), sandbox]), Effect.flip);

        expect(unavailable).toMatchObject({ kind: "UnknownTool" });
        expect(seen).toMatchObject([
          {
            capabilityName: "read_record",
            action: "inventory:read",
            surface: "mcp",
            input: { value: "mcp" },
          },
          {
            capabilityName: "read_record",
            action: "inventory:read",
            surface: "code-mode",
            input: { value: "guest" },
          },
        ]);
      })
  );

  it.effect("retains the code-mode call grant after a rename", () =>
    Effect.gen(function* guestGrant() {
      const requests: string[] = [];

      const guarded = toExecuteCapability(plan.codeMode.entries, {
        host: {
          caller: "caller",
          visible: () => true,
          authorize: ({ contract }) =>
            Effect.sync(() => {
              requests.push(contract.name);

              return "deny" as const;
            }),
        },
      });

      const failure = yield* guarded.capability
        .handler({
          code: "return await tools.inventory.entry({value: 'guest'});",
        })
        .pipe(Effect.provide([services([]), sandbox]), Effect.flip);

      expect(failure).toMatchObject({ kind: "PermissionDenied" });
      expect(requests).toEqual(["read_record"]);
    })
  );

  it.effect(
    "serves the mounted HTTP operation, keeping the owner's method and decoded path parameters",
    () =>
      Effect.gen(function* httpDispatch() {
        const seen: AuthorizationRequest[] = [];

        const { handler, dispose } = HttpRouter.toWebHandler(
          HttpApiBuilder.layer(routes.api).pipe(
            Layer.provide(routes.layer),
            Layer.provide(services(seen)),
            Layer.provide(TestHttp)
          ),
          { disableLogger: true }
        );

        yield* Effect.addFinalizer(() => Effect.promise(dispose));

        const results = yield* Effect.forEach(
          [
            requestAt("/api/inventory__entry", "http"),
            requestAt("/archive/items/12?detail=alias"),
            requestAt("/api/stock__item/items/15?detail=default"),
          ],
          (request) => Effect.promise(() => handler(request))
        );

        expect(results.map(({ status }) => status)).toEqual([200, 200, 200]);

        const bodies = yield* Effect.forEach((response: Response) =>
          Effect.promise(() => response.text()).pipe(
            Effect.flatMap(decodeString)
          )
        )(results);

        expect(bodies).toEqual(["current:http", "24:alias", "30:default"]);

        const absent = yield* Effect.promise(() =>
          handler(requestAt("/api/read_record", "old"))
        );

        const invalid = yield* Effect.promise(() =>
          handler(requestAt("/archive/items/wrong?detail=invalid"))
        );

        expect([absent.status, invalid.status]).toEqual([404, 400]);
        const { paths } = routes.openApi();
        expect(paths["/api/inventory__entry"]?.post?.operationId).toBe(
          "capabilities.inventory__entry"
        );
        expect(paths["/archive/items/{item}"]?.get?.operationId).toBe(
          "capabilities.archive__item"
        );
        expect(seen).toMatchObject([
          {
            capabilityName: "read_record",
            action: "inventory:read",
            surface: "http",
            input: { value: "http" },
          },
          {
            capabilityName: "lookup",
            action: "inventory:lookup",
            surface: "http",
            input: { item: 12, detail: "alias" },
          },
          {
            capabilityName: "lookup",
            action: "inventory:lookup",
            surface: "http",
            input: { item: 15, detail: "default" },
          },
        ]);
      })
  );

  it.effect(
    "builds a typed RPC client for the mounted names and checks canonical authority",
    () =>
      Effect.gen(function* rpcDispatch() {
        const seen: AuthorizationRequest[] = [];
        expect([...rpcClients.group.requests.keys()]).toEqual([
          "inventory__entry",
          "archive__entry",
          "archive__item",
        ]);

        const client = yield* RpcTest.makeClient(rpcClients.group).pipe(
          Effect.provide(rpcs.layer.pipe(Layer.provide(services(seen))))
        );

        expect(yield* client.inventory__entry({ value: "rpc" })).toBe(
          "current:rpc"
        );
        expect(yield* client.archive__entry({})).toBe("old");
        expect(seen).toMatchObject([
          {
            capabilityName: "read_record",
            action: "inventory:read",
            surface: "rpc",
            input: { value: "rpc" },
          },
        ]);
      })
  );
});
