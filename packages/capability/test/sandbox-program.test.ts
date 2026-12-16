import { expect, it } from "@effect/vitest";
import { Parser } from "acorn";
import { Effect } from "effect";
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
