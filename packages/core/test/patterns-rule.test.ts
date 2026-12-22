// @effect-diagnostics nodeBuiltinImport:off -- These tests create temporary source fixtures and run the real oxlint binary against them.
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";

import { describe, expect, it } from "vitest";

import { budgetRuleIds } from "../../../tools/oxlint/landmines/baseline.ts";
import { lintFixtureTests } from "./oxlint-fixture-batch.js";

const repoRoot = path.resolve(import.meta.dirname, "../../..");

const plugin = path.join(repoRoot, "scripts/oxlint-plugin-patterns.ts");

const rules = [
  "rat-stack-patterns/acquire-release-constructs-in-acquire-body",
  "rat-stack-patterns/contract-binding-matches-name",
  "rat-stack-patterns/effect-try-needs-catch",
  "rat-stack-patterns/effect-ui-view-boundaries",
  "rat-stack-patterns/flag-removal-date",
  "rat-stack-patterns/hoist-schema-compile",
  "rat-stack-patterns/learn-snippet-idiom",
  "rat-stack-patterns/no-hand-rolled-hex",
  "rat-stack-patterns/no-module-level-mutable-state",
  "rat-stack-patterns/no-shared-pending-cache",
  "rat-stack-patterns/retain-needs-stage-policy",
  "rat-stack-patterns/shared-waiters",
  "rat-stack-patterns/tagged-error-no-message-only",
  "rat-stack-patterns/no-sleep-in-loop",
  "rat-stack-patterns/watch-effect-actors",
];

const budgetedRules = new Set<string>(
  budgetRuleIds.filter((rule) => rule.startsWith("rat-stack-patterns/"))
);

const eagerAcquire =
  "This acquire returns a resource built before acquire runs";

const moduleState =
  "Module-level let and var hold state that outlives one request";

