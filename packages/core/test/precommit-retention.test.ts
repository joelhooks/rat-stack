import { it } from "@effect/vitest";
import { Arbitrary, Effect, Schema } from "effect";
import { describe, expect } from "vitest";

const { execFileSync, spawn, spawnSync } =
  process.getBuiltinModule("node:child_process");

const {
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  symlinkSync,
  utimesSync,
  watch,
  writeFileSync,
} = process.getBuiltinModule("node:fs");

const os = process.getBuiltinModule("node:os");

const events = process.getBuiltinModule("node:events");

const path = process.getBuiltinModule("node:path");

const url = process.getBuiltinModule("node:url");

const { createInterface } = process.getBuiltinModule("node:readline");

const join = (...parts: string[]) => path.join(...parts);

const hook = readFileSync(
  new URL("../../../scripts/precommit.ts", import.meta.url),
  "utf-8"
);

const retention = readFileSync(
  new URL("../../../scripts/precommit-retention.ts", import.meta.url),
  "utf-8"
);

const day = 86_400;

const now = (performance.timeOrigin + performance.now()) / 1000;

const makeFixture = () => {
  const root = mkdtempSync(join(os.tmpdir(), "precommit-retention-"));
  const home = join(root, "rat-stack", "precommit");

  const cleanup = () => {
    rmSync(root, { recursive: true, force: true });
  };

  mkdirSync(home, { recursive: true });

  return { root, home, cleanup };
};

const inFixture = (test: (root: string, home: string) => void) => {
  const { root, home, cleanup } = makeFixture();

  try {
    test(root, home);
  } finally {
    cleanup();
  }
};

const fixtureEnv = (root: string, maxBytes: number) => ({
  PATH: process.env.PATH,
  XDG_CACHE_HOME: root,
  RAT_PRECOMMIT_CACHE_MAX_BYTES: String(maxBytes),
  RAT_PRECOMMIT_CACHE_MAX_AGE_DAYS: "7",
});

const evaluate = (
  source: string,
  args: string[],
  cwd: string,
  env: NodeJS.ProcessEnv
) =>
  spawnSync(
    process.execPath,
    ["--input-type=module-typescript", "-e", source, "--", ...args],
    { cwd, env, encoding: "utf-8" }
  );

const namesFor = (index: number) => {
  const hash = index.toString(16).padStart(16, "0");

  return [`${hash}.tar.zst`, `${hash}-manifest.json`, `${hash}-meta.json`];
};

it.prop(
  "drops expired cache entries, then keeps the newest suffix that fits, without splitting triplets or following links",
  {
    entries: Arbitrary.array(
      Arbitrary.schema(
        Schema.Struct({
          bytes: Schema.Int.check(
            Schema.isBetween({ minimum: 1, maximum: 64 })
          ),
          warm: Schema.Boolean,
          manifestRead: Schema.Boolean,
        })
      ),
      { minLength: 1, maxLength: 18 }
    ),
    cap: Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 300 })),
  },
  ({ entries, cap }) => {
    inFixture((root, home) => {
      const cache = join(home, "cache");
      mkdirSync(cache);
      const outside = join(root, "outside");
      writeFileSync(outside, "preserve me");
      const linked = namesFor(65_535);

      for (const [index, { bytes, warm, manifestRead }] of entries.entries()) {
        const latest = now - (warm ? day : 15 * day) + index;

        for (const [member, name] of namesFor(index).entries()) {
          const target = join(cache, name);
          writeFileSync(target, "x".repeat(member === 0 ? bytes : 1));
          const atime = manifestRead && member === 1 ? latest : now - 16 * day;
          const mtime = !manifestRead && member === 0 ? latest : now - 16 * day;
          utimesSync(target, atime, mtime);
        }
      }

      for (const name of linked) {
        symlinkSync(outside, join(cache, name));
      }

      symlinkSync(root, join(home, "run-linked"), "dir");
      const result = evaluate(retention, [root], home, fixtureEnv(root, cap));
      expect(result.status).toBe(0);
      expect(result.stderr).toBe("");

      const expected = [...linked];
      let remaining = cap;

      for (const [index, entry] of [...entries.entries()].toReversed()) {
        if (!entry.warm) {
          continue;
        }

        remaining -= entry.bytes + 2;

        if (remaining < 0) {
          break;
        }

        expected.push(...namesFor(index));
      }

      expect(readdirSync(cache).toSorted()).toEqual(expected.toSorted());
      expect(lstatSync(join(home, "run-linked")).isSymbolicLink()).toBe(true);
      expect(readFileSync(outside, "utf-8")).toBe("preserve me");
    });
  },
  { arbitrary: { runs: 30 } }
);

