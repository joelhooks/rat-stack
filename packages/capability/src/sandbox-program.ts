import { parse } from "acorn";
import type { Program } from "acorn";
import { Effect, Predicate } from "effect";

import { SandboxError } from "./sandbox-error.js";

const refused = (message: string) =>
  new SandboxError({
    diagnostic: { kind: "ParseError", message },
    logs: [],
    message,
    reason: "exited",
  });

const hasModuleAccess = (program: Program) => {
  const pending: unknown[] = [program];

  while (pending.length > 0) {
    const node = pending.pop();

    if (Predicate.isObject(node)) {
      if (
        node.type === "ImportExpression" ||
        node.type === "ImportDeclaration" ||
        (node.type === "MetaProperty" &&
          Predicate.isObject(node.meta) &&
          node.meta.name === "import")
      ) {
        return true;
      }

      for (const child of Object.values(node)) {
        pending.push(child);
      }
    } else if (Array.isArray(node)) {
      for (const child of node) {
        pending.push(child);
      }
    }
  }

  return false;
};

const invalid = () =>
  refused(
    "The program has invalid JavaScript syntax. Only an async function body is accepted. Fix: remove module statements and return a value from the body."
  );

export const checkProgram = Effect.fn("Sandbox.checkProgram")(
  function* checkProgram(code: string) {
    const source = `export default async function (tools, console) {\n${code}\n}`;

    const program = yield* Effect.try({
      try: () => parse(source, { ecmaVersion: "latest", sourceType: "module" }),
      catch: invalid,
    });

    const [wrapper] = program.body;

    if (
      program.body.length !== 1 ||
      wrapper?.type !== "ExportDefaultDeclaration" ||
      wrapper.declaration.type !== "FunctionDeclaration" ||
      wrapper.declaration.body.end !== source.length
    ) {
      return yield* invalid();
    }

    if (hasModuleAccess(program)) {
      return yield* refused(
        "The program requests module access. Guest programs cannot import modules. Fix: call the supplied tools instead."
      );
    }

    return code;
  }
);
