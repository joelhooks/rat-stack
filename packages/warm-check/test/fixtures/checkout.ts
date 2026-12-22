import { NodeCrypto, NodeServices } from "@effect/platform-node";
import {
  ConfigProvider,
  Context,
  Effect,
  FileSystem,
  Layer,
  Path,
} from "effect";

import { coldEngineLayer, warmEngineLayer } from "../../src/engine.js";
import type { EngineOptions } from "../../src/engine.js";
import { runCommand } from "../../src/run-command.js";
import { WarmCheck } from "../../src/warm-check.js";

export const cleanApp = `import { Effect } from "effect";
import { shared } from "../../lib/src/index.js";

export const total: Effect.Effect<number> = Effect.succeed(shared + 1);
`;

export const plantedBugs = `${cleanApp}
export const wrong: string = 1;
export const floating = Effect.gen(function* floating() {
  Effect.succeed(1);
  yield* Effect.void;
});
export const failing: Effect.Effect<void> = Effect.fail("boom" as const);
`;

export const plantedCodes = [2322, 377_001, 2375, 377_003];

const siblingWarning = `import { Effect } from "effect";

export const shared = 1;

export const wrapped = () =>
  Effect.gen(function* wrapped() {
    yield* Effect.void;

    return 1;
  });
`;

const lateEditProxy = (compiler: string) => `
import { spawn } from "node:child_process";

const child = spawn(${JSON.stringify(compiler)}, process.argv.slice(2), {
  stdio: ["pipe", "inherit", "inherit"],
});
let delivery = Promise.resolve();

process.stdin.on("data", (chunk) => {
  const wait = chunk.includes("didChangeWatchedFiles") ? 300 : 0;
  delivery = delivery
    .then(() => new Promise((resolve) => setTimeout(resolve, wait)))
    .then(() => child.stdin.write(chunk));
});
process.stdin.on("end", () => delivery.then(() => child.stdin.end()));
child.on("exit", (code) => process.exit(code ?? 1));
`;

const tsconfig = JSON.stringify({
  compilerOptions: {
    exactOptionalPropertyTypes: true,
    module: "NodeNext",
    noEmit: true,
    plugins: [
      {
        diagnosticSeverity: { lazyEffect: "warning" },
        name: "@effect/language-service",
      },
    ],
    skipLibCheck: true,
    strict: true,
    target: "ES2023",
    types: [],
  },
  include: ["src/**/*.ts"],
});

export const makeCheckout = Effect.gen(function* makeCheckout() {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const modules = path.resolve(import.meta.dirname, "../../node_modules");

  const effectChecker = path.resolve(
    import.meta.dirname,
    "../../../../node_modules/.bin/effect-tsgo"
  );

  const base = yield* fs.realPath(
    yield* fs.makeTempDirectoryScoped({ prefix: "wc-" })
  );

  const root = path.join(base, "checkout");
  const runtime = path.join(base, "run");
  yield* fs.makeDirectory(runtime, { mode: 0o700 });

  const write = Effect.fnUntraced(function* write(
    file: string,
    content: string
  ) {
    const target = path.join(root, file);
    yield* fs.makeDirectory(path.dirname(target), { recursive: true });
    yield* fs.writeFileString(target, content);
  });

  const remove = (file: string) => fs.remove(path.join(root, file));

  yield* write("pnpm-workspace.yaml", "packages:\n  - packages/*\n");
  yield* write(".gitignore", "node_modules\n");
  yield* write(
    "package.json",
    JSON.stringify({ dependencies: { effect: "4.2.0" }, name: "checkout" })
  );
  yield* write("node_modules/.pnpm/lock.yaml", "lockfileVersion: '9.0'\n");

  for (const name of ["app", "lib"]) {
    yield* write(
      `packages/${name}/package.json`,
      JSON.stringify({
        dependencies: { "@effect/platform-node": "4.2.0", effect: "4.2.0" },
        name: `@fixture/${name}`,
        type: "module",
      })
    );
    yield* write(`packages/${name}/tsconfig.json`, tsconfig);
  }

  yield* write("packages/app/src/index.ts", cleanApp);
  yield* write("packages/lib/src/index.ts", siblingWarning);

  const link = Effect.fnUntraced(function* link(from: string, to: string) {
    const target = path.join(root, to);
    yield* fs.makeDirectory(path.dirname(target), { recursive: true });
    yield* fs.symlink(from, target);
  });

  yield* link(path.join(modules, "effect"), "node_modules/effect");
  yield* link(path.join(modules, "typescript"), "node_modules/typescript");
  yield* link(effectChecker, "node_modules/.bin/effect-tsgo");
  yield* link(
    path.join(modules, "@effect/platform-node"),
    "packages/app/node_modules/@effect/platform-node"
  );
  yield* link(path.join(modules, "effect"), "packages/app/node_modules/effect");

  const compiler = path.join(
    path.dirname(yield* fs.realPath(path.join(modules, "typescript"))),
    "@typescript",
    `typescript-${process.platform}-${process.arch}`,
    "lib/tsc"
  );

  const script = Effect.fnUntraced(function* script(
    name: string,
    body: string
  ) {
    const file = path.join(base, name);
    yield* fs.writeFileString(file, `#!/bin/sh\n${body}\n`, { mode: 0o755 });

    return file;
  });

  const proxyFile = path.join(base, "late-edits.mjs");
  yield* fs.writeFileString(proxyFile, lateEditProxy(compiler));

  const lateEditCompiler = yield* script(
    "late-edit-tsc",
    `exec ${process.execPath} ${proxyFile} "$@"`
  );

  const pidFile = path.join(base, "pids");

  const recordedCompiler = yield* script(
    "recorded-tsc",
    `[ "$1" = "--lsp" ] && echo $$ >> ${pidFile}\nexec ${compiler} "$@"`
  );

  const startedCompilers = fs.readFileString(pidFile).pipe(
    Effect.orElseSucceed(() => ""),
    Effect.map((text) => text.split("\n").filter(Boolean).map(Number))
  );

  return {
    commit: Effect.forEach(
      [
        ["init", "-q"],
        ["add", "."],
        [
          "-c",
          "user.name=fixture",
          "-c",
          "user.email=fixture@example.com",
          "-c",
          "commit.gpgsign=false",
          "commit",
          "-qm",
          "fixture",
        ],
      ],
      (args) => runCommand(root, "git", args)
    ),
    compiler,
    lateEditCompiler,
    recordedCompiler,
    remove,
    root,
    runtime,
    script,
    startedCompilers,
    unpatchedCompiler: `${compiler}.original`,
    write,
  };
});

export const isProcessAlive = (pid: number) => {
  try {
    return process.kill(pid, 0);
  } catch {
    return false;
  }
};

export const platformLayer = Layer.merge(NodeServices.layer, NodeCrypto.layer);

export const runtimeConfig = (runtime: string) =>
  ConfigProvider.layer(
    ConfigProvider.fromUnknown({ XDG_RUNTIME_DIR: runtime })
  );

export const warmEngine = Effect.fnUntraced(function* warmEngine(
  options: EngineOptions
) {
  return Context.get(yield* Layer.build(warmEngineLayer(options)), WarmCheck);
});

export const coldEngine = Effect.fnUntraced(function* coldEngine(
  options: EngineOptions
) {
  return Context.get(
    yield* Layer.build(coldEngineLayer(options, "")),
    WarmCheck
  );
});
