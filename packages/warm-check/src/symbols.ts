import { Effect, FileSystem, Option, Path } from "effect";
import { SyntaxKind } from "typescript/unstable/ast";
import type { Node, SourceFile } from "typescript/unstable/ast";
import { SymbolFlags } from "typescript/unstable/async";
import type {
  Project,
  Snapshot,
  Symbol as CompilerSymbol,
} from "typescript/unstable/async";

import { scanCheckout } from "./checkout.js";
import type { CompilerLink } from "./compiler-link.js";
import type {
  FindInput,
  FindReport,
  ReadInput,
  SymbolDeclaration,
  SymbolMatch,
} from "./contracts.js";
import { InvalidSymbolName } from "./errors/invalid-symbol-name.js";
import { PackageNotFound } from "./errors/package-not-found.js";
import { SymbolNotFound } from "./errors/symbol-not-found.js";
import { installedPackages, modulesOf } from "./packages.js";
import type { InstalledPackage, PackageModule } from "./packages.js";

const candidateLimit = 400;

const matchLimit = 100;

const kinds = new Map<SyntaxKind, string>([
  [SyntaxKind.ClassDeclaration, "class"],
  [SyntaxKind.EnumDeclaration, "enum"],
  [SyntaxKind.FunctionDeclaration, "function"],
  [SyntaxKind.InterfaceDeclaration, "interface"],
  [SyntaxKind.MethodSignature, "method"],
  [SyntaxKind.ModuleDeclaration, "namespace"],
  [SyntaxKind.NamespaceExport, "namespace"],
  [SyntaxKind.PropertySignature, "property"],
  [SyntaxKind.TypeAliasDeclaration, "type"],
  [SyntaxKind.VariableDeclaration, "const"],
]);

const containers = new Set<SyntaxKind>([
  SyntaxKind.InterfaceDeclaration,
  SyntaxKind.ClassDeclaration,
  SyntaxKind.ModuleBlock,
  SyntaxKind.SourceFile,
]);

const declarationNode = (node: Node): Node => {
  let current = node;

  while (!containers.has(current.parent.kind)) {
    current = current.parent;
  }

  return current;
};

const sourceOf = (node: Node): SourceFile => node.getSourceFile();

const codeStart = (node: Node) => node.getStart(sourceOf(node), false);

const docsStart = (node: Node) => node.getStart(sourceOf(node), true);

const lineAt = (text: string, offset: number) =>
  text.slice(0, offset).split("\n").length;

const relativeReexport = /export\s[^;]*?from\s+["'](?<specifier>[^"']+)["']/gu;

const declarationFor = (specifier: string, from: string) => {
  const bare = specifier.replace(/\.(?:[cm]?[jt]sx?)$/u, "");

  return /\.d\.[cm]?ts$/u.test(from) ? `${bare}.d.ts` : `${bare}.ts`;
};

const escapePattern = (text: string) =>
  text.replaceAll(/[$()*+.?[\\\]^{|}]/gu, String.raw`\$&`);

const makeMentions = Effect.fnUntraced(function* makeMentions(name: string) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const seen = new Map<string, boolean>();
  const word = new RegExp(`(?<![\\w$])${escapePattern(name)}(?![\\w$])`, "u");

  const mentions = Effect.fnUntraced(function* mentions(entry: string) {
    const pending = [entry];
    const visited = new Set<string>();

    while (pending.length > 0) {
      const file = pending.pop();

      if (file === undefined || visited.has(file)) {
        continue;
      }

      visited.add(file);

      if (seen.get(file) === true) {
        return true;
      }

      const text = yield* fs
        .readFileString(file)
        .pipe(Effect.orElseSucceed(() => ""));

      if (word.test(text)) {
        seen.set(file, true);

        return true;
      }

      for (const { groups } of text.matchAll(relativeReexport)) {
        const specifier = groups?.specifier ?? "";

        if (!specifier.startsWith(".")) {
          return true;
        }

        if (
          !/export\s+\*\s+as\s/u.test(text) ||
          /export\s+\*\s+from/u.test(text)
        ) {
          pending.push(
            path.resolve(path.dirname(file), declarationFor(specifier, file))
          );
        }
      }
    }

    return false;
  });

  return mentions;
});

interface Resolved {
  readonly declarations: readonly Node[];
}