it("keeps a count floor for quiet repos and a seven-day floor for busy repos, even with a cache override", () => {
  inFixture((root, home) => {
    const outside = join(root, "outside");
    mkdirSync(outside);
    const names = namesFor(0);

    for (const name of names) {
      const file = join(outside, name);
      writeFileSync(file, "external cache");
      utimesSync(file, now - 99 * day, now - 99 * day);
    }

    symlinkSync(outside, join(home, "cache"), "dir");

    const makeReceipts = (prefix: string, count: number, oldest: number) =>
      Array.from({ length: count }, (_, index) => {
        const name = `run-${prefix}-${index}`;
        const receipt = join(home, name);
        mkdirSync(receipt);
        writeFileSync(join(receipt, "summary.json"), "{}");
        utimesSync(receipt, oldest + index, oldest + index);

        return name;
      });

    const old = makeReceipts("old", 54, now - 9 * day);
    mkdirSync(join(home, "workspaces"));

    const run = () =>
      evaluate(retention, [root], home, {
        ...fixtureEnv(root, 0),
        TURBO_CACHE_DIR: outside,
      });

    const first = run();
    expect(first.status).toBe(0);
    expect(first.stderr).toBe("");
    expect(readdirSync(home).toSorted()).toEqual(
      ["cache", "workspaces", ...old.slice(4)].toSorted()
    );

    const fresh = makeReceipts("fresh", 52, now - day);
    const second = run();
    expect(second.status).toBe(0);
    expect(second.stderr).toBe("");
    expect(readdirSync(home).toSorted()).toEqual(
      ["cache", "workspaces", ...fresh].toSorted()
    );
    expect(readdirSync(outside).toSorted()).toEqual(names.toSorted());
    expect(lstatSync(join(home, "cache")).isSymbolicLink()).toBe(true);
  });
});

describe.skipIf(process.platform !== "linux")("Linux tree holders", () => {
  it.prop(
    "prunes only old unheld private trees and does not follow symlinks",
    {
      entries: Arbitrary.array(
        Arbitrary.schema(
          Schema.Struct({
            age: Schema.Int.check(
              Schema.isBetween({ minimum: 1, maximum: 48 })
            ),
            held: Schema.Boolean,
          })
        ),
        { minLength: 1, maxLength: 12 }
      ),
      customAge: Schema.Boolean,
    },
    ({ entries, customAge }) => {
      inFixture((root, home) => {
        const cutoff = customAge ? 12 : 24;
        const outside = join(root, "outside");
        mkdirSync(outside);
        writeFileSync(join(outside, "keep"), "outside tree");
        symlinkSync(outside, join(home, "tree-linked"), "dir");

        const trees = [
          { name: "tree-cwd", age: 48, held: true },
          { name: "tree-arg", age: 48, held: true },
          { name: "tree-arg-suffix", age: 48, held: false },
          { name: "tree-between-cutoffs", age: 18, held: false },
          ...entries.map((entry, index) => ({
            ...entry,
            name: `tree-${index}`,
          })),
        ];

        for (const tree of trees) {
          const directory = join(home, tree.name);
          mkdirSync(directory, { mode: 0o700 });
          symlinkSync(outside, join(directory, "linked"), "dir");
          const timestamp = now - tree.age * 3600 + 1800;
          utimesSync(directory, timestamp, timestamp);
        }

        const proc = join(root, "proc");
        const holder = join(proc, "321");
        mkdirSync(holder, { recursive: true });
        symlinkSync(holder, join(proc, "self"), "dir");
        symlinkSync(join(home, "tree-cwd"), join(holder, "cwd"), "dir");
        mkdirSync(join(proc, "320"), { mode: 0o600 });
        writeFileSync(
          join(holder, "cmdline"),
          trees
            .slice(1)
            .flatMap(({ name, held }) =>
              held ? [`--path=${join(home, name, "workspace")}`] : []
            )
            .join("\0")
        );

        const env: NodeJS.ProcessEnv = fixtureEnv(root, 0);

        if (customAge) {
          env.RAT_PRECOMMIT_TREE_MAX_AGE_HOURS = "12";
        }

        const run = (procRoot: string) =>
          evaluate(
            `${retention}\nprunePrecommit(${JSON.stringify(root)}, ${JSON.stringify(procRoot)});`,
            [],
            home,
            env
          );

        const unavailable = run(join(root, "absent-proc"));
        expect(unavailable.status).toBe(0);
        expect(unavailable.stderr).toContain("could not prune private trees");
        expect(readdirSync(home).toSorted()).toEqual(
          ["tree-linked", ...trees.map(({ name }) => name)].toSorted()
        );

        const result = run(proc);
        expect(result.status).toBe(0);
        expect(result.stderr).toBe("");
        expect(readdirSync(home).toSorted()).toEqual(
          [
            "tree-linked",
            ...trees.flatMap(({ age, held, name }) =>
              held || age <= cutoff ? [name] : []
            ),
          ].toSorted()
        );
        expect(readFileSync(join(outside, "keep"), "utf-8")).toBe(
          "outside tree"
        );
      });
    },
    { arbitrary: { runs: 20 } }
  );
});

