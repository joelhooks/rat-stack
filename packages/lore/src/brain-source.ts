import { inspectMdfx, MdfxDiagnostics, parseMdfx } from "@rat-stack/mdfx";
import { ratStackMdfxRegistry } from "@rat-stack/mdfx/rat-stack";
import { Cause, Effect, Exit, Option } from "effect";

import { buildError, violation } from "./content-error.ts";

export const isBrainSource = (file: string) =>
  file.endsWith(".mdfx") || file.endsWith(".svx");

export const brainSourceStem = (file: string) =>
  isBrainSource(file) ? file.slice(0, file.lastIndexOf(".")) : file;

export const listBrainSources = (entries: readonly string[], directory = "") =>
  Effect.gen(function* checkBrainSources() {
    const files = entries.filter(isBrainSource).toSorted();
    const names = new Set(files);

    for (const file of files) {
      if (file.endsWith(".svx")) {
        const counterpart = `${brainSourceStem(file)}.mdfx`;

        if (names.has(counterpart)) {
          const prefix = directory === "" ? "" : `${directory}/`;

          return yield* buildError(
            "Brain source discovery",
            `${prefix}${file}`,
            violation(
              `Both ${prefix}${file} and ${prefix}${counterpart} exist.`,
              "They map to the same route.",
              "delete or merge one."
            )
          );
        }
      }
    }

    return files;
  });

const options = (sourcePath: string) => ({
  registry: ratStackMdfxRegistry,
  sourcePath,
});

export const parseBrainSource = (source: string, sourcePath: string) =>
  parseMdfx(source, options(sourcePath));

export const parseBrainSourceSync = (source: string, sourcePath: string) => {
  const result = Effect.runSyncExit(parseBrainSource(source, sourcePath));

  if (Exit.isSuccess(result)) {
    return result.value;
  }

  const failure = Cause.findErrorOption(result.cause);

  throw Option.getOrElse(failure, () =>
    buildError("MDFX parse", sourcePath, Cause.squash(result.cause))
  );
};

export const inspectBrainSource = (source: string, sourcePath: string) =>
  inspectMdfx(source, options(sourcePath));

export const mdfxSourceError = (
  diagnostics: ConstructorParameters<typeof MdfxDiagnostics>[0]["diagnostics"]
) => new MdfxDiagnostics({ diagnostics });

export { mdfxPlainText } from "@rat-stack/mdfx";
