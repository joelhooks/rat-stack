import { Effect, FileSystem, Path, Result, Schema } from "effect";
import { parseAllDocuments } from "yaml";

import * as cartridgeSeams from "../../../scripts/cartridge-seams.ts";
import { buildError, violation } from "./content-error.ts";

const isExpectedPackageName = (base: string, slug: string, name: string) =>
  /^[a-z][a-z0-9-]*$/u.test(slug) &&
  (base.startsWith("packages/")
    ? name === `@rat-stack/${slug}`
    : name === `@rat-stack/${slug}` || name === `@rat-stack/${slug}-server`);

const text = Schema.NonEmptyString;

const declaration = Schema.Struct({
  job: text,
  systems: Schema.optionalKey(Schema.Array(text)),
  provision: Schema.optionalKey(text),
  resources: Schema.Struct({
    summary: text,
    sourcePath: text,
    exportName: text,
  }),
  pullOut: text,
  retainedState: Schema.optionalKey(text),
  dependency: Schema.optionalKey(text),
});

const manifest = Schema.fromJsonString(
  Schema.Struct({
    name: text,
    dependencies: Schema.optionalKey(Schema.Record(text, text)),
    ratStack: Schema.optionalKey(
      Schema.Struct({ cartridge: Schema.optionalKey(declaration) })
    ),
  })
);

const removal = "packages/core/test/cartridge-removal.test.ts";

const removalSuites = [
  removal,
  "apps/site/test/cartridge-removal.test.ts",
  "apps/infra/test/stack-removal.test.ts",
];

const listedCartridge = Schema.Struct({
  name: text,
  directory: Schema.optionalKey(text),
  seam: Schema.optionalKey(text),
  specifier: text,
});

export interface RemovalGroup {
  readonly list: string;
  readonly listed: readonly (typeof listedCartridge.Type)[];
}

const isCartridgeList = Schema.is(Schema.Array(listedCartridge));

const removalGroups: readonly RemovalGroup[] = Object.entries(
  cartridgeSeams
).flatMap(([list, listed]) =>
  list.endsWith("Cartridges") && isCartridgeList(listed)
    ? [{ list, listed }]
    : []
);

const { siteCartridges } = cartridgeSeams;

const checks = new Map<string, readonly [string, string, string]>([
  ["database", ["Vendor isolation", removal, "checkVendorSwap"]],
  [
    "turbo-cache",
    [
      "Adoption tested",
      "packages/turbo-cache/test/runtime.test.ts",
      "stack.deploy(TurboCache)",
    ],
  ],
  [
    "tunnel",
    [
      "Adoption tested",
      "packages/tunnel/test/migration.test.ts",
      "yield* tunnelDomain(",
    ],
  ],
  [
    "devtools",
    [
      "Production exclusion",
      "apps/web/test/production-bundle.test.ts",
      "expect(devtoolsModules(sources)).toEqual([])",
    ],
  ],
] as const);

export const repository = "joelhooks/rat-stack";

export const sourceUrl = (path: string) =>
  `https://github.com/${repository}/blob/main/${path}`;

const dependencyPin = (name: string, pin: string) => {
  const git =
    /^github:(?<repo>[\w.-]+\/[\w.-]+)#(?<commit>[a-f0-9]{40})$/u.exec(
      pin
    )?.groups;

  if (git?.repo !== undefined && git.commit !== undefined) {
    return {
      name,
      repo: git.repo,
      label: "external Git pin",
      version: git.commit,
      url: `https://github.com/${git.repo}/tree/${git.commit}`,
    };
  }

  if (/^\d+\.\d+\.\d+(?:-[\w.-]+)?$/u.test(pin)) {
    return {
      name,
      label: "npm dependency",
      version: pin,
      url: `https://www.npmjs.com/package/${name}/v/${pin}`,
    };
  }

  return null;
};

export interface Cartridge extends Schema.Schema.Type<typeof declaration> {
  readonly slug: string;
  readonly name: string;
  readonly sourcePath: string;
  readonly wire: string;
  readonly pin: ReturnType<typeof dependencyPin>;
  readonly proofs: readonly { readonly label: string; readonly path: string }[];
}

