const { env } = process;

const {
  lstatSync,
  readdirSync,
  readFileSync,
  readlinkSync,
  rmSync,
  rmdirSync,
  statSync,
  unlinkSync,
} = process.getBuiltinModule("node:fs");

const path = process.getBuiltinModule("node:path");

const dayMs = 86_400_000;

const receiptKeepCount = 50;

const receiptMaxAgeMs = 7 * dayMs;

const maxAgeKey = "RAT_PRECOMMIT_CACHE_MAX_AGE_DAYS";

const maxBytesKey = "RAT_PRECOMMIT_CACHE_MAX_BYTES";

const treeMaxAgeKey = "RAT_PRECOMMIT_TREE_MAX_AGE_HOURS";

const treeName = /^tree-[^/]+$/u;

const pidName = /^[1-9]\d*$/u;

const artifactName =
  /^(?<hash>[a-f0-9]{16})(?:\.tar\.zst|-(?:manifest|meta)\.json)$/u;

const cwdStat = () => statSync(".");

type Stats = ReturnType<typeof cwdStat>;

const sameInode = (left: Stats, right: Stats) =>
  left.dev === right.dev && left.ino === right.ino;

const requireDirectory = (name: string, info: Stats) => {
  if (!info.isDirectory()) {
    throw new Error(`${name} is not a real directory`);
  }
};

const enter = (name: string, info: Stats) => {
  requireDirectory(name, info);
  process.chdir(name);

  if (!sameInode(info, cwdStat())) {
    throw new Error(`${name} changed while entering it`);
  }
};

const setting = (key: string, fallback: number, scale = 1) => {
  const value = env[key];

  if (value === undefined) {
    return fallback * scale;
  }

  const amount = Number(value);

  if (
    value.trim() === "" ||
    amount < 0 ||
    !Number.isSafeInteger(amount * scale)
  ) {
    throw new Error(`${key} must be a nonnegative number in range`);
  }

  return amount * scale;
};

interface Artifact {
  readonly hash: string;
  readonly files: readonly { name: string; info: Stats }[];
  readonly lastUse: number;
  readonly bytes: number;
}

const artifact = (hash: string): Artifact | null => {
  const files = [
    `${hash}.tar.zst`,
    `${hash}-manifest.json`,
    `${hash}-meta.json`,
  ]
    .map((name) => ({ name, info: lstatSync(name, { throwIfNoEntry: false }) }))
    .flatMap(({ name, info }) => (info === undefined ? [] : [{ name, info }]));

  if (files.length === 0 || files.some(({ info }) => !info.isFile())) {
    return null;
  }

  return {
    hash,
    files,
    lastUse: Math.max(
      ...files.map(({ info }) => Math.max(info.atimeMs, info.mtimeMs))
    ),
    bytes: files.reduce((sum, { info }) => sum + info.size, 0),
  };
};

const removeArtifact = (entry: Artifact) => {
  const current = artifact(entry.hash);

  if (
    current === null ||
    current.files.length !== entry.files.length ||
    !current.files.every(({ name, info }, index) => {
      const before = entry.files[index];

      return (
        before?.name === name &&
        sameInode(before.info, info) &&
        before.info.atimeMs === info.atimeMs &&
        before.info.ctimeMs === info.ctimeMs
      );
    })
  ) {
    return false;
  }

  for (const { name } of current.files) {
    unlinkSync(name);
  }

  return true;
};

const pruneCache = (now: number) => {
  const maxBytes = setting(maxBytesKey, 10 * 1024 ** 3);
  const cutoff = now - setting(maxAgeKey, 7, dayMs);
  const directory = lstatSync("cache", { throwIfNoEntry: false });

  if (directory === undefined) {
    return;
  }

  enter("cache", directory);

  const hashes = new Set(
    readdirSync(".").flatMap((name) => {
      const hash = artifactName.exec(name)?.groups?.hash;

      return hash === undefined ? [] : [hash];
    })
  );

  const fresh: Artifact[] = [];
  let bytes = 0;

  for (const hash of hashes) {
    const entry = artifact(hash);

    if (entry === null) {
      continue;
    }

    if (entry.lastUse < cutoff) {
      removeArtifact(entry);
    } else {
      fresh.push(entry);
      bytes += entry.bytes;
    }
  }

  if (bytes <= maxBytes) {
    return;
  }

  for (const entry of fresh.toSorted(
    (a, b) => a.lastUse - b.lastUse || a.hash.localeCompare(b.hash)
  )) {
    if (bytes <= maxBytes || !removeArtifact(entry)) {
      break;
    }

    bytes -= entry.bytes;
  }
};