describe("rat-stack pattern rules", () => {
  const lintTest = lintFixtureTests({
    name: "rat-stack-patterns",
    plugin,
    fixtureFolder: "pattern-fixtures",
    rules: Object.fromEntries(rules.map((rule) => [rule, "error"])),
  });

  lintTest(
    "requires a named failure on Effect.try and Effect.tryPromise",
    (fixture) => {
      for (const source of [
        "Effect.try(() => JSON.parse(text));",
        "Effect.tryPromise(() => fetch(url));",
        "Effect.tryPromise(load);",
        "Effect.tryPromise({ try: () => fetch(url) });",
        'Effect["tryPromise"](() => fetch(url));',
        'import { Effect as E } from "effect"; E.tryPromise(() => fetch(url));',
        'import * as Fx from "effect/Effect"; Fx.try(() => JSON.parse(text));',
        'import { tryPromise } from "effect/Effect"; tryPromise(() => fetch(url));',
        'import { tryPromise as attempt } from "effect/Effect"; attempt(load);',
      ]) {
        fixture("packages/core/src", source).rejects(
          "has no catch handler, so its failure surfaces as the generic"
        );
      }

      for (const source of [
        "Effect.try({ try: () => JSON.parse(text), catch: (cause) => new BadJson({ cause }) });",
        'Effect.tryPromise({ try: () => fetch(url), "catch": (cause) => new Offline({ cause }) });',
        "Effect.promise(() => fetch(url));",
        "Other.try(() => 1);",
        'import { tryPromise } from "other"; tryPromise(load);',
        'import * as Fx from "effect/Effect"; Fx.tryPromise({ try: load, catch: (cause) => new Offline({ cause }) });',
      ]) {
        fixture("packages/core/src", source).passes();
      }
    }
  );

  lintTest(
    "refuses a runtime tagged error whose only field is a free-form message",
    (fixture) => {
      const brand = "{ readonly brand: unique symbol }";

      for (const source of [
        `import { Schema } from "effect"; class Refused extends Schema.TaggedError<Refused, ${brand}>()("Refused", { message: Schema.String }) {}`,
        `import { Schema as S } from "effect"; class Refused extends S.TaggedError<Refused>()("Refused", { message: S.NonEmptyString }, { httpApiStatus: 400 }) {}`,
        `import * as Schema from "effect/Schema"; class Refused extends Schema.TaggedError<Refused>()("Refused", { "message": Schema.String }) {}`,
        `import { TaggedError, String } from "effect/Schema"; class Refused extends TaggedError<Refused>()("Refused", { message: String }) {}`,
        `import { Schema } from "effect"; class Refused extends Schema.TaggedError<Refused>()("Refused", { message: Schema.Literals(["a", "b"]) }) {}`,
        `import { Schema } from "effect"; class Refused extends Schema.TaggedError<Refused>()("Refused", Schema.Struct({ message: Schema.String })) {}`,
        `import { Struct, String, TaggedError } from "effect/Schema"; class Refused extends TaggedError<Refused>()("Refused", Struct({ message: String })) {}`,
      ]) {
        fixture("packages/core/src", source).rejects(
          "carries only a free-form `message` string"
        );
      }

      for (const source of [
        `import { Schema } from "effect"; const TEXT = "No."; class Refused extends Schema.TaggedError<Refused>()("Refused", { message: Schema.Literal(TEXT) }) {}`,
        `import { Literal, TaggedError } from "effect/Schema"; class Refused extends TaggedError<Refused>()("Refused", { message: Literal("No.") }) {}`,
        `import { Schema } from "effect"; class Refused extends Schema.TaggedError<Refused>()("Refused", { message: Schema.Literal("No.").annotate({ description: "fixed" }) }) {}`,
        `import { Schema } from "effect"; class Refused extends Schema.TaggedError<Refused>()("Refused", Schema.Struct({ message: Schema.Literal("No.") })) {}`,
        `import { Schema } from "effect"; class Unknown extends Schema.TaggedError<Unknown>()("Unknown", { kind: Schema.String }) { override get message() { return this.kind; } }`,
        `import { Schema } from "effect"; class Failed extends Schema.TaggedError<Failed>()("Failed", { message: Schema.String, path: Schema.String }) {}`,
        `import { Schema } from "other"; class Refused extends Schema.TaggedError<Refused>()("Refused", { message: Schema.String }) {}`,
      ]) {
        fixture("packages/core/src", source).passes();
      }

      fixture(
        "scripts",
        `import { Schema } from "effect"; class Failed extends Schema.TaggedError<Failed>()("Failed", { message: Schema.String }) {}`
      ).passes();
    }
  );

  lintTest(
    "warns when a Schema compiler runs on a schema built inside a function body",
    (fixture) => {
      const literal = "compiles a schema literal built inside a function body";
      const derived = "compiles a schema derived inside a function body";
      const user = "const User = Schema.Struct({ name: Schema.String });";

      for (const source of [
        'import { Schema } from "effect"; export const parse = (input: unknown) => Schema.decodeUnknownSync(Schema.Struct({ name: Schema.String }))(input);',
        'import * as S from "effect/Schema"; export const parse = (input: unknown) => S.decodeUnknownEffect(S.Struct({ name: S.String }))(input);',
        'import { Schema as Sch } from "effect"; export function parse(input: unknown) { return Sch.is(Sch.Literals(["a", "b"]))(input); }',
        'import { decodeUnknownSync as decode, Struct, String } from "effect/Schema"; export const parse = (input: unknown) => decode(Struct({ name: String }))(input);',
        'import * as Parser from "effect/SchemaParser"; import { Schema } from "effect"; export const parse = (input: unknown) => Parser.decodeUnknownSync(Schema.Struct({ id: Schema.Number }))(input);',
        'import { Schema } from "effect"; const { decodeUnknownSync, Struct, String } = Schema; export const parse = (input: unknown) => decodeUnknownSync(Struct({ name: String }))(input);',
        'import { Schema } from "effect"; const decode = Schema.decodeUnknownSync; export const parse = (input: unknown) => decode(Schema.Struct({ name: Schema.String }))(input);',
        'import { Schema } from "effect"; export const parse = (input: unknown) => { const Item = Schema.Struct({ id: Schema.String }); const Pair = Schema.Struct({ left: Item, right: Item }); return Schema.decodeUnknownSync(Pair)(input); };',
        'import { Schema } from "effect"; export const parse = (input: unknown) => { let Body = Schema.Struct({ id: Schema.Number }); return Schema.decodeUnknownSync(Body)(input); };',
        'import * as Parser from "effect/SchemaParser"; import { Schema } from "effect"; export const build = (input: unknown) => Parser.makeEffect(Schema.Struct({ id: Schema.Number }))(input);',
        'import { Schema } from "effect"; export const build = () => Schema.Struct({ id: Schema.Number }).make({ id: 1 });',
        'import { Schema } from "effect"; export const parse = (input: unknown) => Schema.decodeUnknownSync(Schema.toType(Schema.Struct({ id: Schema.Number })))(input);',
        'import { Schema } from "effect"; export const parse = (input: unknown) => { const Body = Schema.Struct({ id: Schema.Number }); return Schema.decodeUnknownSync(Body)(input); };',
      ]) {
        fixture("packages/core/src", source).rejects(literal);
      }

      fixture(
        "packages/core/src",
        'import { Schema } from "effect"; export class Store { read(input: unknown) { return Schema.asserts(Schema.Struct({ id: Schema.Number }), input); } }'
      ).rejects("checks against a schema built inside a function body");

      fixture(
        "packages/core/src",
        'import { Schema } from "effect"; export const parse = (input: unknown) => { const Body = (Schema.Struct({ id: Schema.Number }) satisfies unknown); return Schema.decodeUnknownSync(Body)(input); };'
      ).rejects('"decodeUnknownSync","Schema.Struct"]');

      for (const source of [
        `import { Schema } from "effect"; ${user} export const parse = (text: string) => Schema.decodeEffect(Schema.fromJsonString(User))(text);`,
        `import * as S from "effect/Schema"; const User = S.Struct({ name: S.String }); export const save = (user: typeof User.Type) => S.encodeEffect(S.fromJsonString(User))(user);`,
        `import { Schema } from "effect"; export const isList = (value: unknown) => Schema.is(Schema.Array(Schema.Unknown))(value);`,
        `import { Schema } from "effect"; ${user} export const check = (input: unknown) => Schema.decodeUnknownSync(User.pipe(Schema.brand("User")))(input);`,
        'import { Schema } from "effect"; export const parse = (input: unknown) => Schema.decodeUnknownSync(Schema.String.check(Schema.makeFilter((value) => value.length > 0)))(input);',
        `import { pipe, Schema } from "effect"; ${user} export const check = (input: unknown) => Schema.decodeUnknownSync(pipe(User, Schema.brand("User")))(input);`,
        `import { Schema } from "effect"; import { pipe } from "effect/Function"; ${user} export const check = (input: unknown) => Schema.decodeUnknownSync(pipe(User, Schema.brand("User")))(input);`,
        `import { Schema } from "effect"; ${user} export const check = (input: unknown) => Schema.decodeUnknownSync(User.mapFields((fields) => fields))(input);`,
        `import { Schema } from "effect"; ${user} export const save = (user: typeof User.Type) => Schema.encodeSync(Schema.fromJsonString(User, { space: 2 }))(user);`,
      ]) {
        fixture("apps/site/src", source).rejects(derived);
      }

      for (const source of [
        `import { Schema } from "effect"; ${user} const decodeUser = Schema.decodeUnknownSync(Schema.fromJsonString(User)); export const parse = (text: string) => decodeUser(text);`,
        `import { Schema } from "effect"; ${user} export const parse = (input: unknown) => Schema.decodeUnknownSync(User)(input);`,
        `import { Schema } from "effect"; export const makeParser = <A>(schema: Schema.Codec<A>) => { const decode = Schema.decodeUnknownEffect(Schema.fromJsonString(schema)); return (text: string) => decode(text); };`,
        `import { Schema } from "effect"; export const parseWith = (field: Schema.String, input: unknown) => { const Body = Schema.Struct({ id: field }); return Schema.decodeUnknownSync(Body)(input); };`,
        `import { Schema } from "effect"; ${user} export const pretty = () => Schema.fromJsonString(User).pipe(Schema.encode({ decode: Schema.String, encode: Schema.String }));`,
        `import { Schema } from "effect"; export class Store { static decode = Schema.decodeUnknownSync(Schema.Struct({ id: Schema.Number })); }`,
        'import { Schema } from "other"; export const parse = (input: unknown) => Schema.decodeUnknownSync(Schema.Struct({}))(input);',
        'import { Schema } from "effect"; export const parseMin = (min: number, input: unknown) => Schema.decodeUnknownSync(Schema.String.check(Schema.makeFilter((value) => value.length > min)))(input);',
        'import { Schema } from "effect"; export class Parser { readonly field = Schema.String; parse(input: unknown) { return Schema.decodeUnknownSync(Schema.Struct({ value: this.field }))(input); } }',
        `import { Schema } from "effect"; ${user} export const parse = (input: unknown) => Schema.decodeUnknownSync(Schema.toType(User))(input);`,
        `import { Schema } from "effect"; ${user} export const parse = (input: unknown) => { let Body = User; Body = Schema.Struct({ id: Schema.Number }); return Schema.decodeUnknownSync(Body)(input); };`,
      ]) {
        fixture("packages/core/src", source).passes();
      }

      for (const area of [
        "packages/core/test",
        "scripts",
        "apps/site/scripts",
      ]) {
        fixture(
          area,
          'import { Schema } from "effect"; export const parse = (input: unknown) => Schema.decodeUnknownSync(Schema.Struct({ name: Schema.String }))(input);'
        ).excludes("rat-stack-patterns(hoist-schema-compile)");
      }
    }
  );

  lintTest(
    "requires stable Effect UI row keys and typed event dispatch",
    (fixture) => {
      for (const views of [
        "apps/web/src/client",
        "apps/web/src/features",
        "packages/decision/src/ui",
      ]) {
        fixture(
          views,
          "rows.map((row, position) => h.li.key(position).children(row.label));"
        ).rejects("array position as a key");
        fixture(views, "rows.map((row) => h.li(row.label));").rejects(
          "mapped row has no stable key"
        );
        fixture(views, 'h.button.attr("onclick", "return false")').rejects(
          "raw DOM event attribute"
        );
        fixture(
          views,
          'rows.map((row) => h.li.key(row.id).children(h.button.on("click", selected(row.id))));'
        ).passes();
      }
    }
  );

  lintTest(
    "requires a retention policy through direct, renamed and namespace imports",
    (fixture) => {
      for (const source of [
        'import { retain } from "alchemy/RemovalPolicy"; resource.pipe(retain());',
        'import { retain as keep } from "alchemy/RemovalPolicy"; resource.pipe(keep());',
        'import * as Policy from "alchemy/RemovalPolicy"; resource.pipe(Policy.retain());',
        'import { retain } from "alchemy"; resource.pipe(retain());',
      ]) {
        fixture("packages/flags/src", source).rejects(
          "This retain call has no stage policy"
        );
      }

      for (const source of [
        'import { retain } from "alchemy/RemovalPolicy"; resource.pipe(retain(Stage.pipe(Effect.map((stage) => stage === "prod"))));',
        'import { retainInProd } from "./retention"; resource.pipe(retainInProd);',
        'import { retain } from "other"; retain();',
        "const retain = () => {}; retain();",
        'import { retain } from "alchemy/RemovalPolicy"; function work(retain) { retain(); }',
        'import { retain } from "alchemy/RemovalPolicy";\n// oxlint-disable-next-line rat-stack-patterns/retain-needs-stage-policy -- This adopted zone belongs to production in every stage.\nresource.pipe(retain());',
      ]) {
        fixture("apps/infra", source).passes();
      }
    }
  );
  lintTest(
    "keeps sleeping loops in machines without flagging unrelated sleep functions",
    (fixture) => {
      const message = "This loop yields Effect.sleep";

      for (const area of ["apps/site/src", "packages/core/src"]) {
        for (const loop of [
          "while (true)",
          "for (;;)",
          "for (const item of items)",
          "for (const key in items)",
        ]) {
          for (const [binding, sleep] of [
            ['import { Effect } from "effect";', "Effect.sleep"],
            ['import { Effect as E } from "effect";', "E.sleep"],
            ['import { sleep as wait } from "effect/Effect";', "wait"],
          ]) {
            fixture(
              area,
              `${binding} function* work() { ${loop} { yield* ${sleep}(1).pipe(identity); } }`
            ).rejects(message);
          }
        }

        fixture(
          area,
          'import { Effect } from "effect"; function* work() { do { yield* Effect.sleep(1); } while (true); }'
        ).rejects(message);

        for (const source of [
          'import { Effect } from "effect"; function* work() { for (;;) { Effect.sleep(1); } }',
          "const Effect = { sleep: () => [] }; function* work() { while (true) { yield* Effect.sleep(1); } }",
          'import { Effect } from "other"; function* work() { for (;;) { yield* Effect.sleep(1); } }',
          'import { Effect } from "effect"; function* work() { yield* Effect.sleep(1); for (;;) { break; } }',
          'import { Effect } from "effect"; for (;;) { const work = function* () { yield* Effect.sleep(1); }; break; }',
        ]) {
          fixture(area, source).passes();
        }
      }

      fixture(
        "packages/core/test",
        'import { Effect } from "effect"; function* work() { for (;;) { yield* Effect.sleep(1); } }'
      ).passes();
    }
  );
  lintTest(
    "sends byte hex encoding to Hex.encode and leaves other radix formatting alone",
    (fixture) => {
      const message = "This map hand-rolls hex encoding";

      for (const area of ["apps/site/src", "packages/core/src"]) {
        for (const source of [
          'export const hex = (bytes: Uint8Array) => [...bytes].map((byte) => byte.toString(16).padStart(2, "0")).join("");',
          'export const hex = (bytes: number[]) => bytes.map(function (byte) { return (byte).toString(16).padStart(2, "0"); }).join("");',
        ]) {
          fixture(area, source).rejects(message);
        }

        for (const source of [
          "export const hex = (bytes: Uint8Array) => Hex.encode(bytes);",
          'export const channel = (unit: number) => Math.round(unit * 255).toString(16).padStart(2, "0");',
          'export const escape = (points: number[]) => points.map((point) => point.toString(16).padStart(4, "0"));',
          'export const octal = (bytes: number[]) => bytes.map((byte) => byte.toString(8).padStart(2, "0"));',
        ]) {
          fixture(area, source).passes();
        }
      }

      fixture(
        "packages/core/test",
        'export const hex = (bytes: number[]) => bytes.map((byte) => byte.toString(16).padStart(2, "0"));'
      ).passes();
    }
  );
  lintTest(
    "rejects a module-owned waiter even through an Effect runner",
    (fixture) => {
      fixture(
        "apps/site/src",
        'import { Deferred, Effect } from "effect"; export const pending = Effect.runSync(Deferred.make());'
      ).rejects("This waiting primitive lives at module level");
    }
  );
  lintTest(
    "defers Layer construction instead of sharing an eager or already-run value",
    (fixture) => {
      for (const initializer of [
        "Layer.succeed(Tag, Ref.makeUnsafe(0))",
        "Layer.effect(Tag, Effect.runSync(Ref.make(0)))",
      ]) {
        fixture(
          "apps/site/src",
          `import { Effect, Layer, Ref } from "effect"; export const layer = ${initializer};`
        ).rejects("This waiting primitive lives at module level");
      }

      fixture(
        "apps/site/src",
        'import { Layer, Ref } from "effect"; export const layer = Layer.effect(Tag, Ref.make(0));'
      ).passes();
    }
  );

  lintTest(
    "allows only DurableObject instance fields, not static fields or unrelated subclasses",
    (fixture) => {
      for (const declaration of [
        "class Other extends Base { pending = Deferred.makeUnsafe(); }",
        "class Owner extends DurableObject { static pending = Deferred.makeUnsafe(); }",
        "class Other { pending = Deferred.makeUnsafe(); }",
      ]) {
        fixture(
          "apps/site/src",
          `import { Deferred } from "effect"; import { DurableObject } from "cloudflare:workers"; ${declaration}`
        ).rejects("This waiting primitive lives at module level");
      }

      fixture(
        "apps/site/src",
        'import { Deferred } from "effect"; import { DurableObject as Owner } from "cloudflare:workers"; class State extends Owner { pending = Deferred.makeUnsafe(); }'
      ).passes();
    }
  );

  for (const [primitive, make] of [
    ["Deferred", "make"],
    ["Deferred", "makeUnsafe"],
    ["Cache", "make"],
    ["Cache", "makeWith"],
    ["Ref", "make"],
    ["Ref", "makeUnsafe"],
    ["Semaphore", "make"],
    ["Semaphore", "makeUnsafe"],
    ["Queue", "make"],
    ["Queue", "bounded"],
    ["Queue", "unbounded"],
    ["Queue", "dropping"],
    ["Queue", "sliding"],
    ["Latch", "make"],
    ["Latch", "makeUnsafe"],
    ["PubSub", "make"],
    ["PubSub", "bounded"],
    ["PubSub", "unbounded"],
    ["PubSub", "dropping"],
    ["PubSub", "sliding"],
    ["PartitionedSemaphore", "make"],
    ["PartitionedSemaphore", "makeUnsafe"],
    ["TxSemaphore", "make"],
  ]) {
    lintTest(
      `keeps ${primitive}.${make} construction with its invocation owner`,
      (fixture) => {
        for (const area of ["apps/site/src", "packages/core/src"]) {
          for (const source of [
            `import { ${primitive} as P } from "effect"; export const shared = P.${make}(1);`,
            `import * as P from "effect/${primitive}"; export const shared = P["${make}"](1);`,
            `import { ${make} as construct } from "effect/${primitive}"; export const shared = construct(1);`,
            `import { ${primitive}, Effect } from "effect"; export const shared = await Effect.runPromise(${primitive}.${make}(1));`,
          ]) {
            fixture(area, source).rejects(
              "This waiting primitive lives at module level"
            );
          }

          for (const source of [
            `import { ${primitive} as P, Effect, Layer } from "effect"; export const layer = Layer.effect(Tag, Effect.gen(function* () { const local = yield* P.${make}(1); return local; }));`,
            `import { ${primitive} as P } from "effect"; export const fetch = () => { const local = P.${make}(1); return local; };`,
            `import { ${primitive} as P } from "effect"; import { DurableObject } from "cloudflare:workers"; export class Owner extends DurableObject { pending = P.${make}(1); }`,
            `const ${primitive} = { ${make}: () => 1 }; export const ordinary = ${primitive}.${make}(1);`,
            `import { ${primitive} as P } from "other-library"; export const ordinary = P.${make}(1);`,
          ]) {
            const result = fixture(area, source);

            result.excludes("rat-stack-patterns(shared-waiters)");
            result.passes();
          }
        }

        fixture(
          "packages/core/test",
          `import { ${primitive} as P } from "effect"; const testState = P.${make}(1);`
        ).passes();
      }
    );
  }

  lintTest(
    "rejects missing removal dates through direct, aliased, and namespace declarations",
    (fixture) => {
      const message = "has no removeBy date literal";

      for (const source of [
        'defineFlag("test", Schema.Boolean, { default: false, owner: "test" });',
        'import { defineFlag as flag } from "@rat-stack/core/flags"; flag("test", Schema.Boolean, { default: false, owner: "test" });',
        'import * as flags from "@rat-stack/flags"; flags.defineFlag("test", Schema.Boolean, { default: false, owner: "test", removeBy: "soon" });',
      ]) {
        fixture("packages/core/src", source).rejects(message);
      }

      fixture(
        "packages/core/src",
        'defineFlag("test", Schema.Boolean, { default: false, owner: "test", removeBy: "2027-01-01" });'
      ).passes();
    }
  );
  it("turns every pattern rule on in the repo config", () => {
    const configSource = readFileSync(
      path.join(repoRoot, "oxlint.config.ts"),
      "utf-8"
    );

    for (const rule of rules) {
      const severity = budgetedRules.has(rule) ? "warn" : "error";

      expect(configSource).toContain(`"${rule}": "${severity}"`);
    }
  });

  lintTest(
    "flags an acquire that succeeds with an eager or captured handle",
    (fixture) => {
      const eager = fixture(
        "packages/database/src",
        'import { Effect } from "effect";\n\nclass Pool { close() {} }\n\nexport const pool = Effect.acquireRelease(Effect.succeed(new Pool()), (opened) => Effect.sync(() => opened.close()));\n'
      );

      const captured = fixture(
        "packages/database/src",
        'import { Effect } from "effect";\n\nclass Pool { close() {} }\n\nconst shared = new Pool();\n\nexport const pool = Effect.acquireRelease(Effect.sync(() => shared), (opened) => Effect.sync(() => opened.close()));\n'
      );

      const required = fixture(
        "packages/database/src",
        'const { Effect } = require("effect");\n\nclass Pool { close() {} }\n\nconst shared = new Pool();\nexport const pool = Effect.acquireRelease(Effect.succeed(shared), (opened) => Effect.sync(() => opened.close()));\n'
      );

      eager.rejects(eagerAcquire);
      captured.rejects(eagerAcquire);
      required.rejects(eagerAcquire);
    }
  );

  lintTest(
    "unwraps asserted acquires without flagging handles built inside the thunk",
    (fixture) => {
      const asserted = fixture(
        "packages/database/src",
        'import { Effect } from "effect";\n\nclass Pool { close() {} }\n\nconst shared = new Pool();\nexport const pool = Effect.acquireRelease(Effect.sync(() => shared) as Effect.Effect<Pool>, (opened) => Effect.sync(() => opened.close()));\n'
      );

      const defaultedParameter = fixture(
        "packages/database/src",
        'import { Effect } from "effect";\n\nclass Pool { close() {} }\n\nexport const pool = Effect.acquireRelease(Effect.sync((handle = new Pool()) => handle), (opened) => Effect.sync(() => opened.close()));\n'
      );

      const localHandle = fixture(
        "packages/database/src",
        'import { Effect } from "effect";\n\nclass Pool { close() {} }\n\nexport const pool = Effect.acquireRelease(Effect.sync(() => { const handle = new Pool(); return handle; }), (opened) => Effect.sync(() => opened.close()));\n'
      );

      asserted.rejects(eagerAcquire);
      defaultedParameter.passes();
      localHandle.passes();
    }
  );

  lintTest("allows an acquire that constructs the resource", (fixture) => {
    const result = fixture(
      "packages/database/src",
      'import { Effect } from "effect";\n\nclass Pool { close() {} }\n\nexport const pool = Effect.acquireRelease(Effect.sync(() => new Pool()), (opened) => Effect.sync(() => opened.close()));\n'
    );

    result.passes();
  });

  for (const name of ["cached", "cachedWithTTL", "cachedInvalidateWithTTL"]) {
    lintTest(
      `rejects ${name} in shared initialization and permits request-local work`,
      (fixture) => {
        const message = "Effect.cached* at this scope shares pending work";

        const module = fixture(
          "apps/site/src",
          `import { Effect as E } from "effect"; export const shared = E.${name}(E.succeed(1), "Infinity");`
        );

        const service = fixture(
          "packages/core/src",
          `import { Effect, Layer } from "effect"; export const layer = Layer.effect(Tag, Effect.gen(function* () { return yield* Effect.${name}(loadAsset, "Infinity"); }));`
        );

        const contentStorePlant = fixture(
          "apps/site/src",
          `import { Effect, Exit } from "effect"; const cacheData = (effect) => Effect.${name}(effect, (exit) => Exit.isSuccess(exit) ? "Infinity" : 0); const makeStore = Effect.fn("ContentStore.make")(function* () { const catalog = yield* cacheData(readData(assets)); return { catalog }; });`
        );

        const request = fixture(
          "apps/site/src",
          `import { Effect } from "effect"; export const fetch = (request) => Effect.gen(function* () { return yield* Effect.${name}(read(request), "Infinity"); });`
        );

        const exception = fixture(
          "packages/core/src",
          `import { Effect } from "effect";\n// oxlint-disable-next-line rat-stack-patterns/no-shared-pending-cache -- This cache imports a CryptoKey from a fixed secret without request I/O.\nexport const shared = Effect.${name}(importKey(secret), "Infinity");`
        );

        const serviceMethod = fixture(
          "packages/core/src",
          `import { Effect, Layer } from "effect"; export const layer = Layer.effect(Tag, Effect.gen(function* () { return Tag.of({ read: Effect.fn("Tag.read")(function* read(input) { return yield* Effect.${name}(load(input), "Infinity"); }) }); }));`
        );

        const boundFn = fixture(
          "packages/core/src",
          `import { Effect } from "effect"; export const read = Effect.fn("read")(function* read(input) { return yield* Effect.${name}(load(input), "Infinity"); });`
        );

        module.rejects(message);
        service.rejects(message);
        contentStorePlant.rejects(message);
        boundFn.rejects(message);
        serviceMethod.passes();
        request.passes();
        exception.passes();
      }
    );
  }

  lintTest("flags module-level let and var in runtime source", (fixture) => {
    const counter = fixture(
      "apps/web/src",
      "let count = 0;\n\nexport const next = () => ++count;\n"
    );

    const exported = fixture(
      "packages/core/src",
      "export var cache = new Map();\n"
    );

    counter.rejects(moduleState);
    exported.rejects(moduleState);
  });

  lintTest(
    "catches nested module var and allows immutable using bindings",
    (fixture) => {
      const nestedVar = fixture(
        "packages/core/src",
        "if (Math.random() > 0.5) { var _shared = new Map(); }\n"
      );

      const usingBinding = fixture(
        "packages/core/src",
        "export {};\nusing resource = { [Symbol.dispose]() {} };\nvoid resource;\n"
      );

      nestedVar.rejects(moduleState);
      usingBinding.passes();
    }
  );

  lintTest(
    "allows const at module level, let inside functions, and tests",
    (fixture) => {
      const constant = fixture(
        "packages/core/src",
        "export const limit = 10;\n"
      );

      const local = fixture(
        "packages/core/src",
        "export const sum = (values: readonly number[]) => {\n  let total = 0;\n\n  for (const value of values) {\n    total += value;\n  }\n\n  return total;\n};\n"
      );

      const test = fixture(
        "packages/core/test",
        "let calls = 0;\n\nexport const call = () => ++calls;\n"
      );

      constant.passes();
      local.passes();
      test.passes();
    }
  );

  lintTest(
    "flags a contract binding that does not match its name",
    (fixture) => {
      const result = fixture(
        "packages/core/src",
        'import { defineContract } from "@rat-stack/capability/contract";\n\nexport const contract = defineContract("execute", {});\n'
      );

      result.rejects(
        'This binding does not match the contract name "execute". Matching names keep imports, search, and the catalog lined up. Fix: rename it to `executeContract` or `execute`.'
      );
    }
  );

  lintTest(
    "tracks contract aliases, static templates, wrappers, and later assignments",
    (fixture) => {
      const alias = fixture(
        "packages/core/src",
        'import { defineContract as makeContract } from "@rat-stack/capability/contract";\n\nexport const wrongName = makeContract(`search`, {}) as object;\n'
      );

      const assignment = fixture(
        "packages/core/src",
        'import { defineContract } from "@rat-stack/capability/contract";\n\nexport const create = () => { let wrongName; wrongName = defineContract("search", {}); };\n'
      );

      const computedIdentifier = fixture(
        "packages/core/src",
        'const defineContract = "other";\nconst source = { other: () => ({}) };\nexport const result = source[defineContract]("search", {});\n'
      );

      alias.rejects('does not match the contract name "search".');
      assignment.rejects('does not match the contract name "search".');
      computedIdentifier.passes();
    }
  );

  lintTest(
    "accepts the name, the name plus Contract, and camelCase for snake_case names",
    (fixture) => {
      const result = fixture(
        "packages/core/src",
        'import { defineContract } from "@rat-stack/capability/contract";\n\nexport const inspectFileContract = defineContract("inspectFile", {});\nexport const search = defineContract("search", {});\nexport const ratListCalls = defineContract("rat_list_calls", {});\n'
      );

      result.passes();
    }
  );

  lintTest(
    "flags a primitive service provided with provideService in a learn snippet",
    (fixture) => {
      const primitive =
        'import { Context, Effect } from "effect";\n\nexport class Greeting extends Context.Service<Greeting, string>()("Greeting") {}\n\nexport const main = Effect.gen(function* greet() { return yield* Greeting; }).pipe(Effect.provideService(Greeting, "hi"));\n';

      const snippet = fixture(".brain/data/learn-cards", primitive);

      const runtime = fixture("packages/core/src", primitive);

      snippet.rejects(
        "This service holds a primitive value instead of operations"
      );
      snippet.rejects("This service key has no namespace");
      snippet.rejects("This service has no static layer beside it");
      snippet.rejects("This provides the service with provideService");
      runtime.passes();
    }
  );

  lintTest("accepts every learn card snippet in the repo", (fixture) => {
    const directory = path.join(repoRoot, ".brain/data/learn-cards");

    const snippets = readdirSync(directory).filter((file) =>
      file.endsWith(".ts")
    );

    for (const file of snippets) {
      const result = fixture(
        ".brain/data/learn-cards",
        readFileSync(path.join(directory, file), "utf-8"),
        file
      );

      result.excludes("rat-stack-patterns(learn-snippet-idiom)");
    }
  });

  lintTest("flags an Effect-backed actor that is never watched", (fixture) => {
    const result = fixture(
      "packages/core/src",
      'import { createEffectActor } from "@xstate/effect";\n\nexport const start = (machine: never) => createEffectActor(machine);\n'
    );

    result.rejects(
      "This createEffectActor result is never passed to watchActor"
    );
  });

  lintTest(
    "matches actor bindings instead of unrelated or computed watcher calls",
    (fixture) => {
      const unrelated = fixture(
        "packages/core/src",
        'import { createEffectActor as makeActor } from "@xstate/effect";\n\nexport const actor = makeActor(machine);\nwatchActor("other", otherActor);\n'
      );

      const computed = fixture(
        "packages/core/src",
        'import { createEffectActor } from "@xstate/effect";\n\nexport const actor = createEffectActor(machine);\nwatcher[watchActor]("other", otherActor);\n'
      );

      unrelated.rejects(
        "This createEffectActor result is never passed to watchActor"
      );
      computed.rejects(
        "This createEffectActor result is never passed to watchActor"
      );
    }
  );

  lintTest(
    "tracks watched actors by binding and permits tests that start actors",
    (fixture) => {
      const watched = fixture(
        "packages/core/src",
        'import { watchActor } from "@rat-stack/capability/actor-watch";\nimport { createEffectActor } from "@xstate/effect";\nimport { Effect } from "effect";\n\nexport const start = (machine: never) =>\n  Effect.gen(function* startMachine() {\n    const actor = yield* createEffectActor(machine);\n\n    yield* watchActor("machine", actor);\n  });\n'
      );

      const partialWatch = fixture(
        "packages/core/src",
        'import { watchActor } from "@rat-stack/capability/actor-watch";\nimport { createEffectActor as makeActor } from "@xstate/effect";\n\nexport const start = (first: never, second: never) => {\n  const firstActor = makeActor(first);\n  const secondActor = makeActor(second);\n\n  watchActor("first", firstActor);\n  return secondActor;\n};\n'
      );

      const called = fixture(
        "packages/core/src",
        'import { watchActor } from "@rat-stack/capability/actor-watch";\nimport { createEffectActor } from "@xstate/effect";\n\nexport const start = (machine: never) => {\n  const actor = createEffectActor.call(undefined, machine);\n\n  watchActor.call(undefined, "machine", actor);\n};\n'
      );

      const test = fixture(
        "packages/core/test",
        'import { createEffectActor } from "@xstate/effect";\n\nexport const start = (machine: never) => createEffectActor(machine);\n'
      );

      partialWatch.rejects(
        "This createEffectActor result is never passed to watchActor"
      );
      called.passes();
      watched.passes();
      test.passes();
    }
  );
});