export const loadCartridges = Effect.fn("loadCartridges")(
  function* loadCartridges(
    root: string,
    systems: ReadonlySet<string>,
    groups: readonly RemovalGroup[] = removalGroups
  ) {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const errors: string[] = [];
    const entries: Cartridge[] = [];
    const seen = new Set<string>();

    const read = Effect.fnUntraced(function* read(file: string) {
      if (
        !/^(?:apps|packages|scripts)\/[\w./-]+$/u.test(file) ||
        file.includes("..")
      ) {
        errors.push(`Invalid evidence path ${file}`);

        return "";
      }

      const result = yield* Effect.result(
        fs.readFileString(path.join(root, file))
      );

      if (Result.isFailure(result)) {
        errors.push(`Cannot read ${file}: ${result.failure.message}`);

        return "";
      }

      return result.success;
    });

    const locks = parseAllDocuments(
      yield* fs.readFileString(path.join(root, "pnpm-lock.yaml"))
    );

    const resolvePin = (
      base: string,
      dep: string | undefined,
      dependencies: Readonly<Record<string, string>> | undefined
    ) => {
      if (dep === undefined) {
        return null;
      }

      const specifier = dependencies?.[dep];

      const pin =
        specifier === undefined ? null : dependencyPin(dep, specifier);

      const locked = locks.some(
        (lock) =>
          lock.getIn(["importers", base, "dependencies", dep, "specifier"]) ===
          specifier
      );

      if (!pin || !locked) {
        errors.push(
          `${base}/package.json: missing or inconsistent pin for ${dep} in pnpm-lock.yaml`
        );
      }

      return pin;
    };

    const checkWiring = Effect.fnUntraced(function* checkWiring(
      slug: string,
      name: string,
      data: typeof declaration.Type
    ) {
      const resource = data.resources;
      const code = yield* read(resource.sourcePath);

      const exports = [
        ...code.matchAll(/^export (?:const|class|function) (?<symbol>\w+)/gmu),
      ];

      if (
        !exports.some((match) => match.groups?.symbol === resource.exportName)
      ) {
        errors.push(
          `${resource.sourcePath}: missing export ${resource.exportName}`
        );
      }

      const seam = groups
        .flatMap(({ listed }) => listed)
        .find((item) => item.name === slug && item.seam !== undefined);

      const wire = seam?.seam ?? data.provision ?? resource.sourcePath;

      if (
        wire !== resource.sourcePath &&
        !(yield* read(wire)).includes(seam?.specifier ?? name)
      ) {
        errors.push(`${wire}: missing import for ${name}`);
      }

      return wire;
    });

    const findRemovalSuite = Effect.fnUntraced(function* findRemovalSuite(
      slug: string
    ) {
      for (const { list, listed } of groups) {
        if (!listed.some(({ name }) => name === slug)) {
          continue;
        }

        for (const suite of removalSuites) {
          if (
            (yield* fs.exists(path.join(root, suite))) &&
            (yield* read(suite)).includes(`of ${list})`)
          ) {
            return suite;
          }
        }
      }

      return null;
    });

    const readProofs = Effect.fnUntraced(function* readProofs(
      base: string,
      slug: string
    ) {
      const seam = siteCartridges.find((item) => item.name === slug);
      const proofs = [];
      const check = checks.get(slug);
      const suite = seam ? null : yield* findRemovalSuite(slug);

      if (suite !== null) {
        proofs.push({ label: "Automated removal", path: suite });
      }

      const references = [
        ...(seam
          ? ([
              ["Automated removal", removal, "of siteCartridges)"],
              [
                "Lint-enforced seam",
                "scripts/oxlint-plugin-boundaries.ts",
                "of siteCartridges)",
              ],
            ] as const)
          : []),
        ...(check ? [check] : []),
      ];

      for (const [label, file, marker] of references) {
        if (!(yield* read(file)).includes(marker)) {
          errors.push(`${file}: missing evidence for ${label} (${marker})`);
        }

        proofs.push({ label, path: file });
      }

      const readme = `${base}/README.md`;

      const recipe = (yield* fs.exists(path.join(root, readme)))
        ? /^## (?<heading>Remove the cartridge|Remove it)\s+[^#\s]/mu.exec(
            yield* read(readme)
          )?.groups?.heading
        : undefined;

      if (recipe !== undefined) {
        proofs.push({
          label: "Documented removal",
          path: `${readme}#${recipe.toLowerCase().replaceAll(" ", "-")}`,
        });
      } else if (seam || suite !== null || check?.[0] === "Adoption tested") {
        errors.push(`${readme}: missing removal section`);
      }

      return proofs;
    });

    const workspaces: string[] = [];

    for (const parent of ["packages", "apps"]) {
      const folder = path.join(root, parent);

      if (yield* fs.exists(folder)) {
        for (const directory of yield* fs.readDirectory(folder)) {
          workspaces.push(`${parent}/${directory}`);
        }
      }
    }

    for (const base of workspaces.toSorted()) {
      const sourcePath = `${base}/package.json`;

      if (!(yield* fs.exists(path.join(root, sourcePath)))) {
        continue;
      }

      const decoded = Schema.decodeResult(manifest, { errors: "all" })(
        yield* read(sourcePath)
      );

      if (Result.isFailure(decoded)) {
        errors.push(`${sourcePath}: ${decoded.failure.message}`);
        continue;
      }

      const { name, ratStack, dependencies } = decoded.success;
      const data = ratStack?.cartridge;

      if (!data) {
        continue;
      }

      const registered = groups
        .flatMap(({ listed }) => listed)
        .find(({ directory }) => directory === base);

      const slug = registered?.name ?? path.basename(base);

      if (!isExpectedPackageName(base, slug, name)) {
        errors.push(`${sourcePath}: unexpected package name ${name}`);
      }

      if (seen.has(slug)) {
        errors.push(`${sourcePath}: duplicate cartridge:${slug}`);
      }

      seen.add(slug);

      for (const system of data.systems ?? []) {
        if (!systems.has(`/systems/${system}`)) {
          errors.push(`${sourcePath}: unknown /systems/${system}`);
        }
      }

      const wire = yield* checkWiring(slug, name, data);
      const proofs = yield* readProofs(base, slug);
      const pin = resolvePin(base, data.dependency, dependencies);
      entries.push({ ...data, name, slug, sourcePath, wire, proofs, pin });
    }

    if (errors.length) {
      return yield* buildError(
        "cartridge catalog",
        "packages",
        violation(
          errors.join("\n"),
          "The catalog needs checked evidence.",
          "repair the cited paths and workspace cartridge declarations."
        )
      );
    }

    return entries.toSorted((left, right) =>
      left.slug.localeCompare(right.slug)
    );
  }
);

