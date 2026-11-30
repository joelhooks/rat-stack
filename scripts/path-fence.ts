// @effect-diagnostics-next-line nodeBuiltinImport:off -- The standalone fence reads Git before dependencies are installed.
import { spawnSync } from "node:child_process";
// @effect-diagnostics-next-line nodeBuiltinImport:off -- The standalone fence hashes Git blob lines before dependencies are installed.
import { createHash } from "node:crypto";

const policyFile = ".path-fence";

const allowlistFile = ".path-fence-allowlist.tsv";

const dayMs = 86_400_000;

const musterState = /(?:^|\/)\.brain\/data\/muster\/project\.json$/u;

const machinePath =
  /\/(?:Users\/(?:joel|Shared)|home\/joel|Volumes|opt\/homebrew|data\/(?:models|joel))(?=[^A-Za-z0-9_]|$)/u;

const platformCommand =
  /\b(?:launchctl|systemctl|osascript|pbcopy|stat[\t ]+-f)\b/u;

const sourceExtension =
  /\.(?:[cm]?[jt]sx?|svelte|vue|astro|py|sh|bash|zsh|fish|rb|go|rs|java|kt|swift|c|cpp|h|cs|php|lua|pl|ps1|sql|nix|tf|hcl|jsonc?|ya?ml|toml|ini|cfg|conf|plist|service|timer|socket|mount|target|env|xml|properties|config)$/iu;

const configDirectory =
  /(?:^|\/)(?:\.pi|\.claude|\.codex|\.cursor|\.github)\//u;

const specialFile =
  /(?:^|\/)(?:\.env(?:\.[^/]+)?|Dockerfile(?:\.[^/]+)?|[Mm]akefile|[Jj]ustfile|\.(?:npmrc|gitconfig|gitignore|gitattributes|editorconfig))$/u;

const scriptWithoutExtension =
  /(?:^|\/)(?:bin|scripts|hooks)\/(?:[^/]+\/)*[^/.]+$/u;

const hostname = /^[A-Za-z0-9](?:[A-Za-z0-9.-]*[A-Za-z0-9])?$/u;

const hunkHeader = /^@@ -\d+(?:,\d+)? \+(?<start>\d+)(?:,(?<count>\d+))? @@/u;

const git = (
  args: readonly string[],
  cwd: string,
  encoding: BufferEncoding = "utf-8"
) => {
  const result = spawnSync("git", ["--literal-pathspecs", ...args], {
    cwd,
    encoding,
    maxBuffer: 64 * 1024 * 1024,
    stdio: ["ignore", "pipe", "pipe"],
  });

  if (result.status !== 0) {
    throw new Error(
      "Git could not read the path fence input. The check needs the index or both commits to verify the proposed tree. Fix: run from a Git checkout and fetch the CI base before retrying `node scripts/path-fence.ts`."
    );
  }

  return result.stdout;
};

const nulList = (value: string) => value.split("\0").filter(Boolean);

const isSource = (file: string) =>
  sourceExtension.test(file) ||
  specialFile.test(file) ||
  scriptWithoutExtension.test(file) ||
  (configDirectory.test(file) && !/\.(?:md|mdx|svx|txt)$/iu.test(file));

const encodedPath = (file: string) =>
  encodeURIComponent(file).replaceAll("%2F", "/");

const entryKey = (file: string, sha256: string) =>
  `${encodedPath(file)}\t${sha256}`;

const ownerPlaceholder = "REPLACE_WITH_OWNER";

const reasonPlaceholder = "REPLACE_WITH_REASON";

