// @effect-diagnostics-next-line nodeBuiltinImport:off -- Read module bytes before timing without loading another runtime into this process.
import { readFileSync } from "node:fs";

import { run } from "./bench.ts";

const bytes = readFileSync("urls.wasm");

process.stdout.write(
  `${JSON.stringify(run(() => new WebAssembly.Module(bytes)))}\n`
);