export const cartridgeMarkdown = (
  entries: readonly Cartridge[],
  agent = false
) =>
  [
    "# Rat Stack cartridges",
    "",
    "Choose a [cartridge](/lore/cartridges) to see what it brings into your app and how to take it out. Automated removal checks an app or host in an isolated copy without the cartridge. Cloud resources need a separate review.",
    "",
    entries.map(({ slug }) => `[${slug}](/cartridges#${slug})`).join(" · "),
    "",
    ...entries.flatMap(
      ({
        slug,
        sourcePath,
        job,
        name,
        resources,
        wire,
        proofs,
        systems,
        pin,
        pullOut,
        retainedState,
      }) => [
        `## ${slug}`,
        "",
        job,
        "",
        `- **Package** [\`${name}\`](https://github.com/${repository}/tree/main/${sourcePath.slice(0, -"/package.json".length)}) (workspace)`,
        ...(pin
          ? [
              `- **${pin.label}** [${pin.name} @ ${pin.version.slice(0, 12)}](${pin.url})`,
            ]
          : []),
        `- **Resources** [${resources.summary}](${sourceUrl(resources.sourcePath)})`,
        `- **Wire in** [\`${wire}\`](${sourceUrl(wire)})`,
        `- **Pull out** ${pullOut}`,
        ...(retainedState === undefined
          ? []
          : [`- **State** ${retainedState}`]),
        `- **Evidence** ${[...proofs.map(({ label, path }) => `[${label}](${sourceUrl(path)})`), ...(proofs.some(({ label }) => label === "Automated removal") ? [] : ["Removal unverified"])].join(" · ")}`,
        ...(systems ?? []).map(
          (system) => `- **System** [${system}](/systems/${system})`
        ),
        `- **Graph ID** \`cartridge:${slug}\``,
        ...(agent
          ? [
              "",
              `\`siteNeighbors({ nodeId: "cartridge:${slug}", direction: "both" })\``,
            ]
          : []),
        "",
      ]
    ),
  ].join("\n");
