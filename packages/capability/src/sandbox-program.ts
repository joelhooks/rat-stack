import { parse } from "acorn";
import type { Program } from "acorn";
import { Effect, Predicate } from "effect";

import { SandboxError } from "./sandbox-error.js";

const DEFAULT_MAX_CODE_BYTES = 65_536;

const MAX_TOKENS = 8192;

const MAX_DEPTH = 128;

const MAX_AST_NODES = 16_384;

const encoder = new TextEncoder();

const refused = (message: string) =>
  new SandboxError({
    diagnostic: { kind: "ParseError", message },
    logs: [],
    message,
    reason: "exited",
  });

const complex = () =>
  refused(
    "The program exceeds the syntax budget. Deep or large syntax trees can exhaust the host parser. Fix: split `code` into smaller programs."
  );

const invalid = () =>
  refused(
    "The program has invalid JavaScript syntax. Only an async function body is accepted. Fix: remove module statements from `code` and return a value from the body."
  );

const inspectProgram = (program: Program) => {
  const pending: { readonly node: unknown; readonly depth: number }[] = [
    { node: program, depth: 0 },
  ];

  let visited = 0;

  while (pending.length > 0) {
    const current = pending.pop();

    if (current === undefined) {
      break;
    }

    const { node, depth } = current;

    visited += 1;

    if (depth > MAX_DEPTH || visited > MAX_AST_NODES) {
      return "complex";
    }

    if (Array.isArray(node)) {
      for (const child of node) {
        pending.push({ depth: depth + 1, node: child });
      }
    } else if (Predicate.isObject(node)) {
      if (
        node.type === "ImportExpression" ||
        node.type === "ImportDeclaration" ||
        (node.type === "MetaProperty" &&
          Predicate.isObject(node.meta) &&
          node.meta.name === "import")
      ) {
        return "module";
      }

      for (const child of Object.values(node)) {
        if (Predicate.isObject(child) || Array.isArray(child)) {
          pending.push({ depth: depth + 1, node: child });
        }
      }
    }
  }

  return "ok";
};

export const checkProgram = Effect.fn("Sandbox.checkProgram")(
  function* checkProgram(
    code: string,
    maxCodeBytes = DEFAULT_MAX_CODE_BYTES,
    tokensForDigest?: string[]
  ) {
    if (
      code.length > maxCodeBytes ||
      encoder.encode(code).byteLength > maxCodeBytes
    ) {
      return yield* refused(
        `The program exceeds its ${maxCodeBytes}-byte input limit. The host measures source as UTF-8 before parsing. Fix: shorten \`code\` or split it into smaller programs.`
      );
    }

    const source = `export default async function (tools, console) {\n${code}\n}`;
    const budgetExceeded = complex();
    let tokens = 0;
    let depth = 0;

    const program = yield* Effect.try({
      try: () =>
        parse(source, {
          ecmaVersion: "latest",
          sourceType: "module",
          onInsertedSemicolon: () => {
            tokensForDigest?.push(";");
          },
          onToken: ({ type: { label }, start, end }) => {
            tokensForDigest?.push(source.slice(start, end));

            if (
              label === "(" ||
              label === "[" ||
              label === "{" ||
              label === "${"
            ) {
              depth += 1;
            } else if (label === ")" || label === "]" || label === "}") {
              depth -= 1;
            }

            tokens += 1;

            if (depth > MAX_DEPTH || tokens > MAX_TOKENS) {
              throw budgetExceeded;
            }
          },
        }),
      catch: (cause) =>
        cause === budgetExceeded || cause instanceof RangeError
          ? budgetExceeded
          : invalid(),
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

    const inspection = inspectProgram(program);

    if (inspection === "complex") {
      return yield* budgetExceeded;
    }

    if (inspection === "module") {
      return yield* refused(
        "The program requests module access. Guest programs cannot import modules. Fix: call the supplied `tools` instead."
      );
    }

    return code;
  }
);
