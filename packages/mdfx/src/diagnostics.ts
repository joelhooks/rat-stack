import { Schema } from "effect";

const Diagnostic = Schema.Struct({
  code: Schema.Literals([
    "BadAlert",
    "BadAnchor",
    "BadFrontmatter",
    "BadTag",
    "BadProps",
    "DuplicateAnchor",
    "ForbiddenTag",
    "InlineComponent",
    "Placeholder",
    "SvelteExpression",
    "UnexpectedChildren",
    "UnmatchedTag",
    "UnknownTag",
  ]),
  line: Schema.Int,
  column: Schema.Int,
  message: Schema.String,
  schemaPath: Schema.optionalKey(Schema.Array(Schema.String)),
  sourcePath: Schema.String,
});

export type MdfxDiagnostic = typeof Diagnostic.Type;

export class MdfxDiagnostics extends Schema.TaggedError<
  MdfxDiagnostics,
  { readonly brand: unique symbol }
>()("MdfxDiagnostics", { diagnostics: Schema.Array(Diagnostic) }) {
  override get message(): string {
    return this.diagnostics
      .map(
        ({ sourcePath, line, column, code, message }) =>
          `${sourcePath}:${line}:${column} [${code}] ${message}`
      )
      .join("\n");
  }
}

export const diagnostic = (
  code: MdfxDiagnostic["code"],
  sourcePath: string,
  { line, column }: { readonly line: number; readonly column: number },
  what: string,
  why: string,
  fix: string
): MdfxDiagnostic => ({
  code,
  column,
  line,
  message: `${what}. ${why}. Fix: ${fix}.`,
  sourcePath,
});
