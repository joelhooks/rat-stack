import type { Program, Token } from "acorn";
import { Effect, Predicate, Result, Schema } from "effect";

import { SandboxError } from "./sandbox-error.js";
import { defaultMaxCodeBytes } from "./sandbox-limits-schema.js";

const isSandboxError = Schema.is(SandboxError);

const refused = (
  message: string,
  position?: { readonly line: number; readonly column: number }
) =>
  new SandboxError({
    diagnostic: { kind: "ParseError", message, ...position },
    logs: [],
    message,
    reason: "exited",
  });

const MAX_DEPTH = 128;

const MAX_AST_NODES = 16_384;

interface Erasure {
  readonly separator?: boolean;
  readonly assertion?: boolean;
  readonly start: number;
  readonly end: number;
}

const NodeRange = Schema.Struct({
  type: Schema.String,
  start: Schema.Natural,
  end: Schema.Natural,
});

const hasRange = Schema.is(NodeRange);

const annotation = (node: typeof NodeRange.Type): Erasure | undefined => {
  switch (node.type) {
    case "TSTypeAliasDeclaration":
    case "TSInterfaceDeclaration": {
      return { start: node.start, end: node.end, separator: true };
    }

    case "TSTypeAnnotation":
    case "TSTypeParameterDeclaration":
    case "TSTypeParameterInstantiation": {
      return { start: node.start, end: node.end };
    }

    case "TSNonNullExpression":
    case "TSSatisfiesExpression":
    case "TSAsExpression": {
      return Predicate.hasProperty(node, "expression") &&
        hasRange(node.expression)
        ? { start: node.expression.end, end: node.end, assertion: true }
        : undefined;
    }

    default: {
      return undefined;
    }
  }
};

const erase = (source: string, ranges: Erasure[]) => {
  const parts: string[] = [];
  let offset = 0;

  for (const { start, end, separator } of ranges.toSorted(
    (a, b) => a.start - b.start
  )) {
    if (end <= offset) {
      continue;
    }

    parts.push(
      source.slice(offset, start),
      separator === true ? ";" : "",
      source
        .slice(Math.max(start, offset) + (separator === true ? 1 : 0), end)
        .replaceAll(/[^\r\n\u2028\u2029]+/gu, (match) =>
          " ".repeat(match.length)
        )
    );
    offset = end;
  }

  return parts.join("") + source.slice(offset);
};

const collectSyntax = (
  node: typeof NodeRange.Type,
  ranges?: Erasure[],
  boundaries?: string[]
) => {
  if (
    boundaries !== undefined &&
    node.type !== "EmptyStatement" &&
    !node.type.startsWith("TS") &&
    (node.type.endsWith("Statement") ||
      node.type.endsWith("Declaration") ||
      node.type === "CallExpression" ||
      node.type === "TaggedTemplateExpression")
  ) {
    boundaries.push(`${node.type}:${String(node.start)}`);
  }

  if (ranges !== undefined) {
    const range = annotation(node);

    if (range !== undefined) {
      ranges.push(range);
    }
  }
};

const inspectProgram = (
  program: Program,
  ranges?: Erasure[],
  boundaries?: string[]
) => {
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

      if (
        (ranges !== undefined || boundaries !== undefined) &&
        hasRange(node)
      ) {
        collectSyntax(node, ranges, boundaries);
      }

      for (const [key, child] of Object.entries(node)) {
        if (key === "loc") {
          continue;
        }

        if (Predicate.isObject(child) || Array.isArray(child)) {
          pending.push({ depth: depth + 1, node: child });
        }
      }
    }
  }

  return "ok";
};

const invalid = (position?: {
  readonly line: number;
  readonly column: number;
}) =>
  refused(
    "The program has invalid JavaScript syntax. Only an async function body is accepted. Fix: remove module statements from `code` and return a value from the body.",
    position
  );

const complexityLimit = () =>
  refused(
    "The program exceeds the syntax budget. The parser accepts at most 8192 tokens and the syntax tree must fit 16384 nodes and 128 levels including the wrapper. Fix: split the work across smaller `execute` calls."
  );

const tokenBudget = () => {
  let count = 0;
  let depth = 0;

  return ({ type: { label } }: Token) => {
    count += 1;

    if (label === "(" || label === "[" || label === "{" || label === "${") {
      depth += 1;
    } else if (label === ")" || label === "]" || label === "}") {
      depth = Math.max(0, depth - 1);
    }

    if (count > 8192 || depth > MAX_DEPTH) {
      throw complexityLimit();
    }
  };
};

const typedParser = Effect.fn("Sandbox.loadTypeParser")(function* typedParser(
  base: typeof import("acorn").Parser
) {
  const runtime = import("@sveltejs/acorn-typescript");

  const { tsPlugin } = yield* Effect.promise(
    runtime.finally.bind(runtime, undefined)
  );

  return base.extend(tsPlugin());
});

