import { Clock, Effect, FileSystem, Option, Path, Ref } from "effect";
import { DiagnosticCategory } from "typescript/async";
import type { Diagnostic, Project } from "typescript/async";

import { runCanary } from "./canary.js";
import { effectPatchMarker, scanCheckout } from "./checkout.js";
import { attachCompiler } from "./compiler-link.js";
import type { CheckDiagnostic } from "./contracts.js";
import { CanaryRefused } from "./errors/canary-refused.js";
import type { CompilerSessionFailed } from "./errors/compiler-session-failed.js";
import { StaleSnapshot } from "./errors/stale-snapshot.js";
import { FileChange, startLanguageServer } from "./language-server.js";
import type { FileEvent } from "./language-server.js";
import type { ProjectCheck } from "./plan.js";
import { diagnosticOf } from "./report.js";

const pulledFiles = 16;

const severities = new Map<number, CheckDiagnostic["severity"]>([
  [DiagnosticCategory.Error, "error"],
  [DiagnosticCategory.Message, "message"],
  [DiagnosticCategory.Suggestion, "suggestion"],
  [DiagnosticCategory.Warning, "warning"],
]);

const flattenText = (diagnostic: Diagnostic, depth = 0): string =>
  [
    `${"  ".repeat(depth)}${diagnostic.text}`,
    ...(diagnostic.messageChain ?? []).map((item) =>
      flattenText(item, depth + 1)
    ),
  ].join("\n");

const positionIn = (text: string, offset: number) => {
  const before = text.slice(0, offset);
  const lineStart = before.lastIndexOf("\n") + 1;

  return {
    col: offset - lineStart + 1,
    line: before.split("\n").length,
  };
};

const withoutByteOrderMark = (text: string) =>
  text.startsWith("\u{FEFF}") ? text.slice(1) : text;

const changesBetween = (
  before: ReadonlyMap<string, string>,
  after: ReadonlyMap<string, string>
): readonly FileEvent[] => [
  ...[...after].flatMap(([file, signature]) => {
    const known = before.get(file);

    if (known === signature) {
      return [];
    }

    return [
      {
        file,
        type: known === undefined ? FileChange.created : FileChange.changed,
      },
    ];
  }),
  ...[...before.keys()].flatMap((file) =>
    after.has(file) ? [] : [{ file, type: FileChange.deleted }]
  ),
];

export interface SessionOptions {
  readonly compiler: string;
  readonly fingerprint: string;
  readonly root: string;
}

