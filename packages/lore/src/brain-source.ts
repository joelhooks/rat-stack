import { Cause, Effect, Exit, Option } from "effect";
import { inspectMdfx, MdfxDiagnostics, parseMdfx } from "mdfx";
import { ratStackMdfxRegistry } from "mdfx/rat-stack";

import { buildError, violation } from "./content-error.ts";

export const isBrainSource = (file: string) =>
  file.endsWith(".mdfx") || file.endsWith(".svx");

export const brainSourceStem = (file: string) =>
  isBrainSource(file) ? file.slice(0, file.lastIndexOf(".")) : file;

export const listBrainSources = Effect.fn("listBrainSources")(
  function* listBrainSources(entries: readonly string[], directory = "") {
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
  }
);

const options = (sourcePath: string) => ({
  registry: ratStackMdfxRegistry,
  sourcePath,
});

export const parseBrainSource = (source: string, sourcePath: string) =>
  parseMdfx(source, options(sourcePath));

const brainSourceCache = new Map<
  string,
  Effect.Success<ReturnType<typeof parseMdfx>>
>();

const brainSourceCacheLimit = 1000;

export const parseBrainSourceSync = (source: string, sourcePath: string) => {
  const key = `${sourcePath}\0${source}`;
  const cached = brainSourceCache.get(key);

  if (cached !== undefined) {
    return cached;
  }

  const result = Effect.runSyncExit(parseBrainSource(source, sourcePath));

  if (Exit.isSuccess(result)) {
    if (brainSourceCache.size >= brainSourceCacheLimit) {
      brainSourceCache.clear();
    }

    brainSourceCache.set(key, result.value);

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

export { mdfxPlainText } from "mdfx";