const nodesOf = Effect.fnUntraced(function* nodesOf(
  link: CompilerLink,
  project: Project,
  symbol: CompilerSymbol
) {
  const nodes = yield* Effect.forEach(
    symbol.declarations,
    (handle) => link.ask("declaration", () => handle.resolve(project)),
    { concurrency: 8 }
  );

  return nodes.filter((node) => node !== undefined);
});

const resolveExport = Effect.fnUntraced(function* resolveExport(
  link: CompilerLink,
  project: Project,
  file: string,
  segments: readonly string[]
) {
  const { checker, program } = project;
  const source = yield* link.ask("source", () => program.getSourceFile(file));

  const module =
    source === undefined
      ? undefined
      : yield* link.ask("module", () => checker.getSymbolAtLocation(source));

  if (module === undefined) {
    return Option.none<Resolved>();
  }

  let scope: CompilerSymbol = module;
  let declarations: readonly Node[] = [];

  for (const [index, segment] of segments.entries()) {
    const current = scope;

    const member =
      index === 0
        ? yield* link.ask("export", () =>
            checker.getMemberInModuleExports(current, segment)
          )
        : yield* Effect.gen(function* findMember() {
            const [exported, members] = yield* Effect.all([
              link.ask("exports", () => current.getExports()),
              link.ask("members", () => current.getMembers()),
            ]);

            return [...exported.values(), ...members.values()].find(
              ({ name }) => name === segment
            );
          });

    if (member === undefined) {
      return Option.none<Resolved>();
    }

    // oxlint-disable-next-line eslint/no-bitwise -- The compiler API reports symbol kinds as one bit field.
    const isAlias = (member.flags & SymbolFlags.Alias) !== 0;

    const target = isAlias
      ? yield* link.ask("alias", () => checker.getAliasedSymbol(member))
      : member;

    const found = yield* nodesOf(link, project, target);
    const isModule = found.some(({ kind }) => kind === SyntaxKind.SourceFile);
    declarations = isModule ? yield* nodesOf(link, project, member) : found;
    scope = target;
  }

  return declarations.length === 0
    ? Option.none<Resolved>()
    : Option.some<Resolved>({ declarations });
});

const openFiles = Effect.fnUntraced(function* openFiles(
  link: CompilerLink,
  files: readonly string[]
) {
  return yield* Effect.acquireRelease(
    link.snapshot({ openFiles: [...files] }),
    () =>
      Effect.scoped(link.snapshot({ closeFiles: [...files] })).pipe(
        Effect.ignore
      )
  );
});

const resolveIn = Effect.fnUntraced(function* resolveIn(
  link: CompilerLink,
  snapshot: Snapshot,
  file: string,
  segments: readonly string[]
) {
  const project = yield* link.ask("project", () =>
    snapshot.getDefaultProjectForFile(file)
  );

  return project === undefined
    ? Option.none<Resolved>()
    : yield* resolveExport(link, project, file, segments);
});

const kindOf = (declarations: readonly Node[]) =>
  [...new Set(declarations.map(({ kind }) => kinds.get(kind) ?? "value"))].join(
    "+"
  );

const splitSymbol = (symbol: string) => {
  const [module = "", name = "", ...rest] = symbol.split("#");
  const segments = name.split(".");

  return rest.length > 0 || module === "" || segments.includes("")
    ? Option.none()
    : Option.some({ module, name, segments });
};

const packageOf = (module: string) =>
  module
    .split("/")
    .slice(0, module.startsWith("@") ? 2 : 1)
    .join("/");

