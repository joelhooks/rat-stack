import { defineContract } from "@rat-stack/capability/contract";
import { Schema } from "effect";

import {
  CheckFailureSchema,
  FindFailureSchema,
  ReadFailureSchema,
} from "./failures.js";

const readOnly = { idempotent: true, readOnly: true } as const;

export const CheckScope = Schema.Literals(["file", "changed", "project"]);

export const CheckSource = Schema.Literals(["warm", "cold"]);

export const Severity = Schema.Literals([
  "error",
  "warning",
  "suggestion",
  "message",
]);

export const CheckDiagnosticSchema = Schema.Struct({
  code: Schema.Int,
  col: Schema.Int,
  file: Schema.String,
  line: Schema.Int,
  message: Schema.String,
  rule: Schema.optionalKey(
    Schema.String.annotate({
      description: "Effect diagnostic rule name, such as floatingEffect.",
    })
  ),
  severity: Severity,
});

export type CheckDiagnostic = typeof CheckDiagnosticSchema.Type;

export const CheckInputSchema = Schema.Struct({
  scope: CheckScope,
  target: Schema.optional(
    Schema.String.annotate({
      description:
        "file: the path to check. project: a workspace package name, directory or tsconfig path; defaults to the checkout root. changed: the git revision to compare with; defaults to HEAD.",
    })
  ),
});

export type CheckInput = typeof CheckInputSchema.Type;

export const CheckReportSchema = Schema.Struct({
  checkedFiles: Schema.Int.annotate({
    description: "How many files were checked. Zero means nothing was checked.",
  }),
  diagnostics: Schema.Array(CheckDiagnosticSchema),
  scope: CheckScope,
  source: CheckSource.annotate({
    description:
      "warm: the running compiler, verified against disk. cold: a fresh compiler run.",
  }),
  unchecked: Schema.optionalKey(
    Schema.Array(Schema.String).annotate({
      description: "Changed files that no tsconfig includes, so not checked.",
    })
  ),
});

export type CheckReport = typeof CheckReportSchema.Type;

export const checkTypes = defineContract("check_types", {
  annotations: readOnly,
  description:
    "Type-check with TypeScript and Effect diagnostics, usually in under a second. file checks one file, changed checks the files git reports as changed, project checks a whole tsconfig. Only the target project's own files are reported. file and changed do not check dependents, so finish with project. pnpm check is still the gate.",
  failure: CheckFailureSchema,
  input: CheckInputSchema,
  output: CheckReportSchema,
});

export const FindInputSchema = Schema.Struct({
  name: Schema.String.check(Schema.isNonEmpty()).annotate({
    description: "Exact exported name, such as retry.",
  }),
  package: Schema.optional(
    Schema.String.annotate({
      description: "Search one installed package, such as effect.",
    })
  ),
});

export type FindInput = typeof FindInputSchema.Type;

export const SymbolMatchSchema = Schema.Struct({
  kind: Schema.String,
  line: Schema.Int,
  module: Schema.String.annotate({
    description: "Import specifier that exports the name.",
  }),
  name: Schema.String,
  package: Schema.String,
  path: Schema.String,
  version: Schema.String,
});

export type SymbolMatch = typeof SymbolMatchSchema.Type;

export const FindReportSchema = Schema.Struct({
  complete: Schema.Boolean.annotate({
    description:
      "False when some declarations were not searched, so an absent match proves nothing.",
  }),
  matches: Schema.Array(SymbolMatchSchema),
  note: Schema.optionalKey(Schema.String),
});

export type FindReport = typeof FindReportSchema.Type;

export const findSymbol = defineContract("find_symbol", {
  annotations: readOnly,
  description:
    "Find which installed module exports a name, from the pinned declaration files of the packages this checkout depends on. Follow with read_symbol, joining module and name with #.",
  failure: FindFailureSchema,
  input: FindInputSchema,
  output: FindReportSchema,
});

export const ReadInputSchema = Schema.Struct({
  from: Schema.optional(
    Schema.String.annotate({
      description:
        "Workspace directory whose installed version to read, such as packages/core.",
    })
  ),
  symbol: Schema.String.annotate({
    description:
      "Module and export joined with #, such as effect/Effect#retry. A dot reads a member: effect/Effect#Retry.Options.",
  }),
});

export type ReadInput = typeof ReadInputSchema.Type;

export const SymbolDeclarationSchema = Schema.Struct({
  declaration: Schema.String.annotate({
    description: "Complete declaration source, with every overload.",
  }),
  docs: Schema.optionalKey(Schema.String),
  kind: Schema.String,
  location: Schema.String.annotate({ description: "path:line" }),
  package: Schema.String,
  stability: Schema.optionalKey(Schema.String),
  symbol: Schema.String,
  version: Schema.String,
});

export type SymbolDeclaration = typeof SymbolDeclarationSchema.Type;

export const readSymbol = defineContract("read_symbol", {
  annotations: readOnly,
  description:
    "Read one exported declaration in full from the installed, pinned package: source, JSDoc, stability, version and location. Use it instead of remembering a signature.",
  failure: ReadFailureSchema,
  input: ReadInputSchema,
  output: SymbolDeclarationSchema,
});

export const WarmStatusSchema = Schema.Struct({
  compilerVersion: Schema.String,
  fingerprint: Schema.String.annotate({
    description:
      "Digest of the lockfile, manifests, tsconfigs and compiler. A change restarts the compiler.",
  }),
  memoryBytes: Schema.Int,
  mode: CheckSource,
  note: Schema.optionalKey(
    Schema.String.annotate({ description: "Why the mode is cold." })
  ),
  uptimeMs: Schema.Int,
});

export type WarmStatus = typeof WarmStatusSchema.Type;

export const warmStatus = defineContract("warm_status", {
  annotations: readOnly,
  description:
    "Report the warm compiler's version, fingerprint, memory and uptime, and why checks are cold when they are. Starts nothing.",
  failure: Schema.Never,
  input: Schema.Struct({}),
  output: WarmStatusSchema,
});

export const warmCheckContracts = [
  checkTypes,
  findSymbol,
  readSymbol,
  warmStatus,
] as const;
