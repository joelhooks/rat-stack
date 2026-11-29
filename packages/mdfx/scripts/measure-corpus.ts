// @effect-diagnostics-next-line nodeBuiltinImport:off -- This read-only CLI streams local files without making the build-only compiler depend on a platform package.
import { readdirSync, readFileSync } from "node:fs";

import { Effect, Result } from "effect";

import { parseMdfx, svxToMdfx } from "../src/index.ts";
import type { MdfxConversion } from "../src/index.ts";
import { ratStackMdfxRegistry as registry } from "../src/rat-stack.ts";

interface Finding {
  readonly sourcePath: string;
  readonly changes: MdfxConversion["changes"];
  readonly diagnostics: MdfxConversion["unconvertible"];
}

const brain = new URL("../../../.brain/", import.meta.url);

const files = readdirSync(brain, { recursive: true, withFileTypes: true })
  .filter((entry) => entry.isFile() && entry.name.endsWith(".svx"))
  .map(({ parentPath, name }) => `${parentPath}/${name}`)
  .toSorted((a, b) => a.localeCompare(b));

const needsCodemod: Finding[] = [];

const unconvertible: Finding[] = [];

let clean = 0;

for (const path of files) {
  const sourcePath = `.brain/${path.slice(decodeURIComponent(brain.pathname).length)}`;
  const source = readFileSync(path, "utf-8");
  const options = { registry, sourcePath };
  const parsed = Effect.runSync(Effect.result(parseMdfx(source, options)));

  if (Result.isSuccess(parsed)) {
    clean += 1;
    continue;
  }

  const { changes, unconvertible: diagnostics } = svxToMdfx(source, options);
  const bucket = diagnostics.length > 0 ? unconvertible : needsCodemod;
  bucket.push({ changes, diagnostics, sourcePath });
}

process.stdout.write(
  `${JSON.stringify({ clean, needsCodemod, total: files.length, unconvertible }, null, 2)}\n`
);