const pruneReceipts = (now: number) => {
  const root = cwdStat();

  const receipts = readdirSync(".", { withFileTypes: true }).flatMap(
    (entry) => {
      if (!entry.isDirectory() || !entry.name.startsWith("run-")) {
        return [];
      }

      const info = lstatSync(entry.name, { throwIfNoEntry: false });

      return info?.isDirectory() === true ? [{ name: entry.name, info }] : [];
    }
  );

  for (const { name, info } of receipts
    .toSorted(
      (a, b) => b.info.mtimeMs - a.info.mtimeMs || a.name.localeCompare(b.name)
    )
    .slice(receiptKeepCount)) {
    if (info.mtimeMs >= now - receiptMaxAgeMs) {
      continue;
    }

    enter(name, info);
    const files = readdirSync(".", { withFileTypes: true });

    const hasOnlySummaries = files.every(
      (file) =>
        file.isFile() &&
        (file.name.endsWith(".json") || file.name === "retention.log")
    );

    if (hasOnlySummaries) {
      for (const file of files) {
        unlinkSync(file.name);
      }
    }

    enter("..", root);
    const current = lstatSync(name, { throwIfNoEntry: false });

    if (
      hasOnlySummaries &&
      current?.isDirectory() === true &&
      sameInode(info, current)
    ) {
      rmdirSync(name);
    }
  }
};

const readProcessPath = (
  processPath: string,
  read: () => string,
  owner: number
) => {
  try {
    return read();
  } catch (error) {
    const code = error instanceof Error && "code" in error ? error.code : null;

    if (code === "ENOENT" || code === "ESRCH") {
      return "";
    }

    if (code === "EACCES" || code === "EPERM") {
      const info = lstatSync(processPath, { throwIfNoEntry: false });

      if (info === undefined || info.uid !== owner) {
        return "";
      }
    }

    throw error;
  }
};

const findHeldTrees = (
  roots: ReadonlySet<string>,
  owner: number,
  procRoot: string
) => {
  if (process.platform !== "linux") {
    throw new Error("tree holder checks require Linux /proc");
  }

  readlinkSync(path.join(procRoot, "self/cwd"));
  readFileSync(path.join(procRoot, "self/cmdline"));
  const names = new Set<string>();

  for (const pid of readdirSync(procRoot).filter((name) =>
    pidName.test(name)
  )) {
    const proc = path.join(procRoot, pid);

    const cwd = readProcessPath(proc, () => readlinkSync(`${proc}/cwd`), owner);

    const args = readProcessPath(
      proc,
      () => readFileSync(`${proc}/cmdline`, "utf-8"),
      owner
    );

    for (const root of roots) {
      const prefix = `${root}/`;

      if (cwd.startsWith(prefix)) {
        const [name] = cwd.slice(prefix.length).split("/", 1);

        if (name !== undefined) {
          names.add(name);
        }
      }

      for (const suffix of args.split(prefix).slice(1)) {
        const [arg] = suffix.split("\0", 1);
        const [name] = arg?.split(/[/\s"']/u, 1) ?? [];

        if (name !== undefined) {
          names.add(name);
        }
      }
    }
  }

  return names;
};

const pruneTrees = (now: number, namedRoot: string, procRoot: string) => {
  const cutoff = now - setting(treeMaxAgeKey, 24, dayMs / 24);
  const owner = process.getuid?.();

  const candidates = readdirSync(".").flatMap((name) => {
    if (!treeName.test(name)) {
      return [];
    }

    const info = lstatSync(name, { throwIfNoEntry: false });

    return info?.isDirectory() === true && info.mtimeMs < cutoff
      ? [{ name, info }]
      : [];
  });

  if (candidates.length === 0) {
    return;
  }

  if (owner === undefined) {
    throw new Error("tree holder checks require a process owner");
  }

  const held = findHeldTrees(
    new Set([process.cwd(), namedRoot]),
    owner,
    procRoot
  );

  for (const { name, info } of candidates) {
    const current = lstatSync(name, { throwIfNoEntry: false });

    if (
      !held.has(name) &&
      current?.isDirectory() === true &&
      current.uid === owner &&
      current.mode.toString(8).endsWith("00") &&
      sameInode(info, current) &&
      info.ctimeMs === current.ctimeMs
    ) {
      rmSync(name, { force: true, recursive: true });
    }
  }
};

const warnPrune = (target: string, reason: string) => {
  process.stderr.write(
    `pre-commit: could not prune ${target}. ${reason}. Fix: check the hook cache directory and retention settings; validation is unchanged.\n`
  );
};

const prunePrecommit = (cacheHome: string, procRoot = "/proc") => {
  const now = performance.timeOrigin + performance.now();
  let target = "retention root";

  try {
    const namedRoot = path.resolve(cacheHome, "rat-stack", "precommit");
    process.chdir(cacheHome);
    enter("rat-stack", lstatSync("rat-stack"));
    enter("precommit", lstatSync("precommit"));

    try {
      pruneTrees(now, namedRoot, procRoot);
    } catch (error) {
      warnPrune(
        "private trees",
        error instanceof Error ? error.message : String(error)
      );
    }

    target = "run receipts";
    pruneReceipts(now);

    if (env.TURBO_CACHE_DIR === undefined) {
      target = "Turbo cache";
      pruneCache(now);
    }
  } catch (error) {
    warnPrune(target, error instanceof Error ? error.message : String(error));
  }
};

const [, cacheHome] = process.argv;

if (cacheHome !== undefined) {
  prunePrecommit(cacheHome);
}