const makeHookRepo = (root: string, gate: string) => {
  const repo = join(root, "repo");
  const bin = join(root, "bin");
  mkdirSync(join(repo, "scripts"), { recursive: true });
  mkdirSync(bin);
  writeFileSync(join(bin, "pnpm"), gate, { mode: 0o755 });

  const git = (...args: string[]) =>
    execFileSync(
      "git",
      [
        "-c",
        "user.name=Fixture",
        "-c",
        "user.email=fixture@example.test",
        ...args,
      ],
      { cwd: repo }
    );

  git("init", "-q", "--template=");
  git("commit", "-q", "--allow-empty", "-m", "fixture");
  writeFileSync(join(repo, "scripts/path-fence.ts"), "export {};\n");
  writeFileSync(join(repo, "scripts/precommit-retention.ts"), retention);
  git("add", "scripts");
  symlinkSync(
    url.fileURLToPath(new URL("../../../node_modules", import.meta.url)),
    join(repo, "node_modules"),
    "dir"
  );

  return { repo, bin, git };
};

const readWarning = Effect.fnUntraced(function* readWarning(log: string) {
  const watcher = yield* Effect.acquireRelease(
    Effect.sync(() => watch(log)),
    (handle) =>
      Effect.sync(() => {
        handle.close();
      })
  );

  const initial = readFileSync(log, "utf-8");

  if (initial.endsWith("\n")) {
    return initial;
  }

  yield* Effect.promise((signal) => events.once(watcher, "change", { signal }));

  return readFileSync(log, "utf-8");
}, Effect.scoped);

it.live(
  "warns about a symlinked cache after the real hook gate, without changing a passing or failing verdict",
  () =>
    Effect.gen(function* preserveGateVerdict() {
      const { root, home } = yield* Effect.acquireRelease(
        Effect.sync(makeFixture),
        (fixture) => Effect.sync(fixture.cleanup)
      );

      const { repo, bin } = makeHookRepo(
        root,
        '#!/bin/sh\nif [ "$1" = turbo ]; then\n  echo gate-ran >&2\n  exit "$GATE_STATUS"\nfi\n'
      );

      const outside = join(root, "outside");
      mkdirSync(outside);
      const sentinel = join(outside, "0000000000000000.tar.zst");
      writeFileSync(sentinel, "external archive");
      utimesSync(sentinel, now - 99 * day, now - 99 * day);
      symlinkSync(outside, join(home, "cache"), "dir");

      const assertGate = Effect.fnUntraced(function* assertGate(
        gateStatus: number
      ) {
        const env = fixtureEnv(root, 0);

        const result = evaluate(hook, [], repo, {
          ...env,
          PATH: [bin, env.PATH].join(path.delimiter),
          GATE_STATUS: String(gateStatus),
        });

        expect(result.stderr).toContain("gate-ran");
        expect(result.status).toBe(gateStatus === 0 ? 0 : 1);
        expect(readdirSync(home).some((name) => name.startsWith("tree-"))).toBe(
          false
        );

        const log = /retention warnings, if any, at (?<log>[^\n]+)\n/u.exec(
          result.stdout
        )?.groups?.log;

        expect(log).toBeDefined();

        if (log === undefined) {
          throw new Error("Hook did not announce the retention receipt");
        }

        const warning = yield* readWarning(log);
        expect(readFileSync(sentinel, "utf-8")).toBe("external archive");
        expect(lstatSync(join(home, "cache")).isSymbolicLink()).toBe(true);
        expect(warning).toMatch(
          /could not prune Turbo cache\. cache is not a real directory/u
        );
      });

      yield* assertGate(0);
      yield* assertGate(9);
    }).pipe(Effect.scoped)
);

