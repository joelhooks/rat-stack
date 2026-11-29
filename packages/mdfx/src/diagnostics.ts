import { Schema } from "effect";

const Diagnostic = Schema.Struct({
  code: Schema.Literals([
    "BadFrontmatter",
    "BadTag",
    "BadProps",
    "ForbiddenTag",
    "InlineComponent",
    "Placeholder",
    "SvelteExpression",
    "UnexpectedChildren",
    "UnmatchedTag",
    "UnknownTag",
  ]),
  line: Schema.Int,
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
        ({ sourcePath, line, code, message }) =>
          `${sourcePath}:${line} [${code}] ${message}`
      )
      .join("\n");
  }
}

export const diagnostic = (
  code: MdfxDiagnostic["code"],
  sourcePath: string,
  line: number,
  what: string,
  why: string,
  fix: string
): MdfxDiagnostic => ({
  code,
  line,
  message: `${what}. ${why}. Fix: ${fix}.`,
  sourcePath,
});
