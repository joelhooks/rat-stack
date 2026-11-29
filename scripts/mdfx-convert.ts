import { svxToMdfx } from "@rat-stack/mdfx";
import { ratStackMdfxRegistry as registry } from "@rat-stack/mdfx/rat-stack";

const fs = process.getBuiltinModule("node:fs");

const path = process.getBuiltinModule("node:path");

const skippedDirectories = new Set([".git", "node_modules"]);

const usage = "run `node scripts/mdfx-convert.ts [--dry-run] <path-to-.brain>`";

const inputs = (args: readonly string[]) => {
  const dryRun = args.includes("--dry-run");
  const [directory, extra] = args.filter((arg) => arg !== "--dry-run");

  if (
    directory === undefined ||
    directory.startsWith("-") ||
    extra !== undefined ||
    args.length > 2
  ) {
    throw new Error(
      `A single Brain directory is required. The converter only migrates Brain pages. Fix: ${usage}.`
    );
  }

  const root = path.resolve(directory);
  const stat = fs.lstatSync(root, { throwIfNoEntry: false });

  if (path.basename(root) !== ".brain" || stat?.isDirectory() !== true) {
    throw new Error(
      `${root} is not a .brain directory. The converter only writes inside a real Brain directory. Fix: ${usage}.`
    );
  }

  return { dryRun, root };
};

const sourcesIn = (directory: string): readonly string[] =>
  fs.readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
    const file = path.join(directory, entry.name);

    if (entry.isDirectory() && !skippedDirectories.has(entry.name)) {
      return sourcesIn(file);
    }

    return entry.isFile() && entry.name.endsWith(".svx") ? [file] : [];
  });

const errorMessage = (error: Error) => error.message;

const convertFile = (root: string, source: string, dryRun: boolean) => {
  const sourcePath = path.relative(root, source);
  const target = `${source.slice(0, -4)}.mdfx`;
  const targetPath = path.relative(root, target);

  try {
    const input = fs.readFileSync(source, "utf-8");
    const result = svxToMdfx(input, { registry, sourcePath });

    if (result.unconvertible.length > 0) {
      return {
        status: "unconvertible",
        sourcePath,
        diagnostics: result.unconvertible,
      };
    }

    if (fs.lstatSync(target, { throwIfNoEntry: false }) !== undefined) {
      return { status: "conflict", sourcePath, targetPath };
    }

    if (!dryRun) {
      if (input === result.output) {
        fs.linkSync(source, target);
      } else {
        fs.writeFileSync(target, result.output, {
          flag: "wx",
          mode: fs.statSync(source).mode,
        });
      }

      fs.unlinkSync(source);
    }

    return {
      status: dryRun ? "planned" : "converted",
      sourcePath,
      targetPath,
      changes: result.changes,
    };
  } catch (error) {
    return {
      status: "failed",
      sourcePath,
      targetPath,
      message: error instanceof Error ? errorMessage(error) : String(error),
    };
  }
};

const main = (args: readonly string[]) => {
  try {
    const { dryRun, root } = inputs(args);

    const files = sourcesIn(root)
      .toSorted()
      .map((source) => convertFile(root, source, dryRun));

    const converted = files.filter(
      ({ status }) => status === "converted"
    ).length;

    const planned = files.filter(({ status }) => status === "planned").length;
    const failed = files.length - converted - planned;
    process.stdout.write(
      `${JSON.stringify({ root, dryRun, converted, planned, failed, files }, null, 2)}\n`
    );

    if (failed > 0) {
      process.exitCode = 1;
    }
  } catch (error) {
    process.stderr.write(
      `${error instanceof Error ? errorMessage(error) : String(error)}\n`
    );
    process.exitCode = 2;
  }
};

main(process.argv.slice(2));