export const findSymbols = Effect.fn("WarmCheck.findSymbols")(
  function* findSymbols(root: string, link: CompilerLink, input: FindInput) {
    const path = yield* Path.Path;
    const { configs } = yield* scanCheckout(root);
    const packages = yield* installedPackages(configs, input.package);

    if (input.package !== undefined && packages.length === 0) {
      return yield* new PackageNotFound({ package: input.package });
    }

    const mentions = yield* makeMentions(input.name);

    const surveyed = yield* Effect.forEach(
      packages,
      Effect.fnUntraced(function* survey(installed: InstalledPackage) {
        const modules = yield* modulesOf(installed);

        const candidates = yield* Effect.forEach(
          modules,
          (item) =>
            mentions(item.file).pipe(Effect.map((hit) => (hit ? [item] : []))),
          { concurrency: 16 }
        ).pipe(Effect.map((found) => found.flat()));

        return { candidates, installed, modules };
      }),
      { concurrency: 8 }
    );

    const untyped = surveyed.flatMap(({ installed, modules }) =>
      modules.length === 0 ? [installed.name] : []
    );

    const candidates = surveyed.flatMap(({ candidates: found, installed }) =>
      found.map((item: PackageModule) => ({ ...item, installed }))
    );

    const searched = candidates.slice(0, candidateLimit);

    const matches = yield* Effect.scoped(
      Effect.gen(function* resolveCandidates() {
        const snapshot = yield* openFiles(
          link,
          searched.map(({ file }) => file)
        );

        return yield* Effect.forEach(
          searched,
          Effect.fnUntraced(function* match({ file, installed, module }) {
            const resolved = yield* resolveIn(link, snapshot, file, [
              input.name,
            ]);

            return Option.match(resolved, {
              onNone: (): readonly SymbolMatch[] => [],
              onSome: ({ declarations }) =>
                declarations.slice(0, 1).map((node) => {
                  const source = sourceOf(node);

                  return {
                    kind: kindOf(declarations),
                    line: lineAt(source.text, codeStart(declarationNode(node))),
                    module,
                    name: input.name,
                    package: installed.name,
                    path: path.relative(root, source.fileName),
                    version: installed.version,
                  };
                }),
            });
          }),
          { concurrency: 16 }
        );
      })
    ).pipe(Effect.map((found) => found.flat()));

    const notes = [
      ...(untyped.length === 0
        ? []
        : [`No declaration files: ${untyped.toSorted().join(", ")}.`]),
      ...(candidates.length > searched.length
        ? [
            `Searched ${searched.length} of ${candidates.length} candidate modules. Pass \`package\` to narrow it.`,
          ]
        : []),
      ...(matches.length > matchLimit
        ? [
            `Showing ${matchLimit} of ${matches.length} matches. Pass \`package\` to narrow it.`,
          ]
        : []),
    ];

    const report: FindReport = {
      complete: notes.length === 0,
      matches: matches.slice(0, matchLimit),
    };

    return notes.length === 0 ? report : { ...report, note: notes.join(" ") };
  }
);

export const readDeclaration = Effect.fn("WarmCheck.readDeclaration")(
  function* readDeclaration(
    root: string,
    link: CompilerLink,
    input: ReadInput
  ) {
    const path = yield* Path.Path;
    const requested = splitSymbol(input.symbol);

    if (Option.isNone(requested)) {
      return yield* new InvalidSymbolName({ symbol: input.symbol });
    }

    const { module, name, segments } = requested.value;
    const packageName = packageOf(module);
    const { configs } = yield* scanCheckout(root);

    const from =
      input.from === undefined
        ? undefined
        : path.join(path.resolve(root, input.from), "package.json");

    const [installed] = yield* installedPackages(
      from === undefined ? configs : configs.filter((file) => file === from),
      packageName
    );

    if (installed === undefined) {
      return yield* new PackageNotFound({ package: packageName });
    }

    const missing = () =>
      new SymbolNotFound({
        exported: name,
        module,
        version: installed.version,
      });

    const target = (yield* modulesOf(installed)).find(
      (item) => item.module === module
    );

    if (target === undefined) {
      return yield* missing();
    }

    return yield* Effect.scoped(
      Effect.gen(function* readFromSnapshot() {
        const snapshot = yield* openFiles(link, [target.file]);

        const resolved = yield* resolveIn(
          link,
          snapshot,
          target.file,
          segments
        );

        const { declarations } = yield* Effect.fromOption(resolved, missing);
        const nodes = [...new Set(declarations.map(declarationNode))];
        const [first] = nodes;

        if (first === undefined) {
          return yield* missing();
        }

        const source = sourceOf(first);

        const docs = nodes
          .flatMap((node) => {
            const text = sourceOf(node)
              .text.slice(docsStart(node), codeStart(node))
              .trim();

            return text === "" ? [] : [text];
          })
          .join("\n\n");

        const declaration = nodes
          .map((node) => sourceOf(node).text.slice(codeStart(node), node.end))
          .join("\n\n");

        const stability = /@stability\s+(?<level>\w+)/u.exec(
          `${docs}\n${declaration}`
        )?.groups?.level;

        const read: SymbolDeclaration = {
          declaration,
          kind: kindOf(declarations),
          location: `${path.relative(root, source.fileName)}:${lineAt(source.text, codeStart(first))}`,
          package: installed.name,
          symbol: input.symbol,
          version: installed.version,
        };

        const documented = docs === "" ? read : { ...read, docs };

        return stability === undefined
          ? documented
          : { ...documented, stability };
      })
    );
  }
);