const isLive = (pid: number) => {
  const stat = `/proc/${pid}/stat`;

  if (!existsSync(stat)) {
    return false;
  }

  const fields = readFileSync(stat, "utf-8");

  return (
    fields.slice(fields.lastIndexOf(")") + 2, fields.lastIndexOf(")") + 3) !==
    "Z"
  );
};

it.live.skipIf(process.platform !== "linux")(
  "on TERM the hook kills a stubborn grandchild in its validation group and removes its tree",
  () =>
    Effect.gen(function* interruptValidation() {
      const { root, home } = yield* Effect.acquireRelease(
        Effect.sync(makeFixture),
        (fixture) => Effect.sync(fixture.cleanup)
      );

      const { repo, bin, git } = makeHookRepo(
        root,
        '#!/bin/sh\nif [ "$1" = turbo ]; then\n  exec "$NODE" scripts/gate.cjs\nfi\n'
      );

      writeFileSync(
        join(repo, "scripts/gate.cjs"),
        `
      require("node:child_process").spawn(process.execPath, ["-e", \`
        process.on("SIGTERM", () => {});
        console.error("ready %d %d", process.pid, process.ppid);
        setInterval(() => {}, 60_000);
      \`], { stdio: ["pipe", "ignore", "inherit"] });
    `
      );
      git("add", "scripts/gate.cjs");

      const env = fixtureEnv(root, 0);

      const child = yield* Effect.acquireRelease(
        Effect.sync(() =>
          spawn(
            process.execPath,
            ["--input-type=module-typescript", "-e", hook],
            {
              cwd: repo,
              env: {
                ...env,
                NODE: process.execPath,
                PATH: [bin, env.PATH].join(path.delimiter),
              },
              stdio: ["ignore", "ignore", "pipe"],
            }
          )
        ),
        (handle) =>
          Effect.sync(() => {
            handle.kill("SIGTERM");
          })
      );

      const lines = yield* Effect.acquireRelease(
        Effect.sync(() => createInterface({ input: child.stderr })),
        (reader) =>
          Effect.sync(() => {
            reader.close();
          })
      );

      const ready = yield* Effect.promise<readonly unknown[]>((signal) =>
        events.once(lines, "line", { signal })
      );

      const [line] = ready;

      const readiness = /^ready (?<pid>\d+) (?<parent>\d+)$/u.exec(
        String(line)
      )?.groups;

      if (readiness === undefined) {
        throw new Error(`Validation did not start: ${String(line)}`);
      }

      const pids = [Number(readiness.pid), Number(readiness.parent)];
      yield* Effect.addFinalizer(() =>
        Effect.sync(() => {
          for (const pid of pids) {
            if (isLive(pid)) {
              process.kill(pid, "SIGKILL");
            }
          }
        })
      );
      expect(pids.every((pid) => isLive(pid))).toBe(true);
      expect(readdirSync(home).some((name) => name.startsWith("tree-"))).toBe(
        true
      );

      const exited = events.once(child, "exit");
      child.kill("SIGTERM");
      expect(yield* Effect.promise(() => exited)).toEqual([143, null]);
      expect(pids.filter((pid) => isLive(pid))).toEqual([]);
      expect(readdirSync(home).some((name) => name.startsWith("tree-"))).toBe(
        false
      );
    }).pipe(Effect.scoped)
);
