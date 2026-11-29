import { Effect, Result } from "effect";

import { parseMdfx, svxToMdfx } from "../src/index.ts";
import type { MdfxConversion } from "../src/index.ts";
import { ratStackMdfxRegistry as registry } from "../src/rat-stack.ts";

interface Finding {
  readonly sourcePath: string;
  readonly changes: MdfxConversion["changes"];
  readonly diagnostics: MdfxConversion["unconvertible"];
}

const partition = (findings: readonly Finding[]) => {
  const needsCodemod: Finding[] = [];
  const unconvertible: Finding[] = [];

  for (const finding of findings) {
    const bucket =
      finding.diagnostics.length > 0 ? unconvertible : needsCodemod;

    bucket.push(finding);
  }

  return { needsCodemod, unconvertible };
};

const measure = (root: string) => {
  const fs = process.getBuiltinModule("node:fs");
  const paths = process.getBuiltinModule("node:path");
  const files = fs.globSync("**/*.svx", { cwd: root }).toSorted();

  const findings = files.flatMap((sourcePath): Finding[] => {
    const source = fs.readFileSync(paths.join(root, sourcePath), "utf-8");
    const options = { registry, sourcePath };
    const parsed = Effect.runSync(Effect.result(parseMdfx(source, options)));

    if (Result.isSuccess(parsed)) {
      return [];
    }

    const { changes, unconvertible: diagnostics } = svxToMdfx(source, options);

    return [{ changes, diagnostics, sourcePath }];
  });

  return {
    clean: files.length - findings.length,
    ...partition(findings),
    total: files.length,
  };
};

const main = (root: string | undefined) => {
  if (root === undefined) {
    process.stderr.write(
      "A Brain root is required. The census only reads files under that directory. Fix: run `node packages/mdfx/scripts/measure-corpus.ts .brain`.\n"
    );
    process.exitCode = 1;

    return;
  }

  process.stdout.write(`${JSON.stringify(measure(root), null, 2)}\n`);
};

main(process.argv[2]);
