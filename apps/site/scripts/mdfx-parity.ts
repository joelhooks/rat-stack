interface ArtifactRoot {
  readonly path: string;
  readonly htmlOnly?: boolean;
}

const publicOutputs: readonly ArtifactRoot[] = [
  { path: "apps/site/dist/content" },
  { path: "apps/site/dist/doc-fences" },
  { path: "apps/site/dist/reader-source.json" },
  { path: "apps/site/src/bundled-content.generated.ts" },
  { path: "apps/site/src/interest-pages.generated.ts" },
  { path: "apps/site/src/rat-icons.generated.ts" },
  { path: "apps/web/dist/client", htmlOnly: true },
];

const fs = process.getBuiltinModule("node:fs");

const path = process.getBuiltinModule("node:path");

const crypto = process.getBuiltinModule("node:crypto");

const contentDirectory = "apps/site/dist/content";

const assetDirectory = `${contentDirectory}/assets`;

const contentStores = ["assets", "documents", "selections"];

const neutralHtml = (html: string) =>
  html
    .replaceAll(
      /(?<prefix>\/og\/[^"\s?]+\.png\?v=)[\da-f]{16}(?=")/gu,
      "$<prefix><og-version>"
    )
    .replaceAll(
      /data-foldkit-build="[\da-f-]{36}"/gu,
      'data-foldkit-build="<build-id>"'
    )
    .replaceAll(
      /(?<prefix>src="\/assets\/app-)[\w-]+(?=\.js")/gu,
      "$<prefix><entry-hash>"
    );

const textExtensions = new Set([
  ".html",
  ".json",
  ".md",
  ".ts",
  ".txt",
  ".xml",
]);

const sha = (bytes: Uint8Array | string) =>
  crypto.createHash("sha256").update(bytes).digest("hex");

const artifactFiles = (root: string, artifact: ArtifactRoot) => {
  const absolute = path.join(root, artifact.path);

  if (fs.statSync(absolute).isFile()) {
    return [artifact.path];
  }

  return fs
    .readdirSync(absolute, { recursive: true, withFileTypes: true })
    .flatMap((entry) =>
      entry.isFile() &&
      (artifact.htmlOnly !== true || entry.name.endsWith(".html"))
        ? [path.relative(root, path.join(entry.parentPath, entry.name))]
        : []
    );
};

interface Artifact {
  readonly file: string;
  readonly sha256: string;
  readonly versionNeutralSha256: string;
  readonly bytes: number;
}

const manifest = (root: string) => {
  const versions = fs.readdirSync(path.join(root, assetDirectory));
  const [version] = versions;

  if (versions.length !== 1 || version === undefined) {
    throw new Error(
      `Expected one asset version in \`${assetDirectory}\`. Pairing paths requires a complete content export. Fix: run \`pnpm turbo run build --summarize\`. `
    );
  }

  const entries = new Map<string, Artifact>();
  const history: string[] = [];

  for (const artifact of publicOutputs) {
    const files = artifactFiles(root, artifact);

    if (files.length === 0) {
      throw new Error(
        `No files in \`${artifact.path}\`. The comparison requires real generated output on both sides. Fix: run \`pnpm turbo run build --summarize\`. `
      );
    }

    for (const file of files) {
      if (
        file.startsWith(`${contentDirectory}/selections/`) &&
        !file.startsWith(`${contentDirectory}/selections/${version}/`)
      ) {
        history.push(file);
        continue;
      }

      const bytes = fs.readFileSync(path.join(root, file));

      const store = contentStores.find((name) =>
        file.startsWith(`${contentDirectory}/${name}/${version}/`)
      );

      const logical =
        store === undefined
          ? file
          : file.replace(
              `${contentDirectory}/${store}/${version}/`,
              `${contentDirectory}/${store}/<version>/`
            );

      const sha256 = sha(bytes);
      const extension = path.extname(file);

      const decoded = textExtensions.has(extension)
        ? bytes.toString("utf-8").replaceAll(version, "<version>")
        : undefined;

      const versionNeutralSha256 =
        decoded === undefined
          ? sha256
          : sha(extension === ".html" ? neutralHtml(decoded) : decoded);

      entries.set(logical, {
        file,
        sha256,
        versionNeutralSha256,
        bytes: bytes.length,
      });
    }
  }

  return { entries, history: history.toSorted() };
};

const compare = (beforeRoot: string, afterRoot: string) => {
  const { entries: before, history: beforeHistory } = manifest(beforeRoot);
  const { entries: after, history: afterHistory } = manifest(afterRoot);
  const paths = [...new Set([...before.keys(), ...after.keys()])].toSorted();

  const differences = paths.flatMap((file) => {
    const old = before.get(file) ?? null;
    const next = after.get(file) ?? null;

    return old?.sha256 === next?.sha256
      ? []
      : [
          {
            file,
            before: old,
            after: next,
            versionOnly:
              old?.versionNeutralSha256 === next?.versionNeutralSha256,
          },
        ];
  });

  const moved = paths.filter(
    (file) =>
      before.has(file) &&
      after.has(file) &&
      before.get(file)?.file !== after.get(file)?.file
  );

  return {
    compared: paths.length,
    identical: paths.length - differences.length,
    historicalSelections: { before: beforeHistory, after: afterHistory },
    moved,
    differences,
  };
};

const main = (before: string | undefined, after: string | undefined) => {
  if (before === undefined || after === undefined) {
    process.stderr.write(
      "Two artifact roots are required. This comparison needs generated content and prerendered HTML on both sides. Fix: run `node apps/site/scripts/mdfx-parity.ts <before> <after>`.\n"
    );
    process.exitCode = 2;

    return;
  }

  const report = compare(before, after);
  process.stdout.write(`${JSON.stringify(report, null, 2)}\n`);

  if (report.differences.length > 0 || report.moved.length > 0) {
    process.exitCode = 1;
  }
};

main(process.argv[2], process.argv[3]);
