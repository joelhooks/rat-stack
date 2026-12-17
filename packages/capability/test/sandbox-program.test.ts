import { expect, it } from "@effect/vitest";
import { Parser } from "acorn";
import { Effect, Tracer } from "effect";
import { vi } from "vitest";

import { checkProgram } from "../src/sandbox-program.js";

it.effect("rejects oversized UTF-8 source before calling Acorn", () =>
  Effect.gen(function* inputBudget() {
    using parser = vi.spyOn(Parser, "parse");
    const code = 'return "😀";';

    const refusal = yield* checkProgram(code, code.length).pipe(Effect.flip);

    expect(refusal.diagnostic?.kind).toBe("ParseError");
    expect(refusal.message).toContain("input limit");
    expect(parser).not.toHaveBeenCalled();
    expect(
      yield* checkProgram(code, new TextEncoder().encode(code).byteLength)
    ).toBe(code);
    expect(parser).toHaveBeenCalledOnce();
  })
);

for (const [syntax, code] of [
  ["static import", 'import "fixture";'],
  ["dynamic import", 'return import("fixture");'],
  ["module boundary", "} export const fixture = 1; async function tail() {"],
] as const) {
  it.effect(`refuses ${syntax} before execution`, () =>
    Effect.gen(function* refusedSyntax() {
      const refusal = yield* checkProgram(code).pipe(Effect.flip);

      expect(refusal.diagnostic?.kind).toBe("ParseError");
      expect(refusal.message).toContain("Fix:");
    })
  );
}

const syntaxFixtures = {
  "AST depth": `return ${"1+".repeat(140)}1;`,
  "delimiter depth": `return ${"(".repeat(140)}1${")".repeat(140)};`,
  "token count": ";".repeat(9000),
};

for (const [budget, code] of Object.entries(syntaxFixtures)) {
  it.effect(`refuses ${budget} over budget`, () =>
    Effect.gen(function* syntaxBudget() {
      const refusal = yield* checkProgram(code).pipe(Effect.flip);

      expect(refusal.diagnostic?.kind).toBe("ParseError");
      expect(refusal.message).toContain("syntax budget");
    })
  );
}

it.effect("accepts a balanced template substitution", () =>
  Effect.gen(function* balancedTemplate() {
    const template = `return \`say \${"yes"}\`;`;

    expect(yield* checkProgram(template)).toBe(template);
  })
);

it.effect(
  "keeps data, positions and parentheses while erasing types without checking them",
  () =>
    Effect.gen(function* annotations() {
      const source = [
        'type Value = { key: string; icon?: "🌲" };',
        "const get = (item: Value): string => item.key;",
        'const msg: number = "not: a type as string";',
        "return get(({key: msg}) as Value);",
      ].join("\n");

      const body = yield* checkProgram(source);
      expect(body.length).toBe(source.length);
      expect(body.split("\n").map((line) => line.length)).toEqual(
        source.split("\n").map((line) => line.length)
      );
      expect(body).toContain('"not: a type as string"');
      expect(body).not.toContain("Value");
      expect(yield* checkProgram(body)).toBe(body);

      const untouched =
        'return { key: "as number", label: `value: as string` };';

      expect(yield* checkProgram(untouched)).toBe(untouched);
    })
);

it.effect(
  "reports guest coordinates and counts annotations before erasure",
  () =>
    Effect.gen(function* syntax() {
      for (const code of [
        "const x = 1;\nreturn ; + ;",
        "const x: number = 1;\nreturn ; + ;",
      ]) {
        const error = yield* checkProgram(code).pipe(Effect.flip);
        expect(error.diagnostic).toMatchObject({
          kind: "ParseError",
          line: 2,
          column: 12,
        });
      }

      for (const code of [
        `type N = ${"number | ".repeat(4100)}string; return 1;`,
        `type N = ${"(".repeat(140)}string${")".repeat(140)}; return 1;`,
        `type N = ${"N<".repeat(142)}string${">".repeat(142)}; return 1;`,
      ]) {
        const error = yield* checkProgram(code).pipe(Effect.flip);
        expect(error.message).toContain("syntax budget");
      }
    })
);

it.effect(
  "refuses erasures that join separate statements at a line break",
  () =>
    Effect.gen(function* boundaries() {
      for (const code of [
        "const ref = fn as unknown\n({id:1})",
        "const ref = fn satisfies Callable\n[0]",
        "const a = 1\nreturn a as number\n+ 2",
        "if (true) { const ref = fn as unknown\n({id:1}) }",
      ]) {
        const problem = yield* Effect.flip(checkProgram(code));
        expect(problem.diagnostic?.kind).toBe("ParseError");
      }
    })
);

it.effect(
  "rejects runtime TypeScript and module access even alongside erasable syntax",
  () =>
    Effect.gen(function* unsupported() {
      for (const statement of [
        "enum E { A }",
        "const enum E { A }",
        "namespace N {}",
        "@decorate class A {}",
        "class A { constructor(public x:number) {} }",
        "class A implements B {}",
        "abstract class A {}",
        "return <number>x;",
        "return import('other');",
        "return import.meta;",
      ]) {
        const issue = yield* Effect.flip(
          checkProgram(`const x:number=0;${statement}`)
        );

        expect(issue.diagnostic?.kind, statement).toBe("ParseError");
      }
    })
);

it.effect(
  "checks the whole token stream before loading the TypeScript parser",
  () =>
    Effect.gen(function* preflight() {
      const spans: string[] = [];

      const tracer = Tracer.make({
        span(options) {
          spans.push(options.name);

          return new Tracer.NativeSpan(options);
        },
      });

      const inspect = (code: string) =>
        checkProgram(code).pipe(Effect.withTracer(tracer));

      yield* inspect("return 1;");

      for (const code of [
        `const x: number = 1;${";".repeat(8192)}`,
        `const x: number = ${"(".repeat(129)}1${")".repeat(129)};`,
        `const = ;${";".repeat(8192)}`,
        `type N = ${"N<".repeat(129)}string${">".repeat(129)};`,
      ]) {
        const failure = yield* inspect(code).pipe(Effect.flip);
        expect(failure.diagnostic?.kind).toBe("ParseError");
        expect(spans).not.toContain("Sandbox.loadTypeParser");
      }

      yield* inspect("const x: number = 1;return x;");
      expect(
        spans.filter((name) => name === "Sandbox.loadTypeParser")
      ).toHaveLength(1);
    })
);
