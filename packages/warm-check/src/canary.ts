import { Effect, FileSystem, Path } from "effect";

import type { CompilerLink } from "./compiler-link.js";
import { CanaryRefused } from "./errors/canary-refused.js";
import { FileChange } from "./language-server.js";
import type { LanguageServer } from "./language-server.js";

export const floatingEffectCode = 377_001;

const cleanSource = `import { Effect } from "effect";

export const canary = Effect.succeed(1);
`;

const plantedSource = `import { Effect } from "effect";

export const canary = Effect.succeed(1);

Effect.succeed(2);
`;

const configFor = (effectDeclarations: string) =>
  JSON.stringify({
    compilerOptions: {
      module: "NodeNext",
      noEmit: true,
      paths: { effect: [effectDeclarations] },
      plugins: [{ name: "@effect/language-service" }],
      skipLibCheck: true,
      strict: true,
      target: "ES2023",
      types: [],
    },
    files: ["canary.ts"],
  });

const refusedBy = (operation: string) => () =>
  new CanaryRefused({ reason: `the canary could not ${operation}` });

export interface CanaryOptions {
  readonly link: CompilerLink;
  readonly root: string;
  readonly server: LanguageServer;
}

export const runCanary = Effect.fn("WarmCheck.canary")(function* runCanary({
  link,
  root,
  server,
}: CanaryOptions) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;

  const directory = yield* fs
    .makeTempDirectoryScoped({ prefix: "warm-check-canary-" })
    .pipe(
      Effect.flatMap((created) => fs.realPath(created)),
      Effect.mapError(refusedBy("create its project"))
    );

  const declarations = path.join(root, "node_modules/effect/dist/index.d.ts");

  const file = path.join(directory, "canary.ts");
  const config = path.join(directory, "tsconfig.json");

  if (
    !(yield* fs.exists(declarations).pipe(Effect.orElseSucceed(() => false)))
  ) {
    return yield* new CanaryRefused({
      reason: "effect is not installed at the checkout root",
    });
  }

  const observe = Effect.fnUntraced(function* observe(
    source: string,
    type: (typeof FileChange)[keyof typeof FileChange]
  ) {
    yield* fs
      .writeFileString(file, source)
      .pipe(Effect.mapError(refusedBy("write its source")));
    yield* server.notify([{ file, type }]);
    const pulled = yield* server.pullErrors(file);
    const snapshot = yield* link.snapshot({ openProjects: [config] });
    const project = snapshot.getConfiguredProject(config);

    const checked =
      project === undefined
        ? []
        : yield* link.ask("canary", () =>
            project.program.getSemanticDiagnostics(file)
          );

    return {
      api: checked.map(({ code }) => code),
      loaded: project !== undefined,
      pulled,
    };
  }, Effect.scoped);

  yield* fs
    .writeFileString(config, configFor(declarations))
    .pipe(Effect.mapError(refusedBy("write its config")));

  const clean = yield* observe(cleanSource, FileChange.created);

  if (!clean.loaded || clean.pulled.length > 0 || clean.api.length > 0) {
    return yield* new CanaryRefused({
      reason: "the clean canary did not check clean",
    });
  }

  const planted = yield* observe(plantedSource, FileChange.changed);

  for (const [surface, codes] of [
    ["language server", planted.pulled],
    ["snapshot", planted.api],
  ] as const) {
    if (!codes.includes(floatingEffectCode)) {
      return yield* new CanaryRefused({
        reason: `the ${surface} missed a planted floating Effect (TS${floatingEffectCode})`,
      });
    }
  }

  return yield* Effect.asVoid(link.snapshot({ closeProjects: [config] }));
}, Effect.scoped);
