// @effect-diagnostics nodeBuiltinImport:off -- This Node CLI updates exact manifest pins and runs installed checkers.
import { spawnSync } from "node:child_process";
import { globSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";

import { Clock, DateTime, Effect, Schema } from "effect";

import {
  defaultWindowMinutes,
  exactPin,
  millisecondsPerMinute,
  PublishTimes,
  ReleaseAgeConfigJson,
  ReleaseTooYoung,
} from "./release-age.ts";

interface Change {
  readonly name: string;
  readonly newVersion: string;
  readonly oldVersion: string;
}

const root = path.resolve(import.meta.dirname, "..");

const checkers = ["tsrs", "@effect/tsgo"];

const Dependencies = Schema.optional(
  Schema.Record(Schema.String, Schema.String)
);

const decodeManifest = Schema.decodeUnknownSync(
  Schema.fromJsonString(
    Schema.Struct({
      dependencies: Dependencies,
      devDependencies: Dependencies,
      optionalDependencies: Dependencies,
      peerDependencies: Dependencies,
    })
  )
);

const decodeVersion = Schema.decodeUnknownSync(
  Schema.fromJsonString(Schema.String)
);

const decodeReleaseMetadata = Schema.decodeSync(
  Schema.fromJsonString(
    Schema.Struct({
      optionalDependencies: Dependencies,
      time: PublishTimes,
    })
  )
);

const decodeReleaseAge = Schema.decodeSync(ReleaseAgeConfigJson);

class CheckerBumpError extends Schema.TaggedError<
  CheckerBumpError,
  { readonly brand: unique symbol }
>()("CheckerBumpError", {
  command: Schema.String,
  detail: Schema.String,
  step: Schema.String,
}) {
  override get message() {
    return `${this.step} failed: ${this.detail}. Next command: ${this.command}`;
  }
}

const invoke = (command: string, args: readonly string[], step: string) => {
  const result = spawnSync(command, args, { cwd: root, encoding: "utf-8" });

  if (result.error !== undefined || result.status !== 0) {
    throw new CheckerBumpError({
      command: [command, ...args].join(" "),
      detail:
        result.error?.message ??
        `${result.status}: ${result.stderr.length > 0 ? result.stderr : result.stdout}`,
      step,
    });
  }

  return result.stdout.trim();
};

const latestVersion = (name: string) => {
  const command = `pnpm view ${name} dist-tags.latest --json`;

  const output = invoke(
    "pnpm",
    ["view", name, "dist-tags.latest", "--json"],
    `read npm latest for ${name}`
  );

  try {
    const version = decodeVersion(output);

    if (!/^\d+\.\d+\.\d+(?:-[\da-z.-]+)?$/iu.test(version)) {
      throw new CheckerBumpError({
        command,
        detail: `not an exact version: ${version}`,
        step: "decode npm version",
      });
    }

    return version;
  } catch (error) {
    throw new CheckerBumpError({
      command,
      detail: String(error),
      step: "decode npm version",
    });
  }
};

const alignment = (plainVersion: string) => {
  try {
    const version = invoke(
      "pnpm",
      ["exec", "effect-tsgo", "tsrs", "--version"],
      "read bundled tsrs version"
    );

    const bundled = /\(tsrs (?<tsrs>[\w.-]+)/u.exec(version)?.groups?.tsrs;

    if (bundled === undefined) {
      return "unknown (effect-tsgo did not report its bundled tsrs version)";
    }

    return bundled === plainVersion
      ? `aligned (effect-tsgo runs tsrs ${bundled})`
      : `not aligned (effect-tsgo runs tsrs ${bundled}; the plain pin is ${plainVersion})`;
  } catch (error) {
    return `unknown (${String(error)})`;
  }
};

const requireAgedReleases = (changes: readonly Change[]) => {
  const config = decodeReleaseAge(
    invoke("pnpm", ["config", "list", "--json"], "read pnpm release-age window")
  );

  const windowMinutes = config.minimumReleaseAge ?? defaultWindowMinutes;
  const now = Effect.runSync(Clock.currentTimeMillis);

  const registryRelease = (name: string, version: string) => {
    const pin = `${name}@${version}`;
    const args = ["view", pin, "optionalDependencies", "time", "--json"];

    if (!exactPin.test(pin)) {
      throw new CheckerBumpError({
        command: "pnpm bump:checkers",
        detail: `npm metadata names a non-exact checker dependency: ${pin}`,
        step: "verify release age",
      });
    }

    const release = decodeReleaseMetadata(
      invoke("pnpm", args, `read npm release metadata for ${pin}`)
    );

    const publishedAt = Date.parse(release.time[version] ?? "");

    if (!Number.isFinite(publishedAt)) {
      throw new CheckerBumpError({
        command: `pnpm ${args.join(" ")}`,
        detail: `${pin} has no npm publish time`,
        step: "verify release age",
      });
    }

    const eligibleAt = publishedAt + windowMinutes * millisecondsPerMinute;

    if (now < eligibleAt) {
      const age = Math.max(
        0,
        Math.floor((now - publishedAt) / millisecondsPerMinute)
      );

      const window =
        windowMinutes % 60 === 0
          ? `${windowMinutes / 60}h`
          : `${windowMinutes}m`;

      const retryAt = DateTime.formatIso(DateTime.makeUnsafe(eligibleAt));

      throw new ReleaseTooYoung({
        message: `${pin} is ${age}m old. The release-age window is ${window}. Fix: rerun \`pnpm bump:checkers\` after ${retryAt}.`,
      });
    }

    return release;
  };

  for (const { name, newVersion } of changes) {
    const { optionalDependencies } = registryRelease(name, newVersion);

    for (const [platform, version] of Object.entries(
      optionalDependencies ?? {}
    )) {
      registryRelease(platform, version);
    }
  }
};

const updateManifests = (changes: readonly Change[]) => {
  const files = globSync(
    ["package.json", "apps/*/package.json", "packages/*/package.json"],
    { cwd: root }
  ).toSorted();

  for (const file of files) {
    const filename = path.join(root, file);
    const original = readFileSync(filename, "utf-8");
    const manifest = decodeManifest(original);
    let updated = original;

    for (const section of Object.values(manifest)) {
      for (const { name, newVersion } of changes) {
        if (section?.[name] !== undefined) {
          const escaped = name.replaceAll(/[.*+?^${}()|[\]\\]/gu, "\\$&");
          const pattern = new RegExp(`("${escaped}"\\s*:\\s*)"[^"]+"`, "gu");
          updated = updated.replaceAll(
            pattern,
            `$1${JSON.stringify(newVersion)}`
          );
        }
      }
    }

    if (updated !== original) {
      writeFileSync(filename, updated);
    }
  }
};

const run = () => {
  const manifest = decodeManifest(
    readFileSync(path.join(root, "package.json"), "utf-8")
  );

  let changes = checkers.map((name): Change => {
    const oldVersion = manifest.devDependencies?.[name];

    if (oldVersion === undefined) {
      throw new CheckerBumpError({
        command: "pnpm bump:checkers",
        detail: `root devDependency ${name} is missing`,
        step: "read checker pin",
      });
    }

    return { name, newVersion: "unknown", oldVersion };
  });

  let verdict = "not run";
  let aligned = "unknown";

  try {
    changes = changes.map(({ name, oldVersion }) => ({
      name,
      newVersion: latestVersion(name),
      oldVersion,
    }));

    const changed = changes.filter(
      ({ oldVersion, newVersion }) => oldVersion !== newVersion
    );

    if (changed.length > 0) {
      requireAgedReleases(changed);
      updateManifests(changed);
      invoke(
        "pnpm",
        [
          "install",
          "--ignore-scripts",
          "--lockfile-only",
          "--config.minimum-release-age-strict=true",
        ],
        "resolve checker pins without age exclusions"
      );
      invoke(
        "pnpm",
        ["install", "--frozen-lockfile", "--ignore-scripts"],
        "install checker pins"
      );
      invoke(
        "pnpm",
        ["exec", "effect-tsgo", "patch"],
        "patch tsc with the bumped effect-tsgo"
      );
    }

    const plain = changes.find(({ name }) => name === "tsrs");

    if (plain === undefined) {
      throw new CheckerBumpError({
        command: "pnpm bump:checkers",
        detail: "plain tsrs pin is missing",
        step: "compare checker versions",
      });
    }

    aligned = alignment(plain.newVersion);
    process.stdout.write(`tsrs alignment: ${aligned}\n`);

    const result = spawnSync("pnpm", ["typecheck:parity"], {
      cwd: root,
      stdio: "inherit",
    });

    if (result.error !== undefined || result.status !== 0) {
      verdict = "fail";
      throw new CheckerBumpError({
        command: "pnpm typecheck:parity",
        detail: result.error?.message ?? `exit ${result.status}`,
        step: "checker parity",
      });
    }

    verdict = "pass";
  } finally {
    process.stdout.write(
      `${changes.map(({ name, oldVersion, newVersion }) => `${name}: ${oldVersion} -> ${newVersion}`).join("; ")}; alignment: ${aligned}; parity: ${verdict}\n`
    );
  }
};

try {
  run();
} catch (error) {
  if (Schema.is(ReleaseTooYoung)(error)) {
    process.stderr.write(`${error.message}\n`);
  } else {
    const failure = Schema.is(CheckerBumpError)(error)
      ? error
      : new CheckerBumpError({
          command: "pnpm bump:checkers",
          detail: String(error),
          step: "bump checkers",
        });

    process.stderr.write(`${failure._tag}: ${failure.message}\n`);
  }

  process.exitCode = 1;
}
