import { NodeServices } from "@effect/platform-node";
import { expect, it } from "@effect/vitest";
import { Effect, Layer, Ref, Schema } from "effect";

import { Authorize } from "../src/authorize.js";
import { CallWatch } from "../src/call-watch.js";
import { defineContract } from "../src/contract.js";
import { implement } from "../src/implement.js";
import { layerSubprocess } from "../src/sandbox-subprocess.js";
import { invokerFor, toExecuteCapability } from "../src/to-code-mode.js";
import type { CodeModeHost } from "../src/to-code-mode.js";

const task = (name: string, readOnly: boolean) =>
  implement(
    defineContract(name, {
      description: "Fixture.",
      guide: { job: `Run ${name}`, example: { id: name } },
      input: Schema.Struct({ id: Schema.String }),
      output: Schema.String,
      failure: Schema.Never,
      annotations: { readOnly, destructive: !readOnly, openWorld: !readOnly },
    }),
    ({ id }) => Effect.succeed(id)
  );

it.effect(
  "filters hidden contracts inside the broker as well as the projection",
  () =>
    Effect.gen(function* visible() {
      const calls: string[] = [];

      const host: CodeModeHost = {
        caller: "subject",
        visible: ({ name }) => name === "read",
        authorize: ({ contract }) =>
          Effect.sync(() => {
            calls.push(contract.name);

            return "allow" as const;
          }),
      };

      const tools = [task("read", true), task("privateWrite", false)] as const;
      const { discovery } = toExecuteCapability(tools, { host });
      const page = yield* discovery.search.handler({ query: "read" });
      const hidden = yield* discovery.search.handler({ query: "privateWrite" });

      const details = yield* discovery.details.handler({
        paths: ["read", "privateWrite"],
      });

      const types = yield* discovery.types.handler({});
      expect(page).toHaveProperty("inline.guide.job", "Run read");
      expect(hidden).toMatchObject({ hits: [], total: 0 });
      expect(details.tools[0]).toHaveProperty("guide.example", { id: "read" });
      expect(details.tools[1]).toEqual({
        path: "privateWrite",
        error: "unknown_tool",
      });
      expect(
        JSON.stringify([page, hidden, details.tools[0], types])
      ).not.toContain("privateWrite");
      const invoke = yield* invokerFor(tools, new Map(), host);

      for (const name of ["privateWrite", "absent"]) {
        expect(yield* invoke(name, { id: "one" })).toMatchObject({
          ok: false,
          diagnostic: { kind: "UnknownTool" },
        });
      }

      const hiddenApproval = implement(
        defineContract("approval", {
          description: "Fixture.",
          input: Schema.Struct({}),
          output: Schema.String,
          failure: Schema.Never,
          needsApproval: true,
        }),
        () => Effect.succeed("approved")
      );

      expect(
        toExecuteCapability([...tools, hiddenApproval], { host }).capability
          .contract.needsApproval
      ).toBe(false);
      expect(calls).toEqual([]);
      expect(
        toExecuteCapability(tools, { host }).capability.contract.annotations
      ).toMatchObject({ destructive: false, openWorld: false, readOnly: true });
    })
);

