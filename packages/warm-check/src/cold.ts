import { Effect, FileSystem, Path, Schema } from "effect";
import type { PlatformError } from "effect";

import {
  compilerVersion,
  effectPatchMarker,
  resolveCompiler,
  scanCheckout,
} from "./checkout.js";
import { Severity } from "./contracts.js";
import type { CheckDiagnostic, CheckInput } from "./contracts.js";
import { CheckerUnavailable } from "./errors/checker-unavailable.js";
import { planCheck } from "./plan.js";
import type { ProjectCheck } from "./plan.js";
import { diagnosticOf, reportOf } from "./report.js";
import { runCommand } from "./run-command.js";

export interface ColdOptions {
  readonly compiler?: string | undefined;
  readonly distrustPatch?: boolean | undefined;
  readonly root: string;
}

const locatedLine =
  /^(?<file>.+?)\((?<line>\d+),(?<col>\d+)\): (?<severity>\w+) TS(?<code>\d+): (?<message>.*)$/u;

const globalLine =
  /^(?<severity>error|warning|message) TS(?<code>\d+): (?<message>.*)$/u;

const CompilerLine = Schema.Struct({
  code: Schema.FiniteFromString,
  col: Schema.optionalKey(Schema.FiniteFromString),
  file: Schema.optionalKey(Schema.String),
  line: Schema.optionalKey(Schema.FiniteFromString),
  message: Schema.String,
  severity: Severity,
});

const decodeLine = Schema.decodeUnknownEffect(CompilerLine);

const ShownConfig = Schema.fromJsonString(
  Schema.Struct({ files: Schema.Array(Schema.String) })
);

const decodeShownConfig = Schema.decodeUnknownEffect(ShownConfig);

const EffectReport = Schema.fromJsonString(
  Schema.Struct({
    diagnostics: Schema.Array(
      Schema.Struct({
        code: Schema.Int,
        column: Schema.Int,
        file: Schema.String,
        line: Schema.Int,
        message: Schema.String,
        name: Schema.String,
        severity: Severity,
      })
    ),
  })
);

const decodeEffectReport = Schema.decodeUnknownEffect(EffectReport);

const missingEffectDiagnostics =
  "the compiler has no Effect diagnostics and effect-tsgo could not supply them";

const stopsTheCheck = (code: number) => code < 2000;

const unavailable =
  (detail: string) =>
  (cause: PlatformError.PlatformError | Schema.SchemaError) =>
    new CheckerUnavailable({ cause, detail });

export const parseCompilerOutput = Effect.fnUntraced(
  function* parseCompilerOutput(
    root: string,
    directory: string,
    config: string,
    { exit, stdout }: { readonly exit: number; readonly stdout: string }
  ) {
    const path = yield* Path.Path;
    const parsed: (typeof CompilerLine.Type)[] = [];

    for (const line of stdout.split("\n")) {
      const fields = locatedLine.exec(line) ?? globalLine.exec(line);
      const previous = parsed.at(-1);

      if (fields?.groups !== undefined) {
        parsed.push(
          yield* decodeLine({ ...fields.groups }).pipe(
            Effect.mapError(unavailable("the compiler output was unreadable"))
          )
        );
      } else if (previous !== undefined && line.startsWith(" ")) {
        parsed[parsed.length - 1] = {
          ...previous,
          message: `${previous.message}\n${line}`,
        };
      } else if (line.trim() !== "") {
        return yield* new CheckerUnavailable({
          detail: "the compiler output was unreadable",
        });
      }
    }

    if (exit !== 0 && parsed.length === 0) {
      return yield* new CheckerUnavailable({
        detail: `the compiler exited ${exit} without a diagnostic`,
      });
    }

    return parsed.map(
      ({ code, col = 1, file, line = 1, message, severity }) => ({
        absolute: file === undefined ? config : path.resolve(directory, file),
        diagnostic: { code, col, line, message, severity },
        project: file === undefined,
        root,
      })
    );
  }
);

export const coldRoots = Effect.fnUntraced(function* coldRoots(
  root: string,
  compiler: string,
  config: string
) {
  const path = yield* Path.Path;
  const directory = path.dirname(config);
  const failed = unavailable(`${path.relative(root, config)} did not load`);

  const { stdout } = yield* runCommand(directory, compiler, [
    "-p",
    config,
    "--showConfig",
  ]).pipe(Effect.mapError(failed));

  const { files } = yield* decodeShownConfig(stdout).pipe(
    Effect.mapError(failed)
  );

  return files.map((file) => path.resolve(directory, file));
});

const effectDiagnostics = Effect.fnUntraced(function* effectDiagnostics(
  root: string,
  config: string
) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const binary = path.join(root, "node_modules/.bin/effect-tsgo");

  const failed = unavailable(missingEffectDiagnostics);

  if (!(yield* fs.exists(binary).pipe(Effect.orElseSucceed(() => false)))) {
    return yield* new CheckerUnavailable({ detail: missingEffectDiagnostics });
  }

  const { stdout } = yield* runCommand(path.dirname(config), binary, [
    "diagnostics",
    "--project",
    config,
    "--format",
    "json",
  ]).pipe(Effect.mapError(failed));

  const { diagnostics } = yield* decodeEffectReport(stdout).pipe(
    Effect.mapError(failed)
  );

  return diagnostics.map(({ column, file, name, ...rest }) => ({
    absolute: file,
    diagnostic: { ...rest, col: column, rule: name },
    project: false,
    root,
  }));
});

const checkProject = Effect.fnUntraced(function* checkProject(
  root: string,
  compiler: string,
  patched: boolean,
  { config, files }: ProjectCheck
) {
  const path = yield* Path.Path;
  const directory = path.dirname(config);
  const wanted = new Set(files);

  const output = yield* runCommand(directory, compiler, [
    "--noEmit",
    "--pretty",
    "false",
    "-p",
    config,
  ]).pipe(Effect.mapError(unavailable("the compiler did not start")));

  const found = [
    ...(yield* parseCompilerOutput(root, directory, config, output)),
    ...(patched ? [] : yield* effectDiagnostics(root, config)),
  ];

  return found.flatMap(({ absolute, diagnostic, project }) =>
    project || wanted.has(absolute) || stopsTheCheck(diagnostic.code)
      ? [
          diagnosticOf(root, {
            ...diagnostic,
            file: path.relative(root, absolute),
          }),
        ]
      : []
  );
});

export const coldCheck = Effect.fn("WarmCheck.coldCheck")(function* coldCheck(
  options: ColdOptions,
  input: CheckInput
) {
  const { root } = options;
  const compiler = options.compiler ?? (yield* resolveCompiler(root));
  const version = yield* compilerVersion(root, compiler);
  const { configs } = yield* scanCheckout(root);

  const { projects, unchecked } = yield* planCheck(
    {
      configs,
      root,
      rootsOf: (config) => coldRoots(root, compiler, config),
    },
    input
  );

  const diagnostics: CheckDiagnostic[] = [];

  for (const project of projects) {
    diagnostics.push(
      ...(yield* checkProject(
        root,
        compiler,
        version.includes(effectPatchMarker) && options.distrustPatch !== true,
        project
      ))
    );
  }

  return reportOf(input.scope, "cold", {
    checkedFiles: projects.reduce((sum, { files }) => sum + files.length, 0),
    diagnostics,
    unchecked,
  });
});
