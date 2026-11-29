import { inspectMdfx, MdfxDiagnostics, parseMdfx } from "@rat-stack/mdfx";
import { ratStackMdfxRegistry } from "@rat-stack/mdfx/rat-stack";
import { Effect } from "effect";

export const isBrainSource = (file: string) =>
  file.endsWith(".mdfx") || file.endsWith(".svx");

export const brainSourceStem = (file: string) =>
  isBrainSource(file) ? file.slice(0, file.lastIndexOf(".")) : file;

const options = (sourcePath: string) => ({
  registry: ratStackMdfxRegistry,
  sourcePath,
});

export const parseBrainSource = (source: string, sourcePath: string) =>
  parseMdfx(source, options(sourcePath));

export const parseBrainSourceSync = (source: string, sourcePath: string) =>
  Effect.runSync(parseBrainSource(source, sourcePath));

export const inspectBrainSource = (source: string, sourcePath: string) =>
  inspectMdfx(source, options(sourcePath));

export const mdfxSourceError = (
  diagnostics: ConstructorParameters<typeof MdfxDiagnostics>[0]["diagnostics"]
) => new MdfxDiagnostics({ diagnostics });

export { mdfxPlainText } from "@rat-stack/mdfx";