it.effect(
  "decodes before granting, records denials and reveals neither target nor verdict",
  () =>
    Effect.gen(function* denied() {
      const inputs: unknown[] = [];
      const failures: string[] = [];

      const host: CodeModeHost = {
        caller: "account",
        visible: () => true,
        authorize: ({ input }) =>
          Effect.sync(() => {
            inputs.push(input);

            return "deny" as const;
          }),
      };

      const invoke = yield* invokerFor(
        [task("sensitive", false)],
        new Map(),
        host
      ).pipe(
        Effect.provideService(CallWatch, {
          around: (contract, _input, run) =>
            run.pipe(
              Effect.tapError(() =>
                Effect.sync(() => {
                  failures.push(contract.name);
                })
              )
            ),
        })
      );

      const result = yield* invoke("sensitive", { id: "one" });
      expect(inputs).toEqual([{ id: "one" }]);
      expect(failures).toEqual(["sensitive"]);
      expect(result.ok ? "" : result.diagnostic?.message).toMatch(
        /\. Fix: .*`[^`]+`/u
      );
      expect(result).toMatchObject({
        ok: false,
        diagnostic: { kind: "PermissionDenied" },
      });

      const protectedTool = implement(
        defineContract("sensitive", {
          description: "Fixture",
          input: Schema.Struct({}),
          output: Schema.String,
          failure: Schema.Never,
          authorization: { action: "read", policyClass: "invoke" },
        }),
        () => Effect.succeed("allowed")
      );

      const protectedInvoke = yield* invokerFor([protectedTool]).pipe(
        Effect.provide(Authorize.denyAll)
      );

      expect(yield* protectedInvoke("sensitive", {})).toEqual(result);
      expect(JSON.stringify(result)).not.toMatch(/sensitive|forbidden/u);
    })
);

it("rejects blank caller keys at either grant entry point", () => {
  const host: CodeModeHost = {
    caller: " \t ",
    visible: () => true,
    authorize: () => Effect.succeed("allow"),
  };

  const tool = task("read", true);
  expect(() => toExecuteCapability([tool], { host })).toThrow(
    /nonempty `caller`/u
  );
  expect(() => invokerFor([tool], new Map(), host)).toThrow(
    /nonempty `caller`/u
  );
});

it.effect("a write alias grants and invokes its canonical write contract", () =>
  Effect.gen(function* aliased() {
    const write = task("update", false);
    const starts: string[] = [];

    const invoke = yield* invokerFor(
      [write],
      new Map([["records.update", "update"]]),
      {
        caller: "fixture",
        visible: () => true,
        authorize: ({ contract }) =>
          Effect.succeed(
            contract === write.contract && !contract.annotations.readOnly
              ? "allow"
              : "deny"
          ),
      }
    ).pipe(
      Effect.provideService(CallWatch, {
        around: (contract, _input, run) =>
          run.pipe(
            Effect.tap(() =>
              Effect.sync(() => {
                starts.push(contract.name);
              })
            )
          ),
      })
    );

    expect((yield* invoke("records.update", { id: "changed" })).ok).toBe(true);
    expect(starts).toEqual(["update"]);
  })
);

const sandbox = layerSubprocess().pipe(Layer.provide(NodeServices.layer));

it.effect(
  "the discovered path and its callable parent resolve against the same grant",
  () =>
    Effect.gen(function* paths() {
      let serial = 0;

      const { capability, discovery } = toExecuteCapability(
        [task("find", true), task("get", true)],
        {
          pathFor: (name) => {
            serial += 1;
            const group = serial <= 2 ? "desk" : "changed";

            return name === "find" ? `${group}.record.find` : `${group}.record`;
          },
        }
      );

      const { declarations } = yield* discovery.types.handler({});
      expect(declarations).toContain("desk");

      const run = yield* capability
        .handler({
          code: "return [await tools.desk.record(input),await tools.desk.record.find(input)];",
          input: { id: "one" },
        })
        .pipe(Effect.provide(sandbox));

      expect(run).toMatchObject({
        result: ["one", "one"],
        toolCalls: ["desk.record", "desk.record.find"],
      });
    })
);

it.effect(
  "a hidden long write has the same history, truncation and retry as a missing name",
  () =>
    Effect.gen(function* identical() {
      const name = "hidden".repeat(16);

      const host: CodeModeHost = {
        caller: "anon",
        visible: (contract) => contract.name !== name,
        authorize: () => Effect.succeed("allow"),
      };

      const read = task("read", true);
      const code = `return tools["${name}"]({id:"one"});`;
      const hidden = toExecuteCapability([read, task(name, false)], { host });
      const absent = toExecuteCapability([read], { host });

      const run = (capability: typeof absent.capability) =>
        capability.handler({ code }).pipe(Effect.provide(sandbox), Effect.flip);

      const failure = yield* run(hidden.capability);
      expect(failure).toMatchObject({
        kind: "UnknownTool",
        truncated: true,
        retry: { safe: false },
      });
      expect(failure).toEqual(yield* run(absent.capability));
    })
);

it.effect(
  "checks the host caller for every alias and refuses revoked and hidden calls before the handler",
  () =>
    Effect.gen(function* authorization() {
      const seen = yield* Ref.make<readonly string[]>([]);
      const granted = yield* Ref.make(true);
      const caller = "fake-account-A";

      const host: CodeModeHost = {
        caller,
        visible: ({ name }) => name !== "unlisted",
        authorize: Effect.fn("Test.permission")(function* permission({
          caller: subject,
          contract,
        }) {
          if (subject !== caller || contract.name !== "read") {
            return "deny" as const;
          }

          const prior = yield* Ref.getAndSet(granted, false);

          return prior ? ("allow" as const) : ("deny" as const);
        }),
      };

      const tool = (name: string) =>
        implement(
          defineContract(name, {
            description: "Read one test record.",
            input: Schema.Struct({ id: Schema.String }),
            failure: Schema.Never,
            output: Schema.String,
          }),
          ({ id }) =>
            Ref.update(seen, (items) => [...items, id]).pipe(Effect.as(id))
        );

      const { capability, discovery, declarations } = toExecuteCapability(
        [tool("read"), tool("unlisted")],
        { host, pathFor: (name) => `desk.${name}` }
      );

      const run = (code: string) =>
        capability.handler({ code }).pipe(Effect.provide(sandbox));

      const refusal = yield* Effect.flip(
        run(
          'await tools.desk.read({id:"first"}); return tools.read({id:"second"});'
        )
      );

      expect(refusal).toMatchObject({
        kind: "PermissionDenied",
        toolCalls: ["desk.read", "read"],
      });
      expect(JSON.stringify(refusal)).not.toContain(caller);
      expect(
        yield* Effect.flip(run("return tools.desk.read({bad:true});"))
      ).toMatchObject({ kind: "InvalidToolInput" });
      expect(
        yield* Effect.flip(run('return tools.desk.unlisted({id:"hidden"});'))
      ).toMatchObject({ kind: "UnknownTool" });
      expect(
        yield* Effect.flip(run('return tools.unlisted({id:"hidden"});'))
      ).toMatchObject({ kind: "UnknownTool" });
      expect(yield* Ref.get(seen)).toEqual(["first"]);
      expect(declarations).not.toContain("unlisted");
      expect(JSON.stringify(yield* discovery.search.handler({}))).not.toContain(
        "unlisted"
      );
      expect(
        yield* discovery.details.handler({ paths: ["desk.unlisted"] })
      ).toEqual({ tools: [{ path: "desk.unlisted", error: "unknown_tool" }] });
      const guest = yield* run("return [Object.keys(tools),input];");
      expect(JSON.stringify(guest)).not.toContain(caller);
      expect(JSON.stringify(guest)).not.toContain("unlisted");
    })
);

it("rejects ambiguous or reserved paths before building a guest", () => {
  for (const path of [
    "",
    "read.find",
    "desk..find",
    "constructor.find",
    "mail.prototype",
    "__proto__.find",
    "$codemode.find",
    "desk.then",
    "codemode.search",
    "bad key.find",
  ]) {
    expect(
      () => toExecuteCapability([task("read", true)], { pathFor: () => path }),
      path
    ).toThrow(RangeError);
  }

  expect(() => toExecuteCapability([task("codemode.search", true)])).toThrow(
    RangeError
  );
});

it.effect(
  "a dotted contract can own its path, but the private discovery name is not callable",
  () =>
    Effect.gen(function* identity() {
      const { capability } = toExecuteCapability([task("desk.read", true)], {
        pathFor: (name) => name,
      });

      const run = (code: string) =>
        capability.handler({ code }).pipe(Effect.provide(sandbox));

      expect(yield* run('return tools.desk.read({id:"x"})')).toMatchObject({
        result: "x",
      });
      expect(
        yield* Effect.flip(run('return tools["codemode.search"]({})'))
      ).toMatchObject({ kind: "UnknownTool" });
    })
);

it.effect(
  "hidden and absent namespaces have identical discovery and digests",
  () =>
    Effect.gen(function* visibility() {
      const options = {
        host: {
          caller: "test",
          visible: ({ name }: { readonly name: string }) => name !== "hidden",
          authorize: () => Effect.succeed("allow" as const),
        },
        purposes: new Map([["secret", "not public"]]),
        pathFor: (name: string) =>
          name === "hidden" ? "secret.read" : "desk.read",
      };

      const visible = task("read", true);

      const collect = Effect.fnUntraced(function* collect(
        projection: ReturnType<typeof make>
      ) {
        const { discovery, capability } = projection;

        return [
          yield* discovery.search.handler({}),
          yield* discovery.search.handler({ query: "read", limit: 1 }),
          yield* discovery.types.handler({}),
          yield* discovery.types.handler({ namespace: "secret" }),
          yield* capability
            .handler({
              code: 'return tools.$codemode.search({query:"read",limit:1});',
            })
            .pipe(Effect.provide(sandbox)),
        ];
      });

      const make = (hidden: boolean) =>
        toExecuteCapability(
          hidden ? [visible, task("hidden", true)] : [visible],
          options
        );

      expect(yield* collect(make(true))).toEqual(yield* collect(make(false)));
    })
);

it.effect("erased declarations never turn references into calls", () =>
  Effect.gen(function* separate() {
    const { capability } = toExecuteCapability([task("send", true)], {
      pathFor: () => "mail.send",
    });

    for (const declaration of [
      "type Payload = { id: string }",
      "interface Payload { id: string }",
    ]) {
      const code = [
        "const fn = tools.mail.send",
        declaration,
        '({id:"one"})',
        'return "ok";',
      ].join("\n");

      expect(
        yield* capability.handler({ code }).pipe(Effect.provide(sandbox))
      ).toMatchObject({ result: "ok", toolCalls: [] });
    }
  })
);