export const openSession = Effect.fn("WarmCheck.openSession")(
  function* openSession({ compiler, fingerprint, root }: SessionOptions) {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const { sources } = yield* scanCheckout(root);
    const known = yield* Ref.make(sources);
    const server = yield* startLanguageServer(root, compiler);

    if (!server.version.includes(effectPatchMarker)) {
      return yield* new CanaryRefused({
        reason: `compiler ${server.version} has no Effect diagnostics (expected ${effectPatchMarker})`,
      });
    }

    const link = yield* attachCompiler(server);
    const { api, ask } = link;
    yield* runCanary({ link, root, server });
    const startedAt = yield* Clock.currentTimeMillis;

    const syncFromDisk = Effect.gen(function* syncFromDisk() {
      const scan = yield* scanCheckout(root);
      const before = yield* Ref.getAndSet(known, scan.sources);
      const events = changesBetween(before, scan.sources);
      yield* server.notify(events);

      return events;
    });

    const rootsOf = Effect.fnUntraced(function* rootsOf(config: string) {
      const { fileNames } = yield* ask("config", () =>
        api.parseConfigFile(config)
      );

      return fileNames.map((file) => path.resolve(path.dirname(config), file));
    });

    const pull = Effect.fnUntraced(function* pull(
      files: readonly string[],
      events: readonly FileEvent[]
    ) {
      const edited = events.flatMap(({ file, type }) =>
        type !== FileChange.deleted && files.includes(file) ? [file] : []
      );

      const chosen = [...new Set([...edited, ...files])].slice(
        0,
        Math.max(1, Math.min(edited.length, pulledFiles))
      );

      return yield* Effect.forEach(
        chosen,
        (file) =>
          server
            .pullErrors(file)
            .pipe(Effect.map((codes) => ({ codes, file }))),
        { concurrency: 4 }
      );
    });

    const verifyAgainstDisk = Effect.fnUntraced(function* verifyAgainstDisk({
      program,
    }: Project) {
      const names = yield* ask("file list", () => program.getSourceFileNames());

      const own = names.filter(
        (name) =>
          name.startsWith(`${root}${path.sep}`) &&
          !name.includes("/node_modules/")
      );

      const stale = yield* Effect.forEach(
        own,
        (file) =>
          Effect.all(
            {
              disk: fs.readFileString(file).pipe(Effect.option),
              held: ask("source", () => program.getSourceFile(file)),
            },
            { concurrency: 2 }
          ).pipe(
            Effect.map(({ disk, held }) =>
              held !== undefined &&
              Option.exists(
                disk,
                (text) =>
                  withoutByteOrderMark(text) === withoutByteOrderMark(held.text)
              )
                ? []
                : [{ file, missing: Option.isNone(disk) }]
            )
          ),
        { concurrency: 64 }
      ).pipe(Effect.map((found) => found.flat()));

      yield* stale.length === 0
        ? Effect.void
        : server
            .notify(
              stale.map(({ file, missing }) => ({
                file,
                type: missing ? FileChange.deleted : FileChange.changed,
              }))
            )
            .pipe(
              Effect.andThen(
                Effect.fail(
                  new StaleSnapshot({
                    files: stale.map(({ file }) => path.relative(root, file)),
                  })
                )
              )
            );
    });

    const listed = (work: () => Promise<readonly Diagnostic[]>) =>
      ask("diagnostics", work);

    const collect = Effect.fnUntraced(function* collect(
      { program }: Project,
      files: readonly string[]
    ) {
      const compilerOptions = program.getCompilerOptions();

      const emitsDeclarations =
        compilerOptions.declaration === true ||
        compilerOptions.composite === true;

      const perFile = yield* Effect.forEach(
        files,
        (file) =>
          Effect.all(
            [
              listed(() => program.getSyntacticDiagnostics(file)),
              listed(() => program.getBindDiagnostics(file)),
              listed(() => program.getSemanticDiagnostics(file)),
              emitsDeclarations
                ? listed(() => program.getDeclarationDiagnostics(file))
                : Effect.succeed([]),
            ],
            { concurrency: "unbounded" }
          ).pipe(Effect.map((found) => found.flat())),
        { concurrency: "unbounded" }
      );

      const wide = yield* Effect.all(
        [
          listed(() => program.getConfigFileParsingDiagnostics()),
          listed(() => program.getProgramDiagnostics()),
          listed(() => program.getGlobalDiagnostics()),
        ],
        { concurrency: "unbounded" }
      );

      const wanted = new Set(files);

      return [
        ...perFile.flat(),
        ...wide
          .flat()
          .filter(
            ({ fileName }) =>
              fileName === undefined ||
              fileName.endsWith(".json") ||
              wanted.has(fileName)
          ),
      ];
    });

    const describe = Effect.fnUntraced(function* describe(
      config: string,
      { program }: Project,
      diagnostic: Diagnostic
    ) {
      const { category, code, fileName, pos } = diagnostic;

      const source =
        fileName === undefined
          ? undefined
          : yield* ask("source", () => program.getSourceFile(fileName));

      return diagnosticOf(root, {
        ...(source === undefined
          ? { col: 1, line: 1 }
          : positionIn(source.text, pos)),
        code,
        file: path.relative(root, fileName ?? config),
        message: flattenText(diagnostic),
        severity: severities.get(category) ?? "error",
      });
    });

    const attempt = Effect.fnUntraced(function* attempt({
      config,
      files,
    }: ProjectCheck) {
      const events = yield* syncFromDisk;
      const roots = yield* rootsOf(config);
      const pulled = yield* pull(files.length === 0 ? roots : files, events);
      const snapshot = yield* link.snapshot({ openProjects: [config] });
      const project = snapshot.getConfiguredProject(config);

      if (project === undefined) {
        return yield* new StaleSnapshot({
          files: [path.relative(root, config)],
        });
      }

      const loaded = new Set<string>(project.program.getRootFileNames());
      const absent = [...roots, ...files].filter((file) => !loaded.has(file));

      if (absent.length > 0 || loaded.size !== new Set(roots).size) {
        return yield* new StaleSnapshot({
          files: [config, ...absent].map((file) => path.relative(root, file)),
        });
      }

      const found = yield* collect(project, files);

      const unseen = pulled.filter(
        ({ codes, file }) =>
          files.includes(file) &&
          codes.some(
            (code) =>
              !found.some(
                (item) => item.fileName === file && item.code === code
              )
          )
      );

      if (unseen.length > 0) {
        return yield* new StaleSnapshot({
          files: unseen.map(({ file }) => path.relative(root, file)),
        });
      }

      yield* verifyAgainstDisk(project);

      return yield* Effect.forEach(
        found,
        (item): Effect.Effect<CheckDiagnostic, CompilerSessionFailed> =>
          describe(config, project, item),
        { concurrency: 16 }
      );
    }, Effect.scoped);

    const check = Effect.fn("WarmCheck.warmCheck")((project: ProjectCheck) =>
      attempt(project).pipe(
        Effect.catchTag("StaleSnapshot", () => attempt(project))
      )
    );

    return {
      check,
      fingerprint,
      isRunning: server.isRunning,
      link,
      pid: server.pid,
      rootsOf,
      startedAt,
      version: server.version,
    };
  }
);

export type Session = Effect.Success<ReturnType<typeof openSession>>;