const displayPath = (file: string) =>
  /[\p{C}`]/u.test(file) ? encodedPath(file) : file;

const locate = (file: string, line: number, rule: string) =>
  `${displayPath(file)}:${line} path-fence/${rule}\n`;

const pathFailure = (key: string) =>
  `A new machine-specific path was added. A checkout on a different host can resolve it incorrectly or not at all. Fix: use a portable path, or append \`${key}\t${ownerPlaceholder}\t${reasonPlaceholder}\` to \`${allowlistFile}\` with the actual owner and reason.`;

const musterFailure =
  "A local Muster catalog is tracked. A shared checkout must not carry machine-local launch state. Fix: back up the live file, then use `git rm --cached -- <file>` and ignore that exact file.";

const parsePolicy = (text: string, now: number) => {
  const [date = "", ...hosts] = text
    .split(/\r?\n/u)
    .map((line) => line.trim())
    .filter(Boolean);

  const start = Date.parse(`${date}T00:00:00Z`);

  if (
    !/^\d{4}-\d{2}-\d{2}$/u.test(date) ||
    !Number.isFinite(start) ||
    // @effect-diagnostics-next-line globalDate:off -- The standalone check validates a UTC calendar date before dependencies are installed.
    new Date(start).toISOString().slice(0, 10) !== date ||
    start > now ||
    !hosts.every((name) => hostname.test(name))
  ) {
    throw new Error(
      `The path fence policy is missing or invalid. Without a recorded start date the check cannot enforce its seven-day warning window. Fix: commit \`${policyFile}\` with a UTC date (YYYY-MM-DD) no later than today on the first line and optional hostnames on subsequent lines.`
    );
  }

  const hostPattern =
    hosts.length === 0
      ? null
      : new RegExp(
          `(?<![A-Za-z0-9_-])(?:${hosts.map((name) => name.replaceAll(".", "\\.")).join("|")})(?![A-Za-z0-9_-])`,
          "iu"
        );

  return { blocks: now >= start + 7 * dayMs, hostPattern };
};

const parseAllowlist = (text: string) => {
  const allowed = new Set<string>();

  for (const line of text.split(/\r?\n/u).filter((row) => row.trim() !== "")) {
    const [file = "", sha256 = "", owner = "", reason = "", ...extra] =
      line.split("\t");

    if (
      file === "" ||
      !/^[a-f0-9]{64}$/u.test(sha256) ||
      owner.trim() === "" ||
      owner.trim() === ownerPlaceholder ||
      reason.trim() === "" ||
      reason.trim() === reasonPlaceholder ||
      extra.length > 0
    ) {
      throw new Error(
        `A path fence exception is invalid. An exception must identify one file and line and say who owns it and why it exists. Fix: correct \`${allowlistFile}\` to four tab-separated columns: encoded file, SHA-256, owner, and reason.`
      );
    }

    allowed.add(`${file}\t${sha256}`);
  }

  return allowed;
};

const additions = function* additions(patch: string) {
  let number = 0;
  let remaining = 0;

  for (const line of patch.split("\n")) {
    const hunk = hunkHeader.exec(line)?.groups;

    if (hunk !== undefined) {
      number = Number(hunk.start);
      remaining = Number(hunk.count ?? 1);
    } else if (
      remaining > 0 &&
      (line.startsWith("+") || line.startsWith(" "))
    ) {
      if (line.startsWith("+")) {
        yield { number, text: line.slice(1) };
      }

      number += 1;
      remaining -= 1;
    }
  }
};

type Proposed = { mode: "staged" } | { mode: "ci"; base: string };

const propose = (args: readonly string[]): Proposed => {
  if (args.length === 1 && args[0] === "--staged") {
    return { mode: "staged" };
  }

  if (
    args.length === 2 &&
    args[0] === "--base" &&
    args[1] !== undefined &&
    args[1] !== ""
  ) {
    return { mode: "ci", base: args[1] };
  }

  throw new Error(
    "No path fence input was selected. The check needs a proposed Git tree. Fix: run `node scripts/path-fence.ts --staged` or `node scripts/path-fence.ts --base <ref>`."
  );
};

const runPathFence = (args: readonly string[], cwd: string, now: number) => {
  const proposed = propose(args);
  const root = git(["rev-parse", "--show-toplevel"], cwd).replace(/\n$/u, "");

  const run = (command: readonly string[], encoding?: BufferEncoding) =>
    git(command, root, encoding);

  const staged = proposed.mode === "staged";

  const tracked = new Set(
    nulList(
      staged
        ? run(["ls-files", "--cached", "-z"])
        : run(["ls-tree", "-r", "--name-only", "-z", "HEAD"])
    )
  );

  const catalogs = [...tracked].filter((file) => musterState.test(file));

  if (catalogs.length > 0) {
    process.stderr.write(
      `${catalogs.map((file) => locate(file, 1, "local-muster-state")).join("")}${musterFailure}\n`
    );
  }

  const read = (file: string) =>
    tracked.has(file) ? run(["show", `${staged ? "" : "HEAD"}:${file}`]) : "";

  const settings = parsePolicy(read(policyFile), now);
  const allowed = parseAllowlist(read(allowlistFile));

  const range =
    proposed.mode === "staged"
      ? ["--cached"]
      : [
          run([
            "merge-base",
            run([
              "rev-parse",
              "--verify",
              "--end-of-options",
              `${proposed.base}^{commit}`,
            ]).trim(),
            "HEAD",
          ]).trim(),
          "HEAD",
        ];

  const diff = [
    "diff",
    "--no-ext-diff",
    "--no-textconv",
    "--no-color",
    "--no-relative",
    "--no-renames",
    "--text",
    "--diff-filter=AMT",
    ...range,
  ];

  const changed = nulList(run([...diff, "--name-only", "-z", "--"])).filter(
    isSource
  );

  let failed = catalogs.length > 0;

  for (const file of changed) {
    for (const { number, text } of additions(
      run([...diff, "--unified=0", "--", file], "latin1")
    )) {
      if (machinePath.test(text)) {
        const key = entryKey(
          file,
          createHash("sha256").update(text, "latin1").digest("hex")
        );

        if (!allowed.has(key)) {
          const finding = locate(file, number, "machine-path");

          if (settings.blocks) {
            process.stderr.write(`${finding}${pathFailure(key)}\n`);
            failed = true;
          } else {
            process.stdout.write(finding);
          }
        }
      }

      if (
        platformCommand.test(text) ||
        settings.hostPattern?.test(text) === true
      ) {
        process.stdout.write(locate(file, number, "platform-reference"));
      }
    }
  }

  return failed ? 1 : 0;
};

try {
  process.exitCode = runPathFence(
    process.argv.slice(2),
    process.cwd(),
    // @effect-diagnostics-next-line globalDate:off -- The standalone check reads the clock before dependencies are installed.
    Date.now()
  );
} catch (error) {
  process.stderr.write(
    `${error instanceof Error ? error.message : "Path fence failed."}\n`
  );
  process.exitCode = 1;
}
