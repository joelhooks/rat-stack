import { NodeRuntime, NodeServices } from "@effect/platform-node";
import {
  Clock,
  Config,
  Effect,
  FileSystem,
  Path,
  Ref,
  Schema,
  Stream,
} from "effect";
import { Digest } from "effect/crypto";
import { ChildProcess, ChildProcessSpawner } from "effect/process";

const check = (condition: boolean, message: string) => {
  if (!condition) {
    throw new Error(message);
  }
};

const matches = (output: string, pattern: RegExp) => {
  check(pattern.test(output), `Expected log to match ${pattern}`);
};

const different = (actual: string, original: string, message: string) => {
  check(actual !== original, message);
};

const prove = Effect.gen(function* prove() {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
  const hasher = yield* Digest.Digest;
  const source = yield* path.fromFileUrl(new URL("../", import.meta.url));
  const hook = path.join(source, "scripts/precommit.ts");

  const evidence = yield* fs.makeTempDirectory({
    directory: yield* Config.String("XDG_CACHE_HOME").pipe(
      Config.withDefault(
        path.join(process.getBuiltinModule("node:os").homedir(), ".cache")
      )
    ),
    prefix: "precommit-proof-",
  });

  const clone = path.join(evidence, "repo");
  const hookHome = path.join(evidence, "rat-stack/precommit");

  const env = {
    ...process.env,
    TURBO_CACHE: "local:rw",
    TURBO_CACHE_DIR: path.resolve(
      yield* Config.String("TURBO_CACHE_DIR").pipe(
        Config.withDefault(path.join(evidence, "turbo"))
      )
    ),
    TURBO_RUN_SUMMARY: "true",
    XDG_CACHE_HOME: evidence,
  };

  yield* Effect.addFinalizer(() =>
    Effect.orDie(fs.remove(clone, { force: true, recursive: true }))
  );

  const execute = Effect.fnUntraced(function* execute(
    program: string,
    args: readonly string[],
    cwd: string = clone
  ) {
    const child = yield* spawner.spawn(
      ChildProcess.make(program, args, {
        cwd,
        env,
        stdin: "ignore",
        stderr: "inherit",
      })
    );

    const output = yield* Stream.mkString(Stream.decodeText(child.stdout));
    const status = yield* child.exitCode;
    check(status === 0, `${program} ${args.join(" ")} exited ${status}`);

    return output;
  }, Effect.scoped);

  const git = (...args: readonly string[]) => execute("git", args);
  const pnpm = (...args: readonly string[]) => execute("pnpm", args);
  const digest = (value: Uint8Array) => hasher.digestHex(Digest.sha256, value);
  const digestText = (value: string) => digest(new TextEncoder().encode(value));

  const snapshot = Effect.fnUntraced(function* snapshot() {
    return {
      staged: yield* digestText(
        yield* git("--no-optional-locks", "diff", "--cached", "--binary")
      ),
      status: yield* git("--no-optional-locks", "status", "--porcelain=v2"),
      unstaged: yield* digestText(
        yield* git("--no-optional-locks", "diff", "--binary")
      ),
      index: yield* digest(yield* fs.readFile(path.join(clone, ".git/index"))),
    };
  });

  const unchanged = Effect.fnUntraced(function* unchanged(
    before: Effect.Success<ReturnType<typeof snapshot>>
  ) {
    const after = yield* snapshot();
    check(
      before.staged === after.staged &&
        before.status === after.status &&
        before.unstaged === after.unstaged &&
        before.index === after.index,
      "hook changed the staged diff, unstaged diff, status or index bytes"
    );
    const entries = yield* fs.readDirectory(hookHome);
    check(
      !entries.some((name) => name.startsWith("tree-")),
      "hook left a staged checkout"
    );
  });

  const run = Effect.fnUntraced(function* run(
    label: string,
    program: string,
    args: readonly string[],
    expected: number
  ) {
    const log = path.join(evidence, `${label}.log`);
    const file = yield* fs.open(log, { flag: "w" });
    const start = yield* Clock.currentTimeNanos;

    const child = yield* spawner.spawn(
      ChildProcess.make(program, args, {
        cwd: clone,
        env,
        stdin: "ignore",
      })
    );

    yield* Stream.runForEach(child.all, (chunk) => file.writeAll(chunk));
    const status = yield* child.exitCode;
    const end = yield* Clock.currentTimeNanos;
    process.stdout.write(
      `${label}: ${(Number(end - start) / 1e9).toFixed(3)}s (exit ${status}) ${log}\n`
    );
    check(
      status === expected,
      `Expected exit ${expected}, got ${status}: ${log}`
    );

    return yield* fs.readFileString(log);
  }, Effect.scoped);

  const oldHook = (label: string) =>
    run(label, "sh", ["-c", "pnpm check && pnpm test"], 0);

  const stagedHook = Effect.fnUntraced(function* stagedHook(
    label: string,
    expected?: number
  ) {
    const before = yield* snapshot();

    return yield* run(label, process.execPath, [hook], expected ?? 0).pipe(
      Effect.ensuring(Effect.orDie(unchanged(before)))
    );
  });

  const stage = Effect.fnUntraced(function* stage(
    file: string,
    content: string
  ) {
    yield* fs.writeFileString(path.join(clone, file), content);
    yield* git("add", "--", file);
  });

  const original = (file: string) => git("show", `HEAD:${file}`);

  const receipt = (log: string) => {
    matches(log, /pre-commit: Turbo summaries at .+/u);

    return log;
  };

  const interruptInstall = Effect.fnUntraced(function* interruptInstall() {
    const log = yield* fs.open(path.join(evidence, "interrupt.log"), {
      flag: "w",
    });

    const child = yield* spawner.spawn(
      ChildProcess.make(process.execPath, [hook], {
        cwd: clone,
        env,
        stdin: "ignore",
      })
    );

    const marker = "Scope: all";
    const pending = yield* Ref.make("");
    const sent = yield* Ref.make(false);
    const encoder = new TextEncoder();
    yield* child.all.pipe(
      Stream.decodeText,
      Stream.runForEach(
        Effect.fnUntraced(function* recordOutput(chunk: string) {
          yield* log.writeAll(encoder.encode(chunk));

          if (!(yield* Ref.get(sent))) {
            const text = (yield* Ref.get(pending)) + chunk;

            if (text.includes(marker)) {
              const delivered = process.kill(child.pid, "SIGINT");
              yield* Ref.set(sent, delivered);
            }

            yield* Ref.set(pending, text.slice(1 - marker.length));
          }
        })
      )
    );

    check(yield* Ref.get(sent), "did not interrupt a live install");
    const status = yield* child.exitCode;
    check(status === 130, `Expected SIGINT exit 130, got ${status}`);
  }, Effect.scoped);

  process.stdout.write(`Pre-commit proof evidence: ${evidence}\n`);
  yield* execute(
    "git",
    ["clone", "--quiet", "--shared", source, clone],
    source
  );
  yield* run("install", "pnpm", ["install", "--frozen-lockfile"], 0);

  const leaf = "packages/check-harness/src/scope.ts";
  const good = yield* original(leaf);
  const bad = `${good}\n// staged-precommit lint plant\n`;
  yield* stage(leaf, bad);
  yield* fs.writeFileString(path.join(clone, leaf), good);
  yield* oldHook("lint-hole-old-passes");
  matches(
    yield* stagedHook("lint-hole-new-fails", 1),
    /no-comments\(no-comments\)[^\n]*packages\/check-harness\/src\/scope\.ts|packages\/check-harness\/src\/scope\.ts[^\n]*no-comments\(no-comments\)/u
  );

  yield* stage(leaf, good);
  const packageEdit = "packages/check-harness/README.md";
  yield* stage(packageEdit, "# Check harness\n\nStaged package probe.\n");
  yield* fs.writeFileString(path.join(clone, leaf), bad);
  const reverse = receipt(yield* stagedHook("reverse-new-passes"));
  matches(reverse, /\/\/:lint:/u);
  check(
    !/@rat-stack\/database:test:/u.test(reverse),
    "unrelated database tests ran"
  );
  yield* git("restore", "--worktree", "--", leaf);
  const beforeInterrupt = yield* snapshot();
  yield* interruptInstall();
  yield* unchanged(beforeInterrupt);
  process.stdout.write(
    "SIGINT: stopped the install and removed the staged checkout\n"
  );

  const measure = Effect.fnUntraced(function* measure(label: string) {
    yield* oldHook(`${label}-warm-old`);
    yield* stagedHook(`${label}-warm-new`);
    yield* oldHook(`${label}-old`);

    return receipt(yield* stagedHook(`${label}-new`));
  });

  yield* measure("package");
  yield* git("restore", "--staged", "--", packageEdit);
  yield* fs.remove(path.join(clone, packageEdit));

  const contract = "packages/capability/src/contract.ts";

  const declaration =
    "annotations: { ...defaultAnnotations, ...options.annotations },";

  const changed = (yield* original(contract)).replace(
    declaration,
    `annotations: { ...defaultAnnotations, ...options.annotations, ...(name === "inspectFile" && { readOnly: false }) },`
  );

  different(
    changed,
    yield* original(contract),
    "the dependent plant needs a new mutation"
  );
  yield* stage(contract, changed);
  yield* pnpm("exec", "oxfmt", contract);
  yield* git("add", "--", contract);
  matches(
    yield* stagedHook("dependent-core-fails", 1),
    /@rat-stack\/core:test:.*declares itself read-only and idempotent/u
  );
  yield* git("restore", "--staged", "--worktree", "--", contract);

  const diagramPage = ".brain/resources/lore/code-snippets.mdfx";
  const withDiagram = yield* original(diagramPage);

  const withoutDiagram = withDiagram.replace(
    /^```text\n[\s\S]*?^```$/mu,
    "The build records each step of the excerpt pipeline."
  );

  different(withoutDiagram, withDiagram, "expected a published text diagram");
  yield* stage(diagramPage, withoutDiagram);
  yield* pnpm("git-snapshot");
  yield* git("add", "--", ".brain/data/git-snapshot.json");
  matches(
    yield* stagedHook("brain-site-test-fails", 1),
    /@rat-stack\/site:test:.*(?:FAIL|×).*uses Shiki for code and leaves text diagrams uncoloured/u
  );
  yield* git(
    "restore",
    "--staged",
    "--worktree",
    "--",
    diagramPage,
    ".brain/data/git-snapshot.json"
  );

  const content = ".brain/data/peers.json";

  const decodePeers = Schema.decodeEffect(
    Schema.fromJsonString(Schema.Array(Schema.Unknown))
  );

  const peerData = yield* decodePeers(yield* original(content));
  check(peerData.length > 1, "expected a peer list to reorder");
  yield* stage(content, JSON.stringify(peerData.toReversed(), null, 2));
  yield* pnpm("exec", "oxfmt", content);
  yield* git("add", "--", content);
  const brain = yield* measure("content");
  matches(brain, /@rat-stack\/site:test:/u);
  matches(brain, /@rat-stack\/web:test:/u);
  yield* git("restore", "--staged", "--worktree", "--", content);

  const config = yield* original("turbo.json");

  const shared = config.replace(
    '"globalDependencies": ["tsconfig.base.json"]',
    '"globalDependencies": ["tsconfig.base.json", "tsconfig.json"]'
  );

  different(shared, config, "the root input plant needs a new mutation");
  yield* stage("turbo.json", shared);
  yield* pnpm("exec", "oxfmt", "turbo.json");
  yield* git("add", "--", "turbo.json");
  const root = yield* measure("root");
  matches(root, /pre-commit: full check and test/u);
  matches(root, /@rat-stack\/database:test:/u);
  process.stdout.write("Staged pre-commit behavior and cleanup verified\n");
}).pipe(
  Effect.scoped,
  Effect.provide([NodeServices.layer, Digest.layerWebCrypto])
);

NodeRuntime.runMain(prove);