const parseProgram = Effect.fn("Sandbox.parseProgram")(function* parseProgram(
  source: string,
  typed?: boolean,
  tokensForDigest?: string[],
  assertions?: number[]
) {
  const runtime = import("acorn");

  const { Parser } = yield* Effect.promise(
    runtime.finally.bind(runtime, undefined)
  );

  const checked = <A>(read: () => A) =>
    Effect.try({
      try: read,
      catch: (error) => {
        if (error instanceof RangeError) {
          return complexityLimit();
        }

        if (
          error instanceof SyntaxError &&
          Predicate.hasProperty(error, "loc") &&
          Predicate.isObject(error.loc) &&
          Predicate.isNumber(error.loc.line) &&
          Predicate.isNumber(error.loc.column)
        ) {
          const lines = source.split(/\r\n|[\r\n\u2028\u2029]/u);

          const line = Math.max(
            1,
            Math.min(lines.length - 2, error.loc.line - 1)
          );

          const column =
            error.loc.line >= lines.length
              ? (lines[line]?.length ?? 0) + 1
              : error.loc.column + 1;

          return invalid({ line, column });
        }

        return isSandboxError(error) ? error : invalid();
      },
    });

  if (typed === true) {
    yield* checked(() => {
      const tokens = Parser.tokenizer(source, {
        ecmaVersion: "latest",
        sourceType: "module",
      });

      const budget = tokenBudget();
      let angles = 0;

      const check = (item: Token) => {
        budget(item);
        const op = source.slice(item.start, item.end);

        if (op === "<") {
          angles += 1;
        } else if (op === ">" || op === ">>" || op === ">>>") {
          angles = Math.max(0, angles - op.length);
        } else if (op === ";") {
          angles = 0;
        }

        if (angles > MAX_DEPTH) {
          throw complexityLimit();
        }
      };

      let token = tokens.getToken();
      check(token);

      while (token.type.label !== "eof") {
        token = tokens.getToken();
        check(token);
      }
    });
  }

  const parser = typed === true ? yield* typedParser(Parser) : Parser;

  const budget = tokenBudget();

  return yield* checked(() =>
    parser.parse(source, {
      locations: typed === true,
      preserveParens: typed === true,
      ecmaVersion: "latest",
      onInsertedSemicolon: () => {
        tokensForDigest?.push(";");
      },
      onToken: (token) => {
        budget(token);

        if (assertions !== undefined) {
          while ((assertions.at(-1) ?? Infinity) <= token.start) {
            const end = assertions.pop();

            if (
              end !== undefined &&
              /[\r\n\u2028\u2029]/u.test(source.slice(end, token.start)) &&
              "([\u0060+-/*%".includes(source.charAt(token.start))
            ) {
              throw refused(
                "A line break follows a type assertion. Removing it could join statements. Fix: add an explicit `;` or parentheses."
              );
            }
          }
        }

        tokensForDigest?.push(source.slice(token.start, token.end));
      },
      sourceType: "module",
    })
  );
});

const verify = (
  program: Program,
  source: string,
  ranges?: Erasure[],
  boundaries?: string[]
) => {
  const [wrapper] = program.body;

  if (
    program.body.length !== 1 ||
    wrapper?.type !== "ExportDefaultDeclaration" ||
    wrapper.declaration.type !== "FunctionDeclaration" ||
    wrapper.declaration.body.end !== source.length
  ) {
    return Effect.fail(invalid());
  }

  const inspection = inspectProgram(program, ranges, boundaries);

  if (inspection === "complex") {
    return Effect.fail(complexityLimit());
  }

  if (inspection === "module") {
    return Effect.fail(
      refused(
        "The program requests module access. Guest programs cannot import modules. Fix: call the supplied `tools` instead."
      )
    );
  }

  return Effect.void;
};

export const checkProgram = Effect.fn("Sandbox.checkProgram")(
  function* checkProgram(
    code: string,
    cap = defaultMaxCodeBytes,
    tokensForDigest?: string[]
  ) {
    if (code.length > cap || new TextEncoder().encode(code).byteLength > cap) {
      return yield* refused(
        `The program exceeds its ${String(cap)}-byte input limit. The host measures source as UTF-8 before parsing. Fix: shorten \`code\` before retrying.`
      );
    }

    const prefix = "export default async function (tools, console, input) {\n";
    const source = `${prefix + code}\n}`;

    const parsed = yield* Effect.result(
      parseProgram(source, false, tokensForDigest)
    );

    if (Result.isSuccess(parsed)) {
      yield* verify(parsed.success, source);

      return code;
    }

    if (parsed.failure.diagnostic?.line === undefined) {
      return yield* parsed.failure;
    }

    const ranges: Erasure[] = [];
    const before: string[] = [];
    const after: string[] = [];
    yield* verify(yield* parseProgram(source, true), source, ranges, before);

    if (ranges.length === 0) {
      return yield* parsed.failure;
    }

    const assertions = ranges
      .flatMap((range) => (range.assertion === true ? [range.end] : []))
      .toSorted((a, b) => b - a);

    const stripped = erase(source, ranges);

    if (tokensForDigest !== undefined) {
      tokensForDigest.length = 0;
    }

    yield* verify(
      yield* parseProgram(stripped, false, tokensForDigest, assertions),
      stripped,
      undefined,
      after
    );

    if (before.join(",") !== after.join(",")) {
      return yield* refused(
        "Erasing types would change statement boundaries. The JavaScript would run different operations. Fix: add explicit `;` separators and parentheses."
      );
    }

    return stripped.slice(prefix.length, -2);
  }
);
